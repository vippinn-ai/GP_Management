import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseClient } from "../backend";
import { rememberNormalizedOrganizationId } from "./normalizedOrganization";
import type {
  AppData,
  AuditLog,
  BusinessProfile,
  ComboChoiceGroup,
  ComboFixedItem,
  ComboPackage,
  ComboType,
  ComboAppliedChoice,
  ComboInventorySelection,
  Expense,
  ExpensePaymentMode,
  ExpenseTemplate,
  ExpenseTemplateOverride,
  CustomerTab,
  CustomerTabItem,
  InventoryItem,
  PricingRule,
  SaleVariant,
  Session,
  SessionComboApplication,
  SessionItem,
  SessionPauseLog,
  LtpOutcome,
  PlayMode,
  SessionStatus,
  StationMode,
  Station,
  StockMovement,
  StockMovementType
} from "../types";

const NORMALIZED_READ_TIMEOUT_MS = 15_000;

interface OrganizationRow {
  id: string;
  name: string;
  business_profile: Record<string, unknown> | null;
}

interface InventoryCategoryRow {
  name: string;
}

interface StationRow {
  id: string;
  name: string;
  mode: string;
  active: boolean;
  ltp_enabled: boolean;
  notes: string | null;
  raw_data: Record<string, unknown> | null;
}

interface PricingRuleRow {
  id: string;
  station_id: string | null;
  label: string;
  start_minute: number | string;
  end_minute: number | string;
  hourly_rate: number | string;
  raw_data: Record<string, unknown> | null;
}

interface InventoryItemRow {
  catalog_revision?: number;
  catalog_row_version?: number;
  id: string;
  name: string;
  category: string | null;
  price: number | string;
  stock_qty: number | string;
  low_stock_threshold: number | string;
  unit: string;
  is_reusable: boolean;
  barcode: string | null;
  active: boolean;
  archived_at: string | null;
  archived_by_user_id: string | null;
  archive_reason: string | null;
  sell_base_item: boolean;
  cigarette_pack: Record<string, unknown> | null;
  raw_data: Record<string, unknown> | null;
}

interface SaleVariantRow {
  inventory_item_id: string;
  id: string;
  name: string;
  price: number | string;
  stock_units_per_sale: number | string;
  barcode: string | null;
  active: boolean;
  raw_data: Record<string, unknown> | null;
}

interface ComboRow {
  availability_owned?: boolean;
  definition_owned?: boolean;
  definition_revision?: number;
  id: string;
  name: string;
  type: string;
  active: boolean;
  price: number | string;
  included_minutes: number | string;
  raw_data: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
}

interface ComboStationTargetRow {
  combo_id: string;
  station_id: string;
}

interface ComboFixedItemRow {
  combo_id: string;
  id: string;
  sellable_option_id: string;
  quantity: number | string;
  raw_data: Record<string, unknown> | null;
}

interface ComboChoiceGroupRow {
  combo_id: string;
  id: string;
  label: string;
  required_quantity: number | string;
  raw_data: Record<string, unknown> | null;
}

interface ComboChoiceOptionRow {
  combo_id: string;
  choice_group_id: string;
  option_id: string;
}

interface SessionRow {
  frame_state?: import("../frames").FrameState;
  updated_at?: string;
  id: string;
  station_id: string | null;
  station_name_snapshot: string | null;
  mode: string;
  started_at: string | null;
  ended_at: string | null;
  status: string;
  customer_id: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  play_mode: string;
  ltp_eligible: boolean;
  ltp_outcome: string | null;
  ltp_discount_applied: boolean | null;
  pricing_snapshot: unknown;
  pause_log_ids: unknown;
  continued_from_session_ids: unknown;
  closed_bill_id: string | null;
  close_disposition: string | null;
  close_reason: string | null;
  raw_data: Record<string, unknown> | null;
  created_at: string;
}

interface SessionPauseLogRow {
  id: string;
  session_id: string | null;
  paused_at: string | null;
  resumed_at: string | null;
  raw_data: Record<string, unknown> | null;
  created_at: string;
}

interface SaleLineRow {
  id: string;
  inventory_item_id: string | null;
  name: string;
  quantity: number | string;
  unit_price: number | string;
  added_at: string | null;
  sold_as_pack_of: number | string | null;
  sale_variant_id: string | null;
  stock_units_per_sale: number | string | null;
  combo_application_id: string | null;
  combo_id: string | null;
  raw_data: Record<string, unknown> | null;
  created_at: string;
}

interface SessionItemRow extends SaleLineRow {
  session_id: string;
}

interface ComboApplicationRow {
  id: string;
  combo_id: string | null;
  combo_name: string;
  price: number | string;
  included_minutes: number | string;
  applied_at: string | null;
  fixed_items: unknown;
  choices: unknown;
  raw_data: Record<string, unknown> | null;
  created_at: string;
}

interface SessionComboApplicationRow extends ComboApplicationRow {
  session_id: string;
}

interface CustomerTabRow {
  updated_at?: string;
  id: string;
  customer_id: string | null;
  customer_name: string;
  customer_phone: string | null;
  status: string;
  opened_at: string | null;
  closed_at: string | null;
  continued_from_session_ids: unknown;
  closed_bill_id: string | null;
  close_disposition: string | null;
  close_reason: string | null;
  raw_data: Record<string, unknown> | null;
  created_at: string;
}

interface CustomerTabItemRow extends SaleLineRow {
  customer_tab_id: string;
}

interface CustomerTabComboApplicationRow extends ComboApplicationRow {
  customer_tab_id: string;
}

interface ExpenseRow {
  organization_id?: string;
  updated_at?: string;
  id: string;
  title: string;
  category: string | null;
  amount: number | string;
  payment_mode: string | null;
  cash_amount: number | string | null;
  upi_amount: number | string | null;
  spent_at: string | null;
  notes: string | null;
  created_by_user_id: string | null;
  raw_data: Record<string, unknown> | null;
}

interface ExpenseTemplateRow {
  organization_id?: string;
  updated_at?: string;
  id: string;
  title: string;
  category: string | null;
  amount: number | string;
  frequency: string;
  start_month: string | null;
  active: boolean;
  notes: string | null;
  created_by_user_id: string | null;
  raw_data: Record<string, unknown> | null;
}

interface ExpenseTemplateOverrideRow {
  updated_at?: string;
  id: string;
  template_id: string | null;
  month_key: string | null;
  amount: number | string | null;
  skip_reason: string | null;
  notes: string | null;
  created_by_user_id: string | null;
  updated_at_source: string | null;
  raw_data: Record<string, unknown> | null;
}

interface AuditLogRow {
  id: string;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  message: string | null;
  audit_at: string | null;
  user_id: string | null;
  raw_data: Record<string, unknown> | null;
  created_at: string;
}

interface StockMovementRow {
  id: string;
  item_id: string | null;
  type: string;
  quantity: number | string;
  reason: string | null;
  movement_at: string | null;
  user_id: string | null;
  related_bill_id: string | null;
  raw_data: Record<string, unknown> | null;
  created_at: string;
}

interface NormalizedQueryResult<T> {
  count?: number | null;
  data: T | null;
  error: Error | { message: string } | null;
}

export interface NormalizedConfigData {
  organizationId: string;
  businessProfile: BusinessProfile;
  inventoryCategories: string[];
  stations: Station[];
  pricingRules: PricingRule[];
}

export interface NormalizedCatalogData {
  inventoryItems: InventoryItem[];
}

export interface NormalizedComboData {
  combos: ComboPackage[];
}

export interface NormalizedLiveData {
  sessions: Session[];
  sessionPauseLogs: SessionPauseLog[];
  customerTabs: CustomerTab[];
}

export interface NormalizedExpenseAdminData {
  expenses: Expense[];
  expenseTemplates: ExpenseTemplate[];
  expenseTemplateOverrides: ExpenseTemplateOverride[];
}

export interface NormalizedStockMovementQuery {
  fromIso?: string;
  toIsoExclusive?: string;
  limit?: number;
}

function toRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function toRecordArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(toRecord).filter((entry) => Object.keys(entry).length > 0) : [];
}

function toOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function toStringValue(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value : fallback;
}

