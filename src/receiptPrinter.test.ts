import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TillPrinter } from "./hooks/useReceiptPrinter";
import type { ReceiptCopy } from "./receiptPrinter";

const customer: ReceiptCopy = {
  billId: "bill-a",
  billNumber: "BILL-20261130-001",
  copy: "CUSTOMER",
  html: "<article>CUSTOMER COPY</article>"
};
const venue: ReceiptCopy = { ...customer, copy: "VENUE", html: "<article>VENUE COPY</article>" };
const ready = { ready: true, printer: "GPOS80", token: "test-token" };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const fetcher = vi.fn<typeof fetch>();
const till = (actor = "cashier-a") => new TillPrinter(actor, () => {});

beforeEach(() => {
  localStorage.clear();
  fetcher.mockReset();
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("thermal-only receipt delivery", () => {
  it("sends the two originals together, with no fallback on acceptance", async () => {
    fetcher.mockResolvedValueOnce(json(ready)).mockResolvedValueOnce(json({ accepted: true, acceptedCount: 2 }));
    const printer = till();
    printer.submit([customer, venue]);
    await printer.serial;
    expect(fetcher.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(["/status", "/receipts"]);
    expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body)).copies).toEqual([customer, venue]);
    expect(printer.fallback).toBeNull();
    expect(till().unresolved).toHaveLength(0);
  });
  it("retains a disconnected receipt after closing the preview and reopening the app under the same cashier", async () => {
    fetcher.mockRejectedValueOnce(new TypeError("Disconnected"));
    const printer = till();
    printer.submit([customer]);
    await printer.serial;
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(printer.fallback?.retryable).toBe(true);
    printer.show(false);
    expect(printer.fallback).toBeNull();
    expect(till("cashier-b").fallback).toBeNull();
    const reopened = till();
    fetcher.mockResolvedValueOnce(json(ready)).mockResolvedValueOnce(json({ accepted: true, acceptedCount: 1 }));
    reopened.retry();
    await reopened.serial;
    expect(reopened.unresolved).toHaveLength(0);
  });
  it("preserves only the failed venue copy after the customer copy was accepted", async () => {
    fetcher
      .mockResolvedValueOnce(json(ready))
      .mockResolvedValueOnce(json({ accepted: false, acceptedCount: 1, state: "unavailable" }, 503));
    const printer = till();
    printer.submit([customer, venue]);
    await printer.serial;
    expect(printer.unresolved.map((e) => e.document.copy)).toEqual(["VENUE"]);
    expect(printer.fallback?.retryable).toBe(true);
  });
  it("restores whole pairs when two batches were queued in the same millisecond", () => {
    for (const ordinal of [1, 0]) {
      for (const batchId of ["batch-b", "batch-a"]) {
        const document = { ...[customer, venue][ordinal], billId: batchId };
        const key = JSON.stringify([document.billId, document.copy]);
        localStorage.setItem(
          "bp-receipt-outbox-v1:cashier-a:" + key,
          JSON.stringify({ document, queuedAt: 100, batchId, ordinal, delivery: "queued" })
        );
      }
    }
    expect(till().unresolved.map((e) => [e.document.billId, e.document.copy])).toEqual([
      ["batch-a", "CUSTOMER"],
      ["batch-a", "VENUE"],
      ["batch-b", "CUSTOMER"],
      ["batch-b", "VENUE"]
    ]);
  });

  it("never resends an original after losing the acknowledgement", async () => {
    fetcher.mockResolvedValueOnce(json(ready)).mockRejectedValueOnce(new TypeError("Network lost after POST"));
    const printer = till();
    printer.submit([venue]);
    await printer.serial;
    const resumed = till();
    expect(resumed.fallback?.retryable).toBe(false);
    resumed.retry();
    await resumed.serial;
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
