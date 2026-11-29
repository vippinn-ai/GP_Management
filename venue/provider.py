"""Normalized provider adapter boundary. All network I/O is outside ledger transactions."""

import argparse
import hashlib
import hmac
import json
import os
import ssl
import sys
import time
from datetime import datetime, timedelta, timezone
from urllib import request, error
from urllib.parse import urlsplit, parse_qs

import store


def init(db):
    db.execute(
        """CREATE TABLE IF NOT EXISTS provider_intents(
        id TEXT PRIMARY KEY, merchant TEXT NOT NULL, tab TEXT NOT NULL REFERENCES tabs(id),
        bill TEXT, revision INTEGER NOT NULL, actor TEXT NOT NULL REFERENCES users(name),
        till TEXT NOT NULL REFERENCES devices(till), tender TEXT NOT NULL, amount INTEGER NOT NULL,
        reader TEXT NOT NULL, finalize INTEGER NOT NULL, status TEXT NOT NULL, payment TEXT,
        created TEXT NOT NULL, result TEXT, qr TEXT, opening_due INTEGER NOT NULL,
        print_qr INTEGER NOT NULL, qr_document TEXT)"""
    )
    db.execute(
        """CREATE UNIQUE INDEX IF NOT EXISTS one_pending_intent
       ON provider_intents(tab) WHERE status IN ('pending','submitted','checking','review')"""
    )
    db.execute(
        """CREATE UNIQUE INDEX IF NOT EXISTS one_intent_per_payment
       ON provider_intents(payment) WHERE payment IS NOT NULL"""
    )
    db.execute(
        """CREATE TABLE IF NOT EXISTS provider_results(
       event TEXT PRIMARY KEY, signature TEXT NOT NULL, result TEXT NOT NULL)"""
    )

    db.execute(
        """CREATE TABLE IF NOT EXISTS provider_resolutions(
        case_id TEXT PRIMARY KEY REFERENCES exceptions(id), intent TEXT NOT NULL, body TEXT NOT NULL)"""
    )


def cases(db):
    if not db.execute("SELECT 1 FROM sqlite_master WHERE name='provider_resolutions'").fetchone():
        return [
            dict(json.loads(r["detail"]), caseId=r["id"], raisedAt=r["at"])
            for r in db.execute("SELECT * FROM exceptions ORDER BY at DESC")
        ]
    rows = db.execute(
        """SELECT e.*,r.body FROM exceptions e
        LEFT JOIN provider_resolutions r ON r.case_id=e.id ORDER BY e.at DESC"""
    )
    return [
        dict(
            json.loads(r["detail"]),
            caseId=r["id"],
            raisedAt=r["at"],
            resolution=json.loads(r["body"]) if r["body"] else None,
        )
        for r in rows
    ]


