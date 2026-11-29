import type { GameState } from "./gaming";
export type Mode = "present_first" | "on_payment";
export type Tender = "cash" | "upi" | "card";
export type Line = {
  description: string;
  quantity: number;
  unitPaise: number;
  gameSource?: string;
  priceAdjustment?: string;
};
export type Tab = {
  id: string;
  customer: string;
  table: string;
  owner: string;
  mode: Mode;
  revision: number;
  lines: Line[];
  status: string;
  priceAdjustment?: {
    type: "amount" | "percentage";
    value: number;
    roundOff: boolean;
    targetLine?: string;
    reason: string;
  } | null;
  occupied: boolean;
  totalPaise: number;
  paidPaise: number;
  duePaise: number;
  billId?: string;
  customerKey?: string;
  payment_uri?: string;
};
export type Bill = {
  id: string;
  number: string;
  tabId: string;
  customer: string;
  owner: string;
  issuedAt: string;
  totalPaise: number;
  paidPaise: number;
  duePaise: number;
  status: string;
  dueDate?: string;
  creditApprovedBy?: string;
  customerKey?: string;
  payment_uri?: string;
};
export type Doc = {
  id: string;
  kind: string;
  bill_number?: string;
  customer: string;
  created_at: string;
  lines: { description: string; quantity: number; unit_paise: number; total_paise: number }[];
  total_paise: number;
  paid_paise: number;
  due_paise: number;
  received_paise: number;
  tender?: string;
  tender_incomplete?: boolean;
  tenders?: { payment_id: string; tender: Tender; amount_paise: number }[];
  reference?: string;
  revision?: number;
  payment_uri?: string;
};
export type Job = { id: string; documentId: string; till: string; copy: string; state: string; reprint: boolean };
export type Payment = {
  id: string;
  tender: Tender;
  amountPaise: number;
  refundedPaise: number;
  reference?: string;
  actor: string;
  till: string;
  createdAt: string;
};
export type Intent = {
  intentId: string;
  tabId: string;
  tender: Tender;
  amountPaise: number;
  status: string;
  qrPayload?: string;
};
export type State = {
  gameplay?: GameState;
  version: number;
  provider?: { enabled: boolean; readers: Record<string, string> };
  intents?: Intent[];
  mode: Mode;
  tabs: Tab[];
  bills: Bill[];
  payments: Payment[];
  documents: Doc[];
  jobs: Job[];
  reconciliation: unknown[];
};
export type Session = { token: string; user: { username: string; role: string }; till: string };
export type Report = {
  legacyCutoverDay?: string;
  includesPartialLegacyPeriod?: boolean;
  shifts: {
    businessDate: string;
    till: string;
    actor: string;
    collections: Record<Tender, number>;
    refunds: Record<Tender, number>;
  }[];
  adjustmentsPaise: number;
  netBilledPaise: number;
  billedPaise: number;
  collectedPaise: number;
  refundPaise: number;
  outstandingPaise: number;
  advancePaise: number;
  byTender: Record<Tender, number>;
};
export type Command = { id: string; action: string; [key: string]: unknown };
export const money = (paise: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(paise / 100);
export function paise(text: string) {
  if (!/^\d+(\.\d{1,2})?$/.test(text.trim())) throw new Error("Enter a rupee amount with up to two decimal places.");
  const [whole, fraction = ""] = text.trim().split(".");
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(amount)) throw new Error("Amount is too large.");
  return amount;
}
export class RequestError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}
export async function api<T>(path: string, token?: string, body?: unknown): Promise<T> {
  const response = await fetch("/api/" + path, {
    method: body === undefined ? "GET" : "POST",
    cache: "no-store",
    headers: {
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" })
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000)
  });
  const result = await response.json();
  if (!response.ok)
    throw new RequestError(
      result.error?.message ?? result.error ?? result.message ?? "Request failed",
      response.status
    );
  return result as T;
}
export function businessDate() {
  return new Date(Date.now() + (5.5 - 7) * 3600000).toISOString().slice(0, 10);
}
export function exportFile(name: string, contents: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(contents, null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
