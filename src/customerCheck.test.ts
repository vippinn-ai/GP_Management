import { describe, expect, it } from "vitest";
import { checkDues, checkRevision } from "./customerCheck";
import type { AppData, Bill, CheckoutState } from "./types";
import { sectionCheckout } from "./sectionPricing";

const order = {
  mode: "session",
  sessionId: "table",
  mutationId: "review",
  hoppedSessionIds: ["previous"],
  customerName: "Guest",
  customerPhone: "",
  paymentMode: "",
  collectMode: "",
  splitCashAmount: 0,
  splitUpiAmount: 0,
  collectAmount: 0,
  roundOffEnabled: true,
  lineDiscounts: {},
  sessionEndedAt: "2026-01-01T15:00:00Z",
  pendingSettlement: { billIds: ["A", "B"], paymentMode: "", cashAmount: 0, upiAmount: 0 }
} satisfies CheckoutState;
const bills = ["A", "B"].map(
  (id) => ({ id, billNumber: id, total: 80, amountDue: 80, amountPaid: 0, status: "pending" }) as Bill
);
const dates = { A: "2026-01-02", B: "2026-01-01" };
const priced = sectionCheckout([], {}, undefined, true, []);
const data = {
  sessions: [
    { id: "table", remoteRevision: "first" },
    { id: "previous", remoteRevision: "old" }
  ],
  customerTabs: []
} as unknown as AppData;
const key = (state: CheckoutState = order, source = data, balances = bills, actor = "cashier") =>
  checkRevision(source, state, priced, checkDues(balances, state, dates), actor, 1);

describe("reviewed customer check", () => {
  it("includes the full selected balances without tender and preserves approval for payment-only changes", () => {
    expect(checkDues(bills, order, dates).total).toBe(160);
    expect(key({ ...order, paymentMode: "cash" })).toBe(key());
    expect(
      key({ ...order, pendingSettlement: { ...order.pendingSettlement, paymentMode: "upi", upiAmount: 160 } })
    ).toBe(key());
    expect(
      key({ ...order, pendingSettlement: { ...order.pendingSettlement, paymentMode: "split", splitTotal: 160 } })
    ).toBe(key());
  });
  it("quotes a partial payment oldest first and refuses overcollection", () => {
    const partial: CheckoutState = {
      ...order,
      pendingSettlement: { ...order.pendingSettlement, paymentMode: "cash", cashAmount: 90 }
    };
    expect(checkDues(bills, partial, dates).rows.map((r) => r.amount)).toEqual([10, 80]);
    expect(key(partial)).not.toBe(key());
    expect(
      checkDues(bills, { ...partial, pendingSettlement: { ...partial.pendingSettlement!, cashAmount: 170 } }, dates)
        .error
    ).toBeTruthy();
  });
  it("invalidates concurrent source edits, including a linked game, and changes to previous dues", () => {
    for (const index of [0, 1]) {
      const changed = structuredClone(data);
      changed.sessions[index].remoteRevision = "other-till";
      expect(key(order, changed)).not.toBe(key());
    }
    expect(key(order, data, [bills[0], { ...bills[1], amountDue: 60, amountPaid: 20 }])).not.toBe(key());
    expect(key(order, data, bills, "other")).not.toBe(key());
  });
  it("invalidates a reopened order, timer, result or discount change even at equal totals", () => {
    for (const edit of [
      { mutationId: "reopened" },
      { sessionEndedAt: "2026-01-01T15:00:03Z" },
      { ltpOutcome: "lost" as const },
      { roundOffEnabled: false }
    ])
      expect(key({ ...order, ...edit })).not.toBe(key());
  });
});
