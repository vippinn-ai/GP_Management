"""Synthetic cutover, cross-day balance and rollback acceptance. No network access."""

import copy
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
from contextlib import closing
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "venue"))
import import_opening
import store


def exercise():
    with tempfile.TemporaryDirectory() as tmp, closing(store.dbopen(Path(tmp) / "ledger.sqlite")) as db:
        store.init(db)
        store.setuser(db, "owner", "venue-fixture-password", "receptionist")
        store.setuser(db, "admin", "venue-admin-password", "admin")
        db.execute("INSERT INTO devices VALUES ('till','fixture-device-hash')")
        line = {"description": "Legacy charge", "quantity": 1, "unitPaise": 85000}
        raw = {"id": "old-bill", "billNumber": "LEGACY-1", "amountPaid": 400, "amountDue": 450}
        batch = {
            "sourceVenue": "test-venue",
            "cutoverAt": "2026-01-01T12:00:00+05:30",
            "bills": [
                {
                    "id": "old-bill",
                    "number": "LEGACY-1",
                    "issuedAt": "2025-12-31T18:00:00+05:30",
                    "customer": "Regular guest",
                    "customerKey": "guest-3",
                    "owner": "owner",
                    "lines": [line],
                    "totalPaise": 85000,
                    "paidPaise": 40000,
                    "duePaise": 45000,
                    "source": raw,
                }
            ],
            "tabs": [
                {
                    "id": "dining-tab",
                    "customer": "Regular guest",
                    "customerKey": "guest-3",
                    "owner": "owner",
                    "table": "1",
                    "occupied": True,
                    "mode": "on_payment",
                    "revision": 6,
                    "lines": [line],
                    "paidPaise": 10000,
                    "source": {"legacyTab": "dining-tab"},
                }
            ],
        }
        # A late failure must roll back the earlier valid bill insert as well.
        bad = copy.deepcopy(batch)
        bad["tabs"][0]["owner"] = "missing"
        try:
            import_opening.load(db, bad)
            raise AssertionError("Unknown owner accepted")
        except store.Problem:
            assert db.execute("SELECT count(*) FROM bills").fetchone()[0] == 0
        result = import_opening.load(db, batch)
        assert not result["replayed"]
        assert import_opening.load(db, batch)["replayed"]
        before = store.reports(db, "2026-01-01", "2026-01-01")
        assert (
            before["billedPaise"],
            before["collectedPaise"],
            before["outstandingPaise"],
            before["advancePaise"],
        ) == (0, 0, 45000, 10000)
        assert (
            json.loads(
                db.execute("SELECT source FROM opening_balances WHERE number='LEGACY-1'").fetchone()[0]
            )
            == raw
        )
        state = store.state(db)
        assert state["bills"][0]["number"] == "LEGACY-1"
        open_tab = next(t for t in state["tabs"] if t["id"] == "dining-tab")
        assert (open_tab["occupied"], open_tab["owner"], open_tab["revision"], open_tab["mode"]) == (
            True,
            "owner",
            6,
            "on_payment",
        )
        admin = {"user": "admin", "role": "admin", "till": "till"}
        owner = {"user": "owner", "role": "receptionist", "till": "till"}
        with patch.object(store, "now", return_value="2026-01-02T09:00:00+05:30"):
            store.command(
                db,
                admin,
                {
                    "id": "previous-due",
                    "action": "collect",
                    "billId": "old-bill",
                    "amountPaise": 45000,
                    "tender": "cash",
                    "verified": True,
                },
            )
            checkout = store.command(
                db,
                owner,
                {
                    "id": "pay-tab",
                    "action": "checkout",
                    "tabId": "dining-tab",
                    "revision": 6,
                    "amountPaise": 75000,
                    "tender": "cash",
                    "verified": True,
                },
            )
            assert checkout["billId"] != "old-bill"
        next_day = store.reports(db, "2026-01-02", "2026-01-02")
        assert (
            next_day["billedPaise"],
            next_day["collectedPaise"],
            next_day["outstandingPaise"],
            next_day["advancePaise"],
        ) == (85000, 120000, 0, 0)
        assert store.reports(db, "2026-01-01", "2026-01-01") == before
        assert db.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        print(
            "PASS migration preserves original source, legacy identity, ₹450 dues and ₹100 advance; second-day ₹1,200 cash and ₹850 sales reconcile; previous cutoff stable; failed import rolls back."
        )


if __name__ == "__main__":
    exercise()
