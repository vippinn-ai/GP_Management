import {
  receiptSections,
  type DraftBillLine,
  type DraftLineDiscountMap,
  type DraftDiscountInput,
  type InventoryItem,
  type ReceiptSection,
  type SectionDiscounts,
  type SectionPricing
} from "./types";
import { buildBillPreview, getDiscountAmount } from "./utils";

const paise = (rupees: number) => Math.round((rupees + Number.EPSILON) * 100);

function categorySection(category?: string): ReceiptSection {
  switch (category?.trim().toLowerCase()) {
    case "food":
    case "non-alcoholic beverages":
    case "soft drinks":
      return "Food";
    case "alcohol":
    case "bar":
      return "Bar";
    case "gaming":
      return "Gaming";
    default:
      return "Other";
  }
}

// Floors each share, then distributes the leftover paise by fractional remainder.
// The fixed receipt section order breaks ties identically on every till.
function distribute(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!sum || !total) return weights.map(() => 0);
  const exact = weights.map((weight) => (total * weight) / sum);
  const shares = exact.map(Math.floor);
  const order = exact
    .map((x, i) => ({ i, remainder: x - shares[i] }))
    .sort((a, b) => b.remainder - a.remainder || a.i - b.i);
  const leftover = total - shares.reduce((a, b) => a + b, 0);
  for (const { i } of order.slice(0, leftover)) shares[i]++;
  return shares;
}

export function sectionCheckout(
  lines: DraftBillLine[],
  discounts: DraftLineDiscountMap,
  whole: DraftDiscountInput | undefined,
  roundOff: boolean,
  inventory: Pick<InventoryItem, "id" | "category">[],
  sectionDrafts: SectionDiscounts = {},
  overrides: Record<string, ReceiptSection> = {}
) {
  const base = buildBillPreview(lines, discounts, undefined, false);
  const catalog = new Map(inventory.map((item) => [item.id, item.category]));
  const snapshots = lines.map((line) => {
    const section =
      overrides[line.id] ??
      line.receiptSection ??
      (line.type === "session_charge"
        ? "Gaming"
        : line.comboApplicationId
          ? "Other"
          : categorySection(catalog.get(line.inventoryItemId ?? "")));
    return { lineId: line.id, section, billedMinutes: line.billedMinutes, hourlyRate: line.hourlyRate };
  });
  const groups = receiptSections
    .map((section) => {
      const members = base.processedLines.filter((_, i) => snapshots[i].section === section);
      return {
        section,
        count: members.length,
        gross: members.reduce((s, l) => s + l.subtotal, 0),
        itemDiscount: members.reduce((s, l) => s + l.discountAmount, 0)
      };
    })
    .filter((g) => g.count);
  const gross = distribute(
    paise(base.subtotal),
    groups.map((g) => g.gross)
  );
  // Full discounts on fractional metered lines must never leave a negative section.
  const netTarget = Math.max(0, paise(base.subtotal - base.lineDiscountAmount));
  const net = distribute(
    netTarget,
    groups.map((g) => Math.max(0, g.gross - g.itemDiscount))
  );
  for (let i = 0; i < net.length; i++) {
    if (net[i] <= gross[i]) continue;
    let extra = net[i] - gross[i];
    net[i] = gross[i];
    for (let j = 0; j < net.length && extra > 0; j++) {
      const transfer = Math.min(extra, Math.max(0, gross[j] - net[j]));
      net[j] += transfer;
      extra -= transfer;
    }
  }
  const sectionDiscounts: SectionDiscounts = {};
  const sectionCuts = groups.map(({ section }, i) => {
    const draft = sectionDrafts[section];
    if (!draft || !(draft.value > 0) || !net[i]) return 0;
    sectionDiscounts[section] = { ...draft };
    return Math.min(net[i], paise(getDiscountAmount(net[i] / 100, draft)));
  });
  const bases = net.map((v, i) => v - sectionCuts[i]);
  const remaining = bases.reduce((a, b) => a + b, 0);
  const sectionAmount = sectionCuts.reduce((a, b) => a + b, 0) / 100;
  const lineNet = Math.max(0, base.subtotal - base.lineDiscountAmount);
  const wholeBase = sectionAmount ? remaining / 100 : lineNet;
  const wholeAmount = getDiscountAmount(wholeBase, whole);
  let canonicalAmount = wholeAmount;
  if (sectionAmount > 0) {
    // Exhausting the last printable paisa must also close any metered fraction.
    canonicalAmount =
      remaining === paise(wholeAmount) ? lineNet : Math.min(lineNet, sectionAmount + paise(wholeAmount) / 100);
  }
  const rawTotal = Math.max(0, lineNet - canonicalAmount);
  const total = roundOff ? Math.round(rawTotal) : rawTotal;
  const allocatedWhole = distribute(Math.max(0, remaining - paise(rawTotal)), bases);
  const sections = groups.map(({ section }, i) => ({
    section,
    subtotal: gross[i] / 100,
    lineDiscount: (gross[i] - net[i]) / 100,
    sectionDiscount: sectionCuts[i] / 100,
    wholeBillShare: allocatedWhole[i] / 100,
    discount: (gross[i] - net[i] + sectionCuts[i] + allocatedWhole[i]) / 100,
    total: (bases[i] - allocatedWhole[i]) / 100
  }));
  const sectionPricing: SectionPricing = {
    version: 1,
    taxMode: "off",
    sections,
    lines: snapshots,
    sectionDiscounts,
    ...(whole && whole.value > 0 ? { wholeBillDiscount: { ...whole } } : {})
  };
  const effectiveBillDiscount: DraftDiscountInput | undefined =
    sectionAmount > 0
      ? {
          type: "amount",
          value: canonicalAmount,
          reason: [
            ...groups
              .filter((_, i) => sectionCuts[i] > 0)
              .map(({ section }) => section + " discount: " + sectionDrafts[section]!.reason),
            ...(wholeAmount > 0 && whole ? ["Bill discount: " + whole.reason] : [])
          ].join("; ")
        }
      : whole;
  return {
    ...base,
    sectionPricing,
    sectionAmount,
    wholeAmount,
    effectiveBillDiscount,
    billDiscountAmount: canonicalAmount,
    total,
    roundOffAmount: total - rawTotal
  };
}
