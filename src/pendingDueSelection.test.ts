import { describe, expect, it } from "vitest";
import { updatePendingDueSelection } from "./pendingDueSelection";
import type { PendingSettlementDraft } from "./types";

const dues = [
  { id: "oldest", amountDue: 1.005 },
  { id: "middle", amountDue: 20.99 },
  { id: "newest", amountDue: 2.005 }
];
const allIds = dues.map((bill) => bill.id);

function draft(paymentMode: PendingSettlementDraft["paymentMode"] = "split"): PendingSettlementDraft {
  return { availableBillIds: allIds, billIds: [...allIds], paymentMode, cashAmount: 4, upiAmount: 3 };
}

describe("previous dues checkout draft", () => {
  it.each(["cash", "upi", "split"] as const)("resets the %s tender only when selection changes", (mode) => {
    const initial = draft(mode);
    // Select all while all are selected must preserve a manually entered partial tender.
    expect(updatePendingDueSelection(initial, dues, "all")).toEqual(initial);
    const cleared = updatePendingDueSelection(initial, dues, "none");
    expect(cleared).toEqual({ ...initial, billIds: [], paymentMode: "", cashAmount: 0, upiAmount: 0 });
    const single = updatePendingDueSelection(cleared, dues, { billId: "newest", checked: true });
    const pair = updatePendingDueSelection(single, dues, { billId: "oldest", checked: true });
    expect([...pair.billIds].sort()).toEqual(["newest", "oldest"]);
    expect(pair.paymentMode).toBe("");
    expect(pair.cashAmount).toBe(0);
    expect(pair.upiAmount).toBe(0);
    const restored = updatePendingDueSelection(pair, dues, "all");
    expect(restored.billIds).toEqual(allIds);
    const removed = updatePendingDueSelection(restored, dues, { billId: "middle", checked: false });
    expect([...removed.billIds].sort()).toEqual(["newest", "oldest"]);
    expect(removed.cashAmount + removed.upiAmount).toBe(0);
    expect(initial.billIds).toEqual(allIds);
    expect(cleared.billIds).toEqual([]);
  });

  it("clears a manually entered amount even if Deselect all is pressed with no bills checked", () => {
    const empty = { ...draft(), billIds: [], cashAmount: 2, upiAmount: 3 };
    const cleared = updatePendingDueSelection(empty, dues, "none");
    expect(cleared).toEqual({ ...empty, paymentMode: "", cashAmount: 0, upiAmount: 0 });
  });

  it("selects only currently eligible bills when an available bill has since been settled", () => {
    const current = dues.filter((bill) => bill.id !== "oldest");
    const next = updatePendingDueSelection(draft(), current, "all");
    expect(next.billIds).toEqual(["middle", "newest"]);
    expect(next.cashAmount).toBe(0);
    expect(next.upiAmount).toBe(0);
  });

  it("retains the original choices after clearing a draft that only stored selected IDs", () => {
    const original = draft();
    delete original.availableBillIds;
    const next = updatePendingDueSelection(original, dues, "none");
    expect(next.billIds).toEqual([]);
    expect(next.availableBillIds).toEqual(allIds);
  });
});
