import { beforeEach, describe, expect, it } from "vitest";
import { hasPendingFinancialSource, beginFinancialIntent, financialIntents, finishFinancialIntent, verifiedFinancialRows, requireFinancialRows, sameBalances, isDefinitiveFinancialFailure } from "./financialRecovery";
import type { FinancialAdjustmentPatch } from "./dataGateway/types";

const patch = (mutationId: string, bills: string[], userId = "cashier") => ({
  mutationId, userId, kind: "settlePendingBills", entityType: "bill_group", entityId: bills.join(","),
  bills: bills.map(id => ({ id }))
}) as FinancialAdjustmentPatch;

describe("unknown financial outcome", () => {
  beforeEach(() => localStorage.clear());
  it("retains the original identity across reload and blocks overlapping groups", () => {
    const pending = beginFinancialIntent(localStorage, "venue", patch("first", ["a","b"]));
    expect(financialIntents(localStorage, "venue", "cashier")).toEqual([pending]);
    expect(hasPendingFinancialSource(localStorage, "venue", "bill/b")).toBe(true);
    expect(hasPendingFinancialSource(localStorage, "venue", "session/b")).toBe(false);
    expect(() => beginFinancialIntent(localStorage, "venue", patch("new", ["b","c"]))).toThrow(/first/);
    expect(() => beginFinancialIntent(localStorage, "venue", patch("other", ["c"]))).not.toThrow();
    finishFinancialIntent(localStorage, pending);
    expect(financialIntents(localStorage, "venue", "cashier").map(row => row.id)).toEqual(["other"]);
  });
  it("isolates status lookup identities by actor and venue", () => {
    const p = patch("original", ["bill"]);
    beginFinancialIntent(localStorage, "A", p);
    expect(financialIntents(localStorage, "B", "cashier")).toEqual([]);
    expect(financialIntents(localStorage, "A", "other")).toEqual([]);
  });
});


it("verifies ledger scope, canonical new bill and payment evidence before releasing receipts", () => {
  const intent = { venue: "v", actor: "a", id: "m", kind: "commitCheckoutBill", entity: "session/s", sources: ["bill/b", "session/s"] };
  const raw = { organization_id: "v", mutation_id: "m", entity_type: "session", entity_id: "s", event_id: "e",
    changed_rows: { bills: ["b"], payments: ["p"], sessions: ["s"] }, bill_id: "b", bill_number: "B123",
    canonical_bill: { id: "b", billNumber: "B123", issuedByUserId: "a", lines: [{id:"l"}], total: 25, amountPaid: 25, amountDue: 0 },
    canonical_payments: [{ id: "p", billId: "b", amount: 25, receivedByUserId: "a" }] };
  expect(verifiedFinancialRows(intent, raw).sessionIds).toEqual(["s"]);
  for (const replacement of [{ organization_id: "other" }, { mutation_id: "other" }, { entity_type: "bill", entity_id: "b" },
    { event_id: null }, { canonical_payments: [] }, { bill_id: "bad" }, { changed_rows: { bills: [], payments: [] } }])
    expect(() => verifiedFinancialRows(intent, { ...raw, ...replacement })).toThrow();
  expect(() => requireFinancialRows(["b","previous"], [{id:"b"}])).toThrow();
});

it("holds ambiguous or replay errors and releases a proven rollback", () => {
  for (const code of [undefined, "ERR_NETWORK", "mutation_payload_mismatch", "duplicate_financial_row", "PGRST001"])
    expect(isDefinitiveFinancialFailure(code)).toBe(false);
  expect(isDefinitiveFinancialFailure("settlement_conflict")).toBe(true);
});

it("keeps an unresolved financial source blocked after changing cashiers", () => {
  localStorage.clear();
  beginFinancialIntent(localStorage, "v", patch("1", ["bill"]));
  expect(() => beginFinancialIntent(localStorage, "v", patch("2", ["bill"], "other"))).toThrow(/original operator/);
});

it("refuses to partially collect a group when one balance changed or disappeared", () => {
  const before = ["a","b"].map(id => ({ id, status:"pending", total:30, amountPaid:10, amountDue:20 })) as import("./types").Bill[];
  expect(sameBalances(["a","b"],before,before)).toBe(true);
  expect(sameBalances(["a","b"],before,before.slice(1))).toBe(false);
  expect(sameBalances(["a","b"],before,[before[0],{...before[1], amountDue:5}])).toBe(false);
});
