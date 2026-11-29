"""Format a canonical venue-service snapshot for a single GPOS80 copy."""

import re
from pathlib import Path
from datetime import datetime, timedelta, timezone
from decimal import Decimal

BRAND_LOGO = Path(__file__).resolve().parents[3] / "Branding" / "Logo.png"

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
    return f"INR {Decimal(paise) / 100:,.2f}"


def receipt(job):
    doc = job["document"]
    kind = doc["kind"]
    copy = job["copy"]
    if copy not in ("customer", "venue") or kind not in TITLES:
        raise ValueError("Unsupported document or copy")

    rows = []

    def add(label, value=None, style="normal"):
        rows.append({"text": text(label if value is None else f"{label}  {value}"), "style": style})

    if job["reprint"]:
        add("REPRINT", style="heading")
    add(copy.upper() + " COPY", style="heading")
    fiscal = doc.get("fiscal") if kind in ("bill", "paid_bill") else None
    add(fiscal["heading"] if fiscal else TITLES[kind], style="heading")
    if fiscal:
        add(fiscal["legal_name"])
        add(fiscal["address"])
        add("Registration", fiscal["registration"])
        add("Tax profile", fiscal["profile_revision"])
    if doc.get("bill_number") and (kind != "payment_receipt" or len(doc.get("allocations", [])) <= 1):
        add("Bill", doc["bill_number"])
    add("Document", doc["id"])
    issued = datetime.fromisoformat(doc["created_at"].replace("Z", "+00:00"))
    if issued.utcoffset() is None:
        raise ValueError("Document must record an offset-aware issue time")
    add("Issued", issued.astimezone(IST).strftime("%d %b %Y %H:%M:%S IST"))
    if copy == "venue":
        if doc.get("actor"):
            add("Operator", doc["actor"])
        if doc.get("till"):
            add("Counter", doc["till"])
        if doc.get("owner") and doc["owner"] != doc.get("actor"):
            add("Tab owner", doc["owner"])
    if job["reprint"]:
        add("Reprinted", datetime.now(IST).strftime("%d %b %Y %H:%M:%S IST"))
    if doc.get("customer"):
        add("Customer", doc["customer"])
    if kind == "running_check":
        add("Revision", doc["revision"])
    if kind not in ("payment_receipt", "refund_receipt", "sale_adjustment", "payment_request"):
        for line in doc["lines"]:
            add(line["description"])
            add(f'{line["quantity"]} x {amount(line["unit_paise"])}', amount(line["total_paise"]))
    if fiscal:
        for line in fiscal["lines"]:
            add(line["description"], line["classification"])
            add("Taxable", amount(line["taxable_paise"]))
            for component in line["components"]:
                name = component["name"]
                if "basis_points" in component:
                    name += f' ({Decimal(component["basis_points"])/100:g}%)'
                add(name, amount(component["amount_paise"]))
        add("Taxable subtotal", amount(fiscal["taxable_paise"]))
        add("Total tax", amount(fiscal["tax_paise"]))
        add("Total inclusive of tax", amount(fiscal["gross_paise"]), "emphasis")
    else:
        add("Total", amount(doc["total_paise"]), "emphasis")
    if kind == "payment_request":
        add("Requested payment", amount(doc["request_paise"]), "emphasis")
        add("Request", doc["intent_id"])
    elif kind == "refund_receipt":
        add("Refunded", amount(doc["received_paise"]), "emphasis")
    elif kind == "sale_adjustment":
        add("Sale credit", amount(doc["received_paise"]), "emphasis")
    elif doc.get("received_paise"):
        add("Received now", amount(doc["received_paise"]), "emphasis")
    if doc.get("tender") and not doc.get("tenders"):
        add("Method", str(doc["tender"]).upper())
    if doc.get("reference") and not doc.get("tenders"):
        add("Reason" if kind == "sale_adjustment" else "Reference", doc["reference"])
    add("Paid to date", amount(doc["paid_paise"]))
    add("Balance due", amount(doc["due_paise"]), "emphasis")
    for part in doc.get("tenders", []):
        add(text(part["tender"]).upper(), amount(part["amount_paise"]))
        if part.get("reference"):
            add("Reference", part["reference"])
    for allocation in doc.get("allocations", []):
        add(
            "Applied to " + text(allocation.get("billNumber") or allocation["tabId"]),
            amount(allocation["amountPaise"]),
        )
    if kind not in ("refund_receipt", "sale_adjustment"):
        add(
            "PAID" if doc["due_paise"] == 0 else "PART PAID" if doc["paid_paise"] > 0 else "UNPAID",
            style="emphasis",
        )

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
    return {"name": text(doc["id"]) + " " + copy, "rows": rows, "qr": qr}