function toNumberValue(value: unknown, fallback: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  if (typeof fallback === "number" && Number.isFinite(fallback)) {
    return fallback;
  }
  if (typeof fallback === "string" && fallback.trim()) {
    const parsed = Number(fallback);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function toOptionalNumber(value: unknown, fallback?: unknown): number | undefined {
  const candidates = [value, fallback];
  for (const candidate of candidates) {
    if (typeof candidate === "number" && Number.isFinite(candidate)) {
      return candidate;
    }
    if (typeof candidate === "string" && candidate.trim()) {
      const parsed = Number(candidate);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }
  return undefined;
}

function toBooleanValue(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    if (value.toLowerCase() === "true") {
      return true;
    }
    if (value.toLowerCase() === "false") {
      return false;
    }
  }
  return fallback;
}

function toStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map((entry) => (typeof entry === "string" ? entry.trim() : "")).filter(Boolean)
    : [];
}

function toPositiveInteger(value: unknown, fallback: unknown): number {
  return Math.max(1, Math.trunc(toNumberValue(value, fallback)));
}

function toComboType(value: unknown, fallback: ComboType = "game"): ComboType {
  return value === "consumables" || value === "game" ? value : fallback;
}

function toStationMode(value: unknown, fallback: StationMode = "timed"): StationMode {
  return value === "timed" || value === "unit_sale" ? value : fallback;
}

function toSessionStatus(value: unknown, fallback: SessionStatus = "active"): SessionStatus {
  return value === "active" || value === "paused" || value === "closed" ? value : fallback;
}

function toPlayMode(value: unknown, fallback: PlayMode = "group"): PlayMode {
  return value === "group" || value === "solo" ? value : fallback;
}

function toLtpOutcome(value: unknown): LtpOutcome | undefined {
  return value === "won" || value === "lost" ? value : undefined;
}

function toSessionCloseDisposition(value: unknown): Session["closeDisposition"] | undefined {
  return value === "billed" || value === "rejected" || value === "hopped" ? value : undefined;
}

function toCustomerTabCloseDisposition(value: unknown): CustomerTab["closeDisposition"] | undefined {
  return value === "billed" || value === "rejected" ? value : undefined;
}

async function withNormalizedReadTimeout<T>(request: PromiseLike<T>, action: string): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error(`Unable to reach normalized data while ${action}.`));
    }, NORMALIZED_READ_TIMEOUT_MS);
  });

  try {
    return await Promise.race([Promise.resolve(request), timeout]);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
}

function assertNormalizedResult<T>(result: NormalizedQueryResult<T>, action: string): T {
  if (result.error) {
    throw result.error;
  }
  if (result.data === null) {
    throw new Error(`Normalized data was unavailable while ${action}.`);
  }
  return result.data;
}

async function readMany<T>(request: PromiseLike<NormalizedQueryResult<T[]>>, action: string): Promise<T[]> {
  const result = await withNormalizedReadTimeout(request, action);
  if (result.error) {
    throw result.error;
  }
  return result.data ?? [];
}

export function mapNormalizedBusinessProfile(row: OrganizationRow): BusinessProfile {
  const raw = toRecord(row.business_profile);
  return {
    name: toStringValue(raw.name, row.name),
    logoText: toStringValue(raw.logoText, ""),
    address: toStringValue(raw.address, ""),
    primaryPhone: toStringValue(raw.primaryPhone, ""),
    secondaryPhone: toOptionalString(raw.secondaryPhone),
    receiptFooter: toStringValue(raw.receiptFooter, "")
  };
}

export function mapNormalizedStation(row: StationRow): Station {
  const raw = toRecord(row.raw_data);
  return {
    id: row.id,
    name: row.name,
    mode: toStringValue(raw.mode, row.mode) as Station["mode"],
    active: toBooleanValue(raw.active, row.active),
    ltpEnabled: toBooleanValue(raw.ltpEnabled, row.ltp_enabled),
    ...(typeof raw.frameBreakEnabled === "boolean" ? { frameBreakEnabled: raw.frameBreakEnabled } : {}),
    notes: toOptionalString(raw.notes) ?? toOptionalString(row.notes)
  };
}

export function mapNormalizedPricingRule(row: PricingRuleRow): PricingRule {
  const raw = toRecord(row.raw_data);
  return {
    id: row.id,
    stationId: toStringValue(raw.stationId, row.station_id ?? ""),
    label: row.label,
    startMinute: toNumberValue(raw.startMinute, row.start_minute),
    endMinute: toNumberValue(raw.endMinute, row.end_minute),
    hourlyRate: toNumberValue(raw.hourlyRate, row.hourly_rate)
  };
}

export function mapNormalizedSaleVariant(row: SaleVariantRow): SaleVariant {
  const raw = toRecord(row.raw_data);
  return {
    id: row.id,
    name: row.name,
    price: toNumberValue(raw.price, row.price),
    stockUnitsPerSale: toNumberValue(raw.stockUnitsPerSale, row.stock_units_per_sale),
    barcode: toOptionalString(raw.barcode) ?? toOptionalString(row.barcode),
    active: toBooleanValue(raw.active, row.active)
  };
}

export function mapNormalizedInventoryItem(row: InventoryItemRow, saleVariants: SaleVariant[] = []): InventoryItem {
  const raw = toRecord(row.raw_data);
  const cigarettePack = toRecord(row.cigarette_pack);
  return {
    id: row.id,
    name: row.name,
    ...(row.catalog_revision !== undefined ? { catalogRevision: row.catalog_revision, catalogRowVersion: row.catalog_row_version } : {}),
    category: toStringValue(raw.category, row.category ?? ""),
    price: toNumberValue(raw.price, row.price),
    stockQty: toNumberValue(raw.stockQty, row.stock_qty),
    lowStockThreshold: toNumberValue(raw.lowStockThreshold, row.low_stock_threshold),
    unit: toStringValue(raw.unit, row.unit),
    isReusable: toBooleanValue(raw.isReusable, row.is_reusable),
    barcode: toOptionalString(raw.barcode) ?? toOptionalString(row.barcode),
    active: toBooleanValue(raw.active, row.active),
    archivedAt: toOptionalString(raw.archivedAt) ?? toOptionalString(row.archived_at),
    archivedByUserId: toOptionalString(raw.archivedByUserId) ?? toOptionalString(row.archived_by_user_id),
    archiveReason: toOptionalString(raw.archiveReason) ?? toOptionalString(row.archive_reason),
    cigarettePack:
      Object.keys(cigarettePack).length > 0
        ? {
            size: toNumberValue(cigarettePack.size, 0),
            packPrice: toNumberValue(cigarettePack.packPrice, 0)
          }
        : undefined,
    sellBaseItem: toBooleanValue(raw.sellBaseItem, row.sell_base_item),
    saleVariants
  };
}

function mapNormalizedComboFixedItem(row: ComboFixedItemRow): ComboFixedItem {
  const raw = toRecord(row.raw_data);
  return {
    id: row.id,
    sellableOptionId: toStringValue(row.sellable_option_id, toStringValue(raw.sellableOptionId, "")),
    quantity: toPositiveInteger(row.quantity, raw.quantity ?? 1)
  };
}

function mapRawComboFixedItems(value: unknown): ComboFixedItem[] {
  return toRecordArray(value)
    .map((raw) => ({
      id: toStringValue(raw.id, ""),
      sellableOptionId: toStringValue(raw.sellableOptionId, ""),
      quantity: toPositiveInteger(raw.quantity, 1)
    }))
    .filter((item) => item.id);
}

function mapNormalizedComboChoiceGroup(row: ComboChoiceGroupRow, optionIds: string[] = []): ComboChoiceGroup {
  const raw = toRecord(row.raw_data);
  return {
    id: row.id,
    label: toStringValue(row.label, toStringValue(raw.label, "Choice group")),
    requiredQuantity: toPositiveInteger(row.required_quantity, raw.requiredQuantity ?? 1),
    optionIds: optionIds.length > 0 ? optionIds : toStringArray(raw.optionIds)
  };
}

function mapRawComboChoiceGroups(value: unknown): ComboChoiceGroup[] {
  return toRecordArray(value)
    .map((raw) => ({
      id: toStringValue(raw.id, ""),
      label: toStringValue(raw.label, "Choice group"),
      requiredQuantity: toPositiveInteger(raw.requiredQuantity, 1),
      optionIds: toStringArray(raw.optionIds)
    }))
    .filter((group) => group.id);
}

function readOwnedComboRecipe(raw: Record<string, unknown>, comboId: string) {
  const isText = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
  const isIds = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText);
  const isQuantity = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
  if (!isIds(raw.stationIds) || !Array.isArray(raw.fixedItems) || !Array.isArray(raw.choiceGroups) ||
      !raw.fixedItems.every(value => {
        const item = toRecord(value);
        return isText(item.id) && isText(item.sellableOptionId) && isQuantity(item.quantity);
      }) || !raw.choiceGroups.every(value => {
        const group = toRecord(value);
        return isText(group.id) && isText(group.label) && isQuantity(group.requiredQuantity) &&
          isIds(group.optionIds) && group.optionIds.length > 0;
      })) {
    throw new Error(`Unable to read the complete recipe for combo ${comboId}.`);
  }
  return { stationIds: raw.stationIds, fixedItems: mapRawComboFixedItems(raw.fixedItems),
    choiceGroups: mapRawComboChoiceGroups(raw.choiceGroups) };
}

