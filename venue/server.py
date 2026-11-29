"""BP Game venue service. Serve over loopback or with TLS on the venue LAN."""

import argparse
from contextlib import closing
import getpass
import json
import mimetypes
import os
from pathlib import Path
import secrets
from http.cookies import SimpleCookie
from datetime import datetime, timedelta, timezone
import sqlite3
import ssl
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlsplit
import store as s


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        # Route and status only; search queries can contain customer details.
        sys.stderr.write(
            "%s %s %s\n" % (self.command, urlsplit(self.path).path, args[1] if len(args) > 1 else "")
        )

    def response(self, status, data, kind="application/json"):
        if kind == "application/json":
            data = s.js(data).encode()
        self.send_response(status)
        for k, v in [
            ("Content-Type", kind),
            ("Content-Length", str(len(data))),
            ("Cache-Control", "no-store"),
            ("X-Content-Type-Options", "nosniff"),
            ("Referrer-Policy", "no-referrer"),
        ]:
            self.send_header(k, v)
        for k, v in getattr(self, "extra_headers", []):
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def handle_api(self):
        path = urlsplit(self.path).path
        query = parse_qs(urlsplit(self.path).query)
        if not path.startswith("/api/"):
            return self.asset(path)
        p = {}
        if self.command == "POST":
            s.require(
                self.headers.get_content_type() == "application/json", "Expected JSON content type", 415
            )
            length = int(self.headers.get("Content-Length", "0"))
            s.require(0 < length <= 256 * 1024, "Invalid request size", 413)
            raw = self.rfile.read(length)
            p = json.loads(raw)
            s.require(isinstance(p, dict), "Expected JSON object")
        auth = self.headers.get("Authorization", "")
        token = auth[7:] if auth.startswith("Bearer ") else ""
        with closing(s.dbopen(self.server.dbpath)) as db:
            if self.command == "POST" and path == "/api/pair":
                till = s.string(p.get("till"), 64)
                code = s.string(p.get("code"), 128)
                db.execute("BEGIN IMMEDIATE")
                row = db.execute(
                    "SELECT * FROM pair_codes WHERE till=? AND expires>? AND hash=?",
                    (till, s.now(), s.digest(code)),
                ).fetchone()
                s.require(row, "Invalid or expired till enrollment code", 403)
                db.execute("DELETE FROM pair_codes WHERE till=?", (till,))
                cookie = secrets.token_urlsafe(32)
                db.execute("INSERT INTO browsers VALUES(?,?)", (s.digest(cookie), till))
                s.record(db, {"action": "browser_paired", "till": till})
                db.commit()
                secure = "; Secure" if isinstance(self.connection, ssl.SSLSocket) else ""
                self.extra_headers = [
                    (
                        "Set-Cookie",
                        "bp_till="
                        + cookie
                        + "; HttpOnly; SameSite=Strict; Path=/api; Max-Age=31536000"
                        + secure,
                    )
                ]
                value = {"ok": True, "till": till}
            elif self.command == "POST" and path == "/api/login":
                if self.server.pairing:
                    cookies = SimpleCookie()
                    cookies.load(self.headers.get("Cookie", ""))
                    marker = cookies.get("bp_till")
                    paired = (
                        db.execute(
                            "SELECT till FROM browsers WHERE hash=?", (s.digest(marker.value),)
                        ).fetchone()
                        if marker
                        else None
                    )
                    s.require(
                        paired and paired[0] == p.get("till"), "Pair this browser to the enrolled till", 403
                    )
                value = s.login(db, p)
            elif self.command == "POST" and path == "/api/provider/event":
                import provider

                value = provider.receive(db, raw, self.headers.get("X-Venue-Signature", ""))
            elif self.command == "POST" and path in ("/api/print/claim", "/api/print/outcome"):
                s.require(token, "Device token required", 401)
                value = s.printer(db, token, path, p)
            else:
                actor = s.identity(db, token)
                if self.command == "GET" and path == "/api/version":
                    value = {"version": db.execute("SELECT COALESCE(MAX(seq),0) FROM events").fetchone()[0]}
                elif self.command == "POST" and path == "/api/command":
                    value = s.command(db, actor, p)
                elif self.command == "POST" and path == "/api/logout":
                    db.execute("DELETE FROM tokens WHERE hash=?", (s.digest(token),))
                    value = {"ok": True}
                elif self.command == "GET" and path in ("/api/state", "/api/reports"):
                    db.execute("BEGIN")
                    today = s.day(s.now())
                    if path.endswith("state"):
                        import provider

                        value = s.state(db, include_reconciliation=actor["role"] == "admin")
                        value.update(provider=provider.capabilities(), intents=provider.intents(db, actor))
                    else:
                        s.require(actor["role"] == "admin", "Admin required", 403)
                        value = s.reports(db, query.get("from", [today])[0], query.get("to", [today])[0])
                    db.commit()
                elif self.command == "GET" and path in ("/api/legacy", "/api/legacy/record"):
                    import legacy_archive

                    s.require(actor["role"] == "admin", "Admin required", 403)
                    if path == "/api/legacy":
                        value = legacy_archive.search(
                            db,
                            query.get("query", [""])[0],
                            int(query.get("after", ["0"])[0]),
                            int(query.get("limit", ["50"])[0]),
                        )
                    else:
                        value = legacy_archive.original(
                            db, query.get("kind", [""])[0], query.get("id", [""])[0]
                        )
                elif self.command == "GET" and path == "/api/archive":
                    s.require(actor["role"] == "admin", "Admin required", 403)
                    after = int(query.get("after", ["0"])[0])
                    value = {
                        "events": [
                            dict(x)
                            for x in db.execute(
                                "SELECT * FROM events WHERE seq>? ORDER BY seq LIMIT 200", (after,)
                            )
                        ]
                    }
                else:
                    raise s.Problem("Unknown route", 404)
        self.response(200, value)

    def asset(self, path):
        s.require(self.command == "GET", "Unknown route", 404)
        path = unquote(path)
        s.require(path in ("/", "/venue.html") or path.startswith("/assets/"), "Unknown asset", 404)
        root = self.server.webroot
        candidate = (root / ("venue.html" if path == "/" else path.lstrip("/"))).resolve()
        s.require(root in candidate.parents and candidate.is_file(), "Venue UI has not been built", 404)
        self.response(
            200,
            candidate.read_bytes(),
            mimetypes.guess_type(candidate.name)[0] or "application/octet-stream",
        )

    def do_GET(self):
        try:
            self.handle_api()
        except s.Problem as e:
            self.response(e.status, {"error": str(e)})
        except sqlite3.IntegrityError:
            self.response(409, {"error": "Record conflicts with an existing venue transaction"})
        except sqlite3.OperationalError:
            self.response(
                503, {"error": "Venue database unavailable. Look up the existing command before retrying."}
            )
        except (ValueError, TypeError, KeyError):
            self.response(400, {"error": "Invalid request fields"})

    do_POST = do_GET


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", required=True, type=Path)
    sub = parser.add_subparsers(dest="op", required=True)
    user = sub.add_parser("user")
    user.add_argument("username")
    user.add_argument("--role", required=True, choices=["admin", "receptionist"])
    device = sub.add_parser("device")
    device.add_argument("till")
    sub.add_parser("pair-code").add_argument("till")
    merchant = sub.add_parser("merchant")
    merchant.add_argument("--vpa", required=True)
    merchant.add_argument("--name", required=True)
    serve = sub.add_parser("serve")
    serve.add_argument("--host", default="127.0.0.1")
    serve.add_argument("--port", type=int, default=8765)
    serve.add_argument("--web-root", default="dist-venue", type=Path)
    serve.add_argument("--cert")
    serve.add_argument("--key")
    serve.add_argument("--require-pairing", action="store_true")
    sub.add_parser("backup").add_argument("destination", type=Path)
    sub.add_parser("restore").add_argument("source", type=Path)
    sub.add_parser("export-events").add_argument("--after", type=int, default=0)
    sub.add_parser("replica-import").add_argument("file", type=Path)
    args = parser.parse_args()
    if args.op in ("backup", "export-events"):
        with closing(sqlite3.connect(args.db.resolve().as_uri() + "?mode=ro", uri=True)) as src:
            if args.op == "backup":
                args.destination.touch(mode=0o600, exist_ok=False)
                with closing(sqlite3.connect(args.destination)) as dest:
                    src.backup(dest)
                    verify_store(dest)
            else:
                src.row_factory = sqlite3.Row
                for row in src.execute("SELECT * FROM events WHERE seq>? ORDER BY seq", (args.after,)):
                    print(s.js(dict(row)))
        return
    if args.op == "restore":
        s.require(
            args.source.is_file() and not args.db.exists(),
            "Restore needs existing backup and an unused destination",
        )
        with closing(sqlite3.connect(f"{args.source.resolve().as_uri()}?mode=ro", uri=True)) as src:
            verify_store(src)
            args.db.touch(mode=0o600, exist_ok=False)
            with closing(sqlite3.connect(args.db)) as dest:
                src.backup(dest)
                verify_store(dest)
                # Revoke sessions on the offline clone while preserving its writer fence.
                dest.execute("BEGIN EXCLUSIVE")
                trig = dest.execute(
                    "SELECT sql FROM sqlite_master WHERE type='trigger' AND name='bp_fenced_delete_tokens' AND tbl_name='tokens'"
                ).fetchone()
                if trig:
                    dest.execute("DROP TRIGGER bp_fenced_delete_tokens")
                dest.execute("DELETE FROM tokens")
                if trig:
                    dest.execute(trig[0])
                dest.commit()
        return
    args.db.parent.mkdir(parents=True, exist_ok=True)
    with closing(s.dbopen(args.db)) as db:
        if args.op == "replica-import":
            replica_import(db, args.file)
            return
        s.require(
            not db.execute("SELECT 1 FROM sqlite_master WHERE name='replica_events'").fetchone(),
            "Replica cannot act as a venue writer",
        )
        s.init(db)
        if args.op == "user":
            s.setuser(
                db, args.username, os.environ.get("BP_VENUE_PASSWORD") or getpass.getpass(), args.role
            )
            return
        if args.op == "device":
            till = s.string(args.till, 64)
            secret = secrets.token_urlsafe(32)
            db.execute("INSERT INTO devices VALUES(?,?)", (till, s.digest(secret)))
            print(secret)
            return
        if args.op == "pair-code":
            s.one(db, "SELECT till FROM devices WHERE till=?", args.till)
            code = secrets.token_urlsafe(16)
            db.execute(
                "INSERT OR REPLACE INTO pair_codes VALUES(?,?,?)",
                (
                    args.till,
                    s.digest(code),
                    (datetime.now(timezone.utc) + timedelta(minutes=15)).isoformat(),
                ),
            )
            print(code)
            return
        if args.op == "merchant":
            import re

            s.require(
                re.fullmatch(r"[\w.\-]{2,128}@[\w.-]{2,64}", args.vpa, re.ASCII), "Invalid merchant VPA"
            )
            db.execute("BEGIN IMMEDIATE")
            db.execute("UPDATE settings SET vpa=?,merchant=? WHERE id=1", (args.vpa, s.string(args.name)))
            s.record(db, {"action": "merchant_configuration_updated", "vpa": args.vpa})
            db.commit()
            return
    s.require(
        args.host in ("localhost", "127.0.0.1", "::1") or (args.cert and args.key),
        "Use TLS certificate and key for non-loopback access",
    )
    with ThreadingHTTPServer((args.host, args.port), Handler) as http:
        if args.cert or args.key:
            ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            ctx.load_cert_chain(args.cert, args.key)
            http.socket = ctx.wrap_socket(http.socket, server_side=True)
        http.dbpath = args.db
        http.webroot = args.web_root.resolve()
        http.pairing = args.require_pairing or args.host not in ("localhost", "127.0.0.1", "::1")
        print(f"Venue listening on {http.server_address}", flush=True)
        http.serve_forever()


