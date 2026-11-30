import { sectionCheckout, validTaxCategoryId } from "./sectionPricing";
import { receiptSections } from "./types";
import type {
  Bill,
  DraftBillLine,
  DraftLineDiscountMap,
  DraftDiscountInput,
  ReceiptSection,
  SectionPricing,
  SectionTaxCatalog,
  ComboCategoryWeight
} from "./types";

type Authority = Pick<
  Bill,
  "lines" | "subtotal" | "billDiscountAmount" | "totalDiscountAmount" | "total" | "roundOffAmount"
>;
// The normalized mapper reconstructs rounded monetary columns, while the immutable
// original rows supply the line fractions necessary to validate section allocations.
const snapshotSources = new WeakMap<SectionPricing, unknown>();
export function validatedSectionPricing(bill: Bill, lineNets?: Map<string, number>): SectionPricing | undefined {
  if (!bill.sectionPricing) return;
  return readSectionSnapshot(bill.sectionPricing, bill, snapshotSources.get(bill.sectionPricing), lineNets);
}

const names = new Set<string>(receiptSections);
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const legacySection = (v: unknown): v is ReceiptSection => typeof v === "string" && names.has(v);
const nonnegative = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const paise = (n: number) => Math.round((n + Number.EPSILON) * 100);
function readDiscount(v: unknown): DraftDiscountInput | undefined {
  if (
    !record(v) ||
    (v.type !== "percentage" && v.type !== "amount") ||
    !nonnegative(v.value) ||
    v.value <= 0 ||
    (v.type === "percentage" && v.value > 100) ||
    typeof v.reason !== "string" ||
    !v.reason.trim()
  )
    return;
  return { type: v.type, value: v.value, reason: v.reason };
}