export function mapNormalizedComboPackage(
  row: ComboRow,
  params: {
    completeRawRecipe?: boolean;
    stationIds?: string[];
    fixedItems?: ComboFixedItem[];
    choiceGroups?: ComboChoiceGroup[];
  } = {}
): ComboPackage {
  const raw = toRecord(row.raw_data);
  const comboType = toComboType(row.type, toComboType(raw.type, "game"));
  // Owned definitions store all recipe arrays with the parent revision. Embedded relationships can be capped by PostgREST.
  if (row.availability_owned && !row.definition_owned && !params.completeRawRecipe) {
    throw new Error(`A complete recipe read is required for combo ${row.id}.`);
  }
  if (params.completeRawRecipe && ![raw.stationIds, raw.fixedItems, raw.choiceGroups].every(Array.isArray)) {
    throw new Error(`Unable to read the complete recipe for combo ${row.id}.`);
  }
  const recipe = row.definition_owned ? readOwnedComboRecipe(raw, row.id) : {
    fixedItems: params.fixedItems?.length ? params.fixedItems : mapRawComboFixedItems(raw.fixedItems),
    choiceGroups: params.choiceGroups?.length ? params.choiceGroups : mapRawComboChoiceGroups(raw.choiceGroups),
    stationIds: params.stationIds?.length ? params.stationIds : toStringArray(raw.stationIds)
  };

  return {
    id: row.id,
    definitionRevision: row.definition_revision,
    name: toStringValue(row.name, toStringValue(raw.name, "Unnamed combo")),
    type: comboType,
    active: toBooleanValue(row.active, toBooleanValue(raw.active, true)),
    stationIds: comboType === "consumables" ? [] : recipe.stationIds,
    price: toNumberValue(row.price, raw.price),
    includedMinutes: comboType === "consumables" ? 0 : toPositiveInteger(row.included_minutes, raw.includedMinutes ?? 60),
    fixedItems: recipe.fixedItems,
    choiceGroups: recipe.choiceGroups,
    createdAt: toStringValue(row.created_at, toStringValue(raw.createdAt, new Date().toISOString())),
    updatedAt: toStringValue(row.updated_at, toStringValue(raw.updatedAt, toStringValue(raw.createdAt, new Date().toISOString())))
  };
}

function mapComboInventorySelection(raw: Record<string, unknown>): ComboInventorySelection | undefined {
  const inventoryItemId = toStringValue(raw.inventoryItemId, "");
  if (!inventoryItemId) {
    return undefined;
  }
  const name = toStringValue(raw.name, inventoryItemId);
  return {
    inventoryItemId,
    saleVariantId: toOptionalString(raw.saleVariantId),
    name,
    sourceName: toStringValue(raw.sourceName, name),
    quantity: toNumberValue(raw.quantity, 0),
    unitPrice: toNumberValue(raw.unitPrice, 0),
    stockUnitsPerSale: toNumberValue(raw.stockUnitsPerSale, 1)
  };
}

function mapComboInventorySelections(value: unknown): ComboInventorySelection[] {
  return toRecordArray(value)
    .map(mapComboInventorySelection)
    .filter((selection): selection is ComboInventorySelection => Boolean(selection));
}

function mapComboAppliedChoice(raw: Record<string, unknown>): ComboAppliedChoice | undefined {
  const groupId = toStringValue(raw.groupId, "");
  if (!groupId) {
    return undefined;
  }
  const selections = mapComboInventorySelections(raw.selections);
  const legacySelection = mapComboInventorySelection(toRecord(raw.selection));
  return {
    groupId,
    groupLabel: toStringValue(raw.groupLabel, "Choice group"),
    selections: selections.length > 0 ? selections : legacySelection ? [legacySelection] : [],
    selection: legacySelection
  };
}

function mapComboAppliedChoices(value: unknown): ComboAppliedChoice[] {
  return toRecordArray(value)
    .map(mapComboAppliedChoice)
    .filter((choice): choice is ComboAppliedChoice => Boolean(choice));
}

function mapNormalizedSaleLine(row: SaleLineRow): SessionItem {
  const raw = toRecord(row.raw_data);
  const soldAsPackOf = toOptionalNumber(raw.soldAsPackOf, row.sold_as_pack_of);
  const stockUnitsPerSale = toOptionalNumber(raw.stockUnitsPerSale, row.stock_units_per_sale);
  return {
    id: row.id,
    inventoryItemId: toStringValue(raw.inventoryItemId, row.inventory_item_id ?? ""),
    name: toStringValue(raw.name, row.name),
    quantity: toNumberValue(raw.quantity, row.quantity),
    unitPrice: toNumberValue(raw.unitPrice, row.unit_price),
    addedAt: toStringValue(raw.addedAt, row.added_at ?? row.created_at),
    soldAsPackOf,
    saleVariantId: toOptionalString(raw.saleVariantId) ?? toOptionalString(row.sale_variant_id),
    stockUnitsPerSale,
    comboApplicationId: toOptionalString(raw.comboApplicationId) ?? toOptionalString(row.combo_application_id),
    comboId: toOptionalString(raw.comboId) ?? toOptionalString(row.combo_id)
  };
}

function mapNormalizedComboApplication(row: ComboApplicationRow, historicalKind: "game" | "consumables"): SessionComboApplication {
  const raw = toRecord(row.raw_data);
  const rawFixedItems = mapComboInventorySelections(raw.fixedItems);
  const rawChoices = mapComboAppliedChoices(raw.choices);
  const fixedItems = rawFixedItems.length > 0 ? rawFixedItems : mapComboInventorySelections(row.fixed_items);
  const choices = rawChoices.length > 0 ? rawChoices : mapComboAppliedChoices(row.choices);
  return {
    id: row.id,
    comboId: toStringValue(raw.comboId, row.combo_id ?? ""),
    applicationKind: toComboType(raw.applicationKind, historicalKind),
    definitionRevision: toOptionalNumber(raw.definitionRevision),
    comboName: toStringValue(raw.comboName, row.combo_name),
    price: toNumberValue(raw.price, row.price),
    includedMinutes: toNumberValue(raw.includedMinutes, row.included_minutes),
    appliedAt: toStringValue(raw.appliedAt, row.applied_at ?? row.created_at),
    fixedItems,
    choices
  };
}

function mapNormalizedSessionPauseLog(row: SessionPauseLogRow): SessionPauseLog {
  const raw = toRecord(row.raw_data);
  return {
    id: row.id,
    sessionId: toStringValue(raw.sessionId, row.session_id ?? ""),
    pausedAt: toStringValue(raw.pausedAt, row.paused_at ?? row.created_at),
    resumedAt: toOptionalString(raw.resumedAt) ?? toOptionalString(row.resumed_at)
  };
}

function groupByOwnerId<T>(rows: T[], getOwnerId: (row: T) => string | null | undefined): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  rows.forEach((row) => {
    const ownerId = getOwnerId(row);
    if (!ownerId) {
      return;
    }
    const ownerRows = grouped.get(ownerId) ?? [];
    ownerRows.push(row);
    grouped.set(ownerId, ownerRows);
  });
  return grouped;
}

function mapNormalizedSession(
  row: SessionRow,
  params: {
    items?: SessionItemRow[];
    pauseLogs?: SessionPauseLog[];
    comboApplications?: SessionComboApplicationRow[];
  } = {}
): Session {
  const raw = toRecord(row.raw_data);
  const rejected = row.status === "closed" && row.close_disposition === "rejected" && row.closed_bill_id === null;
  const rawPauseLogIds = toStringArray(raw.pauseLogIds);
  const rowPauseLogIds = toStringArray(row.pause_log_ids);
  const groupedPauseLogIds = (params.pauseLogs ?? []).map((log) => log.id);
  return {
    id: row.id,
    stationId: toStringValue(raw.stationId, row.station_id ?? ""),
    remoteRevision: row.updated_at,
    frameState: row.frame_state ?? undefined,
    stationNameSnapshot: toStringValue(raw.stationNameSnapshot, row.station_name_snapshot ?? ""),
    mode: toStationMode(raw.mode, toStationMode(row.mode)),
    // Financial validation compares these values with the typed normalized
    // columns. Prefer those columns so stale compatibility JSON cannot corrupt
    // a carried-session checkout. A legacy NULL start may still use raw data.
    startedAt: toStringValue(row.started_at, toStringValue(raw.startedAt, row.created_at)),
    endedAt: row.ended_at === undefined ? toOptionalString(raw.endedAt) : toOptionalString(row.ended_at),
    status: rejected ? "closed" : toSessionStatus(raw.status, toSessionStatus(row.status)),
    customerId: toOptionalString(raw.customerId) ?? toOptionalString(row.customer_id),
    customerName: toOptionalString(raw.customerName) ?? toOptionalString(row.customer_name),
    customerPhone: toOptionalString(raw.customerPhone) ?? toOptionalString(row.customer_phone),
    playMode: row.play_mode === undefined ? toPlayMode(raw.playMode) : toPlayMode(row.play_mode),
    ltpEligible: row.ltp_eligible === undefined ? toBooleanValue(raw.ltpEligible, false) : row.ltp_eligible,
    ltpOutcome: row.ltp_outcome === undefined ? toLtpOutcome(raw.ltpOutcome) : toLtpOutcome(row.ltp_outcome),
    ltpDiscountApplied: row.ltp_discount_applied === undefined
      ? (typeof raw.ltpDiscountApplied === "boolean" ? raw.ltpDiscountApplied : undefined)
      : (typeof row.ltp_discount_applied === "boolean" ? row.ltp_discount_applied : undefined),
    pricingSnapshot:
      toRecordArray(raw.pricingSnapshot).length > 0
        ? (raw.pricingSnapshot as PricingRule[])
        : toRecordArray(row.pricing_snapshot).map((entry) => ({
            id: toStringValue(entry.id, ""),
            stationId: toStringValue(entry.stationId, ""),
            label: toStringValue(entry.label, ""),
            startMinute: toNumberValue(entry.startMinute, 0),
            endMinute: toNumberValue(entry.endMinute, 0),
            hourlyRate: toNumberValue(entry.hourlyRate, 0)
          })),
    items: (params.items ?? []).map(mapNormalizedSaleLine),
    comboApplications: (params.comboApplications ?? []).map(row => mapNormalizedComboApplication(row, "game")),
    pauseLogIds:
      rawPauseLogIds.length > 0 ? rawPauseLogIds : rowPauseLogIds.length > 0 ? rowPauseLogIds : groupedPauseLogIds,
    continuedFromSessionIds: rejected ? undefined : toStringArray(raw.continuedFromSessionIds).length
      ? toStringArray(raw.continuedFromSessionIds)
      : toStringArray(row.continued_from_session_ids).length
        ? toStringArray(row.continued_from_session_ids)
        : undefined,
    closedBillId: rejected ? undefined : toOptionalString(raw.closedBillId) ?? toOptionalString(row.closed_bill_id),
    closeDisposition: rejected ? "rejected" : toSessionCloseDisposition(raw.closeDisposition) ?? toSessionCloseDisposition(row.close_disposition),
    closeReason: rejected ? toOptionalString(row.close_reason) : toOptionalString(raw.closeReason) ?? toOptionalString(row.close_reason)
  };
}

