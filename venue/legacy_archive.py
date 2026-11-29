"""Immutable original legacy financial documents for source lookup after cutover."""

import argparse
from contextlib import closing
from decimal import Decimal, ROUND_HALF_UP
import json
from pathlib import Path
import re
import sqlite3
import sys
import store as s

DDL = """
CREATE TABLE IF NOT EXISTS legacy_archive(seq INTEGER PRIMARY KEY,kind TEXT NOT NULL,id TEXT NOT NULL,
 bill TEXT NOT NULL,number TEXT NOT NULL,customer TEXT NOT NULL,ref TEXT NOT NULL,at TEXT NOT NULL,
 amount INTEGER NOT NULL,status TEXT NOT NULL,body TEXT NOT NULL,digest TEXT NOT NULL,UNIQUE(kind,id));
CREATE INDEX IF NOT EXISTS legacy_archive_number ON legacy_archive(number);
CREATE INDEX IF NOT EXISTS legacy_archive_bill ON legacy_archive(bill);
CREATE TRIGGER IF NOT EXISTS legacy_archive_update BEFORE UPDATE ON legacy_archive BEGIN SELECT RAISE(ABORT,'Immutable legacy archive'); END;
CREATE TRIGGER IF NOT EXISTS legacy_archive_delete BEFORE DELETE ON legacy_archive BEGIN SELECT RAISE(ABORT,'Immutable legacy archive'); END;
"""


def paise(value):
    dec = Decimal(str(value))
    s.require(dec.is_finite(), "Invalid legacy amount")
    return int((dec * 100).to_integral_value(rounding=ROUND_HALF_UP))


def import_native(db, data):
    """Call after provisioning. An outer transaction retains ownership of rollback/commit."""
    bills = {r["id"]: r for r in data["bills"]}
    own = not db.in_transaction
    if own:
        db.execute("BEGIN IMMEDIATE")
    counts = {"bill": 0, "payment": 0}
    try:
        for kind, key in [("bill", "bills"), ("payment", "payments")]:
            seen = set()
            for row in data[key]:
                ident = s.string(row["id"], 128)
                s.require(ident not in seen, "Duplicate legacy record ID")
                seen.add(ident)
                bid = ident if kind == "bill" else row.get("billId", "")
                bill = bills.get(bid, {})
                number = bill.get("billNumber", "")
                if kind == "bill":
                    s.require(
                        not re.fullmatch(r"V[0-9]{2}-[0-9]{9}", number.strip(), re.IGNORECASE),
                        "Legacy and venue invoice series overlap",
                        409,
                    )
                customer = bill.get("customerName") or ""
                ref = row.get("reference") or row.get("transactionReference") or ""
                at = row.get("issuedAt") or row.get("createdAt") or ""
                value = paise(row["total"] if kind == "bill" else row["amount"])
                status = row.get("status") or row.get("mode") or ""
                body = s.js(row)
                digest = s.digest(body)
                old = db.execute(
                    "SELECT digest FROM legacy_archive WHERE kind=? AND id=?", (kind, ident)
                ).fetchone()
                if old:
                    s.require(old[0] == digest, "Legacy archive record changed: " + ident, 409)
                else:
                    db.execute(
                        "INSERT INTO legacy_archive(kind,id,bill,number,customer,ref,at,amount,status,body,digest) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                        (kind, ident, bid, number, customer, ref, at, value, status, body, digest),
                    )
                counts[kind] += 1
        if own:
            db.commit()
        return counts
    except BaseException:
        if own:
            db.rollback()
        raise


def search(db, query, after=0, limit=50):
    s.require(
        isinstance(query, str) and len(query) <= 150 and 0 <= after and 1 <= limit <= 100,
        "Invalid archive search",
    )
    needle = query.strip().lower()
    rows = db.execute(
        """SELECT seq,id,kind,bill AS billId,number AS billNumber,customer,ref AS reference,at,
                      amount AS amountPaise,status FROM legacy_archive WHERE (?1=0 OR seq<?1)
                      AND (?2='' OR instr(lower(id),?2) OR instr(lower(number),?2) OR instr(lower(customer),?2)
                           OR instr(lower(at),?2) OR instr(lower(ref),?2) OR instr(lower(bill),?2)) ORDER BY seq DESC LIMIT ?3""",
        (after, needle, limit + 1),
    ).fetchall()
    return {
        "records": [dict(r) for r in rows[:limit]],
        "next": rows[limit - 1]["seq"] if len(rows) > limit else None,
    }


def original(db, kind, ident):
    s.require(kind in ("bill", "payment"), "Unknown archive record type")
    row = db.execute(
        "SELECT body,digest FROM legacy_archive WHERE kind=? AND id=?", (kind, ident)
    ).fetchone()
    s.require(row is not None, "Legacy record does not exist", 404)
    s.require(s.digest(row["body"]) == row["digest"], "Archived source digest mismatch", 409)
    return {"kind": kind, "digest": row["digest"], "record": json.loads(row["body"])}


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--db", required=True, type=Path)
    p.add_argument("action", choices=["export"])
    args = p.parse_args()
    with closing(sqlite3.connect(args.db.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        for kind, body, sha in db.execute("SELECT kind,body,digest FROM legacy_archive ORDER BY seq"):
            s.require(s.digest(body) == sha, "Archive checksum mismatch")
            print(s.js({"kind": kind, "record": json.loads(body), "digest": sha}))
