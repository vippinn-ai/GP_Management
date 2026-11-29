"""Opt-in, sample-qualified tax-inclusive retail bill profiles; no built-in tax rates."""

import argparse
from contextlib import closing
import json
from pathlib import Path
import sys
import store as s


def split_line(line, rule):
    gross = s.money(line["total_paise"], 0)
    rates = rule["components"]
    s.require(isinstance(rates, dict) and len(rates) <= 8, "Invalid fiscal components")
    for key, rate in rates.items():
        s.string(key, 40)
        s.require(type(rate) is int and 0 <= rate <= 10000, "Invalid component basis points")
    rate = sum(rates.values())
    # Round the taxable basis once per line; apportion pennies left after truncation
    # to the components with the largest fractional shares (name breaks a tie).
    base = (gross * 10000 + (10000 + rate) // 2) // (10000 + rate)
    tax = gross - base
    parts = {key: tax * bps // rate if rate else 0 for key, bps in rates.items()}
    if rate:
        for key in sorted(parts, key=lambda k: (-(tax * rates[k] % rate), k))[: tax - sum(parts.values())]:
            parts[key] += 1
    return {
        "description": line["description"],
        "classification": s.string(rule["classification"], 64),
        "taxable_paise": base,
        "gross_paise": gross,
        "components": [
            {"name": k, "basis_points": rates[k], "amount_paise": parts[k]} for k in sorted(rates)
        ],
    }


def snapshot(profile, lines, total):
    detail = []
    for line in lines:
        rule = profile["items"].get(line["description"])
        s.require(rule is not None, "Accountant classification missing for " + line["description"], 409)
        detail.append(split_line(line, rule))
    gross = sum(l["gross_paise"] for l in detail)
    s.require(gross == total, "Invoice total differs from approved fiscal lines", 409)
    taxable = sum(l["taxable_paise"] for l in detail)
    return {
        "heading": profile["heading"],
        "legal_name": profile["legal_name"],
        "registration": profile["registration"],
        "address": profile["address"],
        "profile_revision": profile["revision"],
        "lines": detail,
        "gross_paise": gross,
        "taxable_paise": taxable,
        "tax_paise": gross - taxable,
    }


def qualify(profile):
    for k in (
        "heading",
        "legal_name",
        "registration",
        "address",
        "revision",
        "reviewed_by",
        "approval_reference",
    ):
        s.string(profile[k], 300)
    s.require(
        profile.get("scope") == "tax_inclusive_retail"
        and profile.get("issue_trigger") == "finalize_supply",
        "Only finalization of inclusive retail sales is supported by this template",
    )
    s.require(isinstance(profile["examples"], list) and profile["examples"], "Accountant examples required")
    covered = set()
    for case in profile["examples"]:
        actual = snapshot(profile, case["lines"], case["total_paise"])
        expected = {k: actual[k] for k in ("taxable_paise", "tax_paise", "lines")}
        s.require(expected == case["expected"], "Fiscal example failed: " + case["name"])
        covered.update(l["description"] for l in case["lines"])
    s.require(covered == set(profile["items"]), "Every fiscal item requires example coverage")


def attach(db, body, tab, kind):
    if not db.execute("SELECT 1 FROM sqlite_master WHERE name='fiscal_settings'").fetchone():
        return
    row = db.execute("SELECT profile FROM fiscal_settings ORDER BY seq DESC LIMIT 1").fetchone()
    if not row:
        return
    if kind in ("sale_adjustment", "credit_note", "void", "replacement"):
        raise s.Problem(
            "This fiscal profile requires accountant-approved correction documents before changing billed sales",
            409,
        )
    if kind not in ("bill", "paid_bill"):
        return
    profile = json.loads(row[0])
    body["fiscal"] = snapshot(profile, body["lines"], body["total_paise"])


def configure(db, profile):
    qualify(profile)
    db.execute("BEGIN IMMEDIATE")
    try:
        db.execute(
            "CREATE TABLE IF NOT EXISTS fiscal_settings(seq INTEGER PRIMARY KEY, revision TEXT UNIQUE NOT NULL,profile TEXT NOT NULL)"
        )
        db.execute(
            "INSERT INTO fiscal_settings(revision,profile) VALUES(?,?)",
            (profile["revision"], s.js(profile)),
        )
        s.record(
            db,
            {
                "action": "fiscal_profile_configured",
                "revision": profile["revision"],
                "digest": s.digest(s.js(profile)),
                "approval": profile["approval_reference"],
            },
        )
        db.commit()
    except BaseException:
        db.rollback()
        raise


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("profile", type=Path)
    p.add_argument("--db", type=Path)
    args = p.parse_args()
    try:
        profile = json.loads(args.profile.read_text())
        qualify(profile)
        if args.db:
            s.require(args.db.is_file(), "Use a provisioned venue database")
            with closing(s.dbopen(args.db)) as db:
                configure(db, profile)
        print("All supplied accountant examples matched.")
    except (ValueError, KeyError, TypeError, s.Problem, OSError) as exc:
        sys.exit(str(exc))