function mapNormalizedCustomerTab(
  row: CustomerTabRow,
  params: {
    items?: CustomerTabItemRow[];
    comboApplications?: CustomerTabComboApplicationRow[];
  } = {}
): CustomerTab {
  const raw = toRecord(row.raw_data);
  return {
    id: row.id,
    remoteRevision: row.updated_at,
    customerId: toOptionalString(raw.customerId) ?? toOptionalString(row.customer_id),
    customerName: toStringValue(raw.customerName, row.customer_name),
    customerPhone: toOptionalString(raw.customerPhone) ?? toOptionalString(row.customer_phone),
    status: row.status === "closed" || raw.status === "closed" ? "closed" : "open",
    createdAt: toStringValue(raw.createdAt, row.opened_at ?? row.created_at),
    closedAt: toOptionalString(raw.closedAt) ?? toOptionalString(row.closed_at),
    items: (params.items ?? []).map(mapNormalizedSaleLine) as CustomerTabItem[],
    comboApplications: (params.comboApplications ?? []).map(row => mapNormalizedComboApplication(row, "consumables")),
    continuedFromSessionIds: toStringArray(raw.continuedFromSessionIds).length
      ? toStringArray(raw.continuedFromSessionIds)
      : toStringArray(row.continued_from_session_ids).length
        ? toStringArray(row.continued_from_session_ids)
        : undefined,
    closedBillId: toOptionalString(raw.closedBillId) ?? toOptionalString(row.closed_bill_id),
    closeDisposition:
      toCustomerTabCloseDisposition(raw.closeDisposition) ?? toCustomerTabCloseDisposition(row.close_disposition),
    closeReason: toOptionalString(raw.closeReason) ?? toOptionalString(row.close_reason)
  };
}

function toExpensePaymentMode(value: unknown): ExpensePaymentMode | undefined {
  return value === "cash" || value === "upi" || value === "split" ? value : undefined;
}

export function mapNormalizedExpense(row: ExpenseRow): Expense {
  const raw = toRecord(row.raw_data);
  return {
    id: row.id,
    remoteRevision: row.updated_at,
    remoteOrganizationId: row.organization_id,
    title: toStringValue(raw.title, row.title),
    category: toStringValue(raw.category, row.category ?? "Miscellaneous"),
    amount: toNumberValue(raw.amount, row.amount),
    paymentMode: toExpensePaymentMode(raw.paymentMode) ?? toExpensePaymentMode(row.payment_mode),
    cashAmount:
      raw.cashAmount !== undefined || row.cash_amount !== null
        ? toNumberValue(raw.cashAmount, row.cash_amount)
        : undefined,
    upiAmount:
      raw.upiAmount !== undefined || row.upi_amount !== null
        ? toNumberValue(raw.upiAmount, row.upi_amount)
        : undefined,
    spentAt: toStringValue(raw.spentAt, row.spent_at ?? ""),
    notes: toOptionalString(raw.notes) ?? toOptionalString(row.notes),
    createdByUserId: toStringValue(raw.createdByUserId, row.created_by_user_id ?? "")
  };
}

export function mapNormalizedExpenseTemplate(row: ExpenseTemplateRow): ExpenseTemplate {
  const raw = toRecord(row.raw_data);
  return {
    id: row.id,
    remoteOrganizationId: row.organization_id,
    remoteRevision: row.updated_at,
    title: toStringValue(raw.title, row.title),
    category: toStringValue(raw.category, row.category ?? "Miscellaneous"),
    amount: toNumberValue(raw.amount, row.amount),
    frequency: "monthly",
    startMonth: toStringValue(raw.startMonth, row.start_month ?? ""),
    active: toBooleanValue(raw.active, row.active),
    notes: toOptionalString(raw.notes) ?? toOptionalString(row.notes),
    createdByUserId: toStringValue(raw.createdByUserId, row.created_by_user_id ?? "")
  };
}

export function mapNormalizedExpenseTemplateOverride(row: ExpenseTemplateOverrideRow): ExpenseTemplateOverride {
  const raw = toRecord(row.raw_data);
  return {
    id: row.id,
    remoteRevision: row.updated_at,
    templateId: toStringValue(raw.templateId, row.template_id ?? ""),
    monthKey: toStringValue(raw.monthKey, row.month_key ?? ""),
    amount:
      raw.amount === null || row.amount === null
        ? null
        : toNumberValue(raw.amount, row.amount),
    skipReason: toOptionalString(raw.skipReason) ?? toOptionalString(row.skip_reason),
    notes: toOptionalString(raw.notes) ?? toOptionalString(row.notes),
    createdByUserId: toStringValue(raw.createdByUserId, row.created_by_user_id ?? ""),
    updatedAt: toStringValue(raw.updatedAt, row.updated_at_source ?? "")
  };
}

export function buildNormalizedExpenseAdminData(params: {
  expenses: ExpenseRow[];
  expenseTemplates: ExpenseTemplateRow[];
  expenseTemplateOverrides: ExpenseTemplateOverrideRow[];
}): NormalizedExpenseAdminData {
  return {
    expenses: params.expenses.map(mapNormalizedExpense),
    expenseTemplates: params.expenseTemplates.map(mapNormalizedExpenseTemplate),
    expenseTemplateOverrides: params.expenseTemplateOverrides.map(mapNormalizedExpenseTemplateOverride)
  };
}

function toStockMovementType(value: unknown): StockMovementType {
  return value === "restock" ||
    value === "sale" ||
    value === "adjustment" ||
    value === "void_refund_reversal" ||
    value === "session_reservation" ||
    value === "session_reservation_void"
    ? value
    : "adjustment";
}

export function mapNormalizedStockMovement(row: StockMovementRow): StockMovement {
  const raw = toRecord(row.raw_data);
  return {
    id: row.id,
    itemId: toStringValue(raw.itemId, row.item_id ?? ""),
    type: toStockMovementType(raw.type ?? row.type),
    quantity: toNumberValue(raw.quantity, row.quantity),
    reason: toStringValue(raw.reason, row.reason ?? ""),
    createdAt: toStringValue(raw.createdAt, row.movement_at ?? row.created_at),
    userId: toStringValue(raw.userId, row.user_id ?? ""),
    relatedBillId: toOptionalString(raw.relatedBillId) ?? toOptionalString(row.related_bill_id)
  };
}

export function mapNormalizedAuditLog(row: AuditLogRow): AuditLog {
  const raw = toRecord(row.raw_data);
  return {
    id: row.id,
    action: toStringValue(raw.action, row.action),
    entityType: toStringValue(raw.entityType, row.entity_type ?? ""),
    entityId: toStringValue(raw.entityId, row.entity_id ?? ""),
    message: toStringValue(raw.message, row.message ?? ""),
    // The typed timestamp is the normalized source of truth. Legacy/raw JSON may
    // contain a timezone-less value, which browsers otherwise interpret as local
    // time and display several hours away from the actual audit event.
    createdAt: toStringValue(row.audit_at, toStringValue(raw.createdAt, row.created_at)),
    userId: toStringValue(raw.userId, row.user_id ?? "")
  };
}

export function buildNormalizedConfigData(params: {
  organization: OrganizationRow;
  inventoryCategories: InventoryCategoryRow[];
  stations: StationRow[];
  pricingRules: PricingRuleRow[];
}): NormalizedConfigData {
  return {
    organizationId: params.organization.id,
    businessProfile: mapNormalizedBusinessProfile(params.organization),
    inventoryCategories: params.inventoryCategories.map((row) => row.name).filter(Boolean),
    stations: params.stations.map(mapNormalizedStation),
    pricingRules: params.pricingRules.map(mapNormalizedPricingRule)
  };
}

export function buildNormalizedCatalogData(params: {
  inventoryItems: InventoryItemRow[];
  saleVariants: SaleVariantRow[];
}): NormalizedCatalogData {
  const variantsByItemId = new Map<string, SaleVariant[]>();
  params.saleVariants.forEach((row) => {
    const variants = variantsByItemId.get(row.inventory_item_id) ?? [];
    variants.push(mapNormalizedSaleVariant(row));
    variantsByItemId.set(row.inventory_item_id, variants);
  });
  return {
    inventoryItems: params.inventoryItems.map((row) => mapNormalizedInventoryItem(row, variantsByItemId.get(row.id) ?? []))
  };
}

