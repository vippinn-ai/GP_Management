"""Build a new, reconciled venue database from a fenced legacy export and explicit mapping."""

import argparse
import hashlib
from collections import defaultdict
from contextlib import closing
import datetime as dt
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import gameplay
import import_opening
import legacy_check
import legacy_archive
import server
import store as s


def handoff(data, plan):
    # Owner and destination come from the reviewed mapping. Display names alone cannot prove either.
    tabs = legacy_check.index(data["customerTabs"])
    sessions = legacy_check.index(data["sessions"])
    open_tabs = {i for i, t in tabs.items() if t["status"] == "open"}
    live = {
        i
        for i, t in sessions.items()
        if t["status"] != "closed" or (t.get("closeDisposition") == "hopped" and not t.get("closedBillId"))
    }
    mapping = plan["mapping"]
    s.require(
        set(mapping["customerTabs"]) == open_tabs and set(mapping["sessions"]) == live,
        "Source map coverage differs",
    )
    sources = defaultdict(lambda: {"customerTabs": [], "sessions": []})
    for key, records in (("customerTabs", tabs), ("sessions", sessions)):
        for ident, dest in mapping[key].items():
            sources[dest][key].append(records[ident])
    s.require(set(sources) == set(plan["destinations"]), "Owner map must cover every destination once")
    targets = []
    for ident, src in sources.items():
        row = plan["destinations"][ident]
        ids = {r["customerId"] for records in src.values() for r in records if r.get("customerId")}
        s.require(len(ids) <= 1, "Cannot combine multiple customer identities")
        s.require(len(src["customerTabs"]) <= 1, "A destination accepts one source guest tab")
        # Legacy guest tabs do not hold receipts. Game items and open clocks are projected by native game import.
        targets.append(
            dict(
                id=ident,
                customer=row["customer"],
                customerKey=next(iter(ids), None),
                owner=row["owner"],
                table=row.get("table", ""),
                mode=row.get("mode", "present_first"),
                occupied=row.get("occupied", False),
                revision=1,
                lines=[],
                paidPaise=0,
                source=src,
            )
        )
    bills = []
    pending = {
        r["id"]
        for r in data["bills"]
        if r["status"] == "pending" and legacy_check.cents(r["amountDue"]) > 0
    }
    s.require(set(plan["billOwners"]) == pending, "Owner mapping differs from outstanding bill IDs")
    for b in data["bills"]:
        if b["id"] not in pending:
            continue
        total = legacy_check.cents(b["total"])
        bills.append(
            dict(
                id=b["id"],
                number=b["billNumber"],
                issuedAt=b["issuedAt"],
                owner=plan["billOwners"][b["id"]],
                customer=b.get("customerName", "") or "",
                customerKey=b.get("customerId"),
                totalPaise=total,
                paidPaise=legacy_check.cents(b["amountPaid"]),
                duePaise=legacy_check.cents(b["amountDue"]),
                lines=[
                    dict(description="Opening balance of " + b["billNumber"], quantity=1, unitPaise=total)
                ],
                source=b,
            )
        )
    return dict(cutoverAt=plan["cutoverAt"], sourceVenue=plan["sourceVenue"], tabs=targets, bills=bills)


def admit(source, plan, provisioned, destination):
    s.require(not destination.exists(), "Use a new, unused destination")
    raw = source.read_bytes()
    data = json.loads(raw.decode("utf-8"))
    s.require(hashlib.sha256(raw).hexdigest() == plan["exportDigest"], "Legacy export fingerprint changed")
    fence = plan["fenceEvidence"]
    s.require(
        fence["org"] == plan["sourceVenue"]
        and fence["db"]
        and fence["fenced_at"]
        and {
            "app_state",
            "sessions",
            "customer_tabs",
            "bills",
            "payments",
            "inventory_items",
            "stock_movements",
        }.issubset(fence["tables"]),
        "Dedicated legacy fence evidence incomplete",
    )
    stamp = lambda x: dt.datetime.fromisoformat(x.replace("Z", "+00:00"))
    s.require(stamp(fence["fenced_at"]) <= stamp(plan["cutoverAt"]), "Export predates writer fence")
    opening = handoff(data, plan)
    baseline = legacy_check.compare(data, opening, plan["reportFrom"], plan["reportTo"], plan["mapping"])
    s.require(not baseline["exceptions"], "Source reconciliation failed: " + str(baseline["exceptions"]))
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        candidate = Path(tmp) / "candidate.sqlite"
        candidate.touch(mode=0o600)
        with closing(
            sqlite3.connect(provisioned.resolve().as_uri() + "?mode=ro", uri=True)
        ) as src, closing(s.dbopen(candidate)) as db:
            src.backup(db)
            server.verify_store(db)
            import_opening.load(db, opening)
            gameplay.init(db)
            game = gameplay.import_native(db, data, plan["mapping"])
            quantities = sorted((r["id"], r["qty"]) for r in db.execute("SELECT id,qty FROM game_stock"))
            legacy_stock = sorted((r["id"], r["stockQty"]) for r in data["inventoryItems"])
            s.require(quantities == legacy_stock, "Inventory snapshot differs from source")
            s.require(
                sum(s.amounts(db, t)[2] for t in db.execute("SELECT * FROM tabs WHERE bill IS NOT NULL"))
                == baseline["openingDuesPaise"],
                "Opening receivables mismatch",
            )
            history = legacy_archive.import_native(db, data)
            proof = {
                "history": history,
                "action": "cutover_rehearsal",
                "exportDigest": plan["exportDigest"],
                "planDigest": s.digest(s.js(plan)),
                "legacy": baseline,
                "game": game,
                "fenceEvidence": fence,
            }
            s.record(db, proof)
            server.verify_store(db)
            db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        # Publish only after all checks pass, with no overwrite if two admissions race.
        os.link(candidate, destination)
    return proof


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    for arg in ("source", "plan", "provisioned", "destination"):
        p.add_argument(arg, type=Path)
    a = p.parse_args()
    try:
        print(
            json.dumps(
                admit(a.source, json.loads(a.plan.read_text()), a.provisioned, a.destination), indent=2
            )
        )
    except (OSError, ValueError, TypeError, KeyError, sqlite3.Error, s.Problem) as e:
        sys.exit(str(e))
