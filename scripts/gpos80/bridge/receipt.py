"""Format a canonical venue-service snapshot for a single GPOS80 copy."""

import re
from datetime import datetime, timedelta, timezone
from decimal import Decimal


IST = timezone(timedelta(hours=5, minutes=30))

TITLES = {
    "bill": "BILL",
    "paid_bill": "PAID BILL / RECEIPT",
    "running_check": "RUNNING CHECK",
    "payment_request": "UPI PAYMENT REQUEST",
    "payment_receipt": "PAYMENT RECEIPT",
    "refund_receipt": "REFUND RECEIPT",
    "sale_adjustment": "SALE ADJUSTMENT",
}
_CONTROL = re.compile(r"[\x00-\x1f\x7f]+")


def text(value):
    return _CONTROL.sub(" ", str(value)).strip()


def amount(paise):
    if type(paise) is not int:
        raise ValueError("Invalid monetary value in document")
    return f"Rs {Decimal(paise) / 100:,.2f}"


def local_time(stamp):
    issued = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
    if issued.utcoffset() is None:
        raise ValueError("Document must record an offset-aware time")
    return issued.astimezone(IST).strftime("%d %b %Y, %I:%M %p IST")


def receipt(job):
    doc = job["document"]
    kind = doc["kind"]
    copy = job["copy"]
    if copy not in ("customer", "venue") or kind not in TITLES:
        raise ValueError("Unsupported document or copy")

    customer_bill = copy == "customer" and kind in ("bill", "paid_bill", "running_check")
    rows = []

    def add(label, value=None, style="normal"):
        rows.append({"text": text(label if value is None else f"{label}: {value}"), "style": style})

    def columns(label, right, style="normal"):
        rows.append({"text": text(label), "right": text(right), "style": style})

    def divider():
        rows.append({"text": "", "style": "divider"})

    add(copy.upper() + " COPY", style="heading")
    if job["reprint"]:
        add("REPRINT", style="heading")
    add("BREAK PERFECT", style="brand")
    add("Billiards and Bar", style="contact")
    add("Unit No. 103, Plot No. 3,", style="contact")
    add("G3s Garg Trade Centre,", style="contact")
    add("Sector-11, Rohini", style="contact")
    add("www.breakperfectbilliardsandbar.com", style="contact")
    rows.append({"text": "", "style": "space"})
    fiscal = doc.get("fiscal") if kind in ("bill", "paid_bill") else None
    if fiscal or kind != "bill":
        heading = "BILL" if customer_bill and kind == "paid_bill" else TITLES[kind]
        add(fiscal["heading"] if fiscal else heading, style="emphasis")
    if fiscal:
        add(fiscal["legal_name"])
        add(fiscal["address"])
        add("Registration", fiscal["registration"])
        add("Tax profile", fiscal["profile_revision"])
    if doc.get("bill_number") and (kind != "payment_receipt" or len(doc.get("allocations", [])) <= 1):
        add("Bill", doc["bill_number"])
    add("Issued", local_time(doc.get("invoice_issued_at", doc["created_at"])))
    if doc.get("settlement_of") and not customer_bill:
        add("Settled", local_time(doc["created_at"]))
        if copy == "venue" and doc.get("issued_document_id"):
            add("Issued document", doc["issued_document_id"])
    if doc.get("customer"):
        add("Customer", doc["customer"])
    methods = list(dict.fromkeys(part["tender"].upper() for part in doc.get("tenders", [])))
    payment = (doc.get("tender") or "").upper()
    if doc.get("tender_incomplete"):
        payment = "METHOD UNAVAILABLE"
    elif methods:
        payment = methods[0] if len(methods) == 1 else "SPLIT (" + " + ".join(methods) + ")"
    elif kind in ("bill", "paid_bill") and doc["paid_paise"] > 0 and payment in ("", "DEFERRED"):
        payment = "METHOD UNAVAILABLE"
    elif kind == "bill" and doc["paid_paise"] == 0 and not payment:
        payment = "DEFERRED"
    if payment and not customer_bill:
        add("Payment", payment)
    if copy == "venue":
        if doc.get("actor"):
            add("Operator", doc["actor"])
        if doc.get("till"):
            add("Counter", doc["till"])
        if doc.get("owner") and doc["owner"] != doc.get("actor"):
            add("Tab owner", doc["owner"])
    if job["reprint"]:
        add("Reprinted", datetime.now(IST).strftime("%d %b %Y %H:%M:%S IST"))
    if kind == "running_check":
        add("Revision", doc["revision"])
    divider()
    if kind not in ("payment_receipt", "refund_receipt", "sale_adjustment", "payment_request"):
        columns("Item", "Amount", "emphasis")
        divider()
        for line in doc["lines"]:
            columns(line["description"], amount(line["total_paise"]), "item")
            add(f'{line["quantity"]} x {amount(line["unit_paise"])}', style="item")
        divider()
    if fiscal:
        for line in fiscal["lines"]:
            add(line["description"], line["classification"])
            columns("Taxable", amount(line["taxable_paise"]))
            for component in line["components"]:
                name = component["name"]
                if "basis_points" in component:
                    name += f' ({Decimal(component["basis_points"])/100:g}%)'
                columns(name, amount(component["amount_paise"]))
        columns("Taxable subtotal", amount(fiscal["taxable_paise"]))
        columns("Total tax", amount(fiscal["tax_paise"]))
        columns("Total inclusive of tax", amount(fiscal["gross_paise"]), "emphasis")
    else:
        for label, field in (
            ("Subtotal", "subtotal_paise"),
            ("Discount", "discount_paise"),
            ("Round off", "round_off_paise"),
        ):
            if field in doc:
                columns(label, amount(doc[field]))
        divider()
        columns("TOTAL", amount(doc["total_paise"]), "emphasis")
    if kind == "payment_request":
        columns("Requested payment", amount(doc["request_paise"]), "emphasis")
        add("Request", doc["intent_id"])
    elif kind == "refund_receipt":
        columns("Refunded", amount(doc["received_paise"]), "emphasis")
    elif kind == "sale_adjustment":
        columns("Sale credit", amount(doc["received_paise"]), "emphasis")
    elif doc.get("received_paise") and not customer_bill:
        columns("Received now", amount(doc["received_paise"]), "emphasis")
    if not customer_bill:
        if doc.get("reference") and not doc.get("tenders"):
            add("Reason" if kind == "sale_adjustment" else "Reference", doc["reference"])
        columns("Paid", amount(doc["paid_paise"]))
        columns("Balance due", amount(doc["due_paise"]), "emphasis")
        for part in doc.get("tenders", []):
            columns(text(part["tender"]).upper(), amount(part["amount_paise"]))
            if part.get("reference"):
                add("Reference", part["reference"])
        for allocation in doc.get("allocations", []):
            columns(
                "Applied to " + text(allocation.get("billNumber") or allocation["tabId"]),
                amount(allocation["amountPaise"]),
            )
        if kind not in ("refund_receipt", "sale_adjustment"):
            add(
                "PAID" if doc["due_paise"] == 0 else "PART PAID" if doc["paid_paise"] > 0 else "UNPAID",
                style="emphasis",
            )

    if copy == "venue" or kind not in ("bill", "paid_bill") or not doc.get("bill_number"):
        add("Document", doc["id"])
    qr = []
    if copy == "customer" and job.get("qr_obsolete"):
        add("Payment QR expired. Ask the cashier for the current balance.")
    elif copy == "customer" and doc["due_paise"] > 0 and doc.get("qr_payload") and kind != "refund_receipt":
        # The server supplies a validated, amount-specific payload. No online QR service.
        import qrcode

        code = qrcode.QRCode(border=4)
        code.add_data(doc["qr_payload"])
        code.make(fit=True)
        qr = ["".join("1" if cell else "0" for cell in row) for row in code.get_matrix()]
    divider()
    return {
        "name": text(doc["id"]) + " " + copy,
        "rows": rows,
        "qr": qr,
        "footer": "Thank you for visiting.",
    }
