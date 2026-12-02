import type { RealtimePostgresChangesPayload, SupabaseClient } from "@supabase/supabase-js";
import type { BackendFeatureFlags } from "./featureFlags";
import { loadNormalizedBillsByIds } from "./normalizedBillRegister";
import { loadNormalizedCustomersByIds } from "./normalizedCustomerSearch";
import { resolveNormalizedOrganizationId } from "./normalizedOrganization";
import {
  loadNormalizedInventoryItemsByIds,
  loadInventoryCategoryNames,
  loadExpenseById,
  loadRecurringChangesByIds,
  loadExpenseTemplateById,
  loadNormalizedCombosByIds,
  loadNormalizedAppDataOverlay,
  loadNormalizedAuditLogsByIds,
  loadNormalizedLiveDataByIds,
  type RejectedSessionRow,
  loadNormalizedStockMovementsByIds
} from "./normalizedReads";
import type { AppData } from "../types";

export interface OperationalEventRow {
  organization_id: string;
  id: string;
  event_type: string;
  entity_type: string;
  entity_id: string;
  entity_version?: number | null;
  created_by?: string | null;
  created_at: string;
  metadata: Record<string, unknown> | null;
}

export interface NormalizedRealtimeOverlay {
  appData: Partial<AppData>;
  savedCombo?: AppData["combos"][number];
  recurringChanges?: Awaited<ReturnType<typeof loadRecurringChangesByIds>>;
  templateChange?: { id: string; current: AppData["expenseTemplates"][number] | null };
  expenseChange?: { id: string; current: AppData["expenses"][number] | null };
  changedCheckoutItems?: AppData["inventoryItems"];
  editedCatalogItem?: AppData["inventoryItems"][number];
  refreshedSlices: string[];
  appStateVersion?: number;
  sourceMutationId?: string;
  requiresFullRefresh: boolean;
}

const LIVE_COLLECTIONS = new Set([
  "sessions",
  "session_pause_logs",
  "session_items",
  "session_combo_applications",
  "customer_tabs",
  "customer_tab_items",
  "customer_tab_combo_applications"
]);

const CATALOG_COLLECTIONS = new Set(["inventory_items", "sale_variants"]);
const COMBO_COLLECTIONS = new Set([
  "combos",
  "combo_station_targets",
  "combo_fixed_items",
  "combo_choice_groups",
  "combo_choice_options"
]);
const CONFIG_COLLECTIONS = new Set(["organizations", "inventory_categories", "stations", "pricing_rules"]);
const BILL_COLLECTIONS = new Set([
  "bills",
  "bill_lines",
  "bill_line_discounts",
  "bill_discounts",
  "payments"
]);

function toRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((entry) => (typeof entry === "string" ? entry.trim() : "")).filter(Boolean);
}

function toOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function toOptionalNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

export function getOperationalEventMetadata(event: OperationalEventRow): Record<string, unknown> {
  return toRecord(event.metadata);
}

export function getOperationalEventChangedRows(event: OperationalEventRow): Record<string, unknown> {
  return toRecord(getOperationalEventMetadata(event).changed_rows);
}

function changedRowsHasAny(changedRows: Record<string, unknown>, collections: Set<string>): boolean {
  return Object.keys(changedRows).some((key) => collections.has(key));
}

function changedRowIds(changedRows: Record<string, unknown>, key: string): string[] {
  return toStringArray(changedRows[key]);
}

function uniqueStrings(values: Array<string | undefined>): string[] {
  return Array.from(new Set(values.map((value) => value?.trim() ?? "").filter(Boolean)));
}

function needsLiveRefresh(event: OperationalEventRow, changedRows: Record<string, unknown>): boolean {
  if (event.entity_type === "session" || event.entity_type === "customer_tab") {
    return true;
  }
  return changedRowsHasAny(changedRows, LIVE_COLLECTIONS);
}

