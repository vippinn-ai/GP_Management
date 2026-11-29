"""Transactional venue ledger; all amounts are integer Indian paise."""

import adjustments
import hashlib
import hmac
import json
import re
import secrets
import sqlite3
from datetime import datetime, timedelta, timezone, date
from urllib.parse import urlencode

IST = timezone(timedelta(hours=5, minutes=30))
MAX_AMOUNT = 10**12
SCHEMA = """
CREATE TABLE IF NOT EXISTS users(name TEXT PRIMARY KEY,role TEXT NOT NULL,salt BLOB NOT NULL,hash BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS devices(till TEXT PRIMARY KEY,secret TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS pair_codes(till TEXT PRIMARY KEY REFERENCES devices(till),hash TEXT NOT NULL,expires TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS browsers(hash TEXT PRIMARY KEY,till TEXT NOT NULL REFERENCES devices(till));
CREATE TABLE IF NOT EXISTS job_origins(job TEXT PRIMARY KEY REFERENCES jobs(id),doc TEXT NOT NULL REFERENCES documents(id),copy TEXT NOT NULL,UNIQUE(doc,copy));
CREATE TABLE IF NOT EXISTS tokens(hash TEXT PRIMARY KEY,user TEXT NOT NULL REFERENCES users,till TEXT NOT NULL REFERENCES devices,expires TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY CHECK(id=1),mode TEXT NOT NULL DEFAULT 'present_first',vpa TEXT NOT NULL DEFAULT '',merchant TEXT NOT NULL DEFAULT '');
INSERT OR IGNORE INTO settings(id) VALUES(1);
CREATE TABLE IF NOT EXISTS cutovers(fingerprint TEXT PRIMARY KEY,at TEXT NOT NULL,source TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS opening_balances(tab TEXT PRIMARY KEY REFERENCES tabs,amount INTEGER NOT NULL,number TEXT UNIQUE,source TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS customer_links(tab TEXT PRIMARY KEY REFERENCES tabs,id TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS dispatch_times(job TEXT PRIMARY KEY REFERENCES jobs(id),at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sale_credits(id TEXT PRIMARY KEY,tab TEXT NOT NULL REFERENCES tabs,amount INTEGER NOT NULL,at TEXT NOT NULL,actor TEXT NOT NULL,reason TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS commands(id TEXT PRIMARY KEY,user TEXT NOT NULL,till TEXT NOT NULL,signature TEXT NOT NULL,result TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tabs(id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES users,customer TEXT NOT NULL,seat TEXT NOT NULL,occupied INTEGER NOT NULL,mode TEXT NOT NULL,revision INTEGER NOT NULL,lines TEXT NOT NULL,bill TEXT UNIQUE);
CREATE UNIQUE INDEX IF NOT EXISTS occupied_seats ON tabs(seat) WHERE occupied=1 AND seat!='';
CREATE TABLE IF NOT EXISTS bills(seq INTEGER PRIMARY KEY,id TEXT UNIQUE NOT NULL,tab TEXT UNIQUE NOT NULL REFERENCES tabs,at TEXT NOT NULL,total INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS credits(bill TEXT PRIMARY KEY REFERENCES bills(id),customer TEXT NOT NULL,due TEXT NOT NULL,actor TEXT NOT NULL,at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS payments(id TEXT PRIMARY KEY,tender TEXT NOT NULL,ref TEXT NOT NULL,amount INTEGER NOT NULL,actor TEXT NOT NULL,till TEXT NOT NULL,at TEXT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS electronic_refs ON payments(tender,ref) WHERE ref!='';
CREATE TABLE IF NOT EXISTS allocations(payment TEXT NOT NULL REFERENCES payments,tab TEXT NOT NULL REFERENCES tabs,amount INTEGER NOT NULL,PRIMARY KEY(payment,tab));
CREATE TABLE IF NOT EXISTS refunds(id TEXT PRIMARY KEY,payment TEXT NOT NULL REFERENCES payments,tab TEXT NOT NULL REFERENCES tabs,amount INTEGER NOT NULL,at TEXT NOT NULL,actor TEXT NOT NULL,till TEXT NOT NULL,reason TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS documents(seq INTEGER PRIMARY KEY,id TEXT UNIQUE NOT NULL,body TEXT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS one_settlement_copy ON documents(json_extract(body,'$.settlement_of')) WHERE json_extract(body,'$.settlement_of') IS NOT NULL;
CREATE INDEX IF NOT EXISTS documents_by_tab_kind ON documents(json_extract(body,'$.tab_id'),json_extract(body,'$.kind'));
CREATE TABLE IF NOT EXISTS jobs(seq INTEGER PRIMARY KEY,id TEXT NOT NULL UNIQUE,doc TEXT NOT NULL REFERENCES documents(id),till TEXT NOT NULL REFERENCES devices,copy TEXT NOT NULL,state TEXT NOT NULL,reprint INTEGER NOT NULL,attempt TEXT UNIQUE,last_result TEXT);
CREATE INDEX IF NOT EXISTS queue_order ON jobs(till,seq);
CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,id TEXT UNIQUE NOT NULL,at TEXT NOT NULL,body TEXT NOT NULL,prev TEXT NOT NULL,digest TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS exceptions(id TEXT PRIMARY KEY,at TEXT NOT NULL,detail TEXT NOT NULL);
"""


