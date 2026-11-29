import { describe, expect, it } from "vitest";
import type { DraftBillLine } from "./types";
import { sectionCheckout } from "./sectionPricing";

function item(id: string, unitPrice: number): DraftBillLine {
  return { id, inventoryItemId: id, type: "inventory_item", description: id, quantity: 1, unitPrice };
}
const fixed = (value: number) => ({ type: "amount" as const, value, reason: "Offer" });
const inventory = [
  { id: "snack", category: "Food" },
  { id: "beer", category: "Bar" }
];
describe("checkout section pricing", () => {
  it("allocates the whole-bill discount to balances after line and section discounts", () => {
    const result = sectionCheckout(
      [item("snack", 330), item("beer", 400), { ...item("console", 375), type: "session_charge" }],
      { snack: fixed(10) },
      fixed(101),
      false,
      inventory,
      { Food: fixed(20), Bar: fixed(40), Gaming: fixed(25) }
    );
    expect(result.sectionPricing.sections.map((s) => [s.section, s.wholeBillShare, s.total])).toEqual([
      ["Food", 30, 270],
      ["Bar", 36, 324],
      ["Gaming", 35, 315]
    ]);
    expect(result.total).toBe(909);
    expect(result.effectiveBillDiscount?.value).toBe(186);
    expect(result.sectionPricing.taxMode).toBe("off");
  });
  it("keeps ambiguous and unclassified stock in Other", () => {
    const ids = ["Beverages", "Arcade", ""];
    const result = sectionCheckout(
      ids.map((id) => item(id, 20)),
      {},
      undefined,
      false,
      ids.map((id) => ({ id, category: id }))
    );
    expect(result.sectionPricing.sections.map((s) => [s.section, s.total])).toEqual([["Other", 60]]);
  });
  it("allocates indivisible paise deterministically and excludes fully discounted sections", () => {
    const result = sectionCheckout(
      [item("beer", 1), item("snack", 1), item("unknown", 2)],
      {},
      fixed(0.01),
      false,
      inventory,
      { Other: fixed(100) }
    );
    expect(result.sectionPricing.sections.map((s) => [s.section, s.total])).toEqual([
      ["Food", 0.99],
      ["Bar", 1],
      ["Other", 0]
    ]);
    expect(Math.round(result.total * 100)).toBe(199);
  });

  it.each([0.554, 10.234])("fully discounts a fractional metered charge of %s", (value) => {
    const result = sectionCheckout([{ ...item("session", value), type: "session_charge" }], {}, undefined, false, [], {
      Gaming: { type: "percentage", value: 100, reason: "Complimentary" }
    });
    expect(result.total).toBe(0);
    expect(result.billDiscountAmount).toBe(value);
    expect(result.sectionPricing.sections[0].total).toBe(0);
  });
});
