import {
  receiptSections,
  type Bill,
  type ComboCategoryWeight,
  type DraftBillLine,
  type DraftLineDiscountMap,
  type DraftDiscountInput,
  type InventoryItem,
  type ReceiptSection,
  type SectionDiscounts,
  type SectionTaxCatalog,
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

export function defaultTaxCategoryId(item: Pick<InventoryItem, "category" | "cigarettePack">): string {
  if (item.cigarettePack) return "other";
  switch (item.category.trim().toLowerCase()) {
    case "food": case "soft drinks": case "non-alcoholic beverages": case "non-alcoholic drinks": case "water":
      return "food";
    case "bar": case "alcohol": case "alcoholic beverages":
      return "alcohol";
    default:
      return "other";
  }
}

export function replacementTaxCatalog(bill: Pick<Bill, "sectionPricing">, current: SectionTaxCatalog): SectionTaxCatalog | undefined {
  if (bill.sectionPricing?.version !== 2) return;
  const originals = bill.sectionPricing.sections.map(row => ({ id: row.section, name: row.label ?? row.section }));
  const seen = new Set(originals.map(row => row.id));
  return { revision: current.revision, categories: [...originals, ...current.categories.filter(row => !seen.has(row.id))], assignments: current.assignments };
}

export function validTaxCategoryId(id: unknown): id is string {
  return typeof id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/.test(id)
    && !Object.prototype.hasOwnProperty.call(Object.prototype, id) && id !== "prototype";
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
  inventory: Pick<InventoryItem, "id" | "category" | "taxCategoryId" | "cigarettePack">[],
  sectionDrafts: SectionDiscounts = {},
  overrides: Record<string, ReceiptSection> = {},
  taxCatalog?: SectionTaxCatalog
) {
  const base = buildBillPreview(lines, discounts, undefined, false);
  const inventoryById = new Map(inventory.map(item => [item.id, item]));
  const categoryLabels = new Map(taxCatalog?.categories.map(row => [row.id, row.name]));
  const sectionOrder = taxCatalog ? [...categoryLabels.keys()] : receiptSections;
  const snapshots: SectionPricing["lines"] = lines.map(line => {
    const item = inventoryById.get(line.inventoryItemId ?? "");
    let section = overrides[line.id] ?? line.receiptSection;
    if (!section && taxCatalog) {
      if (line.type === "session_charge" || line.type === "combo_detail") section = "games";
      else if (item) section = taxCatalog.assignments[item.id] ?? item.taxCategoryId ?? defaultTaxCategoryId(item);
    }
    section ??= taxCatalog ? "other" : line.type === "session_charge" ? "Gaming" :
      line.comboApplicationId ? "Other" : categorySection(item?.category);
    if (taxCatalog && !categoryLabels.has(section)) section = "other";
    return { lineId: line.id, section, billedMinutes: line.billedMinutes, hourlyRate: line.hourlyRate };
  });
  if (taxCatalog) {
    // Keep charged package, included details and stock movements intact. Category
    // allocations are subdivisions of that single charge, never additional sales.
    const weightsByCombo = new Map<string, Map<string, ComboCategoryWeight>>();
    const missingBasis = new Set<string>();
    for (const [index, detail] of lines.entries()) {
      if (!detail.comboApplicationId || detail.type === "combo_package" ||
          (detail.type === "combo_detail" && detail.billedMinutes === 0)) continue;
      if (detail.comboStandaloneValue === undefined || !Number.isFinite(detail.comboStandaloneValue)) {
        missingBasis.add(detail.comboApplicationId);
        continue;
      }
      if (detail.comboStandaloneValue <= 0) continue;
      const weights = weightsByCombo.get(detail.comboApplicationId) ?? new Map<string, ComboCategoryWeight>();
      const section = snapshots[index].section;
      const row = weights.get(section) ?? {section, weight: 0, sessionWeight: 0};
      row.weight += detail.comboStandaloneValue;
      if (detail.type === "combo_detail") row.sessionWeight += detail.comboStandaloneValue;
      weights.set(section, row);
      weightsByCombo.set(detail.comboApplicationId, weights);
    }
    for (const [i, line] of lines.entries()) {
      if (line.type !== "combo_package") continue;
      const componentWeights = weightsByCombo.get(line.comboApplicationId ?? "");
      if (!line.comboCategoryWeights && missingBasis.has(line.comboApplicationId ?? "")) continue;
      const weights: ComboCategoryWeight[] = line.comboCategoryWeights ?? sectionOrder.flatMap(section => {
        const weight = componentWeights?.get(section);
        return weight ? [weight] : [];
      });
      if (!weights.length) continue;
      const amounts = distribute(paise(base.processedLines[i].subtotal), weights.map(row => row.weight));
      snapshots[i].section = weights[0].section;
      snapshots[i].allocations = weights.map((row, j) => ({ ...row, subtotal: amounts[j] / 100 }));
    }
  }
  const groupTotals = new Map<string, { gross: number; itemDiscount: number }>();
  for (const [i, line] of base.processedLines.entries()) {
    const saved = snapshots[i];
    const shares = saved.allocations ?? [{ section: saved.section, subtotal: line.subtotal }];
    for (const share of shares) {
      const group = groupTotals.get(share.section) ?? { gross: 0, itemDiscount: 0 };
      group.gross += share.subtotal;
      group.itemDiscount += saved.allocations && line.subtotal ? line.discountAmount * (share.subtotal / line.subtotal) : line.discountAmount;
      groupTotals.set(share.section, group);
    }
  }
  const groups = sectionOrder.flatMap(section => {
    const totals = groupTotals.get(section);
    return totals ? [{ section, ...totals }] : [];
  });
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
  const sectionDiscounts: SectionDiscounts = Object.create(null);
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
    ...(taxCatalog ? { label: categoryLabels.get(section)!, taxAmount: 0 as const, taxRate: 0 as const } : {}),
    subtotal: gross[i] / 100,
    lineDiscount: (gross[i] - net[i]) / 100,
    sectionDiscount: sectionCuts[i] / 100,
    wholeBillShare: allocatedWhole[i] / 100,
    discount: (gross[i] - net[i] + sectionCuts[i] + allocatedWhole[i]) / 100,
    total: (bases[i] - allocatedWhole[i]) / 100
  }));
  const sectionPricing: SectionPricing = {
    version: taxCatalog ? 2 : 1,
    ...(taxCatalog ? { catalogRevision: taxCatalog.revision ?? 0, taxLayout: "components" as const } : {}),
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
