"""Freeze a stopped venue database at a verified archive digest for a controlled handoff."""

import argparse
import json
from pathlib import Path
import sqlite3


def ident(name):
    return '"' + name.replace('"', '""') + '"'


def freeze(db, expected):
    db.execute("BEGIN EXCLUSIVE")
    try:
        row = db.execute("SELECT seq,digest FROM events ORDER BY seq DESC LIMIT 1").fetchone()
        if not row or row[1] != expected:
            raise ValueError("Venue event cursor changed")
        if db.execute("SELECT 1 FROM sqlite_master WHERE name='provider_intents'").fetchone():
            if db.execute(
                "SELECT 1 FROM provider_intents WHERE status IN ('pending','submitted','checking','review') LIMIT 1"
            ).fetchone():
                raise ValueError("Reconcile existing provider requests before handoff")
        resolutions = db.execute("SELECT 1 FROM sqlite_master WHERE name='provider_resolutions'").fetchone()
        unresolved = (
            "SELECT 1 FROM exceptions e LEFT JOIN provider_resolutions r ON r.case_id=e.id WHERE r.case_id IS NULL LIMIT 1"
            if resolutions
            else "SELECT 1 FROM exceptions LIMIT 1"
        )
        if db.execute(unresolved).fetchone():
            raise ValueError("Resolve outstanding payment exceptions before handoff")
        if db.execute("SELECT 1 FROM jobs WHERE state IN ('dispatching','uncertain') LIMIT 1").fetchone():
            raise ValueError("Inspect and resolve in-flight printer copies before handoff")
        names = [
            r[0]
            for r in db.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
            )
        ]
        if not {"bills", "payments", "commands", "events"}.issubset(names):
            raise ValueError("Unrecognized writer")
        for table in names:
            for operation in ("insert", "update", "delete"):
                trigger = ident("bp_fenced_" + operation + "_" + table)
                db.execute(
                    "CREATE TRIGGER "
                    + trigger
                    + " BEFORE "
                    + operation
                    + " ON "
                    + ident(table)
                    + " BEGIN SELECT RAISE(ABORT,'Venue writer is fenced'); END"
                )
        db.commit()
        return {"seq": row[0], "digest": row[1], "fencedTables": names}
    except BaseException:
        db.rollback()
        raise


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("db", type=Path)
    p.add_argument("--expected-digest", required=True)
    a = p.parse_args()
    with sqlite3.connect(a.db.resolve().as_uri() + "?mode=rw", uri=True) as db:
        print(json.dumps(freeze(db, a.expected_digest), indent=2))
