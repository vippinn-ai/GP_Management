"""Loopback-only signed card confirmation -> canonical bill -> real HTTP print worker."""

import json
from pathlib import Path
import sys
import os
from tempfile import TemporaryDirectory
from threading import Thread
from http.server import ThreadingHTTPServer
from urllib.request import Request, urlopen
from unittest.mock import patch

root = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(root / "venue"), str(root / "scripts/gpos80/bridge")]
import provider
import server
import store
import worker


def exercise():
    with TemporaryDirectory() as temp, patch.dict(
        os.environ,
        {
            "BP_ADAPTER_VPAS": "example@upi",
            "BP_ADAPTER_MERCHANT": "TEST-http",
            "BP_ADAPTER_SECRET": "s" * 40,
            "BP_ADAPTER_READERS": '{"till-a":"reader-a"}',
        },
    ):
        directory = Path(temp)
        dbpath = directory / "source.db"
        db = store.dbopen(dbpath)
        store.init(db)
        store.setuser(db, "counter", "local-test-password", "receptionist")
        db.execute("INSERT INTO devices VALUES('till-a',?)", (store.digest("test-device-secret"),))
        http = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        http.dbpath = dbpath
        http.webroot = directory
        http.pairing = False
        thread = Thread(target=http.serve_forever, daemon=True)
        thread.start()
        origin = "http://127.0.0.1:" + str(http.server_port)

        def post(path, body, headers=None):
            blob = body if isinstance(body, bytes) else store.js(body).encode()
            with urlopen(
                Request(
                    origin + "/api/" + path,
                    data=blob,
                    headers={"Content-Type": "application/json", **(headers or {})},
                ),
                timeout=5,
            ) as response:
                return json.load(response)

        try:
            signed = post(
                "login", {"username": "counter", "password": "local-test-password", "till": "till-a"}
            )

            def cmd(action, **opts):
                return post(
                    "command",
                    {"action": action, "id": store.uid("cmd"), **opts},
                    {"Authorization": "Bearer " + signed["token"]},
                )

            tab = cmd("open", customer="Fixture")["tabId"]
            cmd(
                "lines",
                tabId=tab,
                revision=1,
                lines=[{"description": "Sample", "quantity": 1, "unitPaise": 85000}],
            )
            intent = cmd("payment_request", tabId=tab, amountPaise=85000, tender="card", finalize=True)[
                "intentId"
            ]
            event = {
                "eventId": "captured-01",
                "intentId": intent,
                "merchant": "TEST-http",
                "tabId": tab,
                "billId": None,
                "amountPaise": 85000,
                "currency": "INR",
                "tender": "card",
                "status": "approved",
                "reference": "TEST-CARD-01",
                "capturedAt": store.now(),
            }
            raw = store.js(event).encode()
            headers = {"X-Venue-Signature": provider.sign(raw, b"s" * 40)}
            result = post("provider/event", raw, headers)
            assert result["status"] == "approved"
            assert result == post("provider/event", raw, headers)
            venue = worker.Venue(origin, "test-device-secret")
            journal = worker.journal(directory / "print.sqlite")
            try:
                paper = []
                while worker.drain_one(journal, venue, paper.append):
                    pass
                assert all(
                    any(row["text"] == "PAID BILL / RECEIPT" for row in sheet["rows"]) for sheet in paper
                )
                assert [sheet["rows"][0]["text"] for sheet in paper] == ["CUSTOMER COPY", "VENUE COPY"]
                assert all(
                    any(
                        row["text"] == "Balance due" and row.get("right") == "Rs 0.00"
                        for row in sheet["rows"]
                    )
                    for sheet in paper
                )
                assert db.execute("SELECT count(*) FROM payments").fetchone()[0] == 1
                assert db.execute("SELECT count(*) FROM bills").fetchone()[0] == 1
                assert db.execute("SELECT count(*) FROM jobs WHERE state='spooled'").fetchone()[0] == 2
                print(
                    "PASS: one confirmed card payment, one invoice, two ordered spooled copies, duplicate event reconciled"
                )
                later = cmd("open", customer="Receipt delayed")["tabId"]
                cmd(
                    "lines",
                    tabId=later,
                    revision=1,
                    lines=[{"description": "Demo", "quantity": 1, "unitPaise": 5000}],
                )
                qr = cmd("payment_request", tabId=later, amountPaise=5000, tender="upi", printQr=True)[
                    "intentId"
                ]
                event.update(
                    eventId="pending-qr",
                    intentId=qr,
                    tabId=later,
                    amountPaise=5000,
                    tender="upi",
                    status="pending",
                    reference="",
                    qrPayload="upi://pay?pa=example%40upi&am=50.00&cu=INR",
                )
                raw = store.js(event).encode()
                qr_result = post(
                    "provider/event", raw, {"X-Venue-Signature": provider.sign(raw, b"s" * 40)}
                )
                cmd("collect", tabId=later, amountPaise=1000, tender="cash", verified=True)
                paper = []
                while worker.drain_one(journal, venue, paper.append):
                    pass
                assert len(paper) == 2 and all(not page["qr"] for page in paper)
                assert any("QR expired" in row["text"] for row in paper[0]["rows"])
                archived = store.one(
                    db, "SELECT body FROM documents WHERE id=?", qr_result["qrDocumentId"]
                )[0]
                assert json.loads(archived)["qr_payload"] == event["qrPayload"]
                print(
                    "PASS: stale queued UPI QR suppressed after partial collection; original request retained"
                )
            finally:
                journal.close()
        finally:
            http.shutdown()
            http.server_close()
            thread.join()
            db.close()


if __name__ == "__main__":
    exercise()