export function buildNormalizedComboData(params: {
  combos: ComboRow[];
  stationTargets: ComboStationTargetRow[];
  fixedItems: ComboFixedItemRow[];
  choiceGroups: ComboChoiceGroupRow[];
  choiceOptions: ComboChoiceOptionRow[];
}): NormalizedComboData {
  const stationIdsByComboId = new Map<string, string[]>();
  params.stationTargets.forEach((row) => {
    const stationIds = stationIdsByComboId.get(row.combo_id) ?? [];
    stationIds.push(row.station_id);
    stationIdsByComboId.set(row.combo_id, stationIds);
  });

  const fixedItemsByComboId = new Map<string, ComboFixedItem[]>();
  params.fixedItems.forEach((row) => {
    const fixedItems = fixedItemsByComboId.get(row.combo_id) ?? [];
    fixedItems.push(mapNormalizedComboFixedItem(row));
    fixedItemsByComboId.set(row.combo_id, fixedItems);
  });

  const optionIdsByGroupKey = new Map<string, string[]>();
  params.choiceOptions.forEach((row) => {
    const groupKey = `${row.combo_id}:${row.choice_group_id}`;
    const optionIds = optionIdsByGroupKey.get(groupKey) ?? [];
    optionIds.push(row.option_id);
    optionIdsByGroupKey.set(groupKey, optionIds);
  });

  const choiceGroupsByComboId = new Map<string, ComboChoiceGroup[]>();
  params.choiceGroups.forEach((row) => {
    const choiceGroups = choiceGroupsByComboId.get(row.combo_id) ?? [];
    choiceGroups.push(mapNormalizedComboChoiceGroup(row, optionIdsByGroupKey.get(`${row.combo_id}:${row.id}`) ?? []));
    choiceGroupsByComboId.set(row.combo_id, choiceGroups);
  });

  return {
    combos: params.combos.map((row) =>
      mapNormalizedComboPackage(row, {
        stationIds: stationIdsByComboId.get(row.id) ?? [],
        fixedItems: fixedItemsByComboId.get(row.id) ?? [],
        choiceGroups: choiceGroupsByComboId.get(row.id) ?? []
      })
    )
  };
}

export function buildNormalizedLiveData(params: {
  sessions: SessionRow[];
  sessionPauseLogs: SessionPauseLogRow[];
  sessionItems: SessionItemRow[];
  sessionComboApplications: SessionComboApplicationRow[];
  customerTabs: CustomerTabRow[];
  customerTabItems: CustomerTabItemRow[];
  customerTabComboApplications: CustomerTabComboApplicationRow[];
}): NormalizedLiveData {
  const sessionItemsBySessionId = groupByOwnerId(params.sessionItems, (row) => row.session_id);
  const sessionComboApplicationsBySessionId = groupByOwnerId(params.sessionComboApplications, (row) => row.session_id);
  const pauseLogs = params.sessionPauseLogs.map(mapNormalizedSessionPauseLog);
  const pauseLogsBySessionId = groupByOwnerId(pauseLogs, (row) => row.sessionId);
  const customerTabItemsByTabId = groupByOwnerId(params.customerTabItems, (row) => row.customer_tab_id);
  const customerTabComboApplicationsByTabId = groupByOwnerId(
    params.customerTabComboApplications,
    (row) => row.customer_tab_id
  );

  return {
    sessions: params.sessions.map((row) =>
      mapNormalizedSession(row, {
        items: sessionItemsBySessionId.get(row.id) ?? [],
        pauseLogs: pauseLogsBySessionId.get(row.id) ?? [],
        comboApplications: sessionComboApplicationsBySessionId.get(row.id) ?? []
      })
    ),
    sessionPauseLogs: pauseLogs,
    customerTabs: params.customerTabs.map((row) =>
      mapNormalizedCustomerTab(row, {
        items: customerTabItemsByTabId.get(row.id) ?? [],
        comboApplications: customerTabComboApplicationsByTabId.get(row.id) ?? []
      })
    )
  };
}

export async function loadNormalizedActiveOrganization(client: SupabaseClient = getSupabaseClient()): Promise<OrganizationRow> {
  const organization = assertNormalizedResult(
    await withNormalizedReadTimeout(
      client
        .from("organizations")
        .select("id, name, business_profile")
        .eq("active", true)
        .order("created_at", { ascending: true })
        .limit(1)
        .maybeSingle(),
      "loading the active organization"
    ),
    "loading the active organization"
  ) as OrganizationRow;
  rememberNormalizedOrganizationId(organization.id);
  return organization;
}

export async function loadNormalizedConfigData(client: SupabaseClient = getSupabaseClient()): Promise<NormalizedConfigData> {
  const organization = await loadNormalizedActiveOrganization(client);

  const organizationId = organization.id;
  const [inventoryCategories, stations, pricingRules] = await Promise.all([
    readMany<InventoryCategoryRow>(
      client
        .from("inventory_categories")
        .select("name")
        .eq("organization_id", organizationId)
        .order("name", { ascending: true }),
      "loading normalized inventory categories"
    ),
    readMany<StationRow>(
      client
        .from("stations")
        .select("id, name, mode, active, ltp_enabled, notes, raw_data")
        .eq("organization_id", organizationId)
        .order("name", { ascending: true }),
      "loading normalized stations"
    ),
    readMany<PricingRuleRow>(
      client
        .from("pricing_rules")
        .select("id, station_id, label, start_minute, end_minute, hourly_rate, raw_data")
        .eq("organization_id", organizationId)
        .order("station_id", { ascending: true })
        .order("start_minute", { ascending: true }),
      "loading normalized pricing rules"
    )
  ]);

  return buildNormalizedConfigData({ organization, inventoryCategories, stations, pricingRules });
}

// Embed variants in the same database statement as the revision they belong to.
function catalogQuery(org: string, client: SupabaseClient) {
  return client.from("inventory_items")
    .select("*, sale_variants(inventory_item_id,id,name,price,stock_units_per_sale,barcode,active,raw_data)")
    .eq("organization_id", org).order("name", { referencedTable: "sale_variants" });
}

type CatalogRow = InventoryItemRow & { sale_variants: SaleVariantRow[] };

function mapCatalogRows(rows: CatalogRow[]): InventoryItem[] {
  return rows.map(row => mapNormalizedInventoryItem(row, row.sale_variants.map(mapNormalizedSaleVariant)));
}

export async function loadNormalizedCatalogData(
  organizationId: string, client: SupabaseClient = getSupabaseClient()
): Promise<NormalizedCatalogData> {
  const items: InventoryItem[] = [];
  const pageSize = 500;
  let afterId = "";
  for (;;) {
    const rows = await readMany<CatalogRow>(
      catalogQuery(organizationId, client).gt("id", afterId).order("id").limit(pageSize).returns<CatalogRow[]>(), "loading normalized inventory items"
    );
    items.push(...mapCatalogRows(rows));
    if (rows.length < pageSize) {
      items.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      return { inventoryItems: items };
    }
    afterId = rows[rows.length - 1].id;
  }
}

export async function loadNormalizedInventoryItemsByIds(
  organizationId: string, ids: string[], client: SupabaseClient = getSupabaseClient()
): Promise<InventoryItem[]> {
  if (!ids.length) return [];
  const rows = await readMany<CatalogRow>(
    catalogQuery(organizationId, client).in("id", [...new Set(ids)]).returns<CatalogRow[]>(),
    "reading changed inventory items and variants"
  );
  return mapCatalogRows(rows);
}

export async function loadInventoryCategoryNames(organizationId: string, client: SupabaseClient): Promise<string[]> {
  const rows = await readMany<InventoryCategoryRow>(
    client.from("inventory_categories").select("name").eq("organization_id", organizationId).order("name"),
    "refreshing inventory categories"
  );
  return rows.map(row => row.name);
}

export async function loadMissedCatalogEdits(organizationId: string, previous: InventoryItem[], client: SupabaseClient): Promise<InventoryItem[]> {
  const known = new Map(previous.map(item => [item.id, item.catalogRowVersion]));
  const edited: InventoryItem[] = [];
  const pageSize = 100;
  let afterId = "";
  for (;;) {
    const rows = await readMany<{ id: string; catalog_row_version: number }>(
      client.from("inventory_items").select("id,catalog_row_version").eq("organization_id", organizationId)
        .gt("catalog_row_version", 0).gt("id", afterId).order("id").limit(pageSize),
      "checking catalog edit revisions after subscribing"
    );
    const changed = rows.filter(row => row.catalog_row_version !== known.get(row.id));
    edited.push(...await loadNormalizedInventoryItemsByIds(organizationId, changed.map(row => row.id), client));
    if (rows.length < pageSize) return edited;
    afterId = rows[rows.length - 1].id;
  }
}

interface JoinedComboRow extends ComboRow {
  combo_station_targets: ComboStationTargetRow[];
  combo_fixed_items: ComboFixedItemRow[];
  combo_choice_groups: (ComboChoiceGroupRow & { combo_choice_options: ComboChoiceOptionRow[] })[];
}