class Problem(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def require(ok, message, status=400):
    if not ok:
        raise Problem(message, status)


def now():
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def parse_timestamp(value):
    # PostgreSQL omits trailing fractional zeros. Python 3.9's fromisoformat
    # accepts three or six fractional digits, so pad to exact microseconds.
    fraction = re.search(r"(?<=:\d\d)[.,](\d+)(?=Z|[+-]|$)", value)
    if fraction:
        digits = fraction.group(1)
        if len(digits) > 6:
            raise ValueError("Timestamp exceeds microsecond precision")
        value = value[: fraction.start()] + "." + digits.ljust(6, "0") + value[fraction.end() :]
    if value.endswith("Z"):
        value = value[:-1] + "+00:00"
    parsed = datetime.fromisoformat(value)
    if parsed.utcoffset() is None:
        raise ValueError("Expected timestamp with timezone")
    return parsed


def day(at):
    return (parse_timestamp(at).astimezone(IST) - timedelta(hours=7)).date().isoformat()


def uid(prefix):
    return prefix + "-" + secrets.token_hex(12)


def js(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False)


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def money(n, minimum=1):
    require(type(n) is int and minimum <= n <= MAX_AMOUNT, "Invalid amount in paise")
    return n


def string(v, limit=160, required=True):
    require(
        isinstance(v, str) and len(v.strip()) <= limit and (v.strip() or not required),
        "Invalid or missing text",
    )
    require(not any(ord(char) < 32 for char in v.strip()), "Control characters are not permitted")
    return v.strip()


def dbopen(path):
    db = sqlite3.connect(path, timeout=15, isolation_level=None)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    db.execute("PRAGMA synchronous=FULL")
    return db


def init(db):
    db.execute("PRAGMA journal_mode=WAL")
    db.executescript(SCHEMA)
    import gameplay

    gameplay.init(db)
    db.executescript(adjustments.SCHEMA)
    import legacy_archive

    db.executescript(legacy_archive.DDL)


def record(db, body):
    prev = db.execute("SELECT digest FROM events ORDER BY seq DESC LIMIT 1").fetchone()
    prev = prev[0] if prev else ""
    ident, at = uid("evt"), now()
    raw = js(body)
    db.execute(
        "INSERT INTO events(id,at,body,prev,digest) VALUES(?,?,?,?,?)",
        (ident, at, raw, prev, digest(js([prev, ident, at, raw]))),
    )


def one(db, sql, arg):
    row = db.execute(sql, (arg,)).fetchone()
    require(row is not None, "Record does not exist", 404)
    return row


def tabrow(db, ident):
    return one(db, "SELECT * FROM tabs WHERE id=?", ident)


def setuser(db, name, password, role):
    string(name, 64)
    require(role in ("admin", "receptionist"), "Unknown role")
    require(isinstance(password, str) and 10 <= len(password) <= 256, "Password must be 10–256 characters")
    salt = secrets.token_bytes(16)
    hashed = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 600000)
    db.execute("BEGIN IMMEDIATE")
    try:
        db.execute(
            "INSERT INTO users VALUES(?,?,?,?) ON CONFLICT(name) DO UPDATE SET role=excluded.role,salt=excluded.salt,hash=excluded.hash",
            (name, role, salt, hashed),
        )
        db.execute("DELETE FROM tokens WHERE user=?", (name,))
        record(db, {"action": "user_provisioned", "user": name, "role": role})
        db.commit()
    except BaseException:
        db.rollback()
        raise


def login(db, p):
    user = string(p.get("username"), 64)
    password = string(p.get("password"), 256)
    till = string(p.get("till"), 64)
    row = db.execute("SELECT * FROM users WHERE name=?", (user,)).fetchone()
    hashed = hashlib.pbkdf2_hmac("sha256", password.encode(), row["salt"] if row else bytes(16), 600000)
    require(row and hmac.compare_digest(row["hash"], hashed), "Invalid credentials", 401)
    require(
        db.execute("SELECT 1 FROM devices WHERE till=?", (till,)).fetchone(), "Till is not enrolled", 403
    )
    token = secrets.token_urlsafe(32)
    expiry = (datetime.now(timezone.utc) + timedelta(hours=12)).isoformat()
    db.execute("INSERT INTO tokens VALUES(?,?,?,?)", (digest(token), user, till, expiry))
    return {"token": token, "user": {"username": user, "role": row["role"]}, "till": till}


def identity(db, token):
    row = db.execute(
        "SELECT user,till,role FROM tokens JOIN users ON users.name=tokens.user WHERE tokens.hash=? AND expires>?",
        (digest(token), now()),
    ).fetchone()
    require(row, "Sign in required", 401)
    return row


def lines_total(lines):
    return sum(x["unitPaise"] * x["quantity"] for x in lines)


def amounts(db, t):
    total = (
        lines_total(json.loads(t["lines"]))
        - db.execute("SELECT COALESCE(SUM(amount),0) FROM sale_credits WHERE tab=?", (t["id"],)).fetchone()[
            0
        ]
    )
    paid = db.execute("SELECT COALESCE(SUM(amount),0) FROM allocations WHERE tab=?", (t["id"],)).fetchone()[
        0
    ]
    opened = db.execute("SELECT amount FROM opening_balances WHERE tab=?", (t["id"],)).fetchone()
    paid += opened[0] if opened else 0
    paid += adjustments.transfer_net(db, t["id"])
    paid -= db.execute("SELECT COALESCE(SUM(amount),0) FROM refunds WHERE tab=?", (t["id"],)).fetchone()[0]
    return total, paid, total - paid


def bill_number(seq, at):
    local = parse_timestamp(at).astimezone(IST)
    fy = local.year - int(local.month < 4)
    return f"V{fy%100:02d}-{seq:09d}"


def number_for(db, b):
    row = db.execute("SELECT number FROM opening_balances WHERE tab=?", (b["tab"],)).fetchone()
    return row[0] if row and row[0] else bill_number(b["seq"], b["at"])


