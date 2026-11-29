"""Admit a reconciled legacy opening to an unused venue writer, preserving source identity."""

import argparse
from contextlib import closing
from datetime import datetime
import json
from pathlib import Path
import sqlite3
import sys
import store as s


def timestamp(value):
    s.string(value, 48)
    dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    s.require(dt.utcoffset() is not None, "Missing timestamp offset")
    return dt


def load(db, batch):
    fingerprint = s.digest(s.js(batch))
    source = s.string(batch["sourceVenue"], 128)
    cut = timestamp(batch["cutoverAt"])
    s.require(cut <= datetime.fromisoformat(s.now()), "Cutover cannot be future dated")
    s.require(
        isinstance(batch["bills"], list) and isinstance(batch["tabs"], list),
        "Expected bills and tabs arrays",
    )
    db.execute("BEGIN IMMEDIATE")
    try:
        if db.execute("SELECT 1 FROM cutovers WHERE fingerprint=?", (fingerprint,)).fetchone():
            db.commit()
            return {"replayed": True, "fingerprint": fingerprint}
        s.require(
            not any(
                db.execute("SELECT 1 FROM " + table + " LIMIT 1").fetchone()
                for table in ["cutovers", "tabs", "commands", "payments", "documents"]
            ),
            "Import requires an unused writer",
            409,
        )
        for kind, rows in [("bills", batch["bills"]), ("tabs", batch["tabs"])]:
            for row in rows:
                isbill = kind == "bills"
                ident = s.string(row["id"], 96)
                owner = s.string(row["owner"], 64)
                s.one(db, "SELECT name FROM users WHERE name=?", owner)
                customer = s.string(row["customer"], 120, False)
                tab = "opening:" + ident if isbill else ident
                lines = row["lines"]
                s.require(isinstance(lines, list), "Invalid lines")
                for l in lines:
                    s.require(
                        set(l) == {"description", "quantity", "unitPaise"},
                        "Normalize prices before migration",
                    )
                    s.string(l["description"], 180)
                    s.money(l["unitPaise"], 0)
                    s.require(type(l["quantity"]) is int and 0 < l["quantity"] <= 10000, "Invalid quantity")
                total = s.money(s.lines_total(lines), 0)
                paid = s.money(row["paidPaise"], 0)
                s.require(
                    paid <= total and isinstance(row["source"], dict) and row["source"],
                    "Original snapshot and consistent opening amounts required",
                )
                if isbill:
                    number = s.string(row["number"], 96)
                    issued = timestamp(row["issuedAt"])
                    s.require(
                        issued <= cut
                        and total == s.money(row["totalPaise"])
                        and total - paid == s.money(row["duePaise"]),
                        "Only reconciled outstanding bills may be imported",
                    )
                    mode = "present_first"
                    occupied = 0
                    seat = ""
                    revision = 1
                    # The new issuer owns the Vyy-nnnnnnnnn number series.
                    import re

                    s.require(
                        not re.fullmatch(r"V\d\d-\d{9}", number), "Legacy and venue invoice series overlap"
                    )
                else:
                    number = None
                    mode = row["mode"]
                    seat = s.string(row.get("table", ""), 80, False)
                    s.require(
                        mode in ("present_first", "on_payment") and type(row["occupied"]) is bool,
                        "Invalid tab settings",
                    )
                    occupied = int(row["occupied"])
                    revision = row["revision"]
                    s.require(
                        type(revision) is int and revision >= 1 and (not occupied or seat),
                        "Invalid revision or occupancy",
                    )
                db.execute(
                    "INSERT INTO tabs VALUES(?,?,?,?,?,?,?,?,?)",
                    (
                        tab,
                        owner,
                        customer,
                        seat,
                        occupied,
                        mode,
                        revision,
                        s.js(lines),
                        ident if isbill else None,
                    ),
                )
                if row.get("customerKey"):
                    db.execute(
                        "INSERT INTO customer_links VALUES(?,?)", (tab, s.string(row["customerKey"], 96))
                    )
                if isbill:
                    db.execute(
                        "INSERT INTO bills(id,tab,at,total) VALUES(?,?,?,?)",
                        (ident, tab, issued.isoformat(), total),
                    )
                db.execute(
                    "INSERT INTO opening_balances VALUES(?,?,?,?)", (tab, paid, number, s.js(row["source"]))
                )
        db.execute("INSERT INTO cutovers VALUES(?,?,?)", (fingerprint, cut.isoformat(), source))
        s.record(
            db,
            {
                "action": "opening_import",
                "fingerprint": fingerprint,
                "at": cut.isoformat(),
                "sourceVenue": source,
                "openingBills": len(batch["bills"]),
                "openTabs": len(batch["tabs"]),
            },
        )
        db.commit()
        return {"replayed": False, "fingerprint": fingerprint}
    except BaseException:
        db.rollback()
        raise


if __name__ == "__main__":
    arg = argparse.ArgumentParser(description=__doc__)
    arg.add_argument("--db", type=Path, required=True)
    arg.add_argument("handoff", type=Path)
    args = arg.parse_args()
    try:
        with closing(s.dbopen(args.db)) as db:
            s.require(
                db.execute("SELECT 1 FROM sqlite_master WHERE name='cutovers'").fetchone(),
                "Provision a new venue database before import",
            )
            print(s.js(load(db, json.loads(args.handoff.read_text()))))
    except (s.Problem, ValueError, KeyError, TypeError, OSError, sqlite3.Error) as e:
        sys.exit(str(e))
