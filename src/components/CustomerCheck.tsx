import { useLayoutEffect, useRef, useState } from "react";
import type { Bill, BusinessProfile, CheckoutState } from "../types";
import type { CheckPricing, checkDues } from "../customerCheck";
import { customerCheckCopy } from "../exporters";
import { detectReceiptPrinter, sendReceiptBatch, type DispatchState, type ReceiptCopy } from "../receiptPrinter";

type Check = {
  revision: string;
  copy: ReceiptCopy;
  delivery: DispatchState | "sending" | "screen";
  confirmed?: "paper" | "screen";
};

export function useCustomerCheck(revision: string) {
  const [check, setCheck] = useState<Check>();
  const inFlight = useRef<ReceiptCopy | null>(null);
  useLayoutEffect(
    () => () => {
      // Abandon a pending probe on edits, cancel or logout. A submitted job
      // cannot be recalled, but its response must never approve a newer check.
      inFlight.current = null;
    },
    [revision]
  );
  // Discard the approval permanently even if an edit is later undone.
  if (check && check.revision !== revision) setCheck(undefined);

  async function present(
    business: BusinessProfile,
    state: CheckoutState,
    priced: CheckPricing,
    dues: ReturnType<typeof checkDues>
  ) {
    if (!revision || inFlight.current) return;
    const number =
      "CHECK-" +
      Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => byte.toString(16).padStart(2, "0"))
        .join("")
        .toUpperCase();
    const at = new Date().toISOString();
    const bill: Bill = {
      id: number,
      billNumber: number,
      status: "pending",
      paymentMode: "deferred",
      createdAt: at,
      issuedAt: at,
      issuedByUserId: "",
      customerName: state.customerName.trim(),
      receiptType: "digital",
      receiptPricingDisclosureVersion: 1,
      subtotal: priced.subtotal,
      total: priced.total,
      amountPaid: 0,
      amountDue: priced.total,
      roundOffEnabled: state.roundOffEnabled,
      roundOffAmount: priced.roundOffAmount,
      billDiscountAmount: priced.billDiscountAmount,
      totalDiscountAmount: priced.lineDiscountAmount + priced.billDiscountAmount,
      lineDiscounts: [],
      lines: priced.processedLines,
      sectionPricing: priced.sectionPricing
    };
    const copy = customerCheckCopy(business, bill, dues);
    inFlight.current = copy;
    setCheck({ revision, copy, delivery: "sending" });
    const device = await detectReceiptPrinter();
    if (inFlight.current !== copy) return;
    const delivery = device ? (await sendReceiptBatch([copy], device.token))[0] : "unavailable";
    if (inFlight.current === copy) inFlight.current = null;
    setCheck((old) => (old?.copy === copy ? { ...old, delivery } : old));
  }

  function confirm(confirmed: "screen" | "paper") {
    if (confirmed === "screen" && inFlight.current === check?.copy) inFlight.current = null;
    setCheck((old) =>
      old && old.copy === check?.copy
        ? { ...old, confirmed, delivery: old.delivery === "sending" ? "screen" : old.delivery }
        : old
    );
  }
  return { check: check?.revision === revision ? check : undefined, present, confirm };
}

const notices = {
  screen: "Shown on screen. Check the printer queue before reprinting.",
  sending: "Contacting printer… You can show the customer the screen now.",
  accepted: "Sent to printer. Check the paper. If out of paper, show the screen or refill and retry.",
  uncertain: "Print unconfirmed. Check the paper and queue before retrying, or show the screen.",
  unavailable: "Printer offline or unavailable. Show this screen to the customer or retry.",
  unsent: "Customer copy not printed. Show this screen or check the printer and retry."
};

export function CustomerCheck({ check, confirm }: { check: Check; confirm: (via: "screen" | "paper") => void }) {
  const [loaded, setLoaded] = useState(false);
  return (
    <section className="section-block customer-check" aria-label="Unpaid customer check">
      <p role="status">{notices[check.delivery]}</p>
      <iframe
        title="Unpaid customer copy"
        sandbox=""
        srcDoc={check.copy.html}
        onLoad={(event) => {
          setLoaded(true);
          event.currentTarget.parentElement?.scrollIntoView({ block: "center" });
        }}
      />
      <div className="button-row">
        <button
          className="secondary-button"
          type="button"
          disabled={!loaded || !!check.confirmed}
          onClick={() => confirm("screen")}
        >
          Shown on screen
        </button>
        {(check.delivery === "accepted" || check.delivery === "uncertain") && (
          <button
            className="primary-button"
            type="button"
            disabled={!!check.confirmed}
            onClick={() => confirm("paper")}
          >
            Paper copy received
          </button>
        )}
      </div>
    </section>
  );
}
