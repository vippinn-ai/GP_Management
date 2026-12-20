import type { Bill, BillPaymentMode, BillStatus, PaymentMode, SettlementDraft } from "./types";

export const PAYMENT_TOLERANCE = 0.01;

export interface PaymentRecord {
  mode: PaymentMode;
  amount: number;
}

export interface CheckoutPaymentResult {
  amountPaid: number;
  amountDue: number;
  status: BillStatus;
  paymentRecords: PaymentRecord[];
}

export interface SettlementResult {
  newAmountPaid: number;
  newAmountDue: number;
  newStatus: BillStatus;
  paymentRecords: PaymentRecord[];
  error: string | null;
}

export interface ReceivableSettlementAllocation {
  billId: string;
  amount: number;
  newAmountPaid: number;
  newAmountDue: number;
  newStatus: BillStatus;
  paymentRecords: PaymentRecord[];
}

export interface ReceivableSettlementResult {
  allocations: ReceivableSettlementAllocation[];
  settlementAmount: number;
  error: string | null;
}

/**
 * Returns a validation error message, or null if the payment inputs are valid.
 */
export const missingMethod = "Choose a payment method";

function splitError(cash: number, upi: number, total: number) {
  if (!(total > 0)) return "Enter a positive amount to collect.";
  const c = settlementPaise(cash);
  const u = settlementPaise(upi);
  if (!(c > 0 && u > 0)) return "Enter positive Cash and UPI amounts.";
  if (c + u !== settlementPaise(total)) return `Split amounts (₹${((c + u) / 100).toFixed(2)}) must equal the collection total (₹${total.toFixed(2)}).`;
  return null;
}

function settlementError(draft: SettlementDraft) {
  if (draft.paymentMode === "split") {
    return splitError(draft.cashAmount, draft.upiAmount, draft.splitTotal ?? 0);
  }
  return draft.paymentMode === "cash" || draft.paymentMode === "upi" ? null : missingMethod;
}

export function validateCheckoutPayment(
  paymentMode: BillPaymentMode | "",
  splitCashAmount: number,
  splitUpiAmount: number,
  collectAmount: number,
  total: number,
  collectMode: SettlementDraft["paymentMode"] = ""
): string | null {
  if (paymentMode === "cash" || paymentMode === "upi") return null;
  if (total === 0 && paymentMode === "split" && splitCashAmount === 0 && splitUpiAmount === 0) return null;
  if (paymentMode === "deferred") {
    if (!Number.isFinite(collectAmount)) return "Enter a valid upfront amount.";
    if (collectAmount < 0) return "Upfront amount cannot be negative.";
    if (settlementPaise(collectAmount) > settlementPaise(total)) return "Upfront amount cannot exceed the bill total.";
    if (!collectAmount || collectMode === "cash" || collectMode === "upi") return null;
    if (collectMode !== "split") return missingMethod;
    return splitError(splitCashAmount, splitUpiAmount, collectAmount);
  }
  return paymentMode === "split" ? splitError(splitCashAmount, splitUpiAmount, total) : missingMethod;
}

/**
 * Computes the bill's payment state and the payment records to create at checkout.
 * Assumes inputs have already been validated with validateCheckoutPayment.
 */
export function buildCheckoutPaymentResult(
  paymentMode: BillPaymentMode,
  splitCashAmount: number,
  splitUpiAmount: number,
  collectAmount: number,
  collectMode: SettlementDraft["paymentMode"],
  total: number
): CheckoutPaymentResult {
  const error = validateCheckoutPayment(paymentMode, splitCashAmount, splitUpiAmount, collectAmount, total, collectMode);
  if (total === 0 && !error) return { amountPaid: 0, amountDue: 0, status: "issued", paymentRecords: [] };
  if (error) throw new Error(error);
  const isDeferred = paymentMode === "deferred";
  const amountPaid = isDeferred ? collectAmount : total;
  const amountDue = Math.max(0, total - amountPaid);
  const status: BillStatus = amountDue > PAYMENT_TOLERANCE ? "pending" : "issued";

  const paymentRecords: PaymentRecord[] = [];
  if (paymentMode === "split" || (isDeferred && amountPaid > 0 && collectMode === "split")) {
    if (splitCashAmount > 0) paymentRecords.push({ mode: "cash", amount: splitCashAmount });
    if (splitUpiAmount > 0) paymentRecords.push({ mode: "upi", amount: splitUpiAmount });
  } else if (paymentMode === "deferred") {
    if (amountPaid > 0 && (collectMode === "cash" || collectMode === "upi")) paymentRecords.push({ mode: collectMode, amount: amountPaid });
  } else {
    if (total > 0) paymentRecords.push({ mode: paymentMode as PaymentMode, amount: total });
  }

  return { amountPaid, amountDue, status, paymentRecords };
}

// Metered charges can carry fractional paise. Round each bill exactly as it is
// presented on the receipt before adding selected dues or allocating tenders.
const paiseFormat = new Intl.NumberFormat("en-US", {
  useGrouping: false, minimumFractionDigits: 2, maximumFractionDigits: 2
});
function settlementPaise(rupees: number): number {
  if (!Number.isFinite(rupees) || rupees < 0) return NaN;
  const paise = Number(paiseFormat.format(rupees).replace(".", ""));
  return Number.isSafeInteger(paise) ? paise : NaN;
}

export function getSettlementDue(bills: Pick<Bill, "amountDue">[]): number {
  return bills.reduce((sum, bill) => sum + settlementPaise(bill.amountDue), 0) / 100;
}

