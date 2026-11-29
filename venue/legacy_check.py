"""Compare a normalized BP Game export with the proposed opening handoff, read only."""

import argparse
from collections import Counter
from datetime import datetime
from decimal import Decimal
import hashlib
import json
from pathlib import Path
from store import IST
from datetime import timedelta


def cents(value):
    n = Decimal(str(value)) * 100
    if not n.is_finite() or abs(n - n.to_integral_value()) > Decimal("0.00001"):
        raise ValueError("Amount does not resolve to integer paise")
    return int(n.to_integral_value())


def index(rows):
    mapped = {row["id"]: row for row in rows}
    if len(mapped) != len(rows) or any(not isinstance(i, str) or not i for i in mapped):
        raise ValueError("Missing or duplicate source identity")
    return mapped


def compare(data, handoff, start, end, mapping=None):
    issues = []
    bills = index(data["bills"])
    payments = index(data["payments"])
    tabs = index(data["customerTabs"])
    sessions = index(data["sessions"])
    stock = index(data["inventoryItems"])
    opening_bills = index(handoff["bills"])
    opening_tabs = index(handoff["tabs"])

    def day(at):
        dt = datetime.fromisoformat(at.replace("Z", "+00:00"))
        if dt.utcoffset() is None:
            raise ValueError("Expected timestamp with timezone")
        return (dt.astimezone(IST) - timedelta(hours=7)).date().isoformat()

    paid_by_bill = Counter()
    eligible = 0
    gross = 0
    due = 0
    for p in payments.values():
        b = bills.get(p["billId"])
        if b is None:
            issues.append("Unmatched payment " + p["id"])
            continue
        n = cents(p["amount"])
        paid_by_bill[b["id"]] += n
        if start <= day(p["createdAt"]) <= end:
            gross += n
            if b["status"] in ("pending", "issued"):
                eligible += n
    for bid, bill in bills.items():
        status = bill["status"]
        if status in ("voided", "refunded", "replaced"):
            continue
        if status not in ("pending", "issued"):
            issues.append("Unknown legacy bill status " + bid)
            continue
        paid, balance, total = (cents(bill[k]) for k in ("amountPaid", "amountDue", "total"))
        if min(paid, balance, total) < 0 or total != paid + balance or paid != paid_by_bill[bid]:
            issues.append("Legacy payment reconciliation failed " + bid)
        # The old checkout used a one-paise tolerance. A positive residual on an
        # issued bill still needs an explicit disposition before an exact-paise handoff.
        if status == "issued" and balance != 0:
            issues.append("Issued legacy bill has a residual balance " + bid)
    pending = {bid for bid, b in bills.items() if b["status"] == "pending" and cents(b["amountDue"]) > 0}
    if pending != set(opening_bills):
        issues.append("Opening bill identity mismatch")
    for bid in pending:
        b = bills[bid]
        paid = cents(b["amountPaid"])
        balance = cents(b["amountDue"])
        total = cents(b["total"])
        due += balance
        o = opening_bills.get(bid, {})
        if (
            o.get("number"),
            o.get("issuedAt"),
            o.get("totalPaise"),
            o.get("paidPaise"),
            o.get("duePaise"),
            o.get("source"),
        ) != (b["billNumber"], b["issuedAt"], total, paid, balance, b):
            issues.append("Opening bill values or source differ " + bid)
    active = {i for i, t in tabs.items() if t["status"] == "open"}
    linked = (mapping or {}).get("customerTabs", {i: i for i in active})
    live_links = (mapping or {}).get("sessions", {})
    if set(linked) != active or set(opening_tabs) != (set(linked.values()) | set(live_links.values())):
        issues.append("Opening tab identity mismatch")
    for i in active:
        o = opening_tabs.get(linked.get(i), {})
        src = o.get("source", {})
        if src != tabs[i] and tabs[i] not in src.get("customerTabs", []):
            issues.append("Opening tab source differs " + i)
    live = [
        i
        for i, s in sessions.items()
        if s["status"] != "closed" or (s.get("closeDisposition") == "hopped" and not s.get("closedBillId"))
    ]
    if set(live) != set(live_links):
        issues.append("Active or unbilled hopped gaming sessions require game-state migration")
    return {
        "historicalGrossRevenuePaise": eligible,
        "allRecordedPaymentsInPeriodPaise": gross,
        "openingDuesPaise": due,
        "openingBills": len(pending),
        "openingTabs": len(active),
        "unresolvedSessions": live,
        "inventoryItems": len(stock),
        "stockDigest": hashlib.sha256(
            json.dumps(sorted((i, v["stockQty"]) for i, v in stock.items()), separators=(",", ":")).encode()
        ).hexdigest(),
        "exceptions": issues,
    }


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("normalized_export", type=Path)
    p.add_argument("handoff", type=Path)
    p.add_argument("--from", dest="start", required=True)
    p.add_argument("--to", dest="end", required=True)
    p.add_argument("--mapping", type=Path)
    a = p.parse_args()
    result = compare(
        json.loads(a.normalized_export.read_text()),
        json.loads(a.handoff.read_text()),
        a.start,
        a.end,
        json.loads(a.mapping.read_text()) if a.mapping else None,
    )
    print(json.dumps(result, indent=2))
    raise SystemExit(bool(result["exceptions"]))
