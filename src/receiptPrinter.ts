import { useReceiptPreview } from "./printerTransport";
// Each original has one key on this till. A venue original is eligible only
// when the bill has been settled, whether at checkout or later.
export interface ReceiptCopy {
  billId: string;
  billNumber: string;
  copy: "CUSTOMER" | "VENUE";
  html: string;
}

export type DispatchState = "accepted" | "unavailable" | "unsent" | "uncertain";
const helper = "http://127.0.0.1:18765";
const options: RequestInit = { cache: "no-store", credentials: "omit", redirect: "error" };

export async function detectReceiptPrinter(): Promise<{ printer: string; token: string } | null> {
  if (useReceiptPreview()) return null;
  try {
    const result = await fetch(helper + "/status", { ...options, signal: AbortSignal.timeout(20000) });
    if (!result.ok) return null;
    const status = await result.json();
    return status.ready === true &&
      typeof status.printer === "string" &&
      typeof status.token === "string" &&
      status.token
      ? { printer: status.printer, token: status.token }
      : null;
  } catch {
    return null;
  }
}

export async function sendReceiptBatch(copies: ReceiptCopy[], token: string): Promise<DispatchState[]> {
  try {
    const response = await fetch(helper + "/receipts", {
      ...options,
      method: "POST",
      signal: AbortSignal.timeout(90000),
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify({ copies })
    });
    const result = await response.json();
    if (response.ok && result.accepted === true && result.acceptedCount === copies.length)
      return copies.map(() => "accepted");
    const n = result.acceptedCount;
    if (result.accepted === false && Number.isInteger(n) && n >= 0 && n < copies.length) {
      return copies.map((_, i) => {
        if (i < n) return "accepted";
        if (i > n) return "unsent";
        return result.state === "unavailable" || result.state === "unsent" ? result.state : "uncertain";
      });
    }
  } catch {
    // A lost acknowledgement may follow a successful physical dispatch.
  }
  return copies.map(() => "uncertain");
}