// Snapshot metadata is optional on historical bills. Accept only fully linked,
// arithmetically consistent display data. The financial rows remain authoritative.
export function readSectionSnapshot(
  value: unknown,
  bill: Authority,
  originalRows?: unknown,
  lineNets?: Map<string, number>
): SectionPricing | undefined {
  if (
    !record(value) ||
    (value.version !== 1 && value.version !== 2) ||
    value.taxMode !== "off" ||
    !Array.isArray(value.sections) ||
    !Array.isArray(value.lines) ||
    !record(value.sectionDiscounts) ||
    !bill.lines.length
  )
    return;
  let catalog: SectionTaxCatalog | undefined;
  if (value.version === 2) {
    if (typeof value.catalogRevision !== "number" || !Number.isSafeInteger(value.catalogRevision) || value.catalogRevision < 0) return;
    const categories: Array<{ id: string; name: string }> = [];
    for (const row of value.sections) {
      if (!record(row) || !validTaxCategoryId(row.section) || typeof row.label !== "string" ||
          !row.label.trim() || row.label.length > 120 || row.taxRate !== 0 || row.taxAmount !== 0) return;
      categories.push({ id: row.section, name: row.label });
    }
    catalog = { revision: value.catalogRevision, categories, assignments: {} };
  }
  const categoryIds = new Set(catalog?.categories.map(row => row.id));
  const section = (v: unknown): v is string => catalog ? typeof v === "string" && categoryIds.has(v) : legacySection(v);
  const inputs: SectionPricing["sectionDiscounts"] = {};
  for (const [name, raw] of Object.entries(value.sectionDiscounts)) {
    const input = readDiscount(raw);
    if (!section(name) || !input) return;
    inputs[name] = input;
  }
  const whole = readDiscount(value.wholeBillDiscount);
  if (value.wholeBillDiscount !== undefined && !whole) return;
  const expected = new Map(bill.lines.map((line) => [line.id, line]));
  if (expected.size !== bill.lines.length || value.lines.length !== expected.size) return;
  // Normalized line columns round each amount to two decimals. Retain source
  // fractions for largest-remainder replay only when the persisted line agrees.
  const precise = new Map<string, { subtotal: number; discountAmount: number }>();
  if (originalRows !== undefined) {
    if (!Array.isArray(originalRows) || originalRows.length !== expected.size) return;
    for (const raw of originalRows) {
      if (!record(raw) || typeof raw.id !== "string" || precise.has(raw.id)) return;
      const line = expected.get(raw.id);
      if (
        !line ||
        !nonnegative(raw.subtotal) ||
        !nonnegative(raw.discountAmount) ||
        raw.discountAmount > raw.subtotal ||
        Math.abs(raw.subtotal - line.subtotal) > 0.005000001 ||
        Math.abs(raw.discountAmount - line.discountAmount) > 0.005000001
      )
        return;
      precise.set(raw.id, { subtotal: raw.subtotal, discountAmount: raw.discountAmount });
    }
  }
  const lines: DraftBillLine[] = [];
  const discounts: DraftLineDiscountMap = Object.create(null);
  for (const raw of value.lines) {
    if (!record(raw) || typeof raw.lineId !== "string" || !section(raw.section)) return;
    const line = expected.get(raw.lineId);
    if (
      !line ||
      (raw.billedMinutes !== undefined && !nonnegative(raw.billedMinutes)) ||
      (raw.hourlyRate !== undefined && !nonnegative(raw.hourlyRate))
    )
      return;
    expected.delete(raw.lineId);
    const amounts = precise.get(line.id) ?? line;
    if (
      !nonnegative(amounts.subtotal) ||
      !nonnegative(amounts.discountAmount) ||
      amounts.discountAmount > amounts.subtotal
    )
      return;
    let weights: ComboCategoryWeight[] | undefined;
    if (raw.allocations !== undefined) {
      if (!catalog || line.type !== "combo_package" || !Array.isArray(raw.allocations) || !raw.allocations.length) return;
      weights = [];
      const ids = new Set<string>();
      for (const allocation of raw.allocations) {
        if (!record(allocation) || !section(allocation.section) || ids.has(allocation.section) ||
            !nonnegative(allocation.weight) || !allocation.weight || !nonnegative(allocation.sessionWeight) || allocation.sessionWeight > allocation.weight || !nonnegative(allocation.subtotal)) return;
        ids.add(allocation.section);
        weights.push({ section: allocation.section, weight: allocation.weight, sessionWeight: allocation.sessionWeight });
      }
      if (weights[0].section !== raw.section) return;
    }
    // Replay using the saved extended amounts. Sale variants and timed charges
    // have already been priced in these rows, independently of today's catalog.
    lines.push({
      id: line.id,
      type: line.type,
      description: line.description,
      quantity: 1,
      unitPrice: amounts.subtotal,
      receiptSection: raw.section,
      comboCategoryWeights: weights,
      ...(raw.billedMinutes !== undefined ? { billedMinutes: raw.billedMinutes } : {}),
      ...(raw.hourlyRate !== undefined ? { hourlyRate: raw.hourlyRate } : {})
    });
    if (amounts.discountAmount)
      discounts[line.id] = { type: "amount", value: amounts.discountAmount, reason: "Original line discount" };
  }
  const replay = sectionCheckout(lines, discounts, whole, false, [], inputs, Object.create(null), catalog);
  const replayed = replay.sectionPricing;
  // A fresh calculation uses the current layout. An issued bill keeps the
  // layout that its writer saved, including the older single-row default.
  if (value.taxLayout !== "components") delete replayed.taxLayout;
  if (
    Object.keys(inputs).length !== Object.keys(replayed.sectionDiscounts).length ||
    value.sections.length !== replayed.sections.length ||
    paise(replay.subtotal) !== paise(bill.subtotal) ||
    paise(replay.lineDiscountAmount + replay.billDiscountAmount) !== paise(bill.totalDiscountAmount) ||
    paise(replay.billDiscountAmount) !== paise(bill.billDiscountAmount) ||
    paise(replay.total) !== paise(bill.total - bill.roundOffAmount)
  )
    return;
  for (const [i, line] of replayed.lines.entries()) {
    if (!line.allocations) continue;
    const raw = value.lines[i];
    if (!line.allocations.every((row, j) => row.subtotal === raw.allocations[j].subtotal)) return;
  }
  const reported = new Map<ReceiptSection, Record<string, unknown>>();
  for (const row of value.sections) {
    if (!record(row) || !section(row.section) || reported.has(row.section)) return;
    reported.set(row.section, row);
  }
  for (const calculated of replayed.sections) {
    const row = reported.get(calculated.section);
    if (!row || !Object.entries(calculated).every(([field, amount]) => row[field] === amount)) return;
  }
  // Reporting needs the very same pre-header nets that produced the section.
  // Individually rounded normalized amounts can all be zero for a one-paisa group.
  if (lineNets) {
    for (const line of replay.processedLines) lineNets.set(line.id, line.total);
  }
  if (originalRows !== undefined) snapshotSources.set(replayed, originalRows);
  return replayed;
}