def resolve(db, actor, p):
    store.require(actor["role"] == "admin", "Admin required to reconcile provider evidence", 403)
    case_id = store.string(p.get("caseId"), 128)
    case = json.loads(store.one(db, "SELECT detail FROM exceptions WHERE id=?", case_id)[0])
    intent_id = case.get("intentId")
    store.require(intent_id and case.get("eventId"), "Choose a provider exception")
    store.require(
        not db.execute("SELECT 1 FROM provider_resolutions WHERE case_id=?", (case_id,)).fetchone(),
        "Case already reconciled",
        409,
    )
    disposition = p.get("disposition")
    store.require(
        disposition in ("no_capture", "returned", "matched_payment"), "Choose a reconciliation outcome"
    )
    evidence = store.string(p.get("evidenceReference"), 160)
    reason = store.string(p.get("reason"), 500)
    intent = db.execute("SELECT * FROM provider_intents WHERE id=?", (intent_id,)).fetchone()
    payment_id = None
    if disposition == "matched_payment":
        payment_id = store.string(p.get("paymentId"), 128)
        payment = store.one(db, "SELECT * FROM payments WHERE id=?", payment_id)
        allocations = db.execute("SELECT * FROM allocations WHERE payment=?", (payment_id,)).fetchall()
        linked = db.execute(
            "SELECT id FROM provider_intents WHERE payment=? AND id<>?", (payment_id, intent_id)
        ).fetchone()
        store.require(
            intent
            and not linked
            and intent["payment"] in (None, payment_id)
            and case.get("providerStatus") == "approved"
            and case.get("merchant") == intent["merchant"]
            and case.get("currency") == "INR"
            and case.get("reference") == payment["ref"]
            and case.get("tender") == intent["tender"] == payment["tender"]
            and case.get("tabId") == intent["tab"]
            and case.get("billId") == intent["bill"]
            and type(case.get("amountPaise")) is int
            and case["amountPaise"] == intent["amount"] == payment["amount"]
            and len(allocations) == 1
            and allocations[0]["tab"] == intent["tab"]
            and allocations[0]["amount"] == payment["amount"],
            "Existing payment does not match the merchant evidence and request",
            409,
        )
        db.execute("UPDATE provider_intents SET payment=? WHERE id=?", (payment_id, intent_id))
    at = store.now()
    resolution = {
        "at": at,
        "actor": actor["user"],
        "till": actor["till"],
        "disposition": disposition,
        "evidenceReference": evidence,
        "reason": reason,
        "paymentId": payment_id,
    }
    db.execute("INSERT INTO provider_resolutions VALUES(?,?,?)", (case_id, intent_id, store.js(resolution)))
    remaining = db.execute(
        """SELECT 1 FROM exceptions e LEFT JOIN provider_resolutions r ON r.case_id=e.id
        WHERE json_extract(e.detail,'$.intentId')=? AND r.case_id IS NULL LIMIT 1""",
        (intent_id,),
    ).fetchone()
    if intent and intent["status"] == "review" and not remaining:
        db.execute(
            """UPDATE provider_intents SET status=CASE WHEN payment IS NULL THEN 'reconciled'
                      ELSE 'approved' END WHERE id=?""",
            (intent_id,),
        )
    return {"caseId": case_id, "resolution": resolution, "documentIds": []}


def settings():
    merchant = os.environ.get("BP_ADAPTER_MERCHANT", "")
    key = os.environ.get("BP_ADAPTER_SECRET", "")
    store.require(merchant and len(key) >= 32, "Provider integration is not configured", 503)
    return merchant, key.encode()


def merchant_readers():
    value = json.loads(os.getenv("BP_ADAPTER_READERS", "{}"))
    store.require(isinstance(value, dict), "Invalid configured readers", 503)
    return value


def capabilities():
    configured = bool(
        os.environ.get("BP_ADAPTER_MERCHANT") and len(os.environ.get("BP_ADAPTER_SECRET", "")) >= 32
    )
    return {"enabled": configured, "readers": merchant_readers() if configured else {}}


def active_game(db, tab):
    if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='game_sessions'").fetchone():
        return False
    return (
        db.execute("SELECT 1 FROM game_sessions WHERE tab=? AND status!='closed'", (tab,)).fetchone()
        is not None
    )


def still_payable(db, row):
    tab = store.tabrow(db, row["tab"])
    return (
        tab["bill"] == row["bill"]
        and tab["revision"] == row["revision"]
        and store.amounts(db, tab)[2] == row["opening_due"]
        and (not row["finalize"] or not active_game(db, tab["id"]))
    )


def configured_vpas(db):
    return {
        v.strip().casefold()
        for v in [
            db.execute("SELECT vpa FROM settings WHERE id=1").fetchone()[0],
            *os.getenv("BP_ADAPTER_VPAS", "").split(","),
        ]
        if v.strip()
    }


def info(db, row):
    return {
        "ok": True,
        "intentId": row["id"],
        "tabId": row["tab"],
        "status": row["status"],
        "amountPaise": row["amount"],
        "tender": row["tender"],
        "paymentId": row["payment"],
        "documentIds": json.loads(row["result"] or "{}").get("documentIds", []),
        "qrDocumentId": row["qr_document"],
        "printQr": bool(row["print_qr"]),
        "qrPayload": (
            row["qr"]
            if row["tender"] == "upi"
            and row["status"] in ("pending", "submitted", "checking")
            and row["merchant"] == os.environ.get("BP_ADAPTER_MERCHANT")
            and row["qr"]
            and any(
                payee.casefold() in configured_vpas(db)
                for payee in parse_qs(urlsplit(row["qr"]).query).get("pa", [])
            )
            and still_payable(db, row)
            else None
        ),
    }