def payuri(db, due, ref):
    cfg = db.execute("SELECT vpa,merchant FROM settings WHERE id=1").fetchone()
    if due <= 0 or not cfg["vpa"]:
        return None
    return "upi://pay?" + urlencode(
        {"pa": cfg["vpa"], "pn": cfg["merchant"], "tr": ref, "am": f"{due//100}.{due%100:02d}", "cu": "INR"}
    )


def rupees_to_paise(value):
    from decimal import Decimal, ROUND_HALF_UP

    return int((Decimal(str(value)) * 100).to_integral_value(rounding=ROUND_HALF_UP))


def price_summary(db, tab):
    lines = json.loads(tab["lines"])
    subtotal = lines_total(
        [line for line in lines if not line.get("gameSource") and not line.get("priceAdjustment")]
    )
    rounding = lines_total([line for line in lines if line.get("priceAdjustment") == "rounding"])
    quote = db.execute("SELECT body FROM game_quotes WHERE tab=?", (tab["id"],)).fetchone()
    if quote:
        preview = json.loads(quote[0])["preview"]

        subtotal += rupees_to_paise(preview["subtotal"])
        rounding += rupees_to_paise(preview["roundOffAmount"])
    # Allocate fractional-paise rounding of native play by the recorded final charge.
    return {
        "subtotal_paise": subtotal,
        "discount_paise": subtotal + rounding - lines_total(lines),
        "round_off_paise": rounding,
    }


def attach_settlement_snapshot(db, body, bill, t):
    body["settlement_of"] = bill["id"]
    body["invoice_issued_at"] = bill["at"]
    original = db.execute(
        "SELECT body FROM documents WHERE json_extract(body,'$.tab_id')=? AND json_extract(body,'$.kind')='bill' ORDER BY seq LIMIT 1",
        (t["id"],),
    ).fetchone()
    if original:
        issued = json.loads(original[0])
        body["issued_document_id"] = issued["id"]
        body["lines"] = issued["lines"]
        body.update(
            {
                key: issued[key]
                for key in ("subtotal_paise", "discount_paise", "round_off_paise")
                if key in issued
            }
        )
        if "fiscal" in issued:
            body["fiscal"] = issued["fiscal"]
    else:
        # Opening balances predate this writer. Use retained legacy items where available.
        imported = db.execute("SELECT source FROM opening_balances WHERE tab=?", (t["id"],)).fetchone()
        legacy = json.loads(imported[0]) if imported else {}
        if all(key in legacy for key in ("subtotal", "totalDiscountAmount", "roundOffAmount")):
            for dst, src in (
                ("subtotal_paise", "subtotal"),
                ("discount_paise", "totalDiscountAmount"),
                ("round_off_paise", "roundOffAmount"),
            ):
                if legacy[src] is not None:
                    body[dst] = rupees_to_paise(legacy[src])
        if legacy.get("lines"):
            body["lines"] = [
                {
                    "description": line["description"],
                    "quantity": line["quantity"],
                    "unit_paise": rupees_to_paise(line["unitPrice"]),
                    "total_paise": rupees_to_paise(line["total"]),
                }
                for line in legacy["lines"]
            ]
            adjustment = bill["total"] - sum(line["total_paise"] for line in body["lines"])
            if adjustment:
                body["lines"].append(
                    {
                        "description": "Original bill discount / rounding",
                        "quantity": 1,
                        "unit_paise": adjustment,
                        "total_paise": adjustment,
                    }
                )
    credits = db.execute("SELECT amount,reason FROM sale_credits WHERE tab=? ORDER BY at,id", (t["id"],))
    for credit in credits:
        body["lines"].append(
            {
                "description": "Sale credit: " + credit["reason"],
                "quantity": 1,
                "unit_paise": -credit["amount"],
                "total_paise": -credit["amount"],
            }
        )


