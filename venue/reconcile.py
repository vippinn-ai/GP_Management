"""Read-only reconciliation of venue money, provider statements and bank credits."""

import argparse
import csv
import json
import sqlite3
from collections import defaultdict
from contextlib import closing
from pathlib import Path

import store


def check_ledger(db, start, end):
    report = store.reports(db, start, end)
    errors = []
    allocated = defaultdict(int)
    for row in db.execute("SELECT payment, SUM(amount) AS n FROM allocations GROUP BY payment"):
        allocated[row["payment"]] = row["n"]
    for p in db.execute("SELECT * FROM payments"):
        if allocated[p["id"]] != p["amount"]:
            errors.append("Allocation mismatch: " + p["id"])
    for b in db.execute("SELECT b.id,b.total,t.lines FROM bills b JOIN tabs t ON b.tab=t.id"):
        if sum(x["quantity"] * x["unitPaise"] for x in json.loads(b["lines"])) != b["total"]:
            errors.append("Bill lines mismatch: " + b["id"])
    for row in db.execute(
        """SELECT d.id,c.copy FROM documents d
        CROSS JOIN (SELECT 'customer' AS copy UNION ALL SELECT 'venue') c
        JOIN json_each(COALESCE(json_extract(d.body,'$.print_copies'),'["customer","venue"]')) expected ON expected.value=c.copy
        LEFT JOIN job_origins o ON o.doc=d.id AND o.copy=c.copy
        LEFT JOIN jobs j ON j.id=o.job AND j.doc=d.id AND j.copy=c.copy
        WHERE j.id IS NULL"""
    ):
        errors.append("Missing original " + row["copy"] + " copy: " + row["id"])
    for row in db.execute(
        """SELECT j.id FROM jobs j LEFT JOIN job_origins o ON o.job=j.id
        WHERE j.reprint=0 AND o.job IS NULL"""
    ):
        errors.append("Unregistered original job: " + row["id"])
    for row in db.execute(
        """SELECT o.job FROM job_origins o JOIN documents d ON d.id=o.doc
           WHERE NOT EXISTS (SELECT 1 FROM json_each(COALESCE(json_extract(d.body,'$.print_copies'),'["customer","venue"]'))
                             WHERE value=o.copy)"""
    ):
        errors.append("Unexpected original copy: " + row["job"])
    return {"report": report, "exceptions": errors}


def read_csv(path, keys):
    with path.open(encoding="utf-8-sig", newline="") as fh:
        rows = csv.DictReader(fh)
        if not set(keys).issubset(rows.fieldnames or []):
            raise ValueError(
                "Missing statement columns: " + ", ".join(sorted(set(keys) - set(rows.fieldnames or [])))
            )
        return list(rows)


def compare_payouts(db, start, end, provider, bank):
    """Gross receipts positive, refunds negative; fees and fee tax signed as charged."""
    expected = {}
    for row in db.execute("""SELECT id, tender,ref,amount,at FROM payments WHERE tender!='cash'"""):
        if start <= store.day(row["at"]) <= end:
            expected[("payment", row["tender"], row["ref"])] = row["amount"]
    for row in db.execute(
        """SELECT p.tender,p.ref,r.amount,r.at FROM refunds r JOIN payments p ON p.id=r.payment
                             WHERE p.tender!='cash'"""
    ):
        if start <= store.day(row["at"]) <= end:
            key = ("refund", row["tender"], row["ref"])
            expected[key] = expected.get(key, 0) - row["amount"]
    observed = defaultdict(int)
    deposits = defaultdict(int)
    totals = defaultdict(int)
    seen = set()
    for r in read_csv(
        provider,
        ["entry_id", "batch", "kind", "tender", "reference", "gross_paise", "fee_paise", "fee_tax_paise"],
    ):
        key = r["entry_id"].strip()
        if not key or key in seen or not r["batch"].strip() or not r["reference"].strip():
            raise ValueError("Duplicate or incomplete provider entry: " + key)
        seen.add(key)
        gross, fee, tax = (int(r[k]) for k in ("gross_paise", "fee_paise", "fee_tax_paise"))
        if (
            r["tender"] not in ("upi", "card")
            or r["kind"] not in ("payment", "refund")
            or (r["kind"] == "payment" and gross <= 0)
            or (r["kind"] == "refund" and gross >= 0)
        ):
            raise ValueError("Invalid tender, kind or gross amount: " + key)
        observed[(r["kind"], r["tender"], r["reference"])] += gross
        deposits[r["batch"]] += gross - fee - tax
        for k, n in [
            ("grossPaise", gross),
            ("feesPaise", fee),
            ("feeTaxPaise", tax),
            ("expectedBankPaise", gross - fee - tax),
        ]:
            totals[k] += n
    credited = defaultdict(int)
    seen.clear()
    for r in read_csv(bank, ["bank_entry_id", "batch", "net_paise"]):
        key = r["bank_entry_id"].strip()
        if not key or key in seen or not r["batch"].strip():
            raise ValueError("Duplicate or incomplete bank entry: " + key)
        seen.add(key)
        credited[r["batch"]] += int(r["net_paise"])
    diff = [
        {
            "kind": k[0],
            "tender": k[1],
            "reference": k[2],
            "ledgerPaise": expected.get(k),
            "providerPaise": observed.get(k),
        }
        for k in sorted(expected.keys() | observed.keys())
        if expected.get(k) != observed.get(k)
    ]
    bankdiff = [
        {"batch": k, "expectedBankPaise": deposits.get(k), "actualBankPaise": credited.get(k)}
        for k in sorted(deposits.keys() | credited.keys())
        if deposits.get(k) != credited.get(k)
    ]
    return {"totals": dict(totals), "paymentDifferences": diff, "bankDifferences": bankdiff}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--db", required=True, type=Path)
    p.add_argument("--from", dest="start", required=True)
    p.add_argument("--to", dest="end", required=True)
    p.add_argument("--provider", type=Path)
    p.add_argument("--bank", type=Path)
    args = p.parse_args()
    if bool(args.provider) != bool(args.bank):
        p.error("Supply both provider and bank statements")
    with closing(sqlite3.connect(args.db.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute("BEGIN")
        result = check_ledger(db, args.start, args.end)
        if args.provider:
            result["payouts"] = compare_payouts(db, args.start, args.end, args.provider, args.bank)
        print(json.dumps(result, indent=2, ensure_ascii=False))
        if result["exceptions"] or any(
            result.get("payouts", {}).get(k, []) for k in ("paymentDifferences", "bankDifferences")
        ):
            raise SystemExit(1)


if __name__ == "__main__":
    main()