function getBillIdsForEvent(event: OperationalEventRow, changedRows: Record<string, unknown>): string[] {
  const metadata = getOperationalEventMetadata(event);
  return uniqueStrings([
    ...changedRowIds(changedRows, "bills"),
    toOptionalString(metadata.bill_id),
    event.entity_type === "bill" ? event.entity_id : undefined
  ]);
}

export function getNormalizedRealtimeRefreshPlan(event: OperationalEventRow): {
  requiresFullRefresh: boolean;
  normalizedConfigReads: boolean;
  normalizedCatalogReads: boolean;
  normalizedComboReads: boolean;
  normalizedLiveReads: boolean;
  changedSessionIds: string[];
  changedCustomerTabIds: string[];
  billIds: string[];
  paymentIds: string[];
  customerIds: string[];
  stockMovementIds: string[];
  auditLogIds: string[];
} {
  const metadata = getOperationalEventMetadata(event);
  const changedRows = getOperationalEventChangedRows(event);
  // Checkout v2 always includes inventory_items, also for game-only bills.
  const checkoutWithoutStockChanges =
    event.event_type === "financial_checkout_committed_v2" &&
    Array.isArray(changedRows.inventory_items) && changedRows.inventory_items.length === 0 &&
    !("sale_variants" in changedRows);
  const hasBillChanges =
    changedRowsHasAny(changedRows, BILL_COLLECTIONS) ||
    event.event_type.startsWith("financial_") ||
    event.entity_type === "bill";
  const changedSessionIds = uniqueStrings([
    ...changedRowIds(changedRows, "sessions"),
    event.entity_type === "session" ? event.entity_id : undefined
  ]);
  const changedCustomerTabIds = uniqueStrings([
    ...changedRowIds(changedRows, "customer_tabs"),
    event.entity_type === "customer_tab" ? event.entity_id : undefined
  ]);
  const hasLiveChanges = needsLiveRefresh(event, changedRows);
  const canPatchChangedLiveRows = changedSessionIds.length > 0 || changedCustomerTabIds.length > 0;
  const requiresFullRefresh =
    metadata.requires_full_refresh === true ||
    (event.event_type === "admin_data_committed" && event.entity_type === "admin_data") ||
    event.entity_type === "app_state" ||
    changedRowsHasAny(changedRows, CONFIG_COLLECTIONS);

  return {
    requiresFullRefresh,
    normalizedConfigReads: false,
    normalizedCatalogReads: !checkoutWithoutStockChanges && changedRowsHasAny(changedRows, CATALOG_COLLECTIONS),
    normalizedComboReads: changedRowsHasAny(changedRows, COMBO_COLLECTIONS),
    normalizedLiveReads: hasLiveChanges && !canPatchChangedLiveRows,
    changedSessionIds,
    changedCustomerTabIds,
    billIds: hasBillChanges ? getBillIdsForEvent(event, changedRows) : [],
    paymentIds: hasBillChanges ? changedRowIds(changedRows, "payments") : [],
    customerIds: changedRowIds(changedRows, "customers"),
    stockMovementIds: changedRowIds(changedRows, "stock_movements"),
    auditLogIds: changedRowIds(changedRows, "audit_logs")
  };
}

function mergeById<T extends { id: string }>(base: T[] | undefined, overlay: T[]): T[] {
  if (overlay.length === 0) {
    return base ?? [];
  }
  const overlayById = new Map(overlay.map((entry) => [entry.id, entry]));
  const merged = (base ?? []).map((entry) => overlayById.get(entry.id) ?? entry);
  const baseIds = new Set((base ?? []).map((entry) => entry.id));
  return [...overlay.filter((entry) => !baseIds.has(entry.id)), ...merged];
}