def document(
    db,
    actor,
    t,
    kind,
    received=0,
    tender="",
    reference="",
    allocs=None,
    *,
    payment_request=None,
    payment_ids=None,
    settlement=False,
):
    total, paid, due = amounts(db, t)
    bill = one(db, "SELECT * FROM bills WHERE id=?", t["bill"]) if t["bill"] else None
    ident = uid("doc")
    docs = allocs or []
    if docs and kind == "payment_receipt":
        total = sum(v["totalPaise"] for v in docs)
        paid = sum(v["paidPaise"] for v in docs)
        due = sum(v["duePaise"] for v in docs)
    body = {
        "id": ident,
        "kind": kind,
        "tab_id": t["id"],
        "bill_number": number_for(db, bill) if bill else "",
        "customer": t["customer"],
        "owner": t["owner"],
        "actor": actor["user"],
        "till": actor["till"],
        "created_at": now(),
        "lines": (
            [
                {
                    "description": x["description"],
                    "quantity": x["quantity"],
                    "unit_paise": x["unitPaise"],
                    "total_paise": x["quantity"] * x["unitPaise"],
                }
                for x in json.loads(t["lines"])
            ]
            if kind not in ("payment_receipt", "refund_receipt", "payment_request")
            else []
        ),
        "total_paise": total,
        "paid_paise": paid,
        "due_paise": due,
        "received_paise": received,
        "tender": tender,
        "reference": reference,
        "revision": t["revision"],
        "allocations": docs,
    }
    if bill:
        corrected = db.execute("SELECT * FROM cancelled_bills WHERE bill=?", (bill["id"],)).fetchone()
        original = db.execute(
            "SELECT bill FROM cancelled_bills WHERE replacement=?", (bill["id"],)
        ).fetchone()
        if corrected:
            body["disposition"] = corrected["disposition"]
            if corrected["replacement"]:
                body["replaced_by"] = number_for(
                    db, one(db, "SELECT * FROM bills WHERE id=?", corrected["replacement"])
                )
        if original:
            body["replaces"] = number_for(db, one(db, "SELECT * FROM bills WHERE id=?", original[0]))
    if payment_ids:
        body["tenders"] = []
        for pid in payment_ids:
            pay = one(db, "SELECT tender,amount,ref FROM payments WHERE id=?", pid)
            body["tenders"].append(
                {
                    "payment_id": pid,
                    "tender": pay["tender"],
                    "amount_paise": pay["amount"],
                    "reference": pay["ref"],
                }
            )
    elif kind in ("bill", "paid_bill") and paid > 0:
        # Group collections, transfers and refunds can leave only part of a payment on this tab.
        legs = db.execute(
            """SELECT id,tender,ref FROM payments WHERE id IN (
                SELECT payment FROM allocations WHERE tab=?1 UNION SELECT payment FROM transfers WHERE dst=?1
            ) ORDER BY at,id""", (t["id"],)
        )
        body["tenders"] = []
        for leg in legs:
            allocated = adjustments.leg_balance(db, leg["id"], t["id"])
            if allocated > 0:
                body["tenders"].append({
                    "payment_id": leg["id"], "tender": leg["tender"], "amount_paise": allocated,
                    "reference": leg["ref"],
                })
        if sum(leg["amount_paise"] for leg in body["tenders"]) != paid:
            # A legacy opening balance may include money collected before this ledger.
            body["tender_incomplete"] = True
    if payment_request:
        require(kind == "payment_request", "Invalid payment request document")
        body.update(payment_request)
    if kind in ("bill", "running_check") and due > 0:
        body["qr_payload"] = payuri(db, due, ident)
    if settlement:
        attach_settlement_snapshot(db, body, bill, t)
        copies = ["venue"]
    else:
        if db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='fiscal_settings'"
        ).fetchone():
            import fiscal

            fiscal.attach(db, body, t, kind)
        if kind in ("running_check", "bill", "paid_bill"):
            body.update(price_summary(db, t))
        customer_only = kind in ("running_check", "bill", "payment_request") or (
            kind == "payment_receipt" and not any(v["billId"] and v["duePaise"] == 0 for v in docs)
        )
        copies = ["customer"] if customer_only else ["customer", "venue"]
    body["print_copies"] = copies
    db.execute("INSERT INTO documents(id,body) VALUES(?,?)", (ident, js(body)))
    for copy in copies:
        job = uid("job")
        db.execute(
            "INSERT INTO jobs(id,doc,till,copy,state,reprint) VALUES(?,?,?,?,?,0)",
            (job, ident, actor["till"], copy, "ready"),
        )
        db.execute("INSERT INTO job_origins VALUES(?,?,?)", (job, ident, copy))
    return ident


def queue_settled_bills(db, actor, targets):
    documents = []
    for tab, amount in targets:
        if not tab["bill"] or amount <= 0 or amounts(db, tab)[2] != 0:
            continue
        # Includes any original combined paid invoice, or the retained venue copy
        # from an earlier settlement before a subsequent reversal and recollection.
        already_paid = db.execute(
            "SELECT 1 FROM documents WHERE json_extract(body,'$.tab_id')=? AND json_extract(body,'$.kind')='paid_bill' LIMIT 1",
            (tab["id"],),
        ).fetchone()
        if not already_paid:
            documents.append(document(db, actor, tab, "paid_bill", settlement=True))
    return documents


def can_collect(a, t):
    require(
        a["user"] == t["owner"] or (a["role"] == "admin" and t["bill"]),
        "Only owner or admin collecting an issued bill may collect",
        403,
    )


def owner(a, t):
    require(t["owner"] == a["user"], "Only the opening receptionist may edit or finalize this tab", 403)


def check_rev(p, t):
    require(
        type(p.get("revision")) is int and p["revision"] == t["revision"],
        "Tab changed; reload before continuing",
        409,
    )


def allocate(db, a, p, targets, at):
    amount = money(p.get("amountPaise"))
    require(sum(n for _, n in targets) == amount, "Allocation sum differs from payment")
    tender = p.get("tender")
    require(
        tender in ("cash", "upi", "card") and p.get("verified") is True,
        "Confirm receipt and select a valid tender",
    )
    ref = string(p.get("reference"), 128) if tender != "cash" else ""
    for t, n in targets:
        can_collect(a, t)
        require(money(n) <= amounts(db, t)[2], "Payment exceeds remaining balance", 409)
    if tender != "cash":
        require(
            not db.execute("SELECT 1 FROM payments WHERE tender=? AND ref=?", (tender, ref)).fetchone(),
            "Provider reference already recorded; inspect original payment",
            409,
        )
    pid = uid("pay")
    db.execute(
        "INSERT INTO payments VALUES(?,?,?,?,?,?,?)", (pid, tender, ref, amount, a["user"], a["till"], at)
    )
    db.executemany("INSERT INTO allocations VALUES(?,?,?)", [(pid, t["id"], n) for t, n in targets])
    return pid


def targets_for(db, allocations):
    require(isinstance(allocations, list) and 0 < len(allocations) <= 100, "Invalid allocations")
    targets = []
    for allocation in allocations:
        require(isinstance(allocation, dict), "Invalid allocation")
        bill = one(db, "SELECT * FROM bills WHERE id=?", allocation.get("billId"))
        t = tabrow(db, bill["tab"])
        if "expectedDuePaise" in allocation:
            require(
                money(allocation["expectedDuePaise"], 0) == amounts(db, t)[2],
                "A selected balance changed; reload before collecting",
                409,
            )
        targets.append((t, money(allocation.get("amountPaise"))))
    return targets