function comboQuery(organizationId: string, client: SupabaseClient) {
  return client.from("combos")
    .select("*,combo_station_targets(combo_id,station_id),combo_fixed_items(combo_id,id,sellable_option_id,quantity,raw_data),combo_choice_groups(combo_id,id,label,required_quantity,raw_data,combo_choice_options(combo_id,choice_group_id,option_id))")
    .eq("organization_id", organizationId)
    .order("station_id", { referencedTable: "combo_station_targets" })
    .order("created_at", { referencedTable: "combo_fixed_items" }).order("id", { referencedTable: "combo_fixed_items" })
    .order("created_at", { referencedTable: "combo_choice_groups" }).order("id", { referencedTable: "combo_choice_groups" })
    .order("option_id", { referencedTable: "combo_choice_groups.combo_choice_options" });
}

async function hydrateJoinedCombos(organizationId: string, rows: JoinedComboRow[], client: SupabaseClient): Promise<ComboPackage[]> {
  const sparse = rows.filter(row => row.availability_owned && !row.definition_owned);
  const embedded = rows.filter(row => !row.availability_owned || row.definition_owned);
  const groups = embedded.flatMap(row => row.combo_choice_groups);
  const combos = buildNormalizedComboData({ combos: embedded, stationTargets: embedded.flatMap(row => row.combo_station_targets),
    fixedItems: embedded.flatMap(row => row.combo_fixed_items), choiceGroups: groups,
    choiceOptions: groups.flatMap(group => group.combo_choice_options) }).combos;
  const byId = new Map(combos.map(combo => [combo.id, combo]));
  // Each result contains the parent and its entire recipe at a single database snapshot.
  for (let start = 0; start < sparse.length; start += 100) {
    const batch = sparse.slice(start, start + 100);
    const expected = new Map(batch.map(row => [row.id, row.definition_revision]));
    const complete = await readMany<ComboRow & { organization_id: string }>(client.rpc("read_combo_availability_recipes", {
      p_organization_id: organizationId, p_ids: [...expected.keys()]
    }), "reading complete combo availability recipes");
    for (const row of complete) {
      const revision = expected.get(row.id);
      if (row.organization_id !== organizationId || revision === undefined || !Number.isSafeInteger(row.definition_revision) ||
          (row.definition_revision ?? -1) < revision) throw new Error("Unable to verify the complete combo recipe.");
      expected.delete(row.id);
      byId.set(row.id, mapNormalizedComboPackage(row, { completeRawRecipe: true }));
    }
    if (expected.size) throw new Error("A complete combo recipe is missing.");
  }
  return rows.map(row => byId.get(row.id)!);
}

export async function loadNormalizedCombosByIds(organizationId: string, ids: string[], client: SupabaseClient): Promise<ComboPackage[]> {
  if (!ids.length) return [];
  const rows = await readMany<JoinedComboRow>(comboQuery(organizationId, client).in("id", ids).returns<JoinedComboRow[]>(),
    "reading combo definitions");
  return hydrateJoinedCombos(organizationId, rows, client);
}

export async function loadMissedComboDefinitions(organizationId: string, previous: ComboPackage[], client: SupabaseClient,
  revisionAvailable: boolean): Promise<ComboPackage[]> {
  const known = new Map(previous.map(combo => [combo.id, combo]));
  const updated: ComboPackage[] = [];
  let after = "";
  for (;;) {
    const query = revisionAvailable
      ? client.from("combos").select("id,definition_revision").gt("definition_revision", 0)
      : client.from("combos").select("id,updated_at");
    const rows = await readMany<{ id: string; definition_revision?: number; updated_at?: string }>(query
      .eq("organization_id", organizationId).gt("id", after).order("id").limit(100)
      .returns<{ id: string; definition_revision?: number; updated_at?: string }[]>(), "checking for missed combo definitions");
    const changed = rows.filter(row => revisionAvailable
      ? known.get(row.id)?.definitionRevision !== row.definition_revision : known.get(row.id)?.updatedAt !== row.updated_at);
    updated.push(...await loadNormalizedCombosByIds(organizationId, changed.map(row => row.id), client));
    if (rows.length < 100) return updated;
    after = rows[rows.length - 1].id;
  }
}

export async function loadNormalizedComboData(
  organizationId: string, client: SupabaseClient = getSupabaseClient()
): Promise<NormalizedComboData> {
  const combos: ComboPackage[] = [];
  let after = "";
  for (;;) {
    const rows = await readMany<JoinedComboRow>(comboQuery(organizationId, client)
      .gt("id", after).order("id").limit(250).returns<JoinedComboRow[]>(), "loading normalized combo definitions");
    combos.push(...await hydrateJoinedCombos(organizationId, rows, client));
    if (rows.length < 250) return { combos: combos.sort((a, b) => a.name.localeCompare(b.name)) };
    after = rows[rows.length - 1].id;
  }
}

const EXPENSE_COLUMNS = "id, title, category, amount, payment_mode, cash_amount, upi_amount, spent_at, notes, created_by_user_id, raw_data, updated_at, organization_id";

export async function loadRecentExpenseRows(organizationId: string, client: SupabaseClient) {
  return readMany<ExpenseRow>(client.from("expenses").select(EXPENSE_COLUMNS)
    .eq("organization_id", organizationId).order("spent_at", { ascending: false })
    .order("id", { ascending: false }).limit(200), "loading normalized expenses");
}

export async function loadExpenseById(organizationId: string, id: string, client: SupabaseClient) {
  const rows = await readMany<ExpenseRow>(client.from("expenses").select(EXPENSE_COLUMNS)
    .eq("organization_id", organizationId).eq("id", id), "refreshing the changed expense");
  return rows.length ? mapNormalizedExpense(rows[0]) : null;
}

const TEMPLATE_COLUMNS = "id, organization_id, updated_at, title, category, amount, frequency, start_month, active, notes, created_by_user_id, raw_data";
const OVERRIDE_COLUMNS = "id, updated_at, template_id, month_key, amount, skip_reason, notes, created_by_user_id, updated_at_source, raw_data";

export async function loadExpenseTemplateById(org: string, id: string, client: SupabaseClient) {
  const rows = await readMany<ExpenseTemplateRow>(client.from("expense_templates").select(TEMPLATE_COLUMNS)
    .eq("organization_id", org).eq("id", id), "refreshing the recurring expense template");
  return rows.length ? mapNormalizedExpenseTemplate(rows[0]) : null;
}

export async function loadRecurringChangesByIds(org: string, templateIds: string[], overrideIds: string[], client: SupabaseClient) {
  const [templates, overrides] = await Promise.all([
    loadAllRecurringRows<ExpenseTemplateRow>(client, org, "expense_templates", TEMPLATE_COLUMNS, templateIds),
    loadAllRecurringRows<ExpenseTemplateOverrideRow>(client, org, "expense_template_overrides", OVERRIDE_COLUMNS, overrideIds)
  ]);
  return { templateIds, overrideIds, templates: templates.map(mapNormalizedExpenseTemplate), overrides: overrides.map(mapNormalizedExpenseTemplateOverride) };
}

async function loadAllRecurringRows<T extends { id: string }>(client: SupabaseClient, org: string,
  table: string, columns: string, ids?: string[], signal?: AbortSignal): Promise<T[]> {
  if (ids && !ids.length) return [];
  const rows: T[] = [];
  let cursor = "";
  for (;;) {
    if (signal?.aborted) throw new Error("Recurring read cancelled.");
    let query = client.from(table).select(columns, signal ? { count: "exact" } : {}).eq("organization_id", org).order("id").limit(500);
    if (signal) query = query.abortSignal(signal);
    if (ids) query = query.in("id", ids);
    if (cursor) query = query.gt("id", cursor);
    const result = await withNormalizedReadTimeout(query as unknown as PromiseLike<NormalizedQueryResult<T[]>>, "loading " + table);
    const page = assertNormalizedResult(result, "loading " + table);
    if (!page.length) return rows;
    const next = page[page.length - 1].id;
    if (!next || next === cursor) throw new Error("Unable to advance the recurring expense page.");
    rows.push(...page);
    if (page.length === result.count || (ids && rows.length === ids.length)) return rows;
    cursor = next;
  }
}

export async function loadRecurringExpenseData(org: string, client: SupabaseClient, signal?: AbortSignal) {
  const [templates, overrides] = await Promise.all([
    loadAllRecurringRows<ExpenseTemplateRow>(client, org, "expense_templates", TEMPLATE_COLUMNS, undefined, signal),
    loadAllRecurringRows<ExpenseTemplateOverrideRow>(client, org, "expense_template_overrides", OVERRIDE_COLUMNS, undefined, signal)
  ]);
  return { expenseTemplates: templates.map(mapNormalizedExpenseTemplate).sort((a, b) => a.title.localeCompare(b.title)),
    expenseTemplateOverrides: overrides.map(mapNormalizedExpenseTemplateOverride).sort((a, b) => b.monthKey.localeCompare(a.monthKey)) };
}

export async function recurringReportMatches(org: string, data: Pick<AppData, "expenseTemplates" | "expenseTemplateOverrides">,
  client: SupabaseClient, signal: AbortSignal): Promise<boolean> {
  const matches = async (table: string, known: Array<{ id: string; remoteRevision?: string }>) => {
    const rows = await loadAllRecurringRows<{ id: string; updated_at: string }>(client, org, table, "id,updated_at", undefined, signal);
    if (rows.length !== known.length) return false;
    const revisions = new Map(known.map(row => [row.id, row.remoteRevision]));
    return rows.every(row => Boolean(row.updated_at) && revisions.get(row.id) === row.updated_at);
  };
  const [templates, overrides] = await Promise.all([
    matches("expense_templates", data.expenseTemplates), matches("expense_template_overrides", data.expenseTemplateOverrides)
  ]);
  return templates && overrides;
}

