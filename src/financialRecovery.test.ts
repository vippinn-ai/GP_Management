import { beforeEach, describe, expect, it } from "vitest";
import { hasPendingFinancialSource, beginFinancialIntent, financialIntents, finishFinancialIntent, afterFinancialRows, verifiedFinancialRows, requireFinancialRows, isDefinitiveFinancialFailure } from "./financialRecovery";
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

it("returns before receipt reads finish and suppresses late receipts after an actor changes", async () => {
  let release!: (rows: string) => void;
  const rows = new Promise<string>(resolve => { release = resolve; });
  const printed: string[] = [];
  let sameViewer = true;
  expect(afterFinancialRows(rows, () => sameViewer, row => printed.push(row), () => printed.push("manual"))).toBeUndefined();
  expect(printed).toEqual([]);
  sameViewer = false; release("old receipt"); await rows;
  expect(printed).toEqual([]);
  afterFinancialRows(Promise.resolve(undefined), () => true, () => printed.push("old receipt"), () => printed.push("manual"));
  await Promise.resolve();
  expect(printed).toEqual(["manual"]);
});
