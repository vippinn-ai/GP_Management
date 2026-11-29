"""Venue-owned game and catalog records projected with the existing BP Game pricing engine."""

import argparse
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import store as s

SCHEMA = """
CREATE TABLE IF NOT EXISTS game_combos(id TEXT PRIMARY KEY,body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS game_rejections(id TEXT PRIMARY KEY,tab TEXT NOT NULL,reason TEXT NOT NULL,actor TEXT NOT NULL,at TEXT NOT NULL,body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS game_imports(id INTEGER PRIMARY KEY CHECK(id=1),fingerprint TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS game_stations(id TEXT PRIMARY KEY,body TEXT NOT NULL,rules TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS game_stock(id TEXT PRIMARY KEY,body TEXT NOT NULL,qty INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS game_options(id TEXT PRIMARY KEY,body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS game_sessions(id TEXT PRIMARY KEY,tab TEXT NOT NULL REFERENCES tabs(id),station TEXT NOT NULL REFERENCES game_stations(id),status TEXT NOT NULL,body TEXT NOT NULL,pauses TEXT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS single_game_station ON game_sessions(station) WHERE status!='closed';
CREATE UNIQUE INDEX IF NOT EXISTS single_game_tab ON game_sessions(tab) WHERE status!='closed';
CREATE TABLE IF NOT EXISTS game_orders(tab TEXT PRIMARY KEY REFERENCES tabs(id),items TEXT NOT NULL,combos TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS game_quotes(tab TEXT PRIMARY KEY REFERENCES tabs(id),body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS game_stock_sales(bill TEXT REFERENCES bills(id),item TEXT REFERENCES game_stock(id),qty INTEGER NOT NULL,PRIMARY KEY(bill,item));
"""


def init(db):
    db.executescript(SCHEMA)


def evaluate(payload):
    bundle = Path(__file__).parent / ".build/game-pricing.cjs"
    s.require(bundle.is_file(), "Build the venue game pricing engine first", 503)
    try:
        run = subprocess.run(
            ["node", str(bundle)],
            input=s.js(payload),
            capture_output=True,
            encoding="utf-8",
            timeout=10,
            env={**os.environ, "TZ": "Asia/Kolkata"},
        )
        s.require(
            run.returncode == 0,
            "Game pricing rejected the source snapshot; inspect record before retrying",
            409,
        )
        return json.loads(run.stdout)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise s.Problem("Game pricing runtime unavailable", 503) from e


def state(db):
    stations = [json.loads(r[0]) for r in db.execute("SELECT body FROM game_stations ORDER BY id")]
    stock = {r["id"]: r for r in db.execute("SELECT * FROM game_stock")}
    inventory = []
    for row in db.execute("SELECT body FROM game_options ORDER BY id"):
        item = json.loads(row[0])
        item["stockQty"] = stock[item["itemId"]]["qty"]
        inventory.append(item)
    sessions = []
    for row in db.execute("SELECT * FROM game_sessions ORDER BY rowid DESC"):
        body = json.loads(row["body"])
        sessions.append(
            {
                "id": row["id"],
                "stationId": row["station"],
                "tabId": row["tab"],
                "status": row["status"],
                "ltpEligible": body["ltpEligible"],
                "playMode": body["playMode"],
                "startedAt": body["startedAt"],
                "endedAt": body.get("endedAt"),
            }
        )
    return {
        "stations": stations,
        "inventory": inventory,
        "sessions": sessions,
        "combos": [json.loads(r[0]) for r in db.execute("SELECT body FROM game_combos ORDER BY id")],
    }


def quote(db, tab, at):
    rows = db.execute("SELECT * FROM game_sessions WHERE tab=? ORDER BY rowid", (tab,)).fetchall()
    order = db.execute("SELECT items,combos FROM game_orders WHERE tab=?", (tab,)).fetchone()
    sessions = [json.loads(r["body"]) for r in rows]
    pauses = [p for r in rows for p in json.loads(r["pauses"])]
    return evaluate(
        {
            "op": "quote",
            "sessions": sessions,
            "pauses": pauses,
            "items": json.loads(order["items"]) if order else [],
            "combos": json.loads(order["combos"]) if order else [],
            "at": at,
        }
    )