def take_payment(db, actor, p, targets, at):
    require(len({t["id"] for t, _ in targets}) == len(targets), "Duplicate allocations")
    if len(targets) > 1:
        keys = {customer_key(db, t["id"]) for t, _ in targets}
        require(
            len(keys) == 1 and None not in keys,
            "Group collection requires the same customer account ID on each tab",
        )
    sum_due = sum(n for _, n in targets)
    require(money(p.get("amountPaise")) == sum_due, "Payment amount differs from allocations")
    tenders = p.get("tenders")
    if tenders is None:
        return [allocate(db, actor, p, targets, at)], p["tender"], p.get("reference", "")
    require(
        isinstance(tenders, list)
        and 1 <= len(tenders) <= 10
        and all(isinstance(part, dict) for part in tenders),
        "Invalid split tender",
    )
    require(
        sum(money(part.get("amountPaise")) for part in tenders) == sum_due,
        "Split amounts must add to payment",
    )
    rest = [[t, n] for t, n in targets]
    ids = []
    for part in tenders:
        left = part["amountPaise"]
        chunks = []
        while left:
            t, owed = rest[0]
            n = min(left, owed)
            chunks.append((t, n))
            left -= n
            rest[0][1] -= n
            if rest[0][1] == 0:
                rest.pop(0)
        ids.append(allocate(db, actor, part, chunks, at))
    return (
        ids,
        "split" if len(tenders) > 1 else tenders[0]["tender"],
        ", ".join(part.get("reference", "") for part in tenders if part.get("reference")),
    )


def snapshot_alloc(db, t, n):
    total, paid, due = amounts(db, t)
    b = one(db, "SELECT * FROM bills WHERE id=?", t["bill"]) if t["bill"] else None
    return {
        "tabId": t["id"],
        "billId": t["bill"],
        "billNumber": number_for(db, b) if b else "",
        "amountPaise": n,
        "totalPaise": total,
        "paidPaise": paid,
        "duePaise": due,
    }


