from contextlib import closing
import json
from pathlib import Path
import sqlite3
import unittest
from unittest.mock import patch
import gameplay
import store as s


class GamingLifecycle(unittest.TestCase):
    def setUp(self):
        self.db = s.dbopen(":memory:")
        s.init(self.db)
        self.actor = {"user": "owner", "role": "receptionist", "till": "gaming"}
        self.db.execute("INSERT INTO users VALUES('owner','receptionist',x'',x'')")
        self.db.execute("INSERT INTO devices VALUES('gaming','x')")
        self.tab = self.command("open", customer="Test guest")["tabId"]
        self.catalog = json.loads((Path(__file__).parent / "fixtures/game-catalog.json").read_text())

    def tearDown(self):
        self.db.close()

    def command(self, action, **p):
        if action != "open":
            p.update(tabId=self.tab, revision=s.tabrow(self.db, self.tab)["revision"])
        return s.command(self.db, self.actor, {"id": s.uid("test"), "action": action, **p})

    def test_pricing_helper_retains_unicode_item_names(self):
        item = dict(self.catalog["inventoryItems"][0], name="नींबू · ₹50")
        options = gameplay.evaluate({"op": "catalog", "items": [item]})
        self.assertEqual(next(row["name"] for row in options if row["id"] == item["id"]), item["name"])

    def test_hop_pause_price_and_stock_commit(self):
        gameplay.import_native(self.db, self.catalog, {"sessions": {}, "customerTabs": {}})

        def timed(at, op, **fields):
            with patch.object(s, "now", return_value="2026-11-29T" + at + "+05:30"):
                return self.command(op, **fields)

        timed("14:00:00", "game_start", stationId="qa-ps5", playMode="solo")
        timed("14:01:00", "game_item", itemId="qa-juice::variant::pair", quantity=2)
        with self.assertRaises(s.Problem):
            timed("14:10:00", "game_hop", stationId="qa-pool")
        timed("14:30:00", "game_hop", stationId="qa-pool", outcome="won")
        timed("14:45:00", "game_pause")
        timed("15:00:00", "game_resume")
        with self.assertRaises(s.Problem):
            timed("15:15:00", "issue")
        timed("15:15:00", "game_end", outcome="lost")
        # First session waived; 30 payable minutes at 180/h = 90, plus 2 pairs at 90 each.
        self.assertEqual(s.amounts(self.db, s.tabrow(self.db, self.tab))[0], 27000)
        first = timed("15:16:00", "issue")
        with self.assertRaises(s.Problem):
            timed("15:17:00", "issue")
        self.assertEqual(self.db.execute("SELECT qty FROM game_stock").fetchone()[0], 5)
        self.assertEqual(
            self.db.execute("SELECT qty FROM game_stock_sales WHERE bill=?", (first["billId"],)).fetchone()[
                0
            ],
            4,
        )

    def test_import_open_session_and_reservations(self):
        session = {
            "id": "live",
            "stationId": "qa-ps5",
            "stationNameSnapshot": "PS5 Station",
            "mode": "timed",
            "status": "paused",
            "playMode": "group",
            "ltpEligible": False,
            "startedAt": "2025-06-15T10:00:00Z",
            "pauseLogIds": ["pause"],
            "items": [],
            "pricingSnapshot": [self.catalog["pricingRules"][0]],
        }
        self.catalog["sessions"] = [session]
        self.catalog["sessionPauseLogs"] = [
            {"id": "pause", "sessionId": "live", "pausedAt": "2025-06-15T11:00:00Z"}
        ]
        self.catalog["customerTabs"] = [
            {
                "id": "native-food",
                "status": "open",
                "items": [
                    {
                        "id": "old",
                        "inventoryItemId": "qa-juice",
                        "name": "Reserved juice",
                        "quantity": 7,
                        "unitPrice": 45,
                        "addedAt": "2025-06-15T10:30:00Z",
                    }
                ],
            }
        ]
        with self.assertRaises(s.Problem):
            gameplay.import_native(
                self.db, self.catalog, {"sessions": {"live": self.tab}, "customerTabs": {}}
            )
        mapping = {"sessions": {"live": self.tab}, "customerTabs": {"native-food": self.tab}}
        gameplay.import_native(self.db, self.catalog, mapping)
        with self.assertRaises(s.Problem):
            self.command("game_item", itemId="qa-juice", quantity=3)
        self.assertEqual(self.db.execute("SELECT qty FROM game_stock").fetchone()[0], 9)
        self.command("game_end")
        self.assertEqual(s.amounts(self.db, s.tabrow(self.db, self.tab))[0], 43500)
        self.command("issue")
        self.assertEqual(self.db.execute("SELECT qty FROM game_stock").fetchone()[0], 2)

    def test_combo_discount_rejection_and_rounding(self):
        self.catalog["combos"] = [
            {
                "id": "bundle",
                "name": "Juice bundle",
                "type": "consumables",
                "active": True,
                "stationIds": [],
                "price": 89.49,
                "includedMinutes": 0,
                "fixedItems": [{"id": "f", "sellableOptionId": "qa-juice", "quantity": 2}],
                "choiceGroups": [],
            }
        ]
        gameplay.import_native(self.db, self.catalog, {"sessions": {}, "customerTabs": {}})
        self.command("game_combo", comboId="bundle", choices={})
        self.command("discount", type="percentage", value=1000, roundOff=True, reason="Promotion")
        self.assertEqual(s.amounts(self.db, s.tabrow(self.db, self.tab))[0], 8100)
        self.command("game_reject", reason="Guest cancelled package")
        self.assertEqual(s.amounts(self.db, s.tabrow(self.db, self.tab))[0], 0)
        self.assertEqual(self.db.execute("SELECT qty FROM game_stock").fetchone()[0], 9)
        self.assertEqual(self.db.execute("SELECT count(*) FROM game_rejections").fetchone()[0], 1)
