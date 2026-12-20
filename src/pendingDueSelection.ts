import type { Bill, PendingSettlementDraft } from "./types";

export type PendingDueSelectionAction = "all" | "none" | { billId: string; checked: boolean };

export function updatePendingDueSelection(
  draft: PendingSettlementDraft,
  eligibleBills: Pick<Bill, "id" | "amountDue">[],
  action: PendingDueSelectionAction
): PendingSettlementDraft {
  const eligibleById = new Map(eligibleBills.map((bill) => [bill.id, bill]));
  const selected = new Set(draft.billIds);
  if (typeof action === "object") {
    if (action.checked) selected.add(action.billId);
    else selected.delete(action.billId);
  }
  const bills = Array.from(eligibleById.values()).filter(
    (bill) => action === "all" || (action !== "none" && selected.has(bill.id))
  );
  const billIds = bills.map((bill) => bill.id);
  const previous = new Set(draft.billIds);
  const sameSelection = billIds.length === draft.billIds.length && billIds.every((id) => previous.has(id));
  const needsTenderCleared = !billIds.length && (draft.cashAmount !== 0 || draft.upiAmount !== 0);
  if (sameSelection && !needsTenderCleared) return draft;
  return {
    ...draft, paymentMode: "", cashAmount: 0, upiAmount: 0, splitTotal: undefined,
    availableBillIds: draft.availableBillIds ?? draft.billIds,
    billIds
  };
}