def run(db, a, p):
    action = p.get("action")
    at = now()
    docs = []
    result = {"ok": True, "documentIds": docs}
    admin = a["role"] == "admin"
    import gameplay

    if isinstance(action, str) and action.startswith("game_"):
        return gameplay.run(db, a, p)
    if action in ("void_bill", "replace_bill"):
        return adjustments.correct_bill(db, a, p)
    if action == "discount":
        return adjustments.discount(db, a, tabrow(db, p.get("tabId")), p)
    if action in ("payment_request", "payment_refresh", "payment_resolve"):
        import provider

        return provider.intent_command(db, a, p)
    if action == "setting":
        require(admin, "Admin required", 403)
        require(p.get("mode") in ("present_first", "on_payment"), "Unknown mode")
        db.execute("UPDATE settings SET mode=? WHERE id=1", (p["mode"],))
    elif action == "open":
        customer = string(p.get("customer", ""), 120, False)
        seat = string(p.get("table", ""), 80, False)
        ident = uid("tab")
        mode = db.execute("SELECT mode FROM settings").fetchone()[0]
        db.execute(
            "INSERT INTO tabs VALUES(?,?,?,?,?,?,1,?,NULL)",
            (ident, a["user"], customer, seat, int(bool(seat)), mode, "[]"),
        )
        if p.get("customerKey"):
            db.execute("INSERT INTO customer_links VALUES(?,?)", (ident, string(p["customerKey"], 96)))
        result["tabId"] = ident
    elif action in ("lines", "check", "issue", "checkout", "clear"):
        t = tabrow(db, p.get("tabId"))
        owner(a, t)
        if action == "clear":
            db.execute("UPDATE tabs SET occupied=0 WHERE id=?", (t["id"],))
        else:
            require(t["bill"] is None, "Tab already billed", 409)
            if action != "check":
                check_rev(p, t)
            if action == "lines":
                lines = p.get("lines")
                require(isinstance(lines, list) and len(lines) <= 200, "Invalid lines")
                for l in lines:
                    require(
                        isinstance(l, dict) and set(l) == {"description", "quantity", "unitPaise"},
                        "Invalid line",
                    )
                    string(l["description"], 180)
                    money(l["unitPaise"], 0)
                    require(type(l["quantity"]) is int and 1 <= l["quantity"] <= 10000, "Invalid quantity")
                lines = lines + [l for l in json.loads(t["lines"]) if "gameSource" in l]
                require(
                    amounts(db, t)[1] <= lines_total(lines) <= MAX_AMOUNT,
                    "Order total below confirmed advances or above limit",
                )
                db.execute("UPDATE tabs SET revision=revision+1,lines=? WHERE id=?", (js(lines), t["id"]))
                adjustments.refresh_discount(db, t["id"])
            elif action == "check":
                if gameplay.enabled(db, t["id"]):
                    gameplay.reprice(db, t, at)
                    t = tabrow(db, t["id"])
                require(amounts(db, t)[0] > 0, "No chargeable items")
                docs.append(document(db, a, t, "running_check"))
            else:
                gameplay.before_issue(db, t, at)
                t = tabrow(db, t["id"])
                total, paid, due = amounts(db, t)
                require(total > 0, "No chargeable items")
                old_targets = []
                tender = ""
                reference = ""
                if action == "checkout":
                    if "expectedDuePaise" in p:
                        require(
                            money(p["expectedDuePaise"], 0) == due,
                            "Balance changed; review the allocation again",
                            409,
                        )
                    require(due > 0, "Bill balance already covered")
                    if p.get("previousDues"):
                        old_targets = targets_for(db, p["previousDues"])
                    ids, tender, reference = take_payment(db, a, p, [(t, due)] + old_targets, at)
                    result.update(paymentId=ids[0], paymentIds=ids)
                bid = uid("bill")
                db.execute("INSERT INTO bills(id,tab,at,total) VALUES(?,?,?,?)", (bid, t["id"], at, total))
                db.execute("UPDATE tabs SET bill=? WHERE id=?", (bid, t["id"]))
                gameplay.commit_sale(db, t, bid)
                result["billId"] = bid
                saved = tabrow(db, t["id"])
                docs.append(
                    document(
                        db,
                        a,
                        saved,
                        "paid_bill" if amounts(db, saved)[2] == 0 else "bill",
                        p["amountPaise"] if action == "checkout" else 0,
                        tender,
                        reference,
                        [snapshot_alloc(db, x, n) for x, n in old_targets],
                        payment_ids=result.get("paymentIds"),
                    )
                )
                docs.extend(queue_settled_bills(db, a, old_targets))
    elif action == "collect":
        if "allocations" in p:
            targets = targets_for(db, p["allocations"])
        else:
            tab = p.get("tabId")
            if "billId" in p:
                tab = one(db, "SELECT tab FROM bills WHERE id=?", p["billId"])[0]
            targets = [(tabrow(db, tab), money(p.get("amountPaise")))]
        if "expectedDuePaise" in p:
            require(
                len(targets) == 1 and money(p["expectedDuePaise"], 0) == amounts(db, targets[0][0])[2],
                "Balance changed; reload before collecting",
                409,
            )
        ids, tender, reference = take_payment(db, a, p, targets, at)
        result.update(paymentId=ids[0], paymentIds=ids)
        docs.append(
            document(
                db,
                a,
                targets[0][0],
                "payment_receipt",
                p["amountPaise"],
                tender,
                reference,
                [snapshot_alloc(db, t, n) for t, n in targets],
                payment_ids=ids,
            )
        )
        docs.extend(queue_settled_bills(db, a, targets))
    elif action == "credit":
        require(admin, "Admin required", 403)
        b = one(db, "SELECT * FROM bills WHERE id=?", p.get("billId"))
        t = tabrow(db, b["tab"])
        require(amounts(db, t)[2] > 0, "Bill already settled", 409)
        customer = string(p.get("customer"), 120)
        due = date.fromisoformat(string(p.get("dueDate"), 10))
        require(due.isoformat() >= day(at), "Due date has already passed")
        require(
            not t["customer"] or customer.casefold() == t["customer"].casefold(),
            "Credit must belong to original customer",
        )
        db.execute(
            "INSERT INTO credits VALUES(?,?,?,?,?)", (b["id"], customer, due.isoformat(), a["user"], at)
        )
        if not t["customer"]:
            db.execute("UPDATE tabs SET customer=? WHERE id=?", (customer, t["id"]))
    elif action == "sale_credit":
        require(admin, "Admin required", 403)
        b = one(db, "SELECT * FROM bills WHERE id=?", p.get("billId"))
        t = tabrow(db, b["tab"])
        amount = money(p.get("amountPaise"))
        reason = string(p.get("reason"))
        require(amount <= amounts(db, t)[2], "Reverse any excess collection before reducing the sale")
        db.execute(
            "INSERT INTO sale_credits VALUES(?,?,?,?,?,?)",
            (uid("adjust"), t["id"], amount, at, a["user"], reason),
        )
        docs.append(document(db, a, t, "sale_adjustment", amount, "", reason))
    elif action == "refund":
        require(admin, "Admin required", 403)
        pay = one(db, "SELECT * FROM payments WHERE id=?", p.get("paymentId"))
        allocations = db.execute("SELECT * FROM allocations WHERE payment=?", (pay["id"],)).fetchall()
        if len(allocations) > 1 or p.get("billId"):
            require(p.get("billId"), "Choose the allocation to reverse")
            t = tabrow(db, one(db, "SELECT tab FROM bills WHERE id=?", p["billId"])[0])
        else:
            t = tabrow(db, allocations[0]["tab"])
        limit = adjustments.leg_balance(db, pay["id"], t["id"])
        amount = money(p.get("amountPaise"))
        require(amount <= limit, "Refund exceeds allocation")
        reason = string(p.get("reason"))
        db.execute(
            "INSERT INTO refunds VALUES(?,?,?,?,?,?,?,?)",
            (uid("refund"), pay["id"], t["id"], amount, at, a["user"], a["till"], reason),
        )
        docs.append(document(db, a, t, "refund_receipt", amount, pay["tender"], pay["ref"]))
    elif action in ("print_resolve", "reprint"):
        j = one(db, "SELECT * FROM jobs WHERE id=?", p.get("jobId"))
        require(a["till"] == j["till"], "Inspect and resolve at destination till", 403)
        reason = string(p.get("reason"))
        if action == "print_resolve":
            require(j["state"] in ("uncertain", "dispatching"), "No uncertain copy to resolve", 409)
            if j["state"] == "dispatching":
                began = one(db, "SELECT at FROM dispatch_times WHERE job=?", j["id"])[0]
                require(
                    datetime.fromisoformat(at) - datetime.fromisoformat(began) > timedelta(minutes=2),
                    "Printer helper may still be submitting this copy. Wait two minutes and inspect the local spooler.",
                    409,
                )
            require(p.get("decision") in ("observed", "reprint"), "Unknown resolution")
            db.execute("UPDATE jobs SET state='resolved' WHERE id=?", (j["id"],))
            if p["decision"] == "reprint":
                # Keep this copy ahead of the next document. Same queue slot, new attempt.
                db.execute(
                    "UPDATE jobs SET state='ready',attempt=NULL,reprint=1,last_result=NULL WHERE id=?",
                    (j["id"],),
                )
        else:
            require(
                j["state"] in ("resolved", "spooled"), "Resolve pending delivery before reprinting", 409
            )
            db.execute(
                "INSERT INTO jobs(id,doc,till,copy,state,reprint) VALUES(?,?,?,?,'ready',1)",
                (uid("job"), j["doc"], j["till"], j["copy"]),
            )
    else:
        raise Problem("Unknown command")
    return result