def reprice(db, t, at):
    computed = quote(db, t["id"], at)
    manual = [l for l in json.loads(t["lines"]) if "gameSource" not in l and "priceAdjustment" not in l]
    lines = manual + computed["charges"]
    s.require(
        s.lines_total(lines) >= s.amounts(db, t)[1],
        "Adjusted game charge falls below the advances; reconcile first",
    )
    db.execute("UPDATE tabs SET lines=? WHERE id=?", (s.js(lines), t["id"]))
    import adjustments

    adjustments.refresh_discount(db, t["id"])
    db.execute("INSERT OR REPLACE INTO game_quotes VALUES(?,?)", (t["id"], s.js(computed)))
    return computed


def enabled(db, t):
    return db.execute("SELECT 1 FROM game_quotes WHERE tab=?", (t,)).fetchone() is not None


def stock_check(db):
    reserved = {}
    for row in db.execute(
        "SELECT q.body FROM game_quotes q JOIN tabs t ON t.id=q.tab WHERE t.bill IS NULL"
    ):
        for item, qty in json.loads(row[0])["stock"].items():
            s.require(
                type(qty) is int and qty >= 0,
                "Fractional or invalid stock units require reconciliation",
                409,
            )
            reserved[item] = reserved.get(item, 0) + qty
    for item, n in reserved.items():
        r = s.one(db, "SELECT qty,body FROM game_stock WHERE id=?", item)
        s.require(
            json.loads(r["body"])["isReusable"] or n <= r["qty"], "Insufficient unreserved inventory", 409
        )


def before_issue(db, t, at):
    if not enabled(db, t["id"]):
        return
    s.require(
        not db.execute(
            "SELECT 1 FROM game_sessions WHERE tab=? AND status!='closed'", (t["id"],)
        ).fetchone(),
        "End play and confirm the game outcome before issuing this bill",
        409,
    )
    reprice(db, t, at)
    stock_check(db)


def commit_sale(db, t, bill):
    if not enabled(db, t["id"]):
        return
    q = json.loads(s.one(db, "SELECT body FROM game_quotes WHERE tab=?", t["id"])[0])
    for item, n in q["stock"].items():
        r = s.one(db, "SELECT * FROM game_stock WHERE id=?", item)
        if not json.loads(r["body"])["isReusable"]:
            s.require(n <= r["qty"], "Insufficient inventory", 409)
            db.execute("UPDATE game_stock SET qty=qty-? WHERE id=?", (n, item))
            db.execute("INSERT INTO game_stock_sales VALUES(?,?,?)", (bill, item, n))
    for row in db.execute("SELECT id,body FROM game_sessions WHERE tab=?", (t["id"],)).fetchall():
        body = json.loads(row["body"])
        body.update(closedBillId=bill, closeDisposition="billed")
        db.execute("UPDATE game_sessions SET body=? WHERE id=?", (s.js(body), row["id"]))


def active(db, tab):
    rows = db.execute("SELECT * FROM game_sessions WHERE tab=? AND status!='closed'", (tab,)).fetchall()
    s.require(len(rows) == 1, "No active gaming session for this tab", 409)
    return rows[0]


