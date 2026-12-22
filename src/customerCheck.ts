import { computeReceivableSettlement, getSettlementDue } from "./billing";
import type { AppData, Bill, CheckoutState, DraftBillLine, DraftLineDiscountMap } from "./types";
import type { sectionCheckout } from "./sectionPricing";

export type CheckPricing = ReturnType<typeof sectionCheckout>;

// Until a collection amount is entered, include every selected balance.
// Once a partial amount is entered, use the same oldest-first allocation as issue.
export function checkDues(bills: Bill[], state: CheckoutState, dates: Record<string, string>) {
  const draft = state.pendingSettlement;
  // Split tender details can be entered after presentation. The selected
  // balance is still the quote until a different split total is requested.
  const fullSplit = draft?.paymentMode === "split" && draft.splitTotal === getSettlementDue(bills);
  const result =
    draft?.paymentMode && bills.length && !fullSplit ? computeReceivableSettlement(bills, draft, dates) : null;
  return {
    error: result?.error,
    total: result?.settlementAmount ?? getSettlementDue(bills),
    rows: bills.map((b) => ({
      id: b.id,
      number: b.billNumber,
      paid: b.amountPaid,
      due: b.amountDue,
      amount: result ? (result.allocations.find((a) => a.billId === b.id)?.amount ?? 0) : b.amountDue
    }))
  };
}

export function checkRevision(
  data: AppData,
  state: CheckoutState,
  priced: CheckPricing,
  dues: ReturnType<typeof checkDues>,
  actor: string,
  taxRevision: unknown
) {
  const sessions = [state.sessionId, ...(state.hoppedSessionIds ?? [])]
    .filter(Boolean)
    .map((id) => data.sessions.find((s) => s.id === id));
  const tab = state.customerTabId ? data.customerTabs.find((t) => t.id === state.customerTabId) : undefined;
  return JSON.stringify([
    actor,
    state.mutationId,
    data.businessProfile,
    taxRevision,
    sessions,
    tab,
    state.customerId,
    state.customerName,
    state.customerPhone,
    state.sessionStartedAt,
    state.sessionEndedAt,
    state.ltpOutcome,
    state.hoppedLtpOutcomes,
    state.roundOffEnabled,
    state.lineDiscounts,
    state.sectionDiscounts,
    state.billDiscount,
    state.receiptSectionOverrides,
    priced,
    dues.rows
  ]);
}

export function checkInputError(
  state: CheckoutState,
  priced: CheckPricing,
  lines: DraftBillLine[],
  discounts: DraftLineDiscountMap
) {
  if (state.mode === "session") {
    const start = Date.parse(state.sessionStartedAt ?? "");
    const end = Date.parse(state.sessionEndedAt ?? state.closedAt ?? "");
    if (!Number.isFinite(start) || !Number.isFinite(end)) return "Enter a valid session start and end time.";
    if (start > end) return "Session start time cannot be later than end time.";
    if (end > Date.now()) return "Session end time cannot be in the future.";
  }
  const sections = Object.values(priced.sectionPricing.sectionDiscounts);
  if ([...sections, state.billDiscount].some((d) => d?.type === "percentage" && d.value > 100))
    return "Percentage discounts must be between 0 and 100.";
  if (sections.some((d) => d && !d.reason.trim())) return "Enter a reason for each section discount.";
  for (const line of lines) {
    const d = discounts[line.id];
    if (d && d.value > 0 && !d.reason.trim()) return "Every applied line discount needs a reason.";
  }
  const bill = state.billDiscount;
  if (bill && bill.value > 0 && !bill.reason.trim()) return "Bill discount reason is required.";
  return null;
}