def verify_store(db):
    s.require(
        db.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        and not db.execute("PRAGMA foreign_key_check").fetchone(),
        "Invalid database backup",
    )
    prev = ""
    for seq, ident, at, raw, p, d in db.execute("SELECT * FROM events ORDER BY seq"):
        s.require(p == prev and d == s.digest(s.js([p, ident, at, raw])), "Archive history mismatch")
        prev = d
    s.require(
        db.execute("SELECT 1 FROM sqlite_master WHERE name='bills'").fetchone(), "Not a venue database"
    )


def replica_import(db, file):
    s.require(
        not db.execute("SELECT 1 FROM sqlite_master WHERE name='users'").fetchone(),
        "Use a separate replica database",
    )
    db.execute(
        "CREATE TABLE IF NOT EXISTS replica_events(seq INTEGER PRIMARY KEY,id TEXT UNIQUE,at TEXT,body TEXT,prev TEXT,digest TEXT)"
    )
    db.execute("BEGIN IMMEDIATE")
    try:
        with file.open() as fh:
            for line in fh:
                e = json.loads(line)
                fields = ["seq", "id", "at", "body", "prev", "digest"]
                row = tuple(e[k] for k in fields)
                prior = db.execute("SELECT * FROM replica_events WHERE seq=?", (e["seq"],)).fetchone()
                if prior:
                    s.require(tuple(prior) == row, "Conflicting replica event")
                    continue
                end = db.execute(
                    "SELECT seq,digest FROM replica_events ORDER BY seq DESC LIMIT 1"
                ).fetchone()
                last, prev = tuple(end) if end else (0, "")
                s.require(
                    e["seq"] == last + 1
                    and prev == e["prev"]
                    and s.digest(s.js([prev, e["id"], e["at"], e["body"]])) == e["digest"],
                    "Replica gap or digest mismatch",
                )
                db.execute("INSERT INTO replica_events VALUES(?,?,?,?,?,?)", row)
        db.commit()
    except BaseException:
        db.rollback()
        raise


if __name__ == "__main__":
    try:
        main()
    except (s.Problem, sqlite3.Error, ValueError, OSError) as e:
        sys.exit(str(e))