def command(db, a, p):
    require(isinstance(p, dict), "Expected object")
    ident = string(p.get("id"), 128)
    signature = digest(js(p))
    db.execute("BEGIN IMMEDIATE")
    try:
        prior = db.execute("SELECT * FROM commands WHERE id=?", (ident,)).fetchone()
        if prior:
            require(
                (prior["user"], prior["till"], prior["signature"]) == (a["user"], a["till"], signature),
                "Command ID reused with different actor or content",
                409,
            )
            result = json.loads(prior["result"])
        else:
            result = run(db, a, p)
            db.execute(
                "INSERT INTO commands VALUES(?,?,?,?,?)",
                (ident, a["user"], a["till"], signature, js(result)),
            )
            record(
                db,
                {
                    "user": a["user"],
                    "till": a["till"],
                    "command": p,
                    "result": result,
                    "documents": [
                        json.loads(one(db, "SELECT body FROM documents WHERE id=?", d)[0])
                        for d in result["documentIds"]
                    ],
                },
            )
        db.commit()
        return result
    except BaseException:
        db.rollback()
        raise


def customer_key(db, tab):
    row = db.execute("SELECT id FROM customer_links WHERE tab=?", (tab,)).fetchone()
    return row[0] if row else None


def state(db, *, include_reconciliation=True):
    import gameplay, provider

    tabs = []
    bills = []
    payments = []
    credits = {r["bill"]: r for r in db.execute("SELECT * FROM credits")}
    for t in db.execute("SELECT * FROM tabs ORDER BY rowid DESC"):
        total, paid, due = amounts(db, t)
        tab = {
            "id": t["id"],
            "customer": t["customer"],
            "table": t["seat"],
            "owner": t["owner"],
            "mode": t["mode"],
            "revision": t["revision"],
            "lines": json.loads(t["lines"]),
            "status": "billed" if t["bill"] else "open",
            "occupied": bool(t["occupied"]),
            "totalPaise": total,
            "paidPaise": paid,
            "duePaise": due,
            "billId": t["bill"],
            "payment_uri": payuri(db, due, t["id"] + "-" + str(t["revision"])),
        }
        tab["priceAdjustment"] = (
            json.loads(adj[0])
            if (adj := db.execute("SELECT body FROM price_changes WHERE tab=?", (t["id"],)).fetchone())
            else None
        )
        tab["customerKey"] = customer_key(db, t["id"])
        tabs.append(tab)
        if t["bill"]:
            b = one(db, "SELECT * FROM bills WHERE id=?", t["bill"])
            c = credits.get(t["bill"])
            bills.append(
                {
                    "id": b["id"],
                    "number": number_for(db, b),
                    "customerKey": tab["customerKey"],
                    "tabId": t["id"],
                    "customer": t["customer"],
                    "owner": t["owner"],
                    "issuedAt": b["at"],
                    "totalPaise": total,
                    "paidPaise": paid,
                    "duePaise": due,
                    "status": "paid" if due == 0 else "partial" if paid else "unpaid",
                    "dueDate": c["due"] if c else None,
                    "creditApprovedBy": c["actor"] if c else None,
                    "payment_uri": payuri(db, due, b["id"]),
                }
            )
            cancellation = db.execute("SELECT * FROM cancelled_bills WHERE bill=?", (b["id"],)).fetchone()
            if cancellation:
                bills[-1].update(
                    status=cancellation["disposition"], replacementBillId=cancellation["replacement"]
                )
    for p in db.execute("SELECT * FROM payments ORDER BY at DESC"):
        allocs = db.execute(
            "SELECT a.tab,a.amount,t.bill FROM allocations a JOIN tabs t ON t.id=a.tab WHERE payment=?",
            (p["id"],),
        )
        payments.append(
            {
                "id": p["id"],
                "amountPaise": p["amount"],
                "tender": p["tender"],
                "reference": p["ref"],
                "actor": p["actor"],
                "till": p["till"],
                "createdAt": p["at"],
                "allocations": [
                    {"tabId": v["tab"], "billId": v["bill"], "amountPaise": v["amount"]} for v in allocs
                ],
                "refundedPaise": db.execute(
                    "SELECT COALESCE(SUM(amount),0) FROM refunds WHERE payment=?", (p["id"],)
                ).fetchone()[0],
            }
        )
    jobs = [
        {
            "id": j["id"],
            "documentId": j["doc"],
            "till": j["till"],
            "copy": j["copy"],
            "state": j["state"],
            "reprint": bool(j["reprint"]),
        }
        for j in db.execute("SELECT * FROM jobs ORDER BY seq DESC")
    ]
    return {
        "gameplay": gameplay.state(db),
        "version": db.execute("SELECT COALESCE(MAX(seq),0) FROM events").fetchone()[0],
        "mode": db.execute("SELECT mode FROM settings").fetchone()[0],
        "tabs": tabs,
        "bills": bills,
        "payments": payments,
        "documents": [json.loads(r[0]) for r in db.execute("SELECT body FROM documents ORDER BY seq DESC")],
        "jobs": jobs,
        "reconciliation": provider.cases(db) if include_reconciliation else [],
    }