export async function loadNormalizedExpenseAdminData(
  organizationId: string,
  client: SupabaseClient = getSupabaseClient()
): Promise<NormalizedExpenseAdminData> {
  const [expenses, recurring] = await Promise.all([loadRecentExpenseRows(organizationId, client), loadRecurringExpenseData(organizationId, client)]);
  return { expenses: expenses.map(mapNormalizedExpense), ...recurring };
}

export async function loadNormalizedStockMovements(
  organizationId: string,
  query: NormalizedStockMovementQuery = {},
  client: SupabaseClient = getSupabaseClient()
): Promise<StockMovement[]> {
  let request = client
    .from("stock_movements")
    .select("id, item_id, type, quantity, reason, movement_at, user_id, related_bill_id, raw_data, created_at")
    .eq("organization_id", organizationId)
    .order("movement_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(Math.max(1, Math.min(5_000, Math.trunc(query.limit ?? 5_000))));

  if (query.fromIso) {
    request = request.gte("movement_at", query.fromIso);
  }
  if (query.toIsoExclusive) {
    request = request.lt("movement_at", query.toIsoExclusive);
  }

  const rows = await readMany<StockMovementRow>(request, "loading normalized stock movements");
  return rows.map(mapNormalizedStockMovement);
}

export async function loadNormalizedStockMovementsByIds(
  organizationId: string,
  movementIds: string[],
  client: SupabaseClient = getSupabaseClient()
): Promise<StockMovement[]> {
  const ids = Array.from(new Set(movementIds.filter(Boolean)));
  if (ids.length === 0) return [];
  const rows = await readMany<StockMovementRow>(
    client
      .from("stock_movements")
      .select("id, item_id, type, quantity, reason, movement_at, user_id, related_bill_id, raw_data, created_at")
      .eq("organization_id", organizationId)
      .in("id", ids),
    "loading changed stock movements"
  );
  return rows.map(mapNormalizedStockMovement);
}

export async function loadNormalizedAuditLogs(
  organizationId: string,
  query: { limit?: number } = {},
  client: SupabaseClient = getSupabaseClient()
): Promise<AuditLog[]> {
  const rows = await readMany<AuditLogRow>(
    client
      .from("audit_logs")
      .select("id, action, entity_type, entity_id, message, audit_at, user_id, raw_data, created_at")
      .eq("organization_id", organizationId)
      .order("audit_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(Math.max(1, Math.min(100, Math.trunc(query.limit ?? 20)))),
    "loading normalized audit logs"
  );
  return rows.map(mapNormalizedAuditLog);
}

export async function loadNormalizedAuditLogsByIds(
  organizationId: string,
  auditLogIds: string[],
  client: SupabaseClient = getSupabaseClient()
): Promise<AuditLog[]> {
  const ids = Array.from(new Set(auditLogIds.filter(Boolean)));
  if (ids.length === 0) return [];
  const rows = await readMany<AuditLogRow>(
    client
      .from("audit_logs")
      .select("id, action, entity_type, entity_id, message, audit_at, user_id, raw_data, created_at")
      .eq("organization_id", organizationId)
      .in("id", ids),
    "loading changed audit logs"
  );
  return rows.map(mapNormalizedAuditLog);
}

export async function loadNormalizedLiveData(
  organizationId: string,
  client: SupabaseClient = getSupabaseClient()
): Promise<NormalizedLiveData> {
  const [sessions, customerTabs] = await Promise.all([
    readMany<SessionRow>(
      client
        .from("sessions")
        .select(
          "id, station_id, station_name_snapshot, mode, started_at, ended_at, status, customer_id, customer_name, customer_phone, play_mode, ltp_eligible, ltp_outcome, ltp_discount_applied, pricing_snapshot, frame_state, pause_log_ids, continued_from_session_ids, closed_bill_id, close_disposition, close_reason, raw_data, created_at, updated_at"
        )
        .eq("organization_id", organizationId)
        .or("status.neq.closed,and(status.eq.closed,close_disposition.eq.hopped,closed_bill_id.is.null)")
        .order("started_at", { ascending: false })
        .order("id", { ascending: false }),
      "loading normalized live and recoverable sessions"
    ),
    readMany<CustomerTabRow>(
      client
        .from("customer_tabs")
        .select(
          "id, customer_id, customer_name, customer_phone, status, opened_at, closed_at, continued_from_session_ids, closed_bill_id, close_disposition, close_reason, raw_data, created_at, updated_at"
        )
        .eq("organization_id", organizationId)
        .eq("status", "open")
        .order("opened_at", { ascending: false })
        .order("id", { ascending: false }),
      "loading normalized open customer tabs"
    )
  ]);

  const sessionIds = sessions.map((session) => session.id);
  const customerTabIds = customerTabs.map((tab) => tab.id);

  const [sessionPauseLogs, sessionItems, sessionComboApplications, customerTabItems, customerTabComboApplications] =
    await Promise.all([
      sessionIds.length > 0
        ? readMany<SessionPauseLogRow>(
            client
              .from("session_pause_logs")
              .select("id, session_id, paused_at, resumed_at, raw_data, created_at")
              .eq("organization_id", organizationId)
              .in("session_id", sessionIds)
              .order("paused_at", { ascending: true })
              .order("id", { ascending: true }),
            "loading normalized open session pause logs"
          )
        : Promise.resolve([]),
      sessionIds.length > 0
        ? readMany<SessionItemRow>(
            client
              .from("session_items")
              .select(
                "session_id, id, inventory_item_id, name, quantity, unit_price, added_at, sold_as_pack_of, sale_variant_id, stock_units_per_sale, combo_application_id, combo_id, raw_data, created_at"
              )
              .eq("organization_id", organizationId)
              .in("session_id", sessionIds)
              .order("added_at", { ascending: true })
              .order("id", { ascending: true }),
            "loading normalized open session items"
          )
        : Promise.resolve([]),
      sessionIds.length > 0
        ? readMany<SessionComboApplicationRow>(
            client
              .from("session_combo_applications")
              .select(
                "session_id, id, combo_id, combo_name, price, included_minutes, applied_at, fixed_items, choices, raw_data, created_at"
              )
              .eq("organization_id", organizationId)
              .in("session_id", sessionIds)
              .order("applied_at", { ascending: true })
              .order("id", { ascending: true }),
            "loading normalized open session combo applications"
          )
        : Promise.resolve([]),
      customerTabIds.length > 0
        ? readMany<CustomerTabItemRow>(
            client
              .from("customer_tab_items")
              .select(
                "customer_tab_id, id, inventory_item_id, name, quantity, unit_price, added_at, sold_as_pack_of, sale_variant_id, stock_units_per_sale, combo_application_id, combo_id, raw_data, created_at"
              )
              .eq("organization_id", organizationId)
              .in("customer_tab_id", customerTabIds)
              .order("added_at", { ascending: true })
              .order("id", { ascending: true }),
            "loading normalized open customer tab items"
          )
        : Promise.resolve([]),
      customerTabIds.length > 0
        ? readMany<CustomerTabComboApplicationRow>(
            client
              .from("customer_tab_combo_applications")
              .select(
                "customer_tab_id, id, combo_id, combo_name, price, included_minutes, applied_at, fixed_items, choices, raw_data, created_at"
              )
              .eq("organization_id", organizationId)
              .in("customer_tab_id", customerTabIds)
              .order("applied_at", { ascending: true })
              .order("id", { ascending: true }),
            "loading normalized open customer tab combo applications"
          )
        : Promise.resolve([])
    ]);

  return buildNormalizedLiveData({
    sessions,
    sessionPauseLogs,
    sessionItems,
    sessionComboApplications,
    customerTabs,
    customerTabItems,
    customerTabComboApplications
  });
}

// Reconcile a peer's later revision only after reading the entire tab at that revision.
async function readComboChildren<T>(client: SupabaseClient, org: string, ownerColumn: string, id: string, table: string, order: string): Promise<T[]> {
  const rows: T[] = [];
  const pageSize = 200;
  let expectedCount: number | undefined;
  for (;;) {
    const response = await withNormalizedReadTimeout(client.from(table).select("*", { count: "exact" }).eq("organization_id", org)
      .eq(ownerColumn, id).order(order).order("id").range(rows.length, rows.length + pageSize - 1),
      "reading all rows for the changed combo owner");
    if (response.error) throw response.error;
    if (!Array.isArray(response.data) || typeof response.count !== "number") throw new Error("The complete combo owner could not be verified.");
    expectedCount ??= response.count;
    if (response.count !== expectedCount) throw new Error("The combo owner changed during recovery.");
    rows.push(...response.data as T[]);
    if (rows.length === response.count) return rows;
    if (!response.data.length || rows.length > response.count) throw new Error("The combo owner changed during recovery.");
  }
}
export async function readCoherentComboSession(org: string, id: string, client = getSupabaseClient()) {
  const parent = () => readMany<SessionRow>(client.from("sessions").select("*")
    .eq("organization_id", org).eq("id", id), "checking the session revision");
  const [initial] = await parent();
  if (!initial?.updated_at) throw new Error("The session could not be verified.");
  const [items, comboApplications, logs] = await Promise.all([
    readComboChildren<SessionItemRow>(client, org, "session_id", id, "session_items", "added_at"),
    readComboChildren<SessionComboApplicationRow>(client, org, "session_id", id, "session_combo_applications", "applied_at"),
    readComboChildren<SessionPauseLogRow>(client, org, "session_id", id, "session_pause_logs", "paused_at")
  ]);
  const [final] = await parent();
  if (final?.updated_at !== initial.updated_at || final.status !== initial.status) throw new Error("The session changed during recovery.");
  const sessionPauseLogs = logs.map(mapNormalizedSessionPauseLog);
  const session = mapNormalizedSession(initial, { items, comboApplications, pauseLogs: sessionPauseLogs });
  return { session, sessionPauseLogs };
}

export async function readCoherentCustomerTab(org: string, id: string, client: SupabaseClient = getSupabaseClient()) {
  const readParent = () => readMany<CustomerTabRow>(client.from("customer_tabs").select("*")
    .eq("organization_id", org).eq("id", id), "checking the customer tab revision");
  const [parent] = await readParent();
  if (!parent?.updated_at) return;


  const [items, comboApplications] = await Promise.all([
    readComboChildren<CustomerTabItemRow>(client, org, "customer_tab_id", id, "customer_tab_items", "added_at"),
    readComboChildren<CustomerTabComboApplicationRow>(client, org, "customer_tab_id", id, "customer_tab_combo_applications", "applied_at")
  ]);
  const [final] = await readParent();
  if (final?.updated_at === parent.updated_at && final.status === parent.status) {
    return mapNormalizedCustomerTab(parent, { items, comboApplications });
  }
}

// The parent query is already needed for full hydration. Publish only its typed
// terminal fields before fetching the historical child rows.
export type RejectedSessionRow = { sessionId: string; stationId: string; endedAt: string; reason: string; revision: string };

export async function loadNormalizedLiveDataByIds(
  organizationId: string,
  ids: { sessionIds?: string[]; customerTabIds?: string[] },
  client: SupabaseClient = getSupabaseClient(),
  onRejectedSession?: (row: RejectedSessionRow) => void
): Promise<NormalizedLiveData> {
  const sessionIds = Array.from(new Set((ids.sessionIds ?? []).filter(Boolean)));
  const customerTabIds = Array.from(new Set((ids.customerTabIds ?? []).filter(Boolean)));

  const [sessions, customerTabs] = await Promise.all([
    sessionIds.length > 0
      ? readMany<SessionRow>(
          client
            .from("sessions")
            .select(
              "id, station_id, station_name_snapshot, mode, started_at, ended_at, status, customer_id, customer_name, customer_phone, play_mode, ltp_eligible, ltp_outcome, ltp_discount_applied, pricing_snapshot, frame_state, pause_log_ids, continued_from_session_ids, closed_bill_id, close_disposition, close_reason, raw_data, created_at, updated_at"
            )
            .eq("organization_id", organizationId)
            .in("id", sessionIds),
          "loading normalized changed sessions"
        )
      : Promise.resolve([]),
    customerTabIds.length > 0
      ? readMany<CustomerTabRow>(
          client
            .from("customer_tabs")
            .select(
              "id, customer_id, customer_name, customer_phone, status, opened_at, closed_at, continued_from_session_ids, closed_bill_id, close_disposition, close_reason, raw_data, created_at, updated_at"
            )
            .eq("organization_id", organizationId)
            .in("id", customerTabIds),
          "loading normalized changed customer tabs"
        )
      : Promise.resolve([])
  ]);

  if (onRejectedSession && sessions.length === 1) {
    const [row] = sessions;
    if (row.status === "closed" && row.close_disposition === "rejected" && row.closed_bill_id === null &&
        row.station_id && row.ended_at && row.close_reason && row.updated_at) {
      onRejectedSession({ sessionId: row.id, stationId: row.station_id, endedAt: row.ended_at, reason: row.close_reason, revision: row.updated_at });
    }
  }
  const loadedSessionIds = sessions.map((session) => session.id);
  const loadedCustomerTabIds = customerTabs.map((tab) => tab.id);

  const [sessionPauseLogs, sessionItems, sessionComboApplications, customerTabItems, customerTabComboApplications] =
    await Promise.all([
      loadedSessionIds.length > 0
        ? readMany<SessionPauseLogRow>(
            client
              .from("session_pause_logs")
              .select("id, session_id, paused_at, resumed_at, raw_data, created_at")
              .eq("organization_id", organizationId)
              .in("session_id", loadedSessionIds)
              .order("paused_at", { ascending: true })
              .order("id", { ascending: true }),
            "loading normalized changed session pause logs"
          )
        : Promise.resolve([]),
      loadedSessionIds.length > 0
        ? readMany<SessionItemRow>(
            client
              .from("session_items")
              .select(
                "session_id, id, inventory_item_id, name, quantity, unit_price, added_at, sold_as_pack_of, sale_variant_id, stock_units_per_sale, combo_application_id, combo_id, raw_data, created_at"
              )
              .eq("organization_id", organizationId)
              .in("session_id", loadedSessionIds)
              .order("added_at", { ascending: true })
              .order("id", { ascending: true }),
            "loading normalized changed session items"
          )
        : Promise.resolve([]),
      loadedSessionIds.length > 0
        ? readMany<SessionComboApplicationRow>(
            client
              .from("session_combo_applications")
              .select(
                "session_id, id, combo_id, combo_name, price, included_minutes, applied_at, fixed_items, choices, raw_data, created_at"
              )
              .eq("organization_id", organizationId)
              .in("session_id", loadedSessionIds)
              .order("applied_at", { ascending: true })
              .order("id", { ascending: true }),
            "loading normalized changed session combo applications"
          )
        : Promise.resolve([]),
      loadedCustomerTabIds.length > 0
        ? readMany<CustomerTabItemRow>(
            client
              .from("customer_tab_items")
              .select(
                "customer_tab_id, id, inventory_item_id, name, quantity, unit_price, added_at, sold_as_pack_of, sale_variant_id, stock_units_per_sale, combo_application_id, combo_id, raw_data, created_at"
              )
              .eq("organization_id", organizationId)
              .in("customer_tab_id", loadedCustomerTabIds)
              .order("added_at", { ascending: true })
              .order("id", { ascending: true }),
            "loading normalized changed customer tab items"
          )
        : Promise.resolve([]),
      loadedCustomerTabIds.length > 0
        ? readMany<CustomerTabComboApplicationRow>(
            client
              .from("customer_tab_combo_applications")
              .select(
                "customer_tab_id, id, combo_id, combo_name, price, included_minutes, applied_at, fixed_items, choices, raw_data, created_at"
              )
              .eq("organization_id", organizationId)
              .in("customer_tab_id", loadedCustomerTabIds)
              .order("applied_at", { ascending: true })
              .order("id", { ascending: true }),
            "loading normalized changed customer tab combo applications"
          )
        : Promise.resolve([])
    ]);

  return buildNormalizedLiveData({
    sessions,
    sessionPauseLogs,
    sessionItems,
    sessionComboApplications,
    customerTabs,
    customerTabItems,
    customerTabComboApplications
  });
}

export async function loadNormalizedAppDataOverlay(params: {
  normalizedConfigReads: boolean;
  normalizedCatalogReads: boolean;
  normalizedComboReads: boolean;
  normalizedLiveReads?: boolean;
  client?: SupabaseClient;
}): Promise<{ organizationId?: string; appData: Partial<AppData> }> {
  const client = params.client ?? getSupabaseClient();
  const overlay: Partial<AppData> = {};
  let organizationId: string | undefined;

  if (params.normalizedConfigReads) {
    const configData = await loadNormalizedConfigData(client);
    organizationId = configData.organizationId;
    overlay.businessProfile = configData.businessProfile;
    overlay.inventoryCategories = configData.inventoryCategories;
    overlay.stations = configData.stations;
    overlay.pricingRules = configData.pricingRules;
  } else if (params.normalizedCatalogReads || params.normalizedComboReads || params.normalizedLiveReads) {
    const organization = await loadNormalizedActiveOrganization(client);
    organizationId = organization.id;
  }

  if (!organizationId) {
    if (params.normalizedCatalogReads || params.normalizedComboReads || params.normalizedLiveReads) {
      throw new Error("Normalized reads require an active organization.");
    }
    return { organizationId, appData: overlay };
  }

  // These slices share only the venue ID. Publish the overlay after all enabled reads succeed.
  const [catalog, combos, live] = await Promise.all([
    params.normalizedCatalogReads ? loadNormalizedCatalogData(organizationId, client) : undefined,
    params.normalizedComboReads ? loadNormalizedComboData(organizationId, client) : undefined,
    params.normalizedLiveReads ? loadNormalizedLiveData(organizationId, client) : undefined
  ]);
  if (catalog) overlay.inventoryItems = catalog.inventoryItems;
  if (combos) overlay.combos = combos.combos;
  if (live) Object.assign(overlay, live);

  return { organizationId, appData: overlay };
}
