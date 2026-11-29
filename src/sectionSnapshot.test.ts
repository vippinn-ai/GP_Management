import { describe, expect, it } from "vitest";
import type { BillLine, SectionPricing } from "./types";
import { readSectionSnapshot } from "./sectionSnapshot";

const line: BillLine = {
  id: "first",
  type: "session_charge",
  description: "Snooker",
  quantity: 1,
  unitPrice: 45,
  subtotal: 45,
  discountAmount: 5,
  total: 40
};
const bill = {
  lines: [line],
  subtotal: 45,
  totalDiscountAmount: 10.25,
  billDiscountAmount: 5.25,
  total: 35,
  roundOffAmount: 0.25
};
const saved: SectionPricing = {
  version: 1,
  taxMode: "off",
  sections: [
    {
      section: "Gaming",
      subtotal: 45,
      discount: 10.25,
      total: 34.75,
      lineDiscount: 5,
      sectionDiscount: 4,
      wholeBillShare: 1.25
    }
  ],
  lines: [{ lineId: "first", section: "Gaming", billedMinutes: 15, hourlyRate: 180 }],
  sectionDiscounts: { Gaming: { type: "percentage", value: 10, reason: "Game promotion" } },
  wholeBillDiscount: { type: "amount", value: 1.25, reason: "Special offer" }
};
describe("saved section pricing", () => {
  it("restores a mixed line, section and whole-bill discount with separate rounding", () => {
    expect(readSectionSnapshot(saved, bill)).toEqual(saved);
    expect(readSectionSnapshot(saved, { ...bill, billDiscountAmount: 6 })).toBeUndefined();
    expect(readSectionSnapshot(saved, { ...bill, lines: [{ ...line, id: "replacement" }] })).toBeUndefined();
  });
  it("rejects contradictory split, unknown tax modes and missing or duplicate section identities", () => {
    for (const invalid of [
      null,
      { ...saved, taxMode: "on" },
      { ...saved, lines: [] },
      { ...saved, sections: [...saved.sections, ...saved.sections] },
      { ...saved, sections: [{ ...saved.sections[0], total: 35 }] },
      { ...saved, lines: [{ lineId: "first", section: "Unknown" }] },
      { ...saved, wholeBillDiscount: null }
    ]) {
      expect(readSectionSnapshot(invalid, bill)).toBeUndefined();
    }
  });
});

it("recovers two fractional metered rows after normalized columns round each independently", () => {
  const a = { ...line, id: "a", unitPrice: 10.005, subtotal: 10.005, discountAmount: 0, total: 10.005 };
  const b = { ...a, id: "b" };
  const groups = (section: "Gaming" | "Other", subtotal: number, share: number) => ({
    section,
    subtotal,
    discount: share,
    total: Math.round((subtotal - share) * 100) / 100,
    lineDiscount: 0,
    sectionDiscount: 0,
    wholeBillShare: share
  });
  const snapshot = {
    version: 1,
    taxMode: "off",
    sections: [groups("Gaming", 10.01, 0.51), groups("Other", 10, 0.5)],
    lines: [
      { lineId: "a", section: "Gaming" },
      { lineId: "b", section: "Other" }
    ],
    sectionDiscounts: {},
    wholeBillDiscount: { type: "amount", value: 1.01, reason: "Offer" }
  };
  const normalized = {
    subtotal: 20.01,
    total: 19,
    roundOffAmount: 0,
    totalDiscountAmount: 1.01,
    billDiscountAmount: 1.01,
    lines: [a, b].map((row) => ({ ...row, unitPrice: 10.01, total: 10.01, subtotal: 10.01 }))
  };
  expect(readSectionSnapshot(snapshot, normalized, [a, b])).toBeDefined();
  // Both totals reconcile, but the encoded shares no longer follow the agreed rule.
  expect(
    readSectionSnapshot(
      { ...snapshot, sections: [groups("Gaming", 10.01, 1.01), groups("Other", 10, 0)] },
      normalized,
      [a, b]
    )
  ).toBeUndefined();
  expect(readSectionSnapshot(snapshot, normalized, [{ ...a, subtotal: 11 }, b])).toBeUndefined();
  expect(
    readSectionSnapshot(
      { ...saved, sectionDiscounts: { Gaming: { type: "amount", value: 500, reason: "forged" } } },
      bill
    )
  ).toBeUndefined();
});
