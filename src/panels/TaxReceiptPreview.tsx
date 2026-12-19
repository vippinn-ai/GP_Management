import { brand } from "../brand";
import { useState } from "react";
import { receiptCopies } from "../exporters";
import { receiptTaxComponents, receiptTaxTable } from "../receiptTaxTable";
import { sectionCheckout } from "../sectionPricing";
import { calculateSessionCharge } from "../pricing";
import { getSessionCheckoutLines } from "../utils";
import type { Bill, BusinessProfile, DraftBillLine, Session } from "../types";

const issuedAt = "2026-11-30T10:30:00+05:30";
const business: BusinessProfile = {
  name: brand.name, logoText: "", address: brand.address, primaryPhone: "",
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

const sampleSections = [
  {id: "food", label: "Food", item: "Grilled sandwich", rateBasisPoints: 250},
  {id: "alcohol", label: "Alcohol", item: "Beer", rateBasisPoints: 600},
  {id: "games", label: "Games", item: "Pool Table 1 · 1 hour", rateBasisPoints: 900},
  {id: "other", label: "Other", item: "Cigarettes", rateBasisPoints: undefined}
];

function ExampleRates() {
  // At a ₹100 base, one basis point is one paisa of component tax.
  const totalPaise = sampleSections.reduce((sum, section) =>
    sum + (section.rateBasisPoints ?? 0) * receiptTaxComponents(section.id).length, 0);
  return <>
    <p>Each section uses a ₹100.00 sample base. These rates illustrate the receipt layout. Checkout remains at zero tax.</p>
    <article className="tax-example-slip" aria-label="Example tax receipt">
      <header><strong>BREAK PERFECT</strong><br />Billiards and Bar<br />{brand.address}<br />{brand.website}<br />Example tax receipt</header>
      {sampleSections.map(({id, label, item, rateBasisPoints}) => <section key={id}>
        <h2>{label}</h2>
        <div className="tax-example-line"><span>{item}</span><span>100.00</span></div>
        <div dangerouslySetInnerHTML={{__html: receiptTaxTable(id, rateBasisPoints === undefined ? undefined : {
          basePaise: 10000, rateBasisPoints
        })}} />
      </section>)}
      <footer className="tax-example-line"><strong>Example tax total</strong><strong>₹{(totalPaise / 100).toFixed(2)}</strong></footer>
    </article>
  </>;
}

function CurrentCopies() {
  const [copies] = useState(previewCopies);
  return <>
    <p>Sample transaction · Tax collection off · ₹240 pool and sandwich combo</p>
    <div className="tax-receipt-pair">{copies.map(copy => <section key={copy.copy}>
      <h2>{copy.copy === "CUSTOMER" ? "At issue" : "After cash settlement"}</h2>
      <iframe sandbox="" title={copy.copy + " COPY"} srcDoc={copy.html} />
    </section>)}</div>
  </>;
}

export default function TaxReceiptPreview() {
  const showRates = new URLSearchParams(window.location.search).get("rates") === "example";
  return <main className="tax-receipt-gallery">
    <h1>Bill previews</h1>
    <nav className="tax-preview-navigation" aria-label="Receipt preview">
      <a href="?preview=tax-receipt" aria-current={showRates ? undefined : "page"}>Current bill copies</a>
      <a href="?preview=tax-receipt&rates=example" aria-current={showRates ? "page" : undefined}>Example tax rates</a>
    </nav>
    {showRates ? <ExampleRates /> : <CurrentCopies />}
  </main>;
}
