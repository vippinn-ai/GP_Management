import copy
from contextlib import closing
import unittest
import fiscal
import store


class FiscalTest(unittest.TestCase):
    def test_qualification_and_immutable_issued_values(self):
        # Fictional rates, solely to test arithmetic and snapshot integrity.
        line = {"description": "Test service", "total_paise": 10500}
        detail = {
            "description": "Test service",
            "gross_paise": 10500,
            "taxable_paise": 10000,
            "classification": "TEST",
            "components": [
                {"name": "A", "basis_points": 250, "amount_paise": 250},
                {"name": "B", "basis_points": 250, "amount_paise": 250},
            ],
        }
        p = dict(
            scope="tax_inclusive_retail",
            issue_trigger="finalize_supply",
            legal_name="Fixture",
            registration="TEST",
            heading="Fixture document",
            reviewed_by="Fixture reviewer",
            approval_reference="Fixture evidence",
            address="Fixture",
            revision="A",
            items={"Test service": {"classification": "TEST", "components": {"A": 250, "B": 250}}},
            examples=[
                {
                    "name": "fixture",
                    "lines": [line],
                    "total_paise": 10500,
                    "expected": {"taxable_paise": 10000, "tax_paise": 500, "lines": [detail]},
                }
            ],
        )
        with closing(store.dbopen(":memory:")) as db:
            store.init(db)
            body = {"lines": [line], "total_paise": 10500}
            fiscal.attach(db, body, {}, "bill")
            self.assertNotIn("fiscal", body)
            fiscal.configure(db, p)
            fiscal.attach(db, body, {}, "bill")
            saved = copy.deepcopy(body["fiscal"])
            p.update(revision="B", address="Updated fixture")
            fiscal.configure(db, p)
            self.assertEqual(body["fiscal"], saved)
            with self.assertRaises(store.Problem):
                fiscal.attach(
                    db,
                    {"lines": [{"description": "unknown", "total_paise": 1}], "total_paise": 1},
                    {},
                    "bill",
                )
            with self.assertRaises(store.Problem):
                fiscal.attach(db, {}, {}, "sale_adjustment")
            p["examples"][0]["expected"]["tax_paise"] = 499
            with self.assertRaises(store.Problem):
                fiscal.qualify(p)
