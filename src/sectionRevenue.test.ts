import { expect, it } from "vitest";
import { sectionCheckout } from "./sectionPricing";
import { allocatePaymentRevenueToBill } from "./utils";
import type { Bill, DraftBillLine } from "./types";

const lines: DraftBillLine[] = [
  {
    id: "session",
    type: "session_charge",
    description: "Snooker",
    quantity: 1,
    unitPrice: 100,
    receiptSection: "Gaming"
  },
  { id: "drink", type: "inventory_item", description: "Cola", quantity: 1, unitPrice: 50, receiptSection: "Food" },
  {
    id: "item",
    type: "inventory_item",
    description: "Arcade token",
    quantity: 1,
    unitPrice: 100,
    receiptSection: "Gaming"
  }
];
const draft = (value: number) => ({ type: "amount" as const, value, reason: "Promotion" });
function makeBill(source = lines): Bill {
  const preview = sectionCheckout(source, {}, draft(17), false, [], { Gaming: draft(80) });
  return {
    lines: preview.processedLines,
    sectionPricing: preview.sectionPricing,
    subtotal: preview.subtotal,
    billDiscountAmount: preview.billDiscountAmount,
    totalDiscountAmount: preview.lineDiscountAmount + preview.billDiscountAmount,
    roundOffAmount: preview.roundOffAmount,
    total: preview.total
  } as Bill;
}
it("allocates confirmed collections using post-discount section totals while retaining the original line types", () => {
  const bill = makeBill();
  // Gaming 200 less 80 and 12 whole share = 108 (half session, half item).
  // Food 50 less 5 whole share = 45, all items.
  expect(allocatePaymentRevenueToBill(bill, 153)).toMatchObject({ sessionRevenue: 54, itemRevenue: 99 });
  expect(allocatePaymentRevenueToBill(bill, 51)).toMatchObject({ sessionRevenue: 18, itemRevenue: 33 });
  expect(allocatePaymentRevenueToBill({ ...bill, sectionPricing: undefined }, 153)).toMatchObject({
    sessionRevenue: 100,
    itemRevenue: 150
  });
});
it("keeps split totals within the actual payment when collection is one paisa", () => {
  const result = allocatePaymentRevenueToBill(makeBill(), 0.01);
  expect(result.sessionRevenue + result.itemRevenue).toBe(0.01);
});
