import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import provider
import store


class ProviderGate(unittest.TestCase):
    def setUp(self):
        cfg = patch.dict(
            os.environ,
            {
                "BP_ADAPTER_MERCHANT": "TEST-store",
                "BP_ADAPTER_SECRET": "a" * 32,
                "BP_ADAPTER_VPAS": "example@upi",
                "BP_ADAPTER_READERS": '{"desk":"reader-1"}',
            },
        )
        cfg.start()
        self.addCleanup(cfg.stop)
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.db = store.dbopen(Path(temp.name) / "ledger.sqlite")
        self.addCleanup(self.db.close)
        store.init(self.db)
        self.db.execute("INSERT INTO users VALUES('cashier','receptionist',x'00',x'00')")
        self.db.execute("INSERT INTO devices VALUES('desk','test')")
        self.actor = {"user": "cashier", "role": "receptionist", "till": "desk"}
        self.tab = self.cmd("open", customer="Guest")["tabId"]
        self.cmd(
            "lines",
            tabId=self.tab,
            revision=1,
            lines=[{"description": "Session", "quantity": 1, "unitPaise": 85000}],
        )

    def cmd(self, action, **details):
        return store.command(self.db, self.actor, {"id": store.uid("cmd"), "action": action, **details})

    def intent(self, tender="card", **details):
        return self.cmd("payment_request", tabId=self.tab, tender=tender, amountPaise=85000, **details)[
            "intentId"
        ]

    def event(self, ident, **details):
        e = {
            "intentId": ident,
            "eventId": store.uid("evt"),
            "merchant": "TEST-store",
            "tabId": self.tab,
            "billId": None,
            "tender": "card",
            "amountPaise": 85000,
            "currency": "INR",
            "status": "approved",
            "capturedAt": store.now(),
            "reference": "acquirer-0003",
            **details,
        }
        raw = store.js(e).encode()
        return raw, provider.sign(raw, provider.settings()[1])

    def test_provider_settles_issued_bill_and_replayed_notifications_add_no_copies(self):
        issue = self.cmd("issue", tabId=self.tab, revision=2)
        intent = self.intent()
        payload = self.event(intent, billId=issue["billId"])
        result = provider.receive(self.db, *payload)
        self.assertEqual(result["status"], "approved")
        provider.receive(self.db, *payload)
        provider.receive(self.db, *self.event(intent, billId=issue["billId"]))
        copies = self.db.execute(
            """SELECT json_extract(d.body,'$.kind'), j.copy
            FROM jobs j JOIN documents d ON d.id=j.doc ORDER BY j.seq"""
        )
        self.assertEqual(
            [tuple(row) for row in copies],
            [
                ("bill", "customer"),
                ("payment_receipt", "customer"),
                ("payment_receipt", "venue"),
                ("paid_bill", "venue"),
            ],
        )
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM payments").fetchone()[0], 1)

    def test_duplicate_requests_and_dual_confirmation_produce_one_pair(self):
        intent = self.intent(finalize=True)
        with self.assertRaises(store.Problem):
            self.intent()
        raw, signature = self.event(intent)
        with self.assertRaises(store.Problem):
            provider.receive(self.db, raw, "wrong")
        first = provider.receive(self.db, raw, signature)
        self.assertEqual(first, provider.receive(self.db, raw, signature))
        second = provider.receive(self.db, *self.event(intent))
        self.assertEqual(second["paymentId"], first["paymentId"])
        self.assertEqual(self.db.execute("select count(*) from bills").fetchone()[0], 1)
        self.assertEqual(self.db.execute("select count(*) from jobs").fetchone()[0], 2)
        self.assertEqual(self.db.execute("select count(*) from payments").fetchone()[0], 1)

    def test_same_merchant_reference_cannot_pay_two_partial_requests(self):
        def partial():
            return self.cmd("payment_request", tabId=self.tab, tender="card", amountPaise=20000)["intentId"]

        first = partial()
        provider.receive(self.db, *self.event(first, amountPaise=20000))
        second = partial()
        flagged = provider.receive(self.db, *self.event(second, amountPaise=20000))
        self.assertEqual(flagged["status"], "review")
        self.assertEqual(self.db.execute("SELECT SUM(amount) FROM payments").fetchone()[0], 20000)

    def test_fiscal_preflight_and_changed_approval_are_atomic(self):
        def install_unqualified_profile():
            self.db.execute("CREATE TABLE fiscal_settings(seq INTEGER PRIMARY KEY, profile TEXT)")
            self.db.execute("INSERT INTO fiscal_settings VALUES(1,?)", (store.js({"items": {}}),))

        intent = self.intent(finalize=True)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM bills").fetchone()[0], 0)
        install_unqualified_profile()
        result = provider.receive(self.db, *self.event(intent))
        self.assertEqual(result["status"], "review")
        for table in ("bills", "payments", "jobs"):
            self.assertEqual(self.db.execute("SELECT COUNT(*) FROM " + table).fetchone()[0], 0)
        case = provider.cases(self.db)[0]
        self.assertIn("classification", case["reason"])
        self.actor["role"] = "admin"
        self.cmd(
            "payment_resolve",
            caseId=case["caseId"],
            disposition="returned",
            evidenceReference="return-01",
            reason="Return verified",
        )
        with self.assertRaisesRegex(store.Problem, "classification"):
            self.intent(finalize=True)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM provider_intents").fetchone()[0], 1)

    def test_matches_manual_payment(self):
        intent = self.intent()
        manual = self.cmd(
            "collect",
            tabId=self.tab,
            amountPaise=85000,
            tender="card",
            reference="acquirer-0003",
            verified=True,
        )
        actual = provider.receive(self.db, *self.event(intent))
        self.assertEqual(actual["paymentId"], manual["paymentId"])
        self.assertEqual(actual["documentIds"], [])
        self.assertEqual(self.db.execute("select count(*) from jobs").fetchone()[0], 1)

    def test_provider_timestamp_preserves_collection_day_after_outage(self):
        intent = self.intent()
        self.db.execute(
            "UPDATE provider_intents SET created='2026-01-31T01:26:00+00:00' WHERE id=?", (intent,)
        )
        result = provider.receive(self.db, *self.event(intent, capturedAt="2026-01-31T01:29:59+00:00"))
        at = self.db.execute("SELECT at FROM payments WHERE id=?", (result["paymentId"],)).fetchone()[0]
        self.assertEqual(store.day(at), "2026-01-30")
        self.assertEqual(store.reports(self.db, "2026-01-30", "2026-01-30")["collectedPaise"], 85000)

    def test_adapter_timeout_recovers_by_status(self):
        intent = self.intent()
        calls = []

        def adapter(method, ident, body):
            calls.append(method)
            if method == "PUT":
                raise TimeoutError()
            return self.event(ident)

        with self.assertRaises(TimeoutError):
            provider.sync_one(self.db, adapter, intent)
        self.assertEqual(provider.sync_one(self.db, adapter, intent)["status"], "approved")
        self.assertEqual(calls, ["PUT", "GET"])

    def test_mismatch_is_reconciled_without_financial_write(self):
        intent = self.intent()
        result = provider.receive(self.db, *self.event(intent, currency="USD"))
        self.assertEqual(result["status"], "review")
        self.assertEqual(self.db.execute("select count(*) from exceptions").fetchone()[0], 1)
        self.assertEqual(self.db.execute("select count(*) from payments").fetchone()[0], 0)

    def test_admin_resolves_each_case_with_evidence_before_unlock(self):
        ident = self.intent()
        provider.receive(self.db, *self.event(ident, tender="upi"))
        provider.receive(self.db, *self.event(ident, tender="upi"))
        cases = provider.cases(self.db)
        args = {
            "disposition": "returned",
            "reason": "Merchant confirmed reversal",
            "evidenceReference": "merchant-rev-1",
        }
        with self.assertRaises(store.Problem):
            self.cmd("payment_resolve", caseId=cases[0]["caseId"], **args)
        self.actor["role"] = "admin"
        for index, case in enumerate(cases):
            self.cmd("payment_resolve", caseId=case["caseId"], **args)
            self.assertEqual(
                self.cmd("payment_refresh", intentId=ident)["status"],
                "review" if index == 0 else "reconciled",
            )
        self.assertTrue(self.intent())
        self.assertTrue(all(c["resolution"]["actor"] == "cashier" for c in provider.cases(self.db)))
        provider.receive(self.db, *self.event(ident))
        self.assertEqual(len(provider.cases(self.db)), 3)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM payments").fetchone()[0], 0)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM jobs").fetchone()[0], 0)

    def test_admin_can_only_link_exact_confirmed_payment(self):
        ident = self.intent()
        self.cmd(
            "lines",
            tabId=self.tab,
            revision=2,
            lines=[{"description": "Updated game", "quantity": 1, "unitPaise": 85000}],
        )
        provider.receive(self.db, *self.event(ident))
        case = provider.cases(self.db)[0]["caseId"]
        manual = self.cmd(
            "collect",
            tabId=self.tab,
            amountPaise=85000,
            tender="card",
            reference="acquirer-0003",
            verified=True,
        )
        self.actor["role"] = "admin"
        args = {
            "disposition": "matched_payment",
            "reason": "Settled on reader",
            "evidenceReference": "statement-002",
            "caseId": case,
        }
        with self.assertRaises(store.Problem):
            self.cmd("payment_resolve", paymentId="other", **args)
        self.cmd("payment_resolve", paymentId=manual["paymentId"], **args)
        self.assertEqual(self.cmd("payment_refresh", intentId=ident)["status"], "approved")
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM payments").fetchone()[0], 1)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM jobs").fetchone()[0], 1)

    def test_late_capture_after_other_tender_goes_to_review(self):
        intent = self.intent()
        self.cmd("collect", tabId=self.tab, amountPaise=85000, tender="cash", verified=True)
        self.assertEqual(provider.receive(self.db, *self.event(intent))["status"], "review")
        self.assertEqual(self.db.execute("select count(*) from payments").fetchone()[0], 1)

    def test_stale_qr_is_hidden_when_balance_changes_and_wrong_beneficiary_is_held(self):
        intent = self.intent(tender="upi")
        uri = "upi://pay?pa=example%40upi&am=850.00&cu=INR"
        provider.receive(self.db, *self.event(intent, tender="upi", status="pending", qrPayload=uri))
        self.cmd("collect", tabId=self.tab, amountPaise=100, tender="cash", verified=True)
        self.assertIsNone(self.cmd("payment_refresh", intentId=intent)["qrPayload"])
        result = provider.receive(
            self.db,
            *self.event(intent, tender="upi", status="pending", qrPayload=uri.replace("example", "wrong"))
        )
        self.assertEqual(result["status"], "review")

    def test_explicit_provider_qr_is_saved_and_printed_once(self):
        intent = self.intent(tender="upi", printQr=True)
        uri = "upi://pay?pa=example%40upi&am=850.00&cu=INR"
        fields = dict(tender="upi", status="pending", qrPayload=uri)
        first = provider.receive(self.db, *self.event(intent, **fields))
        second = provider.receive(self.db, *self.event(intent, **fields))
        self.assertEqual(first["qrDocumentId"], second["qrDocumentId"])
        self.assertEqual(self.db.execute("SELECT count(*) FROM jobs").fetchone()[0], 1)
        doc = store.one(self.db, "SELECT body FROM documents WHERE id=?", first["qrDocumentId"])[0]
        self.assertEqual(store.json.loads(doc)["request_paise"], 85000)
        self.assertEqual(store.json.loads(doc)["qr_payload"], uri)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM payments").fetchone()[0], 0)

    def test_withdrawn_payee_hides_screen_and_queued_qr(self):
        intent = self.intent(tender="upi", printQr=True)
        uri = "upi://pay?pa=example%40upi&am=850.00&cu=INR"
        issued = provider.receive(
            self.db, *self.event(intent, tender="upi", status="pending", qrPayload=uri)
        )
        doc = store.json.loads(
            store.one(self.db, "SELECT body FROM documents WHERE id=?", issued["qrDocumentId"])[0]
        )
        with patch.dict(os.environ, {"BP_ADAPTER_VPAS": "replacement@upi"}):
            self.assertIsNone(self.cmd("payment_refresh", intentId=intent)["qrPayload"])
            self.assertTrue(store.stale_print_qr(self.db, doc))

    def test_qr_amount_and_bill_match(self):
        intent = self.intent(tender="upi")
        uri = "upi://pay?pa=example%40upi&pn=Test&am=850.00&cu=INR"
        result = provider.receive(
            self.db, *self.event(intent, tender="upi", status="pending", qrPayload=uri)
        )
        self.assertEqual(result["qrPayload"], uri)
        bad = provider.receive(
            self.db,
            *self.event(intent, tender="upi", status="pending", qrPayload=uri.replace("850.00", "1.00"))
        )
        self.assertEqual(bad["status"], "review")


if __name__ == "__main__":
    unittest.main()
