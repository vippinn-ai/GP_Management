"""Immutable sale corrections, payment allocation transfers and stock corrections."""

import json
import store as s

SCHEMA = """
CREATE TABLE IF NOT EXISTS cancelled_bills(bill TEXT PRIMARY KEY REFERENCES bills(id),disposition TEXT NOT NULL,
 replacement TEXT UNIQUE REFERENCES bills(id),at TEXT NOT NULL,actor TEXT NOT NULL,reason TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS transfers(id TEXT PRIMARY KEY,payment TEXT NOT NULL REFERENCES payments(id),
 src TEXT NOT NULL REFERENCES tabs(id),dst TEXT NOT NULL REFERENCES tabs(id),amount INTEGER NOT NULL,at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS stock_returns(bill TEXT REFERENCES bills(id),item TEXT REFERENCES game_stock(id),
 qty INTEGER NOT NULL,reason TEXT NOT NULL,at TEXT NOT NULL,PRIMARY KEY(bill,item));
CREATE TABLE IF NOT EXISTS price_changes(tab TEXT PRIMARY KEY REFERENCES tabs(id),body TEXT NOT NULL);
"""


def leg_balance(db, payment, tab):
    """Confirmed payments which still back this tab, including subsequent allocation transfers."""
    return db.execute(
        """SELECT
     COALESCE((SELECT SUM(amount) FROM allocations WHERE payment=?1 AND tab=?2),0)
    +COALESCE((SELECT SUM(amount) FROM transfers WHERE payment=?1 AND dst=?2),0)
    -COALESCE((SELECT SUM(amount) FROM transfers WHERE payment=?1 AND src=?2),0)
    -COALESCE((SELECT SUM(amount) FROM refunds WHERE payment=?1 AND tab=?2),0)""",
        (payment, tab),
    ).fetchone()[0]


def transfer_net(db, tab):
    return db.execute(
        "SELECT COALESCE(SUM(CASE WHEN dst=?1 THEN amount ELSE -amount END),0) FROM transfers WHERE src=?1 OR dst=?1",
        (tab,),
    ).fetchone()[0]


def discount(db, a, t, p):
    s.owner(a, t)
    s.check_rev(p, t)
    s.require(not t["bill"], "Bill already issued", 409)
    s.require(
        p.get("type") in ("amount", "percentage") and type(p.get("roundOff")) is bool,
        "Invalid discount type or rounding",
    )
    value = s.money(p.get("value"), 0)
    s.require(p["type"] != "percentage" or value <= 10000, "Percentage exceeds 100%")
    reason = s.string(p.get("reason"))
    target = p.get("targetLine")
    lines = json.loads(t["lines"])
    if target:
        s.require(any(l.get("gameSource") == target for l in lines), "Unknown line ID")
    db.execute(
        "INSERT OR REPLACE INTO price_changes VALUES(?,?)",
        (
            t["id"],
            s.js(
                {
                    "type": p["type"],
                    "value": value,
                    "reason": reason,
                    "roundOff": p["roundOff"],
                    "targetLine": target,
                }
            ),
        ),
    )
    refresh_discount(db, t["id"])
    db.execute("UPDATE tabs SET revision=revision+1 WHERE id=?", (t["id"],))
    return {"ok": True, "documentIds": []}