def reports(db, start, end):
    start = date.fromisoformat(start).isoformat()
    end = date.fromisoformat(end).isoformat()
    require(start <= end, "Invalid report date range")
    cutover = db.execute("SELECT at FROM cutovers").fetchone()
    floor = day(cutover[0]) if cutover else None
    require(floor is None or end >= floor, "Use the legacy archive for a cutoff before migration")
    opened = {r["tab"]: r for r in db.execute("SELECT * FROM opening_balances")}
    sales = 0
    receipts = {k: 0 for k in ("cash", "upi", "card")}
    returns = dict(receipts)
    outstanding = {}
    balances = {}
    shifts = {}

    def shift(r):
        k = (day(r["at"]), r["till"], r["actor"])
        return shifts.setdefault(
            k,
            {
                "businessDate": k[0],
                "till": k[1],
                "actor": k[2],
                "collections": dict.fromkeys(receipts, 0),
                "refunds": dict.fromkeys(receipts, 0),
            },
        )

    for b in db.execute("SELECT * FROM bills"):
        d = day(b["at"])
        if d <= end:
            outstanding[b["tab"]] = b["total"]
            if d >= start and not (b["tab"] in opened and opened[b["tab"]]["number"]):
                sales += b["total"]
    for tab, r in opened.items():
        balances[tab] = r["amount"]
    for p in db.execute("SELECT * FROM payments"):
        d = day(p["at"])
        if d <= end:
            for a in db.execute("SELECT * FROM allocations WHERE payment=?", (p["id"],)):
                balances[a["tab"]] = balances.get(a["tab"], 0) + a["amount"]
            if d >= start:
                receipts[p["tender"]] += p["amount"]
                shift(p)["collections"][p["tender"]] += p["amount"]
    for r in db.execute("SELECT r.*,p.tender FROM refunds r JOIN payments p ON p.id=r.payment"):
        d = day(r["at"])
        if d <= end:
            balances[r["tab"]] = balances.get(r["tab"], 0) - r["amount"]
            if d >= start:
                returns[r["tender"]] += r["amount"]
                shift(r)["refunds"][r["tender"]] += r["amount"]
    for move in db.execute("SELECT * FROM transfers"):
        if day(move["at"]) <= end:
            balances[move["src"]] = balances.get(move["src"], 0) - move["amount"]
            balances[move["dst"]] = balances.get(move["dst"], 0) + move["amount"]
    adjustments = 0
    for c in db.execute("SELECT * FROM sale_credits"):
        d = day(c["at"])
        if d <= end:
            outstanding[c["tab"]] -= c["amount"]
            if d >= start:
                adjustments += c["amount"]
    return {
        "legacyCutoverDay": floor,
        "includesPartialLegacyPeriod": bool(floor and start <= floor),
        "adjustmentsPaise": adjustments,
        "netBilledPaise": sales - adjustments,
        "from": start,
        "to": end,
        "billedPaise": sales,
        "collectedPaise": sum(receipts.values()),
        "refundPaise": sum(returns.values()),
        "outstandingPaise": sum(n - balances.get(t, 0) for t, n in outstanding.items()),
        "advancePaise": sum(n for t, n in balances.items() if t not in outstanding),
        "byTender": receipts,
        "refundByTender": returns,
        "shifts": list(shifts.values()),
    }


def stale_print_qr(db, body):
    if not body.get("qr_payload"):
        return False
    t = tabrow(db, body["tab_id"])
    if t["revision"] != body["revision"] or amounts(db, t)[2] != body["due_paise"]:
        return True
    if body["kind"] == "payment_request":
        import provider

        q = db.execute("SELECT * FROM provider_intents WHERE id=?", (body.get("intent_id"),)).fetchone()
        return not q or provider.info(db, q).get("qrPayload") != body["qr_payload"]
    if body["kind"] == "running_check" and t["bill"]:
        return True
    return payuri(db, body["due_paise"], body["id"]) != body["qr_payload"]


def printer(db, token, path, p):
    device = one(db, "SELECT till FROM devices WHERE secret=?", digest(token))[0]
    db.execute("BEGIN IMMEDIATE")
    try:
        if path.endswith("/claim"):
            j = db.execute(
                "SELECT * FROM jobs WHERE till=? AND state IN ('ready','dispatching','uncertain') ORDER BY seq LIMIT 1",
                (device,),
            ).fetchone()
            result = None
            if j and j["state"] == "ready":
                attempt = uid("attempt")
                db.execute("UPDATE jobs SET state='dispatching',attempt=? WHERE id=?", (attempt, j["id"]))
                db.execute("INSERT OR REPLACE INTO dispatch_times VALUES(?,?)", (j["id"], now()))
                result = {
                    "attempt_id": attempt,
                    "job_id": j["id"],
                    "copy": j["copy"],
                    "reprint": bool(j["reprint"]),
                    "document": json.loads(one(db, "SELECT body FROM documents WHERE id=?", j["doc"])[0]),
                }
                result["qr_obsolete"] = stale_print_qr(db, result["document"])
                record(db, {"action": "print_dispatch", "job": j["id"], "attempt": attempt, "till": device})
        else:
            attempt = string(p.get("attempt_id"))
            status = p.get("status")
            require(status in ("spooled", "uncertain"), "Invalid outcome")
            j = one(db, "SELECT * FROM jobs WHERE attempt=?", attempt)
            require(j["till"] == device, "Wrong till", 403)
            if j["last_result"] != status:
                require(j["state"] == "dispatching", "Stale or conflicting attempt outcome", 409)
                db.execute("UPDATE jobs SET state=?,last_result=? WHERE id=?", (status, status, j["id"]))
                record(
                    db,
                    {
                        "action": "print_outcome",
                        "job": j["id"],
                        "attempt": attempt,
                        "status": status,
                        "detail": string(p.get("detail", ""), 512, False),
                    },
                )
            result = {"ok": True}
        db.commit()
        return result
    except BaseException:
        db.rollback()
        raise
