import { useState } from "react";
import { receiptCopies } from "../exporters";
import { sectionCheckout } from "../sectionPricing";
import { calculateSessionCharge } from "../pricing";
import { getSessionCheckoutLines } from "../utils";
import type { Bill, BusinessProfile, DraftBillLine, Session } from "../types";

const issuedAt = "2026-11-30T10:30:00+05:30";
const business: BusinessProfile = {
  name: "Break Perfect Gaming Lounge", logoText: "", address: "", primaryPhone: "",
  receiptFooter: "Thank you for visiting Break Perfect."
};

function previewCopies() {
  const session: Session = {
    id: "preview-session", stationId: "pool", stationNameSnapshot: "Pool Table 1",
    mode: "timed", status: "closed", playMode: "group", ltpEligible: false,
    startedAt: "2026-11-30T09:30:00+05:30", endedAt: issuedAt, pauseLogIds: [], items: [],
    pricingSnapshot: [{id: "pool-rate", stationId: "pool", label: "Standard",
      startMinute: 0, endMinute: 1440, hourlyRate: 200}],
    comboApplications: [{
      id: "lounge-hour", comboId: "combo", comboName: "Pool & sandwich", price: 240,
      includedMinutes: 60, appliedAt: "2026-11-30T09:30:00+05:30", choices: [],
      fixedItems: [{inventoryItemId: "sandwich", name: "Grilled sandwich", sourceName: "Grilled sandwich",
        quantity: 1, unitPrice: 100, stockUnitsPerSale: 1}]
    }]
  };
  const inventory = [
    {id: "sandwich", category: "Food"}, {id: "soda", category: "Beverages"},
    {id: "beer", category: "Bar"}, {id: "cigarettes", category: "Cigarettes"}
  ];
  const single = (id: string, description: string, unitPrice: number): DraftBillLine => ({
    id, type: "inventory_item", inventoryItemId: id, description, quantity: 1, unitPrice
  });
  const priced = sectionCheckout([
    ...getSessionCheckoutLines(session, calculateSessionCharge(session, [])), single("soda", "Fresh lime soda", 50),
    single("beer", "Beer", 180), single("cigarettes", "Cigarettes", 30)
  ], {}, {type: "amount", value: 20, reason: "Bill offer"}, false, inventory,
  {food: {type: "amount", value: 10, reason: "Food offer"}}, {}, {
    revision: 1, categories: [
      {id: "food", name: "Food"}, {id: "alcohol", name: "Alcohol"},
      {id: "games", name: "Games"}, {id: "other", name: "Other"}
    ], assignments: {sandwich: "food", soda: "food", beer: "alcohol", cigarettes: "other"}
  });
  const bill: Bill = {
    id: "tax-preview", billNumber: "PREVIEW-001", status: "pending", paymentMode: "deferred",
    createdAt: issuedAt, issuedAt, issuedByUserId: "preview", receiptType: "digital",
    subtotal: priced.subtotal, total: priced.total, amountPaid: 0, amountDue: priced.total,
    billDiscountAmount: priced.billDiscountAmount, totalDiscountAmount: priced.lineDiscountAmount + priced.billDiscountAmount,
    roundOffEnabled: false, roundOffAmount: priced.roundOffAmount, lineDiscounts: [],
    lines: priced.processedLines, sectionPricing: priced.sectionPricing
  };
  const settled: Bill = {...bill, status: "issued", amountPaid: bill.total, amountDue: 0};
  return [...receiptCopies(business, bill, [bill], []), ...receiptCopies(business, settled, [settled], [{
    id: "preview-cash", billId: bill.id, mode: "cash", amount: bill.total, createdAt: issuedAt, receivedByUserId: "preview"
  }], true)];
}

export default function TaxReceiptPreview() {
  const [copies] = useState(previewCopies);
  return <main className="tax-receipt-gallery">
    <h1>Bill previews</h1>
    <p>Sample transaction · Tax collection off · ₹240 pool and sandwich combo</p>
    <div className="tax-receipt-pair">{copies.map(copy => <section key={copy.copy}>
      <h2>{copy.copy === "CUSTOMER" ? "At issue" : "After cash settlement"}</h2>
      <iframe sandbox="" title={copy.copy + " COPY"} srcDoc={copy.html} />
    </section>)}</div>
  </main>;
}
