import { useCallback, useEffect, useRef, useState } from "react";
import { detectReceiptPrinter, sendReceiptBatch, type ReceiptCopy, type DispatchState } from "../receiptPrinter";

type Delivery = Exclude<DispatchState, "accepted"> | "queued" | "sending";
interface Entry {
  document: ReceiptCopy;
  delivery: Delivery;
  queuedAt: number;
  batchId: string;
  ordinal: number;
}
const keyOf = (copy: ReceiptCopy) => JSON.stringify([copy.billId, copy.copy]);

// Each copy has a separate durable entry, so another tab cannot overwrite a
// whole batch. Browser storage holds only unresolved documents on this till.
export class TillPrinter {
  entries: Entry[] = [];
  status = "Checking thermal printer…";
  serial = Promise.resolve();
  active = true;
  retrying = false;
  hidden = false;
  private prefix: string;
  constructor(
    readonly userId: string,
    private render: () => void
  ) {
    this.prefix = "bp-receipt-outbox-v1:" + encodeURIComponent(userId) + ":";
    try {
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(this.prefix)) continue;
        const entry = JSON.parse(localStorage.getItem(key)!) as Entry;
        if (!entry?.document?.html || key !== this.prefix + keyOf(entry.document)) continue;
        const delivery = ["uncertain", "sending"].includes(entry.delivery) ? "uncertain" : "unsent";
        this.entries.push({ ...entry, delivery });
      }
      this.entries.sort(
        (a, b) =>
          a.queuedAt - b.queuedAt ||
          (a.batchId ?? a.document.billId).localeCompare(b.batchId ?? b.document.billId) ||
          a.ordinal - b.ordinal ||
          a.document.copy.localeCompare(b.document.copy)
      );
    } catch {
      /* The cashier can still see unresolved documents from this session. */
    }
  }
  private save(entry: Entry, remove = false) {
    try {
      const key = this.prefix + keyOf(entry.document);
      if (remove) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(entry));
    } catch {
      /* Keep showing the in-memory document when storage is full. */
    }
  }
  private notify() {
    if (this.active) this.render();
  }
  private clear(entry: Entry) {
    this.entries = this.entries.filter((item) => item !== entry);
    this.save(entry, true);
  }
  syncRemoved(key: string) {
    if (key.startsWith(this.prefix)) {
      this.entries = this.entries.filter((entry) => this.prefix + keyOf(entry.document) !== key);
      this.notify();
    }
  }
  async probe() {
    const result = await detectReceiptPrinter();
    this.status = result ? `Thermal printer ready · ${result.printer}` : "Thermal printer unavailable";
    this.notify();
    return result;
  }
  submit(documents: ReceiptCopy[]) {
    const known = new Set(this.entries.map((entry) => keyOf(entry.document)));
    const batch: Entry[] = [];
    const queuedAt = Date.now();
    const batchId = crypto.randomUUID();
    for (const [ordinal, document] of documents.entries()) {
      const key = keyOf(document);
      if (known.has(key)) continue;
      known.add(key);
      const entry: Entry = { document, delivery: "queued", queuedAt, batchId, ordinal };
      this.entries.push(entry);
      batch.push(entry);
      this.save(entry);
    }
    if (batch.length) this.schedule(batch);
  }
  private schedule(batch: Entry[]) {
    this.serial = this.serial
      .then(async () => {
        // Complete already committed bills even when the originating cashier logs out.
        // Notifications and previews remain bound to the originating account.
        const device = await this.probe();
        let states: DispatchState[] = batch.map(() => "unavailable");
        if (device) {
          for (const entry of batch) {
            entry.delivery = "sending";
            this.save(entry);
          }
          states = await sendReceiptBatch(
            batch.map((entry) => entry.document),
            device.token
          );
        }
        batch.forEach((entry, i) => {
          const state = states[i];
          if (state === "accepted") this.clear(entry);
          else {
            entry.delivery = state;
            this.save(entry);
            this.hidden = false;
          }
        });
        if (states.includes("uncertain")) this.status = "Check thermal printer";
        else if (states.includes("unavailable")) this.status = "Thermal printer unavailable";
      })
      .finally(() => {
        this.retrying = false;
        this.notify();
      });
  }
  get unresolved() {
    return this.entries.filter((entry) => entry.delivery !== "sending" && entry.delivery !== "queued");
  }
  get fallback() {
    const entry = this.hidden ? undefined : this.unresolved[0];
    if (!entry) return null;
    const retryable = entry.delivery !== "uncertain";
    const message =
      entry.delivery === "uncertain"
        ? "Delivery is unconfirmed. Check the paper and print queue before clearing this notice."
        : entry.delivery === "unavailable"
          ? "This copy has not been sent. Check the thermal printer connection and the till print helper."
          : "This copy has not been sent. Check the print helper before retrying.";
    return { document: entry.document, retryable, message };
  }
  retry() {
    if (!this.fallback?.retryable || this.retrying) return;
    this.retrying = true;
    const entry = this.unresolved[0];
    entry.delivery = "queued";
    this.save(entry);
    this.notify();
    this.schedule([entry]);
  }
  acknowledge() {
    if (this.fallback) this.clear(this.unresolved[0]);
    this.notify();
  }
  show(visible: boolean) {
    this.hidden = !visible;
    this.notify();
  }
}

export function useReceiptPrinter(userId?: string) {
  const [, refresh] = useState(0);
  const current = useRef<TillPrinter | null>(null);
  const render = useCallback(() => refresh((n) => n + 1), []);
  useEffect(() => {
    if (!userId) return;
    const printer = new TillPrinter(userId, render);
    current.current = printer;
    render();
    void printer.probe();
    const sync = (event: StorageEvent) => {
      if (event.key && event.newValue === null) printer.syncRemoved(event.key);
    };
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("storage", sync);
      printer.active = false;
      current.current = null;
    };
  }, [userId, render]);
  const printer = current.current?.userId === userId ? current.current : null;
  return {
    status: printer?.status ?? "Checking thermal printer…",
    fallback: printer?.fallback,
    count: printer?.unresolved.length ?? 0,
    retrying: printer?.retrying ?? false,
    dismiss: () => printer?.show(false),
    show: () => printer?.show(true),
    acknowledge: () => printer?.acknowledge(),
    retry: () => printer?.retry(),
    submit: (documents: ReceiptCopy[]) => printer?.submit(documents)
  };
}