def intents(db, actor):
    if not db.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='provider_intents'"
    ).fetchone():
        return []
    rows = db.execute(
        "SELECT * FROM provider_intents WHERE actor=? OR ?='admin' ORDER BY created DESC LIMIT 150",
        (actor["user"], actor["role"]),
    )
    return [info(db, r) for r in rows]


def intent_command(db, actor, p):
    init(db)
    if p["action"] == "payment_resolve":
        return resolve(db, actor, p)
    merchant, _ = settings()
    if p["action"] == "payment_refresh":
        row = store.one(db, "SELECT * FROM provider_intents WHERE id=?", p.get("intentId"))
        store.require(
            row["actor"] == actor["user"] or actor["role"] == "admin", "Owner or admin required", 403
        )
        return info(db, row)
    tab = store.tabrow(db, p.get("tabId"))
    store.can_collect(actor, tab)
    tender = p.get("tender")
    store.require(tender in ("upi", "card"), "Choose card or UPI")
    amount = store.money(p.get("amountPaise"))
    due = store.amounts(db, tab)[2]
    store.require(amount <= due, "Amount exceeds outstanding balance", 409)
    print_qr = p.get("printQr", False)
    store.require(
        type(print_qr) is bool and (not print_qr or tender == "upi"), "Printable request requires UPI"
    )
    if tender == "upi":
        store.require(
            configured_vpas(db), "Configure approved merchant UPI address before requesting a QR", 503
        )
    reader = ""
    if tender == "card":
        reader = merchant_readers().get(actor["till"])
        store.require(
            reader and reader == p.get("readerId", reader),
            "Assign a reader to this till before taking card payments",
        )
    finalize = p.get("finalize", False)
    store.require(
        type(finalize) is bool
        and (not finalize or (tab["bill"] is None and amount == due and actor["user"] == tab["owner"])),
        "Final checkout requires full balance and tab owner",
    )
    store.require(
        not finalize or not active_game(db, tab["id"]), "End play before requesting final payment", 409
    )
    prior = db.execute(
        "SELECT id FROM provider_intents WHERE tab=? AND status IN ('pending','submitted','checking','review')",
        (tab["id"],),
    ).fetchone()
    store.require(not prior, "An existing request must be reconciled before starting another", 409)
    ident = store.uid("intent")
    if finalize:
        # Exercise stock, ownership, price and fiscal qualification before a real
        # card reader or QR can take money. Discard the trial bill, jobs and payment.
        db.execute("SAVEPOINT provider_preflight")
        try:
            store.run(
                db,
                actor,
                {
                    "action": "checkout",
                    "tabId": tab["id"],
                    "revision": tab["revision"],
                    "amountPaise": amount,
                    "tender": tender,
                    "verified": True,
                    "reference": ident,
                },
            )
        finally:
            db.execute("ROLLBACK TO provider_preflight")
            db.execute("RELEASE provider_preflight")
    db.execute(
        """INSERT INTO provider_intents(id,merchant,tab,bill,revision,actor,till,tender,amount,reader,finalize,status,created,opening_due,print_qr)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,'pending',?,?,?)""",
        (
            ident,
            merchant,
            tab["id"],
            tab["bill"],
            tab["revision"],
            actor["user"],
            actor["till"],
            tender,
            amount,
            reader,
            int(finalize),
            store.now(),
            due,
            int(print_qr),
        ),
    )
    return info(db, store.one(db, "SELECT * FROM provider_intents WHERE id=?", ident))


def sign(raw, secret):
    return hmac.new(secret, raw, hashlib.sha256).hexdigest()


def receive(db, raw, signature):
    merchant, secret = settings()
    store.require(isinstance(raw, bytes) and len(raw) <= 32_768, "Invalid event size")
    store.require(
        isinstance(signature, str) and hmac.compare_digest(sign(raw, secret), signature),
        "Invalid provider signature",
        403,
    )
    try:
        event = json.loads(raw)
    except (UnicodeError, ValueError):
        raise store.Problem("Invalid event JSON")
    store.require(isinstance(event, dict), "Invalid event")
    event_id = store.string(event.get("eventId"), 128)
    ref = store.string(event.get("reference", ""), 128, False)
    signed = store.digest(store.js(event))
    db.execute("BEGIN IMMEDIATE")
    try:
        init(db)
        prior = db.execute("SELECT * FROM provider_results WHERE event=?", (event_id,)).fetchone()
        if prior:
            store.require(prior["signature"] == signed, "Provider event identifier reused", 409)
            result = json.loads(prior["result"])
        else:
            result = apply(db, merchant, event, ref)
            db.execute("INSERT INTO provider_results VALUES(?,?,?)", (event_id, signed, store.js(result)))
            store.record(
                db,
                {
                    "action": "provider_result",
                    "event": event_id,
                    "intent": event.get("intentId"),
                    "reference": ref,
                    "result": result,
                    "documents": [
                        json.loads(store.one(db, "SELECT body FROM documents WHERE id=?", d)[0])
                        for d in result.get("documentIds", [])
                        + ([result["qrDocumentId"]] if result.get("qrDocumentId") else [])
                    ],
                },
            )
        db.commit()
        return result
    except BaseException:
        db.rollback()
        raise


