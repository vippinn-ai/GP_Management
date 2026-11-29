import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from receipt import receipt
from worker import Venue, drain_one, journal


def job(copy="customer", kind="bill", **fields):
    doc = dict(
        id="D85",
        kind=kind,
        bill_number="B85",
        created_at="2026-11-29T12:00:00Z",
        customer="Test",
        lines=[dict(description="Guest item", quantity=2, unit_paise=42500, total_paise=85000)],
        total_paise=85000,
        paid_paise=40000,
        due_paise=45000,
        received_paise=40000,
        tender="cash",
        reference=None,
        revision=1,
    )
    doc.update(fields)
    return dict(attempt_id=copy + "-a1", job_id="job-" + copy, copy=copy, reprint=False, document=doc)


class FakeVenue:
    def __init__(self, jobs):
        self.jobs = list(jobs)
        self.active = None
        self.outcomes = []

    def claim(self):
        if self.active:
            raise AssertionError("Worker claimed another copy before acknowledging its outcome")
        self.active = self.jobs.pop(0) if self.jobs else None
        return self.active

    def outcome(self, attempt, status, detail):
        self.outcomes.append((attempt, status))
        self.active = None


class WorkerTests(unittest.TestCase):
    def setUp(self):
        self.folder = TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.path = Path(self.folder.name) / "journal.sqlite"
        self.db = journal(self.path)
        self.addCleanup(lambda: self.db.close())

    def restart(self):
        self.db.close()
        self.db = journal(self.path)

    def test_pair_order_and_retry_when_ack_response_lost(self):
        venue = FakeVenue([job(), job("venue")])
        pages = []
        drain_one(self.db, venue, pages.append)
        with patch.object(venue, "outcome", side_effect=TimeoutError):
            with self.assertRaises(TimeoutError):
                drain_one(self.db, venue, pages.append)
        self.restart()
        while drain_one(self.db, venue, pages.append):
            pass
        self.assertEqual([p["rows"][0]["text"] for p in pages], ["CUSTOMER COPY", "VENUE COPY"])
        self.assertEqual([s for _, s in venue.outcomes], ["spooled", "spooled"])

    def test_crash_after_dispatch_is_uncertain_and_not_automatically_repeated(self):
        venue = FakeVenue([job()])
        with self.assertRaises(KeyboardInterrupt):
            drain_one(self.db, venue, lambda _: (_ for _ in ()).throw(KeyboardInterrupt()))
        self.restart()
        drain_one(self.db, venue, lambda _: self.fail("blind resend"))
        self.assertEqual(venue.outcomes, [("customer-a1", "uncertain")])

    def test_repeated_claim_never_resends_same_attempt(self):
        same = job()
        venue = FakeVenue([same, same])
        pages = []
        while drain_one(self.db, venue, pages.append):
            pass
        self.assertEqual(len(pages), 1)
        self.assertEqual(len(venue.outcomes), 2)

    def test_archived_amount_is_retained_and_obsolete_qr_suppressed(self):
        j = job(qr_payload="upi://pay?pa=mock%40upi&am=450.00&cu=INR")
        j["qr_obsolete"] = True
        page = receipt(j)
        self.assertEqual(page["qr"], [])
        self.assertIn("Balance due  INR 450.00", [r["text"] for r in page["rows"]])
        self.assertTrue(any("expired" in r["text"] for r in page["rows"]))

    def test_both_invoice_copies_render_retained_fictional_profile(self):
        fiscal = {
            "heading": "Test invoice",
            "legal_name": "Fictional business",
            "registration": "TEST-ONLY",
            "address": "Test Lane",
            "profile_revision": "test-1",
            "taxable_paise": 10000,
            "tax_paise": 500,
            "gross_paise": 10500,
            "lines": [
                {
                    "description": "Snack",
                    "classification": "TEST5",
                    "taxable_paise": 10000,
                    "components": [{"name": "Sample tax", "basis_points": 500, "amount_paise": 500}],
                }
            ],
        }
        for copy in ("customer", "venue"):
            rows = [
                r["text"]
                for r in receipt(
                    job(copy, "paid_bill", fiscal=fiscal, total_paise=10500, due_paise=0, paid_paise=10500)
                )["rows"]
            ]
            for expected in (
                "Test invoice",
                "Fictional business",
                "Registration  TEST-ONLY",
                "Test Lane",
                "Tax profile  test-1",
                "Snack  TEST5",
                "Taxable  INR 100.00",
                "Sample tax (5%)  INR 5.00",
                "Total tax  INR 5.00",
                "Total inclusive of tax  INR 105.00",
            ):
                self.assertIn(expected, rows)

    def test_render_payment_balance_and_marked_reprint(self):
        j = job("venue", "payment_receipt")
        j["reprint"] = True
        rows = [r["text"] for r in receipt(j)["rows"]]
        self.assertIn("REPRINT", rows)
        self.assertIn("Received now  INR 400.00", rows)
        self.assertIn("Balance due  INR 450.00", rows)
        self.assertNotIn("Guest item", rows)
        self.assertIn("PART PAID", rows)

    def test_adjustment_and_group_allocations_use_canonical_fields(self):
        card = receipt(job(kind="sale_adjustment", reference="Overcharge"))
        lines = [r["text"] for r in card["rows"]]
        self.assertIn("Sale credit  INR 400.00", lines)
        self.assertIn("Reason  Overcharge", lines)
        self.assertFalse(any("Received now" in s for s in lines))
        alloc = [
            {"tabId": "t1", "billNumber": "B1", "amountPaise": 15000},
            {"tabId": "t2", "billNumber": "B2", "amountPaise": 25000},
        ]
        lines = [r["text"] for r in receipt(job(kind="payment_receipt", allocations=alloc))["rows"]]
        self.assertIn("Applied to B1  INR 150.00", lines)
        self.assertIn("Applied to B2  INR 250.00", lines)
        self.assertFalse(any(s == "Bill  B85" for s in lines))

    def test_provider_request_has_its_own_amount_and_current_sale_keeps_bill_number(self):
        slip = receipt(job(kind="payment_request", request_paise=20000, intent_id="I100", lines=[]))
        self.assertIn("Requested payment  INR 200.00", [r["text"] for r in slip["rows"]])
        one = {"tabId": "t-old", "billNumber": "B-old", "amountPaise": 350}
        parts = [
            {"tender": "card", "amount_paise": 70000, "reference": "terminal-1"},
            {"tender": "cash", "amount_paise": 15700, "reference": ""},
        ]
        rows = [
            r["text"] for r in receipt(job(kind="paid_bill", allocations=[one, one], tenders=parts))["rows"]
        ]
        self.assertIn("Bill  B85", rows)
        self.assertIn("CARD  INR 700.00", rows)
        self.assertIn("CASH  INR 157.00", rows)

    def test_local_qr_only_on_customer_balance(self):
        try:
            import qrcode
        except ImportError:
            self.skipTest("QR dependency unavailable")
        for copy, due in [("customer", 45000), ("venue", 45000), ("customer", 0)]:
            qr = receipt(job(copy, qr_payload="FIXTURE A", due_paise=due))["qr"]
            self.assertEqual(bool(qr), copy == "customer" and due > 0)
            if qr:
                self.assertTrue(all(len(row) == len(qr) for row in qr))

    def test_device_credential_requires_tls_across_lan(self):
        with self.assertRaises(ValueError):
            Venue("http://192.168.0.20:9080", "test")


if __name__ == "__main__":
    unittest.main()