export function getSettlementAmount(draft: SettlementDraft): number {
  if (!draft.paymentMode) return 0;
  const cash = draft.paymentMode === "upi" ? 0 : settlementPaise(draft.cashAmount);
  const upi = draft.paymentMode === "cash" ? 0 : settlementPaise(draft.upiAmount);
  return (cash + upi) / 100;
}

/**
 * Computes the result of applying a settlement payment to a pending bill.
 * Returns an error string on invalid input instead of throwing.
 * Operates on current bill state (not stale snapshots) — call this inside mutateAppData.
 */
export function computeSettlement(
  currentAmountPaid: number,
  currentAmountDue: number,
  total: number,
  draft: SettlementDraft
): SettlementResult {
  const settlementAmount = draft.paymentMode === "split" ? draft.cashAmount + draft.upiAmount
    : draft.paymentMode === "cash" ? draft.cashAmount : draft.upiAmount;
  // Base fields for error returns — computeSettlement is only called on pending bills so "pending" is always the unchanged status.
  const noChange = {
    newAmountPaid: currentAmountPaid,
    newAmountDue: currentAmountDue,
    newStatus: "pending" as BillStatus,
    paymentRecords: [] as PaymentRecord[],
  };

  const error = settlementError(draft);
  if (error) return { ...noChange, error };
  if (!Number.isFinite(settlementAmount) || settlementAmount <= 0) {
    return { ...noChange, error: "Settlement amount must be greater than zero." };
  }
  if (settlementAmount > currentAmountDue + PAYMENT_TOLERANCE) {
    return {
      ...noChange,
      error: `Settlement amount (₹${settlementAmount.toFixed(2)}) exceeds amount due (₹${currentAmountDue.toFixed(2)}).`
    };
  }

  const newAmountPaid = currentAmountPaid + settlementAmount;
  const newAmountDue = Math.max(0, total - newAmountPaid);
  const newStatus: BillStatus = newAmountDue < PAYMENT_TOLERANCE ? "issued" : "pending";

  const paymentRecords: PaymentRecord[] = [];
  if (draft.paymentMode === "split") {
    if (draft.cashAmount > 0) paymentRecords.push({ mode: "cash", amount: draft.cashAmount });
    if (draft.upiAmount > 0) paymentRecords.push({ mode: "upi", amount: draft.upiAmount });
  } else if (draft.paymentMode === "cash") {
    paymentRecords.push({ mode: "cash", amount: draft.cashAmount });
  } else {
    paymentRecords.push({ mode: "upi", amount: draft.upiAmount });
  }

  return { newAmountPaid, newAmountDue, newStatus, paymentRecords, error: null };
}

export function computeReceivableSettlement(
  bills: Bill[],
  draft: SettlementDraft,
  billBusinessDates: Record<string, string> = {},
  standaloneV2Adjustment = false
): ReceivableSettlementResult {
  const settlementAmount = getSettlementAmount(draft);
  const pendingBills = bills
    .filter((bill) => bill.status === "pending" && settlementPaise(bill.amountDue) > 0)
    .sort((left, right) => {
      const leftDate = billBusinessDates[left.id] ?? left.issuedAt;
      const rightDate = billBusinessDates[right.id] ?? right.issuedAt;
      if (leftDate !== rightDate) return leftDate.localeCompare(rightDate);
      return left.issuedAt.localeCompare(right.issuedAt);
    });
  const totalDue = getSettlementDue(pendingBills);

  const error = settlementError(draft);
  if (error) return { allocations: [], settlementAmount, error };
  if (pendingBills.length === 0) {
    return { allocations: [], settlementAmount, error: "No pending bills were selected." };
  }
  if (!Number.isFinite(settlementAmount) || settlementAmount <= 0) {
    return { allocations: [], settlementAmount, error: "Settlement amount must be greater than zero." };
  }
  if (settlementAmount > totalDue) {
    return {
      allocations: [],
      settlementAmount,
      error: `Settlement amount (₹${settlementAmount.toFixed(2)}) exceeds selected amount due (₹${totalDue.toFixed(2)}).`
    };
  }

  let remaining = settlementPaise(settlementAmount);
  let remainingCash = draft.paymentMode === "upi" ? 0 : settlementPaise(draft.cashAmount);
  const allocations: ReceivableSettlementAllocation[] = [];

  for (const bill of pendingBills) {
    if (remaining === 0) break;
    const due = settlementPaise(bill.amountDue);
    const allocated = Math.min(due, remaining);
    const cash = Math.min(remainingCash, allocated);
    const upi = allocated - cash;
    const paymentRecords: PaymentRecord[] = [];
    if (cash > 0) paymentRecords.push({ mode: "cash", amount: cash / 100 });
    if (upi > 0) paymentRecords.push({ mode: "upi", amount: upi / 100 });
    const newAmountDue = (due - allocated) / 100;
    // The installed standalone v2 adjustment requires a remaining due of
    // exactly one paisa to be marked issued. Preserve that paisa as collectible.
    if (standaloneV2Adjustment && due - allocated === 1) {
      return { allocations: [], settlementAmount, error: "This payment would leave ₹0.01 due. Enter the full amount or leave at least ₹0.02 due." };
    }
    allocations.push({
      billId: bill.id,
      amount: allocated / 100,
      newAmountPaid: (settlementPaise(bill.amountPaid) + allocated) / 100,
      newAmountDue,
      newStatus: newAmountDue === 0 ? "issued" : "pending",
      paymentRecords
    });
    remaining -= allocated;
    remainingCash -= cash;
  }

  return { allocations, settlementAmount, error: null };
}
