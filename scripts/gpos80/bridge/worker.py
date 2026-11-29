"""One outbound-only local print worker for an enrolled venue till."""

import argparse
from contextlib import contextmanager
import hashlib
from http.client import HTTPException
import json
import logging
import os
from pathlib import Path
import sqlite3
import ssl
import subprocess
import sys
import time
from urllib import request, error
from urllib.parse import urlsplit

from receipt import BRAND_LOGO, receipt


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Venue:
    def __init__(self, url, token, ca=None):
        parts = urlsplit(url)
        if (
            parts.scheme not in ("https", "http")
            or not parts.hostname
            or parts.username
            or parts.password
            or parts.query
            or parts.fragment
        ):
            raise ValueError("Use a venue service origin")
        if parts.scheme != "https" and parts.hostname not in ("localhost", "127.0.0.1", "::1"):
            raise ValueError("The venue LAN connection requires HTTPS")
        self.origin = url.rstrip("/")
        self.token = token
        self.client = request.build_opener(
            NoRedirect(),
            request.ProxyHandler({}),
            request.HTTPSHandler(context=ssl.create_default_context(cafile=ca)),
        )

    def post(self, path, body):
        req = request.Request(
            self.origin + path,
            data=json.dumps(body).encode(),
            headers={"Authorization": "Bearer " + self.token, "Content-Type": "application/json"},
        )
        with self.client.open(req, timeout=12) as reply:
            raw = reply.read(4_000_001)
        if len(raw) > 4_000_000:
            raise ValueError("Unexpected response size")
        return json.loads(raw) if raw else None

    def claim(self):
        return self.post("/api/print/claim", {})

    def outcome(self, attempt, status, detail):
        try:
            self.post("/api/print/outcome", {"attempt_id": attempt, "status": status, "detail": detail})
        except error.HTTPError as response:
            if response.code not in (404, 409):
                raise
            # The venue has fenced or replaced this earlier attempt after operator inspection.
            # Never resubmit a stale copy. Keep the local journal as reconciliation evidence.
            logging.warning(
                "Venue no longer accepts this attempt (HTTP %d); inspect job history", response.code
            )


def windows_spool(printer, paper):
    if sys.platform != "win32":
        raise RuntimeError("Windows printer driver required")
    args = [
        "powershell.exe",
        "-NoProfile",
        "-NonInteractive",
        "-File",
        str(Path(__file__).with_name("spool.ps1").resolve()),
        "-Printer",
        printer,
        "-LogoFile",
        str(BRAND_LOGO),
    ]
    # ASCII JSON protects Unicode text across Windows PowerShell codepages.
    subprocess.run(
        args,
        input=json.dumps(paper, ensure_ascii=True).encode("ascii"),
        check=True,
        timeout=120,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def journal(path):
    db = sqlite3.connect(path, isolation_level=None)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA synchronous=FULL")
    db.execute(
        """CREATE TABLE IF NOT EXISTS attempts(
      attempt TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, status TEXT NOT NULL,
      acknowledged INTEGER NOT NULL DEFAULT 0)"""
    )
    return db


def drain_one(db, venue, spool):
    # Resume a previously interrupted report before claiming more paper.
    row = db.execute("SELECT * FROM attempts WHERE acknowledged=0 ORDER BY rowid LIMIT 1").fetchone()
    if row:
        status = row["status"] if row["status"] != "dispatching" else "uncertain"
        venue.outcome(
            row["attempt"],
            status,
            "Print transport accepted copy" if status == "spooled" else "Inspect printer and local queue",
        )
        db.execute("UPDATE attempts SET status=?,acknowledged=1 WHERE attempt=?", (status, row["attempt"]))
        return True
    job = venue.claim()
    if job is None:
        return False
    attempt = job["attempt_id"]
    fingerprint = hashlib.sha256(json.dumps(job, sort_keys=True).encode()).hexdigest()
    existing = db.execute("SELECT * FROM attempts WHERE attempt=?", (attempt,)).fetchone()
    if existing:
        if fingerprint != existing["fingerprint"]:
            raise ValueError("Print attempt identity reused for different copy")
        # Replay the acknowledgement; never send the copy twice.
        db.execute("UPDATE attempts SET acknowledged=0 WHERE attempt=?", (attempt,))
        return True
    db.execute(
        "INSERT INTO attempts(attempt,fingerprint,status) VALUES(?,?,'dispatching')", (attempt, fingerprint)
    )
    try:
        spool(receipt(job))
    except Exception as failure:
        logging.error("Inspect printer: %s", type(failure).__name__)
        status = "uncertain"
    else:
        status = "spooled"
    db.execute("UPDATE attempts SET status=? WHERE attempt=?", (status, attempt))
    return True


@contextmanager
def exclusive(path):
    with open(path, "a+b") as handle:
        if os.name == "nt":
            import msvcrt

            if handle.tell() == 0:
                handle.write(b"0")
                handle.flush()
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--url", required=True)
    p.add_argument("--printer", required=True)
    p.add_argument("--journal", type=Path, required=True)
    p.add_argument("--ca", help="Optional venue TLS root certificate in PEM format")
    from mac_usb import BRIDGE, CUT, QUALIFIED_CUT, mac_spool, validate_uri

    p.add_argument(
        "--renderer", type=Path, default=BRIDGE / "mac-raster", help="Compiled macOS receipt renderer"
    )
    p.add_argument("--cut", choices=CUT, default=QUALIFIED_CUT, help="macOS USB cutter command")
    args = p.parse_args()
    if sys.platform == "darwin":
        validate_uri(args.printer)
        if not os.access(args.renderer, os.X_OK):
            p.error("Build the macOS receipt renderer first (see the bridge README)")
        spool = lambda paper: mac_spool(args.printer, args.renderer.resolve(), args.cut, paper)
    elif sys.platform == "win32":
        spool = lambda paper: windows_spool(args.printer, paper)
    else:
        p.error("Use an enrolled Windows or macOS till")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    token = os.environ.get("BP_VENUE_PRINT_TOKEN", "").strip()
    if not token:
        p.error("Set BP_VENUE_PRINT_TOKEN to the enrolled till's device credential")
    venue = Venue(args.url, token, args.ca)
    with exclusive(str(args.journal) + ".lock"):
        db = journal(args.journal)
        while True:
            try:
                if not drain_one(db, venue, spool):
                    time.sleep(0.25)
            except (OSError, HTTPException, ValueError) as failure:
                logging.error("Venue communication: %s", type(failure).__name__)
                time.sleep(5)


if __name__ == "__main__":
    main()
