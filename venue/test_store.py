import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
import legacy_archive
import import_opening
import server
import store as s


class LedgerTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.db = s.dbopen(Path(self.directory.name) / "venue.db")
        s.init(self.db)
        for name, role in [("a", "admin"), ("r", "receptionist"), ("other", "receptionist")]:
            self.db.execute("INSERT INTO users VALUES(?,?,?,?)", (name, role, b"", b""))
        self.db.execute("INSERT INTO devices VALUES('till','device')")
        self.actor = {"user": "r", "role": "receptionist", "till": "till"}
        self.admin = {"user": "a", "role": "admin", "till": "till"}
        self.line = {"description": "test", "unitPaise": 85000, "quantity": 1}

    def tearDown(self):
        self.db.close()
        self.directory.cleanup()

    def cmd(self, action, actor=None, **payload):
        return s.command(self.db, actor or self.actor, dict(id=s.uid("cmd"), action=action, **payload))

    def tab(self, name="V", key="account-1"):
        t = self.cmd("open", customer=name, customerKey=key)["tabId"]
        self.cmd("lines", tabId=t, revision=1, lines=[self.line])
        return t

    def bill(self, key="account-1"):
        return self.cmd("issue", tabId=self.tab(key=key), revision=2)["billId"]

    def report(self):
        return s.reports(self.db, "2000-01-01", "2099-01-01")

    def test_source_timestamp_precision_and_business_day(self):
        for digits in ("1", "12", "123", "1234", "02457", "000001"):
            for offset in ("Z", "+00:00", "+05:30"):
                with self.subTest(digits=digits, offset=offset):
                    at = "2026-10-09T12:59:01." + digits + offset
                    self.assertEqual(s.parse_timestamp(at).microsecond, int(digits.ljust(6, "0")))
        self.assertEqual(s.day("2026-10-09T01:29:59.99999Z"), "2026-10-08")
        self.assertEqual(s.day("2026-10-09T01:30:00Z"), "2026-10-09")
        for at in ("2026-10-09T12:59:01.02457", "2026-10-09T12:59:01.1234567Z"):
            with self.assertRaises(ValueError):
                s.parse_timestamp(at)

    def test_customer_only_until_settlement_and_no_second_invoice_number(self):
        import reconcile

        t = self.tab()

        def docs(result):
            return [
                json.loads(s.one(self.db, "SELECT body FROM documents WHERE id=?", d)[0])
                for d in result["documentIds"]
            ]

        (check,) = docs(self.cmd("check", tabId=t))
        self.assertEqual(check["print_copies"], ["customer"])
        self.cmd("discount", tabId=t, revision=2, type="amount", value=123, roundOff=True, reason="QA")
        issued = self.cmd("issue", tabId=t, revision=3)
        (original,) = docs(issued)
        self.assertEqual(
            (original["subtotal_paise"], original["discount_paise"], original["round_off_paise"]),
            (85000, 123, 23),
        )
        self.assertEqual(original["print_copies"], ["customer"])
        bill = issued["billId"]
        (advance,) = docs(self.cmd("collect", billId=bill, amountPaise=40000, tender="cash", verified=True))
        self.assertEqual(advance["print_copies"], ["customer"])
        command = dict(
            id=s.uid("cmd"), action="collect", billId=bill, amountPaise=44900, tender="upi", reference="merchant-qa", verified=True
        )
        settled = s.command(self.db, self.admin, command)
        self.assertEqual(s.command(self.db, self.admin, command), settled)
        receipt, venue = docs(settled)
        self.assertEqual(receipt["print_copies"], ["customer", "venue"])
        self.assertEqual(venue["print_copies"], ["venue"])
        self.assertEqual(
            (venue["bill_number"], venue["issued_document_id"], venue["settlement_of"], venue["lines"]),
            (original["bill_number"], original["id"], bill, original["lines"]),
        )
        self.assertEqual((venue["paid_paise"], venue["due_paise"], venue["received_paise"]), (84900, 0, 0))
        self.assertEqual(sorted((leg["tender"], leg["amount_paise"]) for leg in venue["tenders"]),
                         [("cash", 40000), ("upi", 44900)])
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM bills").fetchone()[0], 1)
        self.assertFalse(reconcile.check_ledger(self.db, "2000-01-01", "2099-01-01")["exceptions"])
        self.cmd(
            "refund",
            actor=self.admin,
            paymentId=settled["paymentId"],
            billId=bill,
            amountPaise=1000,
            reason="QA",
        )
        again = docs(self.cmd("collect", billId=bill, amountPaise=1000, tender="cash", verified=True))
        self.assertEqual([r["kind"] for r in again], ["payment_receipt"])

    def test_old_document_print_plan_survives_schema_initialization(self):
        import reconcile

        result = self.cmd(
            "checkout", tabId=self.tab(), revision=2, amountPaise=85000, tender="cash", verified=True
        )
        self.db.execute(
            "UPDATE documents SET body=json_remove(body,'$.print_copies') WHERE id=?",
            (result["documentIds"][0],),
        )
        before = tuple(tuple(r) for r in self.db.execute("SELECT * FROM jobs ORDER BY seq"))
        s.init(self.db)
        self.assertEqual(
            before, tuple(tuple(r) for r in self.db.execute("SELECT * FROM jobs ORDER BY seq"))
        )
        self.assertFalse(reconcile.check_ledger(self.db, "2000-01-01", "2099-01-01")["exceptions"])

    def test_split_and_old_dues_one_commit(self):
        old = self.bill()
        new = self.tab()
        result = self.cmd(
            "checkout",
            tabId=new,
            revision=2,
            amountPaise=95000,
            previousDues=[dict(billId=old, amountPaise=10000)],
            tenders=[
                dict(tender="cash", amountPaise=55000, verified=True),
                dict(tender="card", amountPaise=40000, reference="terminal-ref", verified=True),
            ],
        )
        self.assertEqual(len(result["paymentIds"]), 2)
        self.assertEqual(self.report()["byTender"], dict(cash=55000, upi=0, card=40000))
        self.assertEqual(self.report()["outstandingPaise"], 75000)
        doc = json.loads(
            s.one(self.db, "SELECT body FROM documents WHERE id=?", result["documentIds"][0])[0]
        )
        self.assertEqual((doc["total_paise"], doc["received_paise"], doc["due_paise"]), (85000, 95000, 0))
        self.assertEqual(doc["allocations"][0]["billId"], old)
        b = self.bill()
        with self.assertRaises(s.Problem):
            self.cmd(
                "collect",
                billId=b,
                amountPaise=100,
                tenders=[
                    dict(tender="cash", amountPaise=50, verified=True),
                    dict(tender="card", amountPaise=50, verified=True, reference="terminal-ref"),
                ],
            )
        self.assertEqual(self.report()["collectedPaise"], 95000)

    def test_group_requires_same_stable_identity(self):
        first = self.bill("100")
        second = self.bill("200")
        with self.assertRaises(s.Problem):
            self.cmd(
                "collect",
                allocations=[dict(billId=first, amountPaise=50), dict(billId=second, amountPaise=50)],
                amountPaise=100,
                tender="cash",
                verified=True,
            )
        self.assertEqual(self.report()["collectedPaise"], 0)

    def test_opening_replay_and_backup(self):
        batch = {
            "sourceVenue": "legacy",
            "cutoverAt": "2025-02-02T09:00:00+05:30",
            "tabs": [],
            "bills": [
                {
                    "id": "old",
                    "number": "LEGACY-17",
                    "issuedAt": "2025-02-01T06:00:00+05:30",
                    "owner": "r",
                    "customer": "R",
                    "totalPaise": 85000,
                    "paidPaise": 40000,
                    "duePaise": 45000,
                    "lines": [self.line],
                    "source": {"id": "old", "billNumber": "LEGACY-17"},
                }
            ],
        }
        self.assertFalse(import_opening.load(self.db, batch)["replayed"])
        self.assertTrue(import_opening.load(self.db, batch)["replayed"])
        self.assertEqual(self.report()["outstandingPaise"], 45000)
        self.assertEqual(self.report()["billedPaise"], 0)
        self.assertEqual(self.report()["collectedPaise"], 0)
        self.assertEqual(s.state(self.db)["bills"][0]["number"], "LEGACY-17")
        self.cmd("collect", actor=self.admin, billId="old", amountPaise=45000, tender="cash", verified=True)
        self.assertEqual(self.report()["outstandingPaise"], 0)
        with sqlite3.connect(":memory:") as backup:
            self.db.backup(backup)
            server.verify_store(backup)

    def test_due_dates_and_credit_reductions(self):
        t = self.tab()
        pay = self.cmd(
            "collect", tabId=t, amountPaise=40000, tender="upi", reference="bill-ref", verified=True
        )
        b = self.cmd("issue", tabId=t, revision=2)["billId"]
        self.cmd(
            "refund",
            actor=self.admin,
            paymentId=pay["paymentId"],
            amountPaise=10000,
            reason="Payment reversed",
        )
        self.cmd("sale_credit", actor=self.admin, billId=b, amountPaise=10000, reason="Item returned")
        r = self.report()
        self.assertEqual(
            (
                r["billedPaise"],
                r["collectedPaise"],
                r["refundPaise"],
                r["adjustmentsPaise"],
                r["outstandingPaise"],
            ),
            (85000, 40000, 10000, 10000, 45000),
        )

    def test_as_of_bizday_and_before_advances_allocate(self):
        t = self.tab()
        self.cmd("collect", tabId=t, amountPaise=1000, tender="cash", verified=True)
        self.cmd("issue", tabId=t, revision=2)
        self.db.execute("UPDATE payments SET at='2025-02-02T06:59:00+05:30'")
        self.db.execute("UPDATE bills SET at='2025-02-02T07:00:00+05:30'")
        r = s.reports(self.db, "2025-02-01", "2025-02-01")
        self.assertEqual(
            (r["advancePaise"], r["outstandingPaise"], r["collectedPaise"], r["billedPaise"]),
            (1000, 0, 1000, 0),
        )
        r = s.reports(self.db, "2025-02-02", "2025-02-02")
        self.assertEqual(
            (r["advancePaise"], r["outstandingPaise"], r["collectedPaise"], r["billedPaise"]),
            (0, 84000, 0, 85000),
        )

    def test_replace_transfers_historical_collection_and_void_requires_refund(self):
        original = self.bill()
        pay = self.cmd("collect", billId=original, tender="cash", amountPaise=85000, verified=True)
        self.assertTrue(pay["paymentId"])
        with self.assertRaises(s.Problem):
            self.cmd("void_bill", actor=self.admin, billId=original, reason="Mistake", returnStock=True)
        correction = self.tab()
        replaced = self.cmd(
            "replace_bill",
            actor=self.admin,
            billId=original,
            tabId=correction,
            revision=2,
            reason="Invoice correction",
            returnStock=True,
        )
        new = replaced["replacementBillId"]
        report = self.report()
        self.assertEqual(
            (
                report["collectedPaise"],
                report["refundPaise"],
                report["netBilledPaise"],
                report["outstandingPaise"],
            ),
            (85000, 0, 85000, 0),
        )
        self.cmd(
            "refund",
            actor=self.admin,
            billId=new,
            paymentId=pay["paymentId"],
            amountPaise=85000,
            reason="Merchant returned cash",
        )
        self.cmd("void_bill", actor=self.admin, billId=new, reason="Cancelled", returnStock=True)
        report = self.report()
        self.assertEqual(
            (
                report["collectedPaise"],
                report["refundPaise"],
                report["netBilledPaise"],
                report["outstandingPaise"],
            ),
            (85000, 85000, 0, 0),
        )

    def test_stale_due_guard_prevents_double_partial(self):
        b = self.bill()
        p = dict(billId=b, amountPaise=1000, tender="cash", verified=True, expectedDuePaise=85000)
        self.cmd("collect", **p)
        with self.assertRaises(s.Problem):
            self.cmd("collect", **p)

    def test_legacy_history_is_retrievable_immutable_and_separate_from_ledger(self):
        bill = dict(
            id="b-legacy",
            billNumber="OLD-27",
            customerName="Guest",
            total=123.45,
            issuedAt="2026-11-01T09:00:00+05:30",
            status="paid",
        )
        payment = dict(
            id="p-legacy",
            billId=bill["id"],
            mode="upi",
            amount=123.45,
            createdAt="2026-11-02T09:00:00+05:30",
        )
        data = dict(bills=[bill], payments=[payment])
        for _ in range(2):
            self.assertEqual(legacy_archive.import_native(self.db, data), dict(bill=1, payment=1))
        results = legacy_archive.search(self.db, "old-27", limit=1)
        self.assertEqual(results["records"][0]["amountPaise"], 12345)
        self.assertEqual(
            legacy_archive.search(self.db, "old-27", after=results["next"])["records"][0]["id"], bill["id"]
        )
        self.assertEqual(legacy_archive.search(self.db, "2026-11-02")["records"][0]["id"], payment["id"])
        self.assertEqual(legacy_archive.original(self.db, "payment", payment["id"])["record"], payment)
        with self.assertRaises(s.Problem):
            legacy_archive.import_native(self.db, dict(bills=[dict(bill, total=99)], payments=[]))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("DELETE FROM legacy_archive")
        report = self.report()
        self.assertEqual(
            (report["billedPaise"], report["collectedPaise"], report["outstandingPaise"]), (0, 0, 0)
        )

    def test_pricing_guards_and_historical_invoice_series(self):
        t = self.tab()
        with self.assertRaises(s.Problem):
            self.cmd(
                "checkout",
                tabId=t,
                revision=2,
                amountPaise=85000,
                expectedDuePaise=80000,
                tender="cash",
                verified=True,
            )
        self.assertEqual(self.report()["billedPaise"], 0)
        self.assertEqual(self.report()["collectedPaise"], 0)
        legacy = dict(id="archived-paid", billNumber="V26-000000001", status="paid", total=850)
        with self.assertRaises(s.Problem):
            legacy_archive.import_native(self.db, dict(bills=[legacy], payments=[]))
        self.assertEqual(legacy_archive.search(self.db, "")["records"], [])