export async function loadNormalizedRealtimeOverlay(
  event: OperationalEventRow,
  _flags: BackendFeatureFlags,
  client: SupabaseClient,
  previousVersion?: number,
  onRejectedSession?: (row: RejectedSessionRow) => void
): Promise<NormalizedRealtimeOverlay> {
  const metadata = getOperationalEventMetadata(event);
  const plan = getNormalizedRealtimeRefreshPlan(event);
  const appStateVersion = toOptionalNumber(metadata.app_state_version);
  const sourceMutationId = toOptionalString(metadata.mutation_id);
  const refreshedSlices: string[] = [];
  const appData: Partial<AppData> = {};

  const changedRows = getOperationalEventChangedRows(event);
  const recurringCollections = ["expense_templates", "expense_template_overrides", "audit_logs"];
  const templateIds = changedRowIds(changedRows, "expense_templates");
  const overrideIds = changedRowIds(changedRows, "expense_template_overrides");
  // The legacy writer always sets requires_full_refresh. Its complete changed_rows and
  // consecutive version let us repair a template-only commit without reloading unrelated reports.
  if (_flags.normalizedBootstrap && metadata.requires_full_refresh === true && event.event_type === "admin_data_committed" && event.entity_type === "admin_data" &&
      previousVersion !== undefined && Number.isSafeInteger(previousVersion) && appStateVersion === previousVersion + 1 && Number.isSafeInteger(appStateVersion) &&
      (templateIds.length || overrideIds.length) && Object.entries(changedRows).every(([key, ids]) =>
        recurringCollections.includes(key) && Array.isArray(ids) && ids.length <= 50 && ids.every(id => typeof id === "string" && id.length > 0 && id === id.trim()))) {
    const read = async () => {
      const [recurringChanges, audits] = await Promise.all([
        loadRecurringChangesByIds(event.organization_id, templateIds, overrideIds, client),
        loadNormalizedAuditLogsByIds(event.organization_id, plan.auditLogIds, client)
      ]);
      if (audits.length !== new Set(plan.auditLogIds).size) throw new Error("Unable to refresh the recurring expense audit.");
      return { appData: { auditLogs: audits }, recurringChanges, refreshedSlices: Object.keys(changedRows),
        appStateVersion, sourceMutationId, requiresFullRefresh: false };
    };
    try {
      return await read();
    } catch {
      try {
        return await read();
      } catch {
        // Recover immediately even when the open channel receives no further events.
        return { appData, refreshedSlices: ["full_app_state"], appStateVersion, sourceMutationId, requiresFullRefresh: true };
      }
    }
  }

  if (event.entity_type === "expense_template" && ["create_expense_template", "edit_expense_template", "backfill_expense_template"].includes(event.event_type)) {
    const [current, audits] = await Promise.all([loadExpenseTemplateById(event.organization_id, event.entity_id, client),
      loadNormalizedAuditLogsByIds(event.organization_id, plan.auditLogIds, client)]);
    return { appData: { auditLogs: audits }, templateChange: { id: event.entity_id, current },
      sourceMutationId, refreshedSlices: ["expense_templates", "audit_logs"], requiresFullRefresh: false };
  }

  // Re-read the current row: a delayed create event can arrive after deletion.
  if (event.entity_type === "expense" && ["create_one_off_expense", "delete_one_off_expense"].includes(event.event_type)) {
    const [current, audits] = await Promise.all([
      loadExpenseById(event.organization_id, event.entity_id, client),
      loadNormalizedAuditLogsByIds(event.organization_id, plan.auditLogIds, client)
    ]);
    return { appData: { auditLogs: audits }, expenseChange: { id: event.entity_id, current },
      sourceMutationId, refreshedSlices: ["expenses", "audit_logs"], requiresFullRefresh: false };
  }

  if ((event.event_type === "combo_definition_saved" || event.event_type === "combo_availability_changed") && event.entity_type === "combo" && _flags.normalizedComboReads) {
    const [combos, audits] = await Promise.all([loadNormalizedCombosByIds(event.organization_id, [event.entity_id], client),
      loadNormalizedAuditLogsByIds(event.organization_id, plan.auditLogIds, client)]);
    if (combos.length !== 1 || combos[0].id !== event.entity_id || audits.length !== 1 ||
        audits[0].entityType !== "combo" || audits[0].entityId !== event.entity_id ||
        (event.event_type === "combo_availability_changed" && !["combo_archived", "combo_restored"].includes(audits[0].action))) {
      throw new Error("Unable to refresh the saved combo.");
    }
    return { appData: { auditLogs: audits }, savedCombo: combos[0], refreshedSlices: ["combos", "audit_logs"],
      sourceMutationId, requiresFullRefresh: false };
  }
  const stockEvent = _flags.normalizedStockMovement && event.event_type === "inventory_stock_movement_recorded";
  const availabilityEvent = event.event_type === "inventory_item_availability_changed" && _flags.normalizedCatalogEdit;
  if (event.entity_type === "inventory_item" && (availabilityEvent || stockEvent ||
      (_flags.normalizedCatalogEdit && (event.event_type === "inventory_item_edited" || event.event_type === "inventory_item_created")))) {
    const [items, audits, categories, movements] = await Promise.all([
      loadNormalizedInventoryItemsByIds(event.organization_id, [event.entity_id], client),
      loadNormalizedAuditLogsByIds(event.organization_id, plan.auditLogIds, client),
      changedRowIds(getOperationalEventChangedRows(event), "inventory_categories").length
        ? loadInventoryCategoryNames(event.organization_id, client) : undefined,
      stockEvent ? loadNormalizedStockMovementsByIds(event.organization_id, plan.stockMovementIds, client) : []
    ]);
    if (items.length !== 1 || audits.length !== 1) throw new Error("Unable to refresh the edited inventory item.");
    if (event.event_type === "inventory_item_created" && (audits[0].action !== "inventory_created" ||
        audits[0].entityId !== event.entity_id || audits[0].entityType !== "inventory_item")) {
      throw new Error("Unable to verify the new inventory item audit.");
    }
    if (stockEvent && (movements.length !== 1 || movements[0].itemId !== event.entity_id)) {
      throw new Error("Unable to refresh the recorded stock movement.");
    }
    return { appData: { auditLogs: audits, ...(stockEvent ? { stockMovements: movements } : {}), ...(categories ? { inventoryCategories: categories } : {}) }, editedCatalogItem: items[0], refreshedSlices: stockEvent ? ["catalog", "audit_logs", "stock_movements"] : ["catalog", "audit_logs"],
      sourceMutationId, requiresFullRefresh: false };
  }

  if (plan.requiresFullRefresh) {
    return {
      appData,
      refreshedSlices: ["full_app_state", ...(changedRowIds(getOperationalEventChangedRows(event), "expenses").length ? ["expenses"] : [])],
      appStateVersion,
      sourceMutationId,
      requiresFullRefresh: true
    };
  }

  // Checkout v2 persists the exact stock IDs. Fetch their authoritative definitions and
  // stock in one scoped query; unusual or incomplete receipts retain the catalog reload.
  const stockIds = changedRows.inventory_items;
  let changedCheckoutItems: AppData["inventoryItems"] | undefined;
  if (_flags.normalizedPeerRecovery && event.event_type === "financial_checkout_committed_v2" &&
      !("sale_variants" in changedRows) && Array.isArray(stockIds) && stockIds.length > 0 && stockIds.length <= 40 &&
      stockIds.every(id => typeof id === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(id))) {
    const ids = [...new Set<string>(stockIds)];
    const items = await loadNormalizedInventoryItemsByIds(event.organization_id, ids, client);
    const returned = new Set(items.map(item => item.id));
    if (ids.every(id => returned.has(id))) {
      changedCheckoutItems = items;
      refreshedSlices.push("catalog");
    }
  }
  const reloadCatalog = plan.normalizedCatalogReads && !changedCheckoutItems;
  if (plan.normalizedConfigReads || reloadCatalog || plan.normalizedComboReads || plan.normalizedLiveReads) {
    const overlay = await loadNormalizedAppDataOverlay({
      normalizedConfigReads: plan.normalizedConfigReads,
      normalizedCatalogReads: reloadCatalog,
      normalizedComboReads: plan.normalizedComboReads,
      normalizedLiveReads: plan.normalizedLiveReads,
      client
    });
    Object.assign(appData, overlay.appData);
    if (reloadCatalog) refreshedSlices.push("catalog");
    if (plan.normalizedComboReads) refreshedSlices.push("combos");
    if (plan.normalizedLiveReads) refreshedSlices.push("live");
  }

  if (plan.changedSessionIds.length > 0 || plan.changedCustomerTabIds.length > 0) {
    const livePatch = await loadNormalizedLiveDataByIds(
      event.organization_id,
      {
        sessionIds: plan.changedSessionIds,
        customerTabIds: plan.changedCustomerTabIds
      },
      client,
      event.event_type === "reject_session_v2" && event.entity_type === "session" &&
        metadata.mutation_kind === "rejectSession" && plan.changedSessionIds.length === 1 &&
        plan.changedSessionIds[0] === event.entity_id && !plan.changedCustomerTabIds.length ? onRejectedSession : undefined
    );
    appData.sessions = mergeById(appData.sessions, livePatch.sessions);
    appData.sessionPauseLogs = mergeById(appData.sessionPauseLogs, livePatch.sessionPauseLogs);
    appData.customerTabs = mergeById(appData.customerTabs, livePatch.customerTabs);
    refreshedSlices.push("changed_live_rows");
  }

  if (plan.billIds.length > 0 || plan.paymentIds.length > 0) {
    const billPatch = await loadNormalizedBillsByIds(
      {
        organizationId: event.organization_id,
        billIds: plan.billIds,
        paymentIds: plan.paymentIds
      },
      client
    );
    appData.bills = billPatch.bills;
    appData.payments = billPatch.payments;
    refreshedSlices.push("bills");
  }

  const [customers, stockMovements, auditLogs] = await Promise.all([
    loadNormalizedCustomersByIds(event.organization_id, plan.customerIds, client),
    loadNormalizedStockMovementsByIds(event.organization_id, plan.stockMovementIds, client),
    loadNormalizedAuditLogsByIds(event.organization_id, plan.auditLogIds, client)
  ]);
  if (customers.length > 0) {
    appData.customers = customers;
    refreshedSlices.push("customers");
  }
  if (stockMovements.length > 0) {
    appData.stockMovements = stockMovements;
    refreshedSlices.push("stock_movements");
  }
  if (auditLogs.length > 0) {
    appData.auditLogs = auditLogs;
    refreshedSlices.push("audit_logs");
  }

  return {
    appData,
    refreshedSlices,
    appStateVersion,
    sourceMutationId,
    requiresFullRefresh: false,
    changedCheckoutItems
  };
}

