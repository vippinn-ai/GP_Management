import tempfile
import threading
import unittest
from contextlib import closing
from http.server import ThreadingHTTPServer
from pathlib import Path
import sqlite3
import replicate
import reconcile
import store


class AccountingTest(unittest.TestCase):
    def test_fees_and_bank_difference(self):
        with tempfile.TemporaryDirectory() as tmp, closing(store.dbopen(":memory:")) as db:
            store.init(db)
            db.execute(
                "INSERT INTO payments VALUES(?,?,?,?,?,?,?)",
                ("p", "card", "T-99", 85000, "staff", "t1", store.now()),
            )
            provider = Path(tmp) / "provider.csv"
            provider.write_text(
                "entry_id,batch,kind,tender,reference,gross_paise,fee_paise,fee_tax_paise\n1,b,payment,card,T-99,85000,1000,180\n"
            )
            bank = Path(tmp) / "bank.csv"
            bank.write_text("bank_entry_id,batch,net_paise\n2,b,83820\n")
            d = store.day(store.now())
            result = reconcile.compare_payouts(db, d, d, provider, bank)
            self.assertEqual((result["paymentDifferences"], result["bankDifferences"]), ([], []))
            bank.write_text("bank_entry_id,batch,net_paise\n2,b,83000\n")
            self.assertEqual(
                reconcile.compare_payouts(db, d, d, provider, bank)["bankDifferences"][0][
                    "expectedBankPaise"
                ],
                83820,
            )

    def test_replica_resumes_and_refuses_divergent_history(self):
        with tempfile.TemporaryDirectory() as tmp, closing(store.dbopen(":memory:")) as db:
            target = Path(tmp) / "replica.db"
            store.init(db)
            with ThreadingHTTPServer(("127.0.0.1", 0), replicate.Receiver) as http:
                http.auth = b"Bearer local-only-fixture"
                http.db = target
                thread = threading.Thread(target=http.serve_forever, daemon=True)
                thread.start()
                try:
                    url = f"http://127.0.0.1:{http.server_port}/archive"
                    store.record(db, {"case": "first"})
                    self.assertEqual(replicate.replicate(db, url, "local-only-fixture")[0], 1)
                    store.record(db, {"case": "after outage"})
                    for _ in range(2):
                        self.assertEqual(replicate.replicate(db, url, "local-only-fixture")[0], 2)
                    with closing(sqlite3.connect(target)) as replica:
                        self.assertEqual(
                            replica.execute("SELECT COUNT(*) FROM replica_events").fetchone()[0], 2
                        )
                    with self.assertRaises(ValueError):
                        replicate.prepare(db, (2, "other history"))
                finally:
                    http.shutdown()
                    thread.join()