def apply(db, merchant, event, ref):
    intent = db.execute(
        "SELECT * FROM provider_intents WHERE id=?", (store.string(event.get("intentId"), 128),)
    ).fetchone()
    state = event.get("status")
    store.require(state in ("pending", "approved", "declined", "cancelled"), "Unsupported provider status")

    def review(reason):
        details = {
            "reason": reason,
            "eventId": event["eventId"],
            "intentId": event["intentId"],
            "reference": ref,
            "amountPaise": event.get("amountPaise"),
            "currency": event.get("currency"),
            "tender": event.get("tender"),
            "merchant": event.get("merchant"),
            "providerStatus": state,
            "tabId": event.get("tabId"),
            "billId": event.get("billId"),
        }
        db.execute(
            "INSERT INTO exceptions VALUES(?,?,?)", (store.uid("case"), store.now(), store.js(details))
        )
        if intent and intent["status"] not in ("approved", "declined", "cancelled", "reconciled"):
            db.execute("UPDATE provider_intents SET status='review' WHERE id=?", (intent["id"],))
        return {"ok": True, "status": "review", "documentIds": []}

    if not intent:
        return review("Unknown payment request")
    if not (
        merchant == intent["merchant"] == event.get("merchant")
        and event.get("currency") == "INR"
        and type(event.get("amountPaise")) is int
        and event["amountPaise"] == intent["amount"]
        and event.get("tabId") == intent["tab"]
        and "billId" in event
        and event["billId"] == intent["bill"]
        and event.get("tender") == intent["tender"]
    ):
        return review("Merchant, currency, amount, tender or allocation target differs")
    if intent["status"] == "approved":
        prior = store.one(db, "SELECT * FROM payments WHERE id=?", intent["payment"])
        if state == "approved" and ref != prior["ref"]:
            return review("Another payment was received for a completed request")
        return info(db, intent)
    if intent["status"] in ("review", "declined", "cancelled", "reconciled"):
        if state == "approved":
            return review("Successful payment after request was closed or held for review")
        return info(db, intent)
    if state != "approved":
        if state == "pending" and "qrPayload" in event:
            uri = store.string(event["qrPayload"], 2048)
            url = urlsplit(uri)
            params = parse_qs(url.query)
            from decimal import Decimal, InvalidOperation

            try:
                valid_amount = (
                    len(params.get("am", [])) == 1 and Decimal(params["am"][0]) * 100 == intent["amount"]
                )
            except (InvalidOperation, ValueError):
                valid_amount = False
            if not (
                url.scheme == "upi"
                and url.netloc == "pay"
                and valid_amount
                and params.get("cu") == ["INR"]
                and len(params.get("pa", [])) == 1
                and params["pa"][0].casefold() in configured_vpas(db)
                and ("tr" not in params or params["tr"] == [intent["id"]])
                and intent["tender"] == "upi"
            ):
                return review("Invalid signed QR payload")
            if not still_payable(db, intent):
                return review("Balance or order changed before QR became available")
            if intent["qr"] and intent["qr"] != uri:
                return review("Provider changed an already issued QR")
            doc_id = intent["qr_document"]
            if intent["print_qr"] and not doc_id:
                tab = store.tabrow(db, intent["tab"])
                actor = {"user": intent["actor"], "till": intent["till"]}
                doc_id = store.document(
                    db,
                    actor,
                    tab,
                    "payment_request",
                    payment_request={
                        "intent_id": intent["id"],
                        "request_paise": intent["amount"],
                        "qr_payload": uri,
                    },
                )
            db.execute(
                "UPDATE provider_intents SET qr=?,qr_document=? WHERE id=?", (uri, doc_id, intent["id"])
            )
        if state in ("declined", "cancelled"):
            db.execute("UPDATE provider_intents SET status=? WHERE id=?", (state, intent["id"]))
        return info(db, store.one(db, "SELECT * FROM provider_intents WHERE id=?", intent["id"]))
    store.require(ref, "Missing confirmed transaction reference")
    try:
        captured = datetime.fromisoformat(str(event["capturedAt"]).replace("Z", "+00:00"))
        if captured.tzinfo is None:
            raise ValueError("Missing payment timezone")
        captured = captured.astimezone(timezone.utc)
    except (KeyError, ValueError):
        return review("Missing or invalid provider capture timestamp")
    if captured < datetime.fromisoformat(intent["created"]) - timedelta(
        minutes=5
    ) or captured > datetime.now(timezone.utc) + timedelta(minutes=5):
        return review("Capture timestamp outside eligible window")
    # Manual merchant verification and callback converge on the original payment.
    existing = db.execute(
        "SELECT * FROM payments WHERE tender=? AND ref=?", (intent["tender"], ref)
    ).fetchone()
    if existing:
        bound = db.execute(
            "SELECT id FROM provider_intents WHERE payment=? AND id<>?", (existing["id"], intent["id"])
        ).fetchone()
        if bound:
            return review("Payment reference already matched a different provider request")
        allocations = db.execute(
            "SELECT tab,amount FROM allocations WHERE payment=?", (existing["id"],)
        ).fetchall()
        if (
            len(allocations) != 1
            or allocations[0]["tab"] != intent["tab"]
            or existing["amount"] != intent["amount"]
        ):
            return review("Reference already recorded against a different sale or amount")
        result = {"paymentId": existing["id"], "documentIds": []}
    else:
        tab = store.tabrow(db, intent["tab"])
        if not still_payable(db, intent) or store.amounts(db, tab)[2] < intent["amount"]:
            return review("Sale changed or outstanding balance is smaller than payment")
        actor = {
            "user": intent["actor"],
            "role": store.one(db, "SELECT role FROM users WHERE name=?", intent["actor"])[0],
            "till": intent["till"],
        }
        if not (actor["user"] == tab["owner"] or (actor["role"] == "admin" and tab["bill"])):
            return review("Originating operator no longer has collection rights")
        if intent["finalize"] and store.amounts(db, tab)[2] != intent["amount"]:
            return review("Outstanding balance changed during checkout")
        db.execute("SAVEPOINT provider_booking")
        try:
            result = store.run(
                db,
                actor,
                {
                    "action": "checkout" if intent["finalize"] else "collect",
                    "tabId": tab["id"],
                    "revision": intent["revision"],
                    "tender": intent["tender"],
                    "amountPaise": intent["amount"],
                    "verified": True,
                    "reference": ref,
                },
            )
        except store.Problem as exc:
            db.execute("ROLLBACK TO provider_booking")
            return review("Merchant captured funds but venue booking requires review: " + str(exc))
        finally:
            db.execute("RELEASE provider_booking")
        # Preserve the actual capture business day across WAN recovery. The document and
        # audit retain local issue/ingestion time independently.
        db.execute(
            "UPDATE payments SET at=? WHERE id=?",
            (captured.isoformat(timespec="microseconds"), result["paymentId"]),
        )
    db.execute(
        "UPDATE provider_intents SET status='approved',payment=?,result=? WHERE id=?",
        (result["paymentId"], store.js(result), intent["id"]),
    )
    return info(db, store.one(db, "SELECT * FROM provider_intents WHERE id=?", intent["id"]))


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def sync_one(db, adapter, ident):
    """Persist dispatch before external I/O. On ambiguity, query by stable intent ID."""
    merchant, secret = settings()
    db.execute("BEGIN IMMEDIATE")
    try:
        init(db)
        row = store.one(db, "SELECT * FROM provider_intents WHERE id=?", ident)
        if row["status"] not in ("pending", "submitted", "checking"):
            db.commit()
            return info(db, row)
        first = row["status"] == "pending"
        if first and not still_payable(db, row):
            db.execute("UPDATE provider_intents SET status='cancelled' WHERE id=?", (ident,))
            store.record(
                db,
                {
                    "action": "unsubmitted_payment_request_cancelled",
                    "intent": ident,
                    "reason": "Balance changed before initiation",
                },
            )
            db.commit()
            return info(db, store.one(db, "SELECT * FROM provider_intents WHERE id=?", ident))
        db.execute("UPDATE provider_intents SET status='checking' WHERE id=?", (ident,))
        db.commit()
    except BaseException:
        db.rollback()
        raise
    payload = {
        "intentId": ident,
        "merchant": merchant,
        "amountPaise": row["amount"],
        "currency": "INR",
        "tender": row["tender"],
        "tabId": row["tab"],
        "billId": row["bill"],
        "readerId": row["reader"],
    }
    try:
        raw, signature = adapter("PUT" if first else "GET", ident, payload if first else None)
    except error.HTTPError as failure:
        if first or failure.code != 404:
            raise
        # The adapter contract guarantees idempotent PUT even if a delayed submit is in flight.
        raw, signature = adapter("PUT", ident, payload)
    return receive(db, raw, signature)


