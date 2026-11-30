import { describe, expect, it } from "vitest";
import { sectionCheckout, replacementTaxCatalog } from "./sectionPricing";
import { receiptHtml } from "./exporters";
import { readSectionSnapshot } from "./sectionSnapshot";
import { allocatePaymentRevenueToBill, cloneBillLinesForReplacement, getSessionCheckoutLines } from "./utils";
import type { Bill, DraftBillLine, SectionTaxCatalog, Session } from "./types";

const catalog: SectionTaxCatalog = {
  revision: 4,
  categories: [
    { id: "food", name: "Food" }, { id: "alcohol", name: "Alcohol" },
    { id: "games", name: "Games" }, { id: "other", name: "Other" }, { id: "retail", name: "Retail" }
  ],
  assignments: { cola: "food" }
};
const inventory = [{ id: "cola", category: "Beverages" }];
const offer = (value: number) => ({ type: "amount" as const, value, reason: "Offer" });
const source = {
  id: "s", stationId: "station", stationNameSnapshot: "Snooker", startedAt: "2026-11-29T11:00:00Z", mode: "timed",
  pricingSnapshot: [{ startMinute: 0, endMinute: 0, hourlyRate: 150 }], items: [],
  comboApplications: [{ id: "pkg", comboId: "combo", price: 150, comboName: "Lunch and play", includedMinutes: 60,
    fixedItems: [], choices: [{ groupId: "drink", groupLabel: "Drink", selections: [{
      inventoryItemId: "cola", name: "Cola", sourceName: "Cola", unitPrice: 25, quantity: 2, stockUnitsPerSale: 1
    }] }] }]
} as unknown as Session;
const comboLines = getSessionCheckoutLines(source, { billedHours: 0, billedMinutes: 0, subtotal: 0, pauseMinutes: 0, segments: [] });
function makeBill(result: ReturnType<typeof sectionCheckout>): Bill {
  return { lines:result.processedLines, subtotal:result.subtotal, total:result.total, roundOffAmount:result.roundOffAmount,
    billDiscountAmount:result.billDiscountAmount, totalDiscountAmount:result.lineDiscountAmount + result.billDiscountAmount,
    sectionPricing:result.sectionPricing } as Bill;
}

describe("versioned zero-tax billing", () => {
  it("allocates a package at locked standalone values and keeps one charge and original stock quantities", () => {
    const result = sectionCheckout(comboLines, { "line-combo-pkg": offer(10) }, offer(5), false, inventory, {food: offer(10)}, {}, catalog);
    expect(result.sectionPricing.sections).toMatchObject([
      {section:"food", label:"Food", subtotal:37.5, lineDiscount:2.5, sectionDiscount:10, wholeBillShare:0.96, total:24.04, taxAmount:0},
      {section:"games", label:"Games", subtotal:112.5, lineDiscount:7.5, wholeBillShare:4.04, total:100.96, taxAmount:0}
    ]);
    expect(result.processedLines.map(row => [row.type,row.subtotal,row.quantity])).toEqual([
      ["combo_package",150,1], ["combo_detail",0,1], ["inventory_item",0,2]
    ]);
    const bill = makeBill(result);
    expect(readSectionSnapshot(result.sectionPricing, bill)).toEqual(result.sectionPricing);
    expect(allocatePaymentRevenueToBill(bill, 125)).toMatchObject({sessionRevenue:100.96,itemRevenue:24.04});
    const changed = { ...catalog, revision:5, categories:catalog.categories.map(c=>({...c,name:"Renamed"})), assignments:{cola:"other"} };
    const replacement = sectionCheckout(cloneBillLinesForReplacement(bill), { "line-combo-pkg": offer(10) }, offer(5), false,
      inventory, { food: offer(10) }, {}, replacementTaxCatalog(bill, changed));
    expect(replacement.sectionPricing).toEqual({...result.sectionPricing,catalogRevision:5});
    const tampered = structuredClone(result.sectionPricing);
    tampered.lines[0].allocations![0].subtotal++;
    expect(readSectionSnapshot(tampered, bill)).toBeUndefined();
  });

  it("classifies custom categories and ambiguous items without guessing or charging a rate", () => {
    const stock = [{id:"glass",category:"Shop"}, {id:"mystery",category:"Beverages"},
      {id:"beer",category:"Bar"}, {id:"snack",category:"Food"}];
    const lines: DraftBillLine[] = stock.map(item => ({id:item.id,description:item.id,inventoryItemId:item.id,
      type:"inventory_item",quantity:1,unitPrice:0.55}));
    const data = { ...catalog, assignments:{glass:"retail"} };
    const result = sectionCheckout(lines, {}, offer(0.1), false, stock, {}, {}, data);
    const old = sectionCheckout(lines, {}, offer(0.1), false, stock);
    expect(result.total).toBe(old.total);
    expect(result.sectionPricing.sections.map(row => row.section)).toEqual(["food","alcohol","other","retail"]);
    expect(result.sectionPricing.sections.every(row => row.taxRate === 0 && row.taxAmount === 0)).toBe(true);
    expect(readSectionSnapshot(result.sectionPricing, makeBill(result))).toEqual(result.sectionPricing);
    expect(replacementTaxCatalog(makeBill(old), data)).toBeUndefined();
  });
});

it("keeps inventory proceeds as item revenue even when admin classifies them as Games", () => {
  const commonCategory = {...catalog, assignments: {cola: "games"}};
  const result = sectionCheckout(comboLines, {}, undefined, false, inventory, {}, {}, commonCategory);
  expect(allocatePaymentRevenueToBill(makeBill(result), 150)).toMatchObject({sessionRevenue:112.5,itemRevenue:37.5});
});

it("puts the whole package into Other for review when a mixed package lacks a frozen game rate", () => {
  const lines = getSessionCheckoutLines({...source, pricingSnapshot: []}, {
    billedHours: 0, billedMinutes: 0, subtotal: 0, pauseMinutes: 0, segments: []
  });
  const result = sectionCheckout(lines, {}, undefined, false, inventory, {}, {}, catalog);
  expect(result.sectionPricing.lines[0]).toMatchObject({section: "other"});
  expect(result.sectionPricing.lines[0].allocations).toBeUndefined();
  expect(result.total).toBe(150);
});

it("reopens previously issued zero-tax bills with the tax layout saved at issue", () => {
  const result = sectionCheckout(comboLines, {}, undefined, false, inventory, {}, {}, catalog);
  const bill = {...makeBill(result), billNumber:"BILL-TEST", issuedAt:"2026-11-30T09:00:00Z",
    status:"pending" as const, paymentMode:"deferred" as const, lineDiscounts:[], amountPaid:0, amountDue:result.total};
  const business = {name:"Lounge",logoText:"",address:"",primaryPhone:"",receiptFooter:""};
  const current = receiptHtml(business,bill);
  expect(current).toContain('<td>SGST</td><td>--</td><td>--</td>');
  const historical = structuredClone(result.sectionPricing);
  delete historical.taxLayout;
  const restored = readSectionSnapshot(historical,bill);
  expect(restored).toEqual(historical);
  const archived = receiptHtml(business,{...bill,sectionPricing:restored});
  expect(archived).toContain('<span>Tax</span><span>--</span>');
  expect(archived).not.toContain('<table class="receipt-tax">');
});