def start(db, p, t, at, previous=None):
    station = s.one(db, "SELECT * FROM game_stations WHERE id=?", p.get("stationId"))
    spec = json.loads(station["body"])
    mode = p.get("playMode", previous["playMode"] if previous else None)
    s.require(mode in ("solo", "group") and spec["active"], "Choose an active station and play mode")
    rules = json.loads(station["rules"])
    s.require(spec["mode"] != "timed" or rules, "Station pricing rules required")
    ident = s.uid("session")
    links = previous.get("continuedFromSessionIds", []) + [previous["id"]] if previous else []
    body = {
        "id": ident,
        "stationId": station["id"],
        "stationNameSnapshot": spec["name"],
        "mode": spec["mode"],
        "startedAt": at,
        "status": "active",
        "customerName": t["customer"],
        "playMode": mode,
        "ltpEligible": bool(spec["ltpEnabled"] and mode == "solo"),
        "pricingSnapshot": rules,
        "items": [],
        "pauseLogIds": [],
        "continuedFromSessionIds": links,
    }
    db.execute(
        "INSERT INTO game_sessions VALUES(?,?,?,?,?,?)",
        (ident, t["id"], station["id"], "active", s.js(body), "[]"),
    )
    return ident


def run(db, a, p):
    action = p["action"]
    t = s.tabrow(db, p.get("tabId"))
    s.owner(a, t)
    s.check_rev(p, t)
    s.require(not t["bill"], "Tab already billed", 409)
    at = s.now()
    ident = None
    if action == "game_start":
        ident = start(db, p, t, at)
    elif action == "game_reject":
        reason = s.string(p.get("reason"))
        s.require(s.amounts(db, t)[1] == 0, "Reconcile confirmed advances before rejecting play", 409)
        sessions = db.execute("SELECT * FROM game_sessions WHERE tab=?", (t["id"],)).fetchall()
        order = db.execute("SELECT * FROM game_orders WHERE tab=?", (t["id"],)).fetchone()
        s.require(sessions or order, "No pending game charges or reservations")
        db.execute(
            "INSERT INTO game_rejections VALUES(?,?,?,?,?,?)",
            (
                s.uid("reject"),
                t["id"],
                reason,
                a["user"],
                at,
                s.js({"sessions": [dict(r) for r in sessions], "order": dict(order) if order else None}),
            ),
        )
        db.execute("DELETE FROM game_sessions WHERE tab=?", (t["id"],))
        db.execute("DELETE FROM game_orders WHERE tab=?", (t["id"],))
    elif action == "game_combo":
        combo = json.loads(s.one(db, "SELECT body FROM game_combos WHERE id=?", p.get("comboId"))[0])
        s.require(combo["active"], "Combo is unavailable")
        selection = p.get("choices", {})
        s.require(isinstance(selection, dict), "Invalid combo choices")
        for group in combo["choiceGroups"]:
            choices = selection.get(group["id"])
            s.require(
                isinstance(choices, list)
                and len(choices) == group["requiredQuantity"]
                and all(isinstance(v, str) for v in choices),
                "Select exact number of combo choices",
            )
        inventory = [json.loads(r[0]) for r in db.execute("SELECT body FROM game_stock")]
        app = evaluate({"op": "combo", "combo": combo, "inventory": inventory, "choices": selection})
        s.require(app, "Combo ingredients are unavailable")
        if combo.get("type", "game") == "game":
            row = active(db, t["id"])
            body = json.loads(row["body"])
            s.require(row["station"] in combo["stationIds"], "Combo is unavailable at this station")
            body.setdefault("comboApplications", []).append(app)
            db.execute("UPDATE game_sessions SET body=? WHERE id=?", (s.js(body), row["id"]))
        else:
            row = db.execute("SELECT items,combos FROM game_orders WHERE tab=?", (t["id"],)).fetchone()
            combos = json.loads(row[1]) if row else []
            combos.append(app)
            db.execute(
                "INSERT OR REPLACE INTO game_orders VALUES(?,?,?)",
                (t["id"], row[0] if row else "[]", s.js(combos)),
            )
    elif action == "game_item":
        qty = s.money(p.get("quantity"))
        s.require(qty <= 10000, "Quantity too large")
        option = json.loads(s.one(db, "SELECT body FROM game_options WHERE id=?", p.get("itemId"))[0])
        row = db.execute("SELECT items,combos FROM game_orders WHERE tab=?", (t["id"],)).fetchone()
        items = json.loads(row[0]) if row else []
        items.append(
            {
                "id": s.uid("item"),
                "inventoryItemId": option["itemId"],
                "name": option["name"],
                "quantity": qty,
                "unitPrice": option["unitPaise"] / 100,
                "addedAt": at,
                "stockUnitsPerSale": option["units"],
                "saleVariantId": option.get("variant"),
            }
        )
        db.execute(
            "INSERT OR REPLACE INTO game_orders VALUES(?,?,?)",
            (t["id"], s.js(items), row[1] if row else "[]"),
        )
    elif action in ("game_pause", "game_resume", "game_end", "game_hop"):
        row = active(db, t["id"])
        body = json.loads(row["body"])
        pauses = json.loads(row["pauses"])
        ident = row["id"]
        if action == "game_pause":
            s.require(body["status"] == "active", "Station already paused", 409)
            pause = {"id": s.uid("pause"), "sessionId": ident, "pausedAt": at}
            pauses.append(pause)
            body["pauseLogIds"].append(pause["id"])
            body["status"] = "paused"
        else:
            if action == "game_resume":
                s.require(body["status"] == "paused", "Station is not paused", 409)
            if body["status"] == "paused":
                pending = [v for v in pauses if not v.get("resumedAt")]
                s.require(len(pending) == 1, "Pause log requires reconciliation", 409)
                pending[0]["resumedAt"] = at
            body["status"] = "active" if action == "game_resume" else "closed"
            if action in ("game_hop", "game_end"):
                if body.get("ltpEligible") and body["playMode"] == "solo":
                    s.require(
                        p.get("outcome") in ("won", "lost"),
                        "Select the LTP result before moving or ending play",
                    )
                    body["ltpOutcome"] = p["outcome"]
                body["endedAt"] = at
                body["closeDisposition"] = "hopped" if action == "game_hop" else "awaiting_bill"
        db.execute(
            "UPDATE game_sessions SET status=?,body=?,pauses=? WHERE id=?",
            (body["status"], s.js(body), s.js(pauses), ident),
        )
        if action == "game_hop":
            s.require(p.get("stationId") != row["station"], "Choose a different station")
            ident = start(db, p, t, at, body)
    else:
        raise s.Problem("Unknown game command")
    reprice(db, t, at)
    stock_check(db)
    db.execute("UPDATE tabs SET revision=revision+1 WHERE id=?", (t["id"],))
    return {"ok": True, "tabId": t["id"], "sessionId": ident, "documentIds": []}