class HTTPAdapter:
    def __init__(self, url, secret):
        u = urlsplit(url)
        store.require(
            u.scheme == "https" and u.hostname and not (u.username or u.password or u.query or u.fragment),
            "Merchant adapter must use an HTTPS origin",
        )
        self.url = url.rstrip("/")
        self.secret = secret
        self.client = request.build_opener(
            NoRedirect(),
            request.ProxyHandler({}),
            request.HTTPSHandler(context=ssl.create_default_context(cafile=os.getenv("BP_ADAPTER_CA"))),
        )

    def __call__(self, method, ident, payload):
        body = store.js(payload).encode() if payload is not None else None
        nonce = store.now()
        path = "/v1/intents/" + ident
        headers = {
            "Content-Type": "application/json",
            "X-Venue-Timestamp": nonce,
            "X-Venue-Signature": sign(
                b"\n".join([method.encode(), path.encode(), nonce.encode(), body or b""]), self.secret
            ),
        }
        with self.client.open(
            request.Request(self.url + path, data=body, method=method, headers=headers), timeout=10
        ) as response:
            return response.read(32769), response.headers.get("X-Venue-Signature", "")


def main():
    parser = argparse.ArgumentParser(
        description="Poll a configured merchant adapter or send a signed synthetic test result"
    )
    parser.add_argument("--db", required=True)
    sub = parser.add_subparsers(dest="action", required=True)
    poll = sub.add_parser("poll")
    poll.add_argument("--once", action="store_true")
    sim = sub.add_parser("simulate")
    sim.add_argument("intent")
    sim.add_argument("status", choices=["approved", "declined", "cancelled", "pending"])
    sim.add_argument("--reference", default="")
    args = parser.parse_args()
    merchant, secret = settings()
    db = store.dbopen(args.db)
    init(db)
    if args.action == "simulate":
        store.require(
            os.getenv("BP_ADAPTER_SIMULATOR") == "test" and merchant.startswith("TEST-"),
            "Simulator requires explicit test mode and TEST- merchant",
        )
        row = store.one(db, "SELECT * FROM provider_intents WHERE id=?", args.intent)
        event = {
            "eventId": store.uid("simulation"),
            "intentId": args.intent,
            "merchant": merchant,
            "status": args.status,
            "reference": args.reference,
            "capturedAt": store.now(),
            "amountPaise": row["amount"],
            "currency": "INR",
            "tender": row["tender"],
            "tabId": row["tab"],
            "billId": row["bill"],
        }
        raw = store.js(event).encode()
        print(store.js(receive(db, raw, sign(raw, secret))))
    else:
        adapter = HTTPAdapter(os.environ.get("BP_ADAPTER_URL", ""), secret)
        while True:
            failed = False
            for row in db.execute(
                "SELECT id FROM provider_intents WHERE status IN ('pending','submitted','checking') ORDER BY created"
            ).fetchall():
                try:
                    sync_one(db, adapter, row["id"])
                except (OSError, ValueError, store.Problem) as exc:
                    failed = True
                    print("Provider lookup incomplete:", row["id"], type(exc).__name__, file=sys.stderr)
            if args.once:
                return int(failed)
            time.sleep(3)
    return 0


if __name__ == "__main__":
    sys.exit(main())
