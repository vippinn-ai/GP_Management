import { useState } from "react";
import type { sectionCheckout } from "../sectionPricing";
import { receiptCopies } from "../exporters";
import type { Bill, BusinessProfile } from "../types";

interface Props {
  business: BusinessProfile;
  priced: ReturnType<typeof sectionCheckout>;
  customerName: string;
  roundOffEnabled: boolean;
}

export function DraftReceiptPreview({business, priced, customerName, roundOffEnabled}: Props) {
  const [openedAt, setOpenedAt] = useState("");
  const bill: Bill = {
    id: "draft", billNumber: "PREVIEW", status: "pending", paymentMode: "deferred",
    createdAt: openedAt, issuedAt: openedAt, issuedByUserId: "", customerName,
    receiptType: "digital", receiptPricingDisclosureVersion: 1, subtotal: priced.subtotal, total: priced.total,
    amountPaid: 0, amountDue: priced.total, roundOffEnabled, roundOffAmount: priced.roundOffAmount,
    billDiscountAmount: priced.billDiscountAmount, totalDiscountAmount: priced.lineDiscountAmount + priced.billDiscountAmount,
    lineDiscounts: [], lines: priced.processedLines, sectionPricing: priced.sectionPricing
  };
  return <details onToggle={event => setOpenedAt(event.currentTarget.open ? new Date().toISOString() : "")}>
    <summary>Preview customer copy</summary>
    {openedAt && <iframe title="Draft customer copy" sandbox="" style={{width: "100%", height: 480, background: "white"}}
      srcDoc={receiptCopies(business, bill, [], [])[0].html} />}
  </details>;
}
