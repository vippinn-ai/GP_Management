"""Exercise linked opening balances, actual legacy stock and reversible writer handoff."""

import json
from contextlib import closing
from pathlib import Path
import sqlite3
import sys
import tempfile

root = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(root / "venue"), str(root / "venue/cutover")]
import legacy_archive
import admit
import local_fence
import store

with tempfile.TemporaryDirectory() as directory:
    tmp = Path(directory)
    source = tmp / "game.json"
    seed = tmp / "provisioned.db"
    target = tmp / "admitted.db"
    raw = json.loads((root / "venue/fixtures/game-catalog.json").read_text())
    raw.update(
        bills=[
            dict(
                id="b1",
                billNumber="LEGACY-1",
                issuedAt="2026-10-09T12:59:01.02457+00:00",
                customerName="Guest",
                customerId="cust",
                status="pending",
                total=850,
                amountPaid=400,
                amountDue=450,
            )
        ],
        payments=[
            dict(id="p1", billId="b1", mode="cash", amount=400, createdAt="2026-10-09T12:59:02.0071Z")
        ],
    )
    raw["customerTabs"] = [
        dict(
            id="t1", customerName="Guest", customerId="cust", status="open", items=[], comboApplications=[]
        )
    ]
    source.write_text(json.dumps(raw))
    plan = dict(
        sourceVenue="TEST",
        cutoverAt="2026-10-10T00:00:00.1+05:30",
        reportFrom="2026-10-09",
        reportTo="2026-10-09",
        mapping=dict(sessions={}, customerTabs={"t1": "guest-tab"}),
        destinations={"guest-tab": dict(customer="Guest", owner="owner")},
        billOwners={"b1": "owner"},
        exportDigest=store.digest(source.read_text()),
        fenceEvidence=dict(
            org="TEST",
            db="fixture",
            fenced_at="2026-10-09T19:00:00.65+05:30",
            tables=[
                "app_state",
                "sessions",
                "customer_tabs",
                "inventory_items",
                "bills",
                "payments",
                "stock_movements",
            ],
        ),
    )
    with closing(store.dbopen(seed)) as db:
        store.init(db)
        store.setuser(db, "owner", "example-for-test", "receptionist")
    proof = admit.admit(source, plan, seed, target)
    assert (
        proof["legacy"]["openingDuesPaise"] == 45000
        and proof["legacy"]["historicalGrossRevenuePaise"] == 40000
    )
    with closing(store.dbopen(target)) as db:
        assert db.execute("SELECT COUNT(*) FROM payments").fetchone()[0] == 0
        assert {r["kind"] for r in legacy_archive.search(db, "2026-10-09")["records"]} == {
            "bill",
            "payment",
        }
        assert legacy_archive.original(db, "bill", "b1")["record"] == raw["bills"][0]
        assert legacy_archive.original(db, "payment", "p1")["record"] == raw["payments"][0]
        assert db.execute("SELECT qty FROM game_stock").fetchone()[0] == 9
        assert (
            db.execute("SELECT id FROM customer_links WHERE tab=?", ("guest-tab",)).fetchone()[0] == "cust"
        )
        cursor = db.execute("SELECT digest FROM events ORDER BY seq DESC LIMIT 1").fetchone()[0]
        local_fence.freeze(db, cursor)
        try:
            db.execute("UPDATE tabs SET customer='Second writer'")
        except sqlite3.IntegrityError:
            pass
        else:
            raise AssertionError("fenced venue accepted write")
    original_status = raw["bills"][0]["status"]
    raw["bills"][0]["status"] = "issued"
    raw["payments"][0]["amount"] = 399
    report = admit.legacy_check.compare(raw, {"bills": [], "tabs": []}, "2026-10-09", "2026-10-09")
    assert "Legacy payment reconciliation failed b1" in report["exceptions"]
    assert "Issued legacy bill has a residual balance b1" in report["exceptions"]
    raw["bills"][0]["status"] = original_status
    # Bad source must leave no destination or partially admitted ledger behind.
    raw["payments"][0]["amount"] = 401
    source.write_text(json.dumps(raw))
    plan["exportDigest"] = store.digest(source.read_text())
    try:
        admit.admit(source, plan, seed, tmp / "invalid.db")
    except store.Problem:
        pass
    else:
        raise AssertionError("unreconciled collections admitted")
    assert not (tmp / "invalid.db").exists()
print(
    "PASS: reconciled export admission, stock, legacy metric, no invented collections, full local fence, mismatch refused"
)