export function subscribeToOperationalEvents(
  client: SupabaseClient,
  onEvent: (event: OperationalEventRow) => void | Promise<void>,
  onSubscribed?: () => void,
  onInterrupted?: (status: string) => void
): () => void {
  const channel = client
    .channel("operational-events-sync")
    .on(
      "postgres_changes",
      {
        event: "INSERT",
        schema: "public",
        table: "operational_events"
      },
      (payload: RealtimePostgresChangesPayload<OperationalEventRow>) => {
        void onEvent(payload.new as OperationalEventRow);
      }
    )
    .subscribe((status) => {
      if (status === "SUBSCRIBED") onSubscribed?.();
      else if (status === "CLOSED" || status === "CHANNEL_ERROR" || status === "TIMED_OUT") onInterrupted?.(status);
    });

  return () => {
    void client.removeChannel(channel);
  };
}

export async function emitGenericAppStateSaveEvent(params: {
  client: SupabaseClient;
  activeUserId: string;
  appStateVersion: number;
  actionLabel?: string;
}): Promise<void> {
  const organizationId = await resolveNormalizedOrganizationId(params.client);
  await params.client.from("operational_events").insert({
    organization_id: organizationId,
    event_type: "app_state_saved",
    entity_type: "app_state",
    entity_id: "primary",
    created_by: params.activeUserId,
    metadata: {
      app_state_version: params.appStateVersion,
      action_label: params.actionLabel,
      requires_full_refresh: true,
      changed_rows: {
        app_state: ["primary"]
      }
    }
  });
}