def import_native(db, data, mapping):
    """Mapping lists session/tab source IDs and their already-admitted owner-bound venue tab IDs."""
    for k in ("sessions", "sessionPauseLogs", "customerTabs", "inventoryItems", "stations", "pricingRules"):
        s.require(isinstance(data.get(k), list), "Missing native AppData " + k)
    existing = db.execute("SELECT fingerprint FROM game_imports").fetchone()
    fingerprint = s.digest(s.js([data, mapping]))
    if existing:
        s.require(existing[0] == fingerprint, "Existing game inventory import differs", 409)
        return {"replayed": True}
    db.execute("BEGIN IMMEDIATE")
    try:
        s.require(
            not db.execute("SELECT 1 FROM game_stock LIMIT 1").fetchone(), "Game catalog already exists"
        )
        active_sessions = [
            x
            for x in data["sessions"]
            if x["status"] != "closed"
            or (x.get("closeDisposition") == "hopped" and not x.get("closedBillId"))
        ]
        native_tabs = [x for x in data["customerTabs"] if x["status"] == "open"]
        s.require(
            set(mapping.get("sessions", {})) == {x["id"] for x in active_sessions},
            "Explicit mapping required for every open/unbilled session",
        )
        s.require(
            set(mapping.get("customerTabs", {})) == {x["id"] for x in native_tabs},
            "Explicit mapping required for every open customer tab",
        )
        for target in set(mapping["sessions"].values()) | set(mapping["customerTabs"].values()):
            t = s.tabrow(db, target)
            s.require(
                not t["bill"] and not json.loads(t["lines"]) and not s.amounts(db, t)[1],
                "Map only empty, owned venue tabs to avoid duplicate charges",
            )
        for c in data.get("combos", []):
            db.execute("INSERT INTO game_combos VALUES(?,?)", (c["id"], s.js(c)))
        for x in data["stations"]:
            s.string(x["id"])
            s.string(x["name"])
            s.require(x["mode"] in ("timed", "unit_sale"), "Invalid station mode")
            db.execute(
                "INSERT INTO game_stations VALUES(?,?,?)",
                (x["id"], s.js(x), s.js([r for r in data["pricingRules"] if r["stationId"] == x["id"]])),
            )
        for x in data["inventoryItems"]:
            s.money(x["stockQty"], 0)
            db.execute("INSERT INTO game_stock VALUES(?,?,?)", (x["id"], s.js(x), x["stockQty"]))
        for opt in evaluate({"op": "catalog", "items": data["inventoryItems"]}):
            s.money(opt["unitPaise"], 0)
            s.money(opt["units"])
            db.execute("INSERT INTO game_options VALUES(?,?)", (opt["id"], s.js(opt)))
        for x in active_sessions:
            tab = mapping["sessions"][x["id"]]
            for ancestor in x.get("continuedFromSessionIds", []):
                s.require(
                    mapping["sessions"].get(ancestor) == tab,
                    "All linked game hops must map to the same venue tab",
                )
            if x["status"] == "closed" and x["ltpEligible"] and x["playMode"] == "solo":
                s.require(
                    x.get("ltpOutcome") in ("won", "lost"), "Hopped LTP session missing prior outcome"
                )
            pauses = [v for v in data["sessionPauseLogs"] if v["sessionId"] == x["id"]]
            s.require(
                set(x["pauseLogIds"]) == {r["id"] for r in pauses}, "Missing or ambiguous pause records"
            )
            db.execute(
                "INSERT INTO game_sessions VALUES(?,?,?,?,?,?)",
                (x["id"], tab, x["stationId"], x["status"], s.js(x), s.js(pauses)),
            )
        for x in native_tabs:
            tab = mapping["customerTabs"][x["id"]]
            for ancestor in x.get("continuedFromSessionIds", []):
                s.require(
                    mapping["sessions"].get(ancestor) == tab,
                    "Tab/game continuation must preserve destination",
                )
            db.execute(
                "INSERT INTO game_orders VALUES(?,?,?)",
                (tab, s.js(x["items"]), s.js(x.get("comboApplications", []))),
            )
        for target in set(mapping["sessions"].values()) | set(mapping["customerTabs"].values()):
            reprice(db, s.tabrow(db, target), s.now())
            db.execute("UPDATE tabs SET revision=revision+1 WHERE id=?", (target,))
        stock_check(db)
        db.execute("INSERT INTO game_imports VALUES(1,?)", (fingerprint,))
        s.record(db, {"action": "game_import", "fingerprint": fingerprint, "mapping": mapping})
        db.commit()
        return {"replayed": False, "fingerprint": fingerprint}
    except BaseException:
        db.rollback()
        raise


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--db", required=True, type=Path)
    p.add_argument("--app-data", required=True, type=Path)
    p.add_argument("--mapping", required=True, type=Path)
    args = p.parse_args()
    try:
        with closing(s.dbopen(args.db)) as db:
            init(db)
            print(
                s.js(
                    import_native(
                        db, json.loads(args.app_data.read_text()), json.loads(args.mapping.read_text())
                    )
                )
            )
    except (OSError, ValueError, KeyError, TypeError, sqlite3.Error, s.Problem) as e:
        sys.exit(str(e))