def refresh_discount(db, tab):
    row = db.execute("SELECT body FROM price_changes WHERE tab=?", (tab,)).fetchone()
    if not row:
        return
    policy = json.loads(row[0])
    t = s.tabrow(db, tab)
    lines = [l for l in json.loads(t["lines"]) if not l.get("priceAdjustment")]
    gross = s.lines_total(lines)
    affected = (
        lines
        if not policy.get("targetLine")
        else [l for l in lines if l.get("gameSource") == policy["targetLine"]]
    )
    base = s.lines_total(affected)
    # Positive basis points, nearest paise; clamp to affected lines.
    discount = min(
        base, policy["value"] if policy["type"] == "amount" else (base * policy["value"] + 5000) // 10000
    )
    if discount:
        lines.append(
            {
                "description": "Discount: " + policy["reason"],
                "quantity": 1,
                "unitPaise": -discount,
                "priceAdjustment": "discount",
            }
        )
    net = gross - discount
    rounding = ((net + 50) // 100 * 100 - net) if policy["roundOff"] else 0
    if rounding:
        lines.append(
            {
                "description": "Round off",
                "quantity": 1,
                "unitPaise": rounding,
                "priceAdjustment": "rounding",
            }
        )
    s.require(
        s.amounts(db, t)[1] <= s.lines_total(lines), "New price would be below funds already received", 409
    )
    db.execute("UPDATE tabs SET lines=? WHERE id=?", (s.js(lines), tab))


def undo_stock(db, bill, reason, at):
    for r in db.execute("SELECT * FROM game_stock_sales WHERE bill=?", (bill,)).fetchall():
        db.execute("INSERT INTO stock_returns VALUES(?,?,?,?,?)", (bill, r["item"], r["qty"], reason, at))
        db.execute("UPDATE game_stock SET qty=qty+? WHERE id=?", (r["qty"], r["item"]))


def correct_bill(db, a, p):
    import gameplay

    s.require(a["role"] == "admin", "Admin required", 403)
    b = s.one(db, "SELECT * FROM bills WHERE id=?", p.get("billId"))
    t = s.tabrow(db, b["tab"])
    at = s.now()
    reason = s.string(p.get("reason"))
    return_stock = p.get("returnStock")
    s.require(type(return_stock) is bool, "Specify whether goods go back to stock")
    s.require(
        not db.execute("SELECT 1 FROM cancelled_bills WHERE bill=?", (b["id"],)).fetchone(),
        "Bill already corrected",
        409,
    )
    s.require(
        not db.execute(
            "SELECT 1 FROM opening_balances WHERE tab=? AND number IS NOT NULL", (t["id"],)
        ).fetchone(),
        "Imported invoices require legacy source correction",
        409,
    )
    value, paid, due = s.amounts(db, t)
    new_id = None
    docs = []
    replacement = p["action"] == "replace_bill"
    if replacement:
        target = s.tabrow(db, p.get("tabId"))
        s.check_rev(p, target)
        s.require(not target["bill"], "Replacement tab already billed", 409)
        src_key = s.customer_key(db, t["id"])
        dst_key = s.customer_key(db, target["id"])
        s.require(
            src_key and src_key == dst_key, "Original and replacement require the same customer account"
        )
        gameplay.before_issue(db, target, at)
        target = s.tabrow(db, target["id"])
        new_total, new_paid, new_due = s.amounts(db, target)
        s.require(new_total > 0 and paid <= new_due, "Reverse excess funds before replacing the bill", 409)
        new_id = s.uid("bill")
        db.execute(
            "INSERT INTO bills(id,tab,at,total) VALUES(?,?,?,?)", (new_id, target["id"], at, new_total)
        )
        db.execute("UPDATE tabs SET bill=? WHERE id=?", (new_id, target["id"]))
        # Move the allocation of previous confirmed money. Its collection date, tender and gross amount stay fixed.
        moved = 0
        for pay in db.execute("SELECT id FROM payments ORDER BY at,id").fetchall():
            available = leg_balance(db, pay["id"], t["id"])
            if available:
                s.require(available > 0, "Inconsistent payment allocation", 409)
                db.execute(
                    "INSERT INTO transfers VALUES(?,?,?,?,?,?)",
                    (s.uid("transfer"), pay["id"], t["id"], target["id"], available, at),
                )
                moved += available
        s.require(
            moved == paid, "Legacy advance needs identified source allocation before replacement", 409
        )
    else:
        s.require(paid == 0, "Record confirmed payment reversals before voiding", 409)
    if value:
        db.execute(
            "INSERT INTO sale_credits VALUES(?,?,?,?,?,?)",
            (s.uid("credit"), t["id"], value, at, a["user"], reason),
        )
    db.execute(
        "INSERT INTO cancelled_bills VALUES(?,?,?,?,?,?)",
        (b["id"], "replaced" if replacement else "voided", new_id, at, a["user"], reason),
    )
    if return_stock:
        undo_stock(db, b["id"], reason, at)
    docs.append(s.document(db, a, t, "sale_adjustment", value, "", reason))
    if new_id:
        target = s.tabrow(db, target["id"])
        gameplay.commit_sale(db, target, new_id)
        docs.append(s.document(db, a, target, "paid_bill" if s.amounts(db, target)[2] == 0 else "bill"))
    return {"ok": True, "billId": b["id"], "replacementBillId": new_id, "documentIds": docs}
