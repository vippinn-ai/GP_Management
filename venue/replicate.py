"""Send committed venue events to a dedicated read-only accounting replica."""

import argparse
from contextlib import closing
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import sqlite3
import ssl
import sys
import time
from urllib.parse import urlsplit
from urllib.request import Request, build_opener, HTTPSHandler, HTTPRedirectHandler

import store
from server import replica_import
from tempfile import NamedTemporaryFile


def cursor(db):
    if not db.execute("SELECT 1 FROM sqlite_master WHERE name='replica_events'").fetchone():
        return (0, "")
    return tuple(
        db.execute("SELECT seq,digest FROM replica_events ORDER BY seq DESC LIMIT 1").fetchone() or (0, "")
    )


def prepare(db, position):
    seq, digest = position
    local = db.execute("SELECT digest FROM events WHERE seq=?", (seq,)).fetchone()
    if seq and (not local or local[0] != digest):
        raise ValueError("Replica and venue have different history at cursor")
    if seq == 0 and digest != "":
        raise ValueError("Unknown replica genesis")
    return [
        dict(row) for row in db.execute("SELECT * FROM events WHERE seq>? ORDER BY seq LIMIT 32", (seq,))
    ]


def check_replica(db):
    if db.execute("SELECT 1 FROM sqlite_master WHERE name='users'").fetchone():
        raise ValueError("Receiver requires its own replica database")


class Receiver(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def respond(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path != "/archive" or not hmac.compare_digest(
            self.headers.get("Authorization", "").encode(), self.server.auth
        ):
            return self.respond(403, {"error": "Archive access denied"})
        try:
            with closing(sqlite3.connect(self.server.db)) as db:
                check_replica(db)
                if self.command == "POST":
                    length = int(self.headers.get("Content-Length", "0"))
                    if not 0 < length <= 32 * 1024 * 1024:
                        raise ValueError("Invalid batch size")
                    events = json.loads(self.rfile.read(length))
                    if not isinstance(events, list) or len(events) > 32:
                        raise ValueError("Invalid batch")
                    with NamedTemporaryFile(mode="w", encoding="utf-8", delete=False) as batch:
                        filename = Path(batch.name)
                        for row in events:
                            batch.write(store.js(row) + "\n")
                    try:
                        replica_import(db, filename)
                    finally:
                        filename.unlink(missing_ok=True)
                seq, digest = cursor(db)
                self.respond(200, {"seq": seq, "digest": digest})
        except (ValueError, sqlite3.Error, store.Problem, KeyError, TypeError):
            self.respond(409, {"error": "Rejected archive batch"})

    do_POST = do_GET


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise ValueError("Replica redirects are disabled")


def transport(url, key, rows=None, context=None):
    req = Request(
        url,
        data=None if rows is None else store.js(rows).encode(),
        headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"},
    )
    with build_opener(NoRedirect(), HTTPSHandler(context=context)).open(req, timeout=20) as res:
        msg = json.load(res)
        return msg["seq"], msg["digest"]


def replicate(db, url, key, context=None):
    pos = transport(url, key, context=context)
    while rows := prepare(db, pos):
        pos = transport(url, key, rows, context)
        last = rows[-1]
        if pos[0] < last["seq"] or (pos[0] == last["seq"] and pos[1] != last["digest"]):
            raise ValueError("Replica failed to acknowledge batch")
    return pos


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, required=True)
    sub = parser.add_subparsers(dest="action", required=True)
    push = sub.add_parser("send")
    push.add_argument("--url", required=True)
    push.add_argument("--ca")
    push.add_argument("--interval", type=int, default=0)
    serve = sub.add_parser("receive")
    serve.add_argument("--host", default="127.0.0.1")
    serve.add_argument("--port", default=8899, type=int)
    serve.add_argument("--cert")
    serve.add_argument("--key")
    args = parser.parse_args()
    secret = os.environ.get("BP_VENUE_REPLICA_TOKEN", "")
    if len(secret) < 32:
        parser.error("Set a dedicated BP_VENUE_REPLICA_TOKEN of at least 32 characters")
    if args.action == "receive":
        with closing(sqlite3.connect(args.db)) as db:
            check_replica(db)
        if args.host != "127.0.0.1" and not (args.cert and args.key):
            parser.error("TLS required on network interfaces")
        with ThreadingHTTPServer((args.host, args.port), Receiver) as http:
            http.db = args.db
            http.auth = ("Bearer " + secret).encode()
            if args.cert:
                ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
                ctx.load_cert_chain(args.cert, args.key)
                http.socket = ctx.wrap_socket(http.socket, server_side=True)
            http.serve_forever()
    else:
        url = urlsplit(args.url)
        if url.path != "/archive" or not (
            url.scheme == "https" or (url.scheme == "http" and url.hostname == "127.0.0.1")
        ):
            parser.error("Provide HTTPS archive endpoint or loopback test endpoint")
        if args.interval and args.interval < 5:
            parser.error("Minimum sync interval is five seconds")
        with closing(sqlite3.connect(args.db.resolve().as_uri() + "?mode=ro", uri=True)) as db:
            db.row_factory = sqlite3.Row
            while True:
                try:
                    pos = replicate(db, args.url, secret, ssl.create_default_context(cafile=args.ca))
                    print("Archived through event", pos[0], flush=True)
                except OSError as e:
                    if not args.interval:
                        raise
                    print("Archive unavailable; will retry:", type(e).__name__, file=sys.stderr)
                if not args.interval:
                    break
                time.sleep(args.interval)


if __name__ == "__main__":
    main()
