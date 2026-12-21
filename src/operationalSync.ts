import { matchingItem } from "./itemQuantities";
import { applyFrameCommand, resumeFrame, type FrameCommand } from "./frames";
import type { InventoryTaxAssignment } from "./taxCatalog";
import type {
  AppData,
  AuditLog,
  ComboPackage,
  Customer,
  CustomerTab,
  CustomerTabItem,
  Expense,
  ExpenseTemplate,
  InventoryItem,
  LtpOutcome,
  Session,
  SessionComboApplication,
  SessionItem,
  SessionPauseLog,
  StockMovement
} from "./types";
import {
  cloneValue,
  findCustomerProfileMatch,
  getCustomerDisplayName,
  getLineStockQuantity,
  normalizeCustomerName,
  normalizeCustomerPhone,
  sumBy
} from "./utils";

export const PENDING_OPERATION_STORAGE_KEY = "game-parlour-management-system/pending-operations/v1";

export type OperationalMutationKind =
  | "frameSession"
  | "createExpenseTemplate"
  | "editExpenseTemplate"
  | "backfillExpenseTemplate"
  | "createExpense"
  | "deleteExpense"
  | "editInventoryItem"
  | "setComboAvailability"
  | "saveComboDefinition"
  | "createInventoryItem"
  | "setInventoryItemAvailability"
  | "recordInventoryStockMovement"
  | "startSession"
  | "pauseSession"
  | "resumeSession"
  | "editPauseLog"
  | "deletePauseLog"
  | "recordSessionAudit"
  | "addSessionItem"
  | "removeSessionItem"
  | "hopSession"
  | "rejectSession"
  | "applySessionConsumablesCombo"
  | "repeatSessionCombo"
  | "openCustomerTab"
  | "linkCustomerTabContinuation"
  | "applyCustomerTabCombo"
  | "addCustomerTabItem"
  | "updateCustomerTabItemQuantity"
  | "removeCustomerTabItem"
  | "rejectCustomerTab"
  | "saveLiveSessionDetails"
  | "saveLiveCustomerTabDetails";

export type OperationalSyncStatus = "pending" | "syncing" | "failed" | "conflict";

export function isOrderItemWrite(kind: OperationalMutationKind) {
  return kind === "addSessionItem" || kind === "removeSessionItem" || kind === "addCustomerTabItem" ||
    kind === "updateCustomerTabItemQuantity" || kind === "removeCustomerTabItem";
}

export function shouldReapplyAcknowledgedOperationalMutation(kind: OperationalMutationKind) {
  return kind === "saveLiveSessionDetails" || kind === "saveLiveCustomerTabDetails";
}

export type OperationalMutationAcknowledgement =
  | { status: "synced" }
  | { status: "failed" | "conflict"; failureReason: string };

export function createOperationalMutationAcknowledgementRegistry() {
  const settledOutcomes = new Map<string, OperationalMutationAcknowledgement>();
  const waiters = new Map<
    string,
    {
      promise: Promise<OperationalMutationAcknowledgement>;
      resolve: (outcome: OperationalMutationAcknowledgement) => void;
      timeoutId?: number;
    }
  >();

  return {
    waitFor(mutationId: string, timeoutMs?: number): Promise<OperationalMutationAcknowledgement> {
      const settledOutcome = settledOutcomes.get(mutationId);
      if (settledOutcome) {
        settledOutcomes.delete(mutationId);
        return Promise.resolve(settledOutcome);
      }
      const existing = waiters.get(mutationId);
      if (existing) {
        return existing.promise;
      }
      let resolveOutcome!: (outcome: OperationalMutationAcknowledgement) => void;
      const promise = new Promise<OperationalMutationAcknowledgement>((resolve) => {
        resolveOutcome = resolve;
      });
      const timeoutId = timeoutMs === undefined
        ? undefined
        : window.setTimeout(() => {
            const waiter = waiters.get(mutationId);
            if (!waiter) {
              return;
            }
            waiters.delete(mutationId);
            waiter.resolve({
              status: "failed",
              failureReason: "The server did not confirm this action in time. Review the latest state before retrying."
            });
          }, timeoutMs);
      waiters.set(mutationId, { promise, resolve: resolveOutcome, timeoutId });
      return promise;
    },
    settle(mutationId: string, outcome: OperationalMutationAcknowledgement) {
      const waiter = waiters.get(mutationId);
      if (!waiter) {
        settledOutcomes.set(mutationId, outcome);
        if (settledOutcomes.size > 100) {
          const oldestMutationId = settledOutcomes.keys().next().value;
          if (oldestMutationId) {
            settledOutcomes.delete(oldestMutationId);
          }
        }
        return;
      }
      waiters.delete(mutationId);
      if (waiter.timeoutId !== undefined) {
        window.clearTimeout(waiter.timeoutId);
      }
      waiter.resolve(outcome);
    },
    discard(mutationId: string) {
      settledOutcomes.delete(mutationId);
      const waiter = waiters.get(mutationId);
      if (!waiter) {
        return;
      }
      waiters.delete(mutationId);
      if (waiter.timeoutId !== undefined) {
        window.clearTimeout(waiter.timeoutId);
      }
    },
    has(mutationId: string) {
      return waiters.has(mutationId) || settledOutcomes.has(mutationId);
    }
  };
}

interface OperationalCustomerPayload {
  id: string;
  name?: string;
  phone?: string;
  visitAt: string;
}

interface StartSessionPayload {
  session: Session;
  customer?: OperationalCustomerPayload;
  stockMovements: StockMovement[];
  auditLogs: AuditLog[];
}

interface PauseSessionPayload {
  sessionId: string;
  pauseLog: SessionPauseLog;
  auditLog: AuditLog;
}

interface ResumeSessionPayload {
  sessionId: string;
  pauseLogId?: string;
  resumedAt: string;
  auditLog: AuditLog;
}

interface EditPauseLogPayload {
  sessionId: string;
  pauseLog: SessionPauseLog;
  auditLog: AuditLog;
}

interface DeletePauseLogPayload {
  sessionId: string;
  pauseLogId: string;
  auditLog: AuditLog;
}

interface RecordSessionAuditPayload {
  auditLog: AuditLog;
}

interface AddSessionItemPayload {
  sessionId: string;
  item: SessionItem;
  stockMovement?: StockMovement;
  auditLog: AuditLog;
}

interface RemoveSessionItemPayload {
  sessionId: string;
  sessionItemId?: string;
  decrementItemId?: string;
  expectedQuantity?: number;
  stockMovement?: StockMovement;
  auditLog?: AuditLog;
}

interface RejectSessionPayload {
  session: Session;
  pauseLog?: SessionPauseLog;
  auditLog: AuditLog;
}

export interface RepeatSessionComboPayload {
  expectedRevision?: string;
  sessionId: string;
  comboApplication: SessionComboApplication;
  items: SessionItem[];
  stockMovements: StockMovement[];
  auditLog: AuditLog;
}

interface OpenCustomerTabPayload {
  tab: CustomerTab;
  customer?: OperationalCustomerPayload;
  auditLog: AuditLog;
}

interface LinkCustomerTabContinuationPayload {
  customerTabId: string;
  continuedFromSessionIds: string[];
  auditLogs: AuditLog[];
}

export interface ApplyCustomerTabComboPayload {
  customerTabId: string;
  comboApplication: SessionComboApplication;
  items: CustomerTabItem[];
  auditLog: AuditLog;
}

interface AddCustomerTabItemPayload {
  expectedQuantity?: number;
  expectedLineId?: string;
  customerTabId: string;
  line: CustomerTabItem;
  quantityDelta: number;
  auditLog: AuditLog;
}

interface UpdateCustomerTabItemQuantityPayload {
  expectedQuantity?: number;
  customerTabId: string;
  lineId: string;
  quantity: number;
}

interface RemoveCustomerTabItemPayload {
  expectedQuantity?: number;
  customerTabId: string;
  lineId: string;
  auditLog?: AuditLog;
}

interface RejectCustomerTabPayload {
  tab: CustomerTab;
  auditLog: AuditLog;
}

interface SaveLiveSessionDetailsPayload {
  sessionId: string;
  customer?: OperationalCustomerPayload;
  customerName?: string;
  customerPhone?: string;
  startedAt?: string;
  auditLog?: AuditLog;
}

interface SaveLiveCustomerTabDetailsPayload {
  customerTabId: string;
  customer?: OperationalCustomerPayload;
  customerName: string;
  customerPhone?: string;
  auditLog?: AuditLog;
}

export interface ComboAvailabilityPayload {
  action: "archive" | "restore";
  expected_revision: number;
  audit_log_id: string;
}

export interface ComboDefinitionPayload {
  action: "create" | "edit";
  expected_revision?: number;
  audit_log_id: string;
  combo: Omit<ComboPackage, "id" | "definitionRevision" | "createdAt" | "updatedAt">;
}

export interface InventoryItemCreationPayload {
  item: CatalogItemEditPayload["item"] & Pick<InventoryItem, "stockQty" | "unit">;
  audit_log_id: string;
}

export interface InventoryItemAvailabilityPayload {
  action: "archive" | "restore";
  expected_catalog_revision: number;
  reason?: string;
  audit_log_id: string;
}

export interface InventoryStockMovementPayload {
  movement_type: "restock" | "adjustment";
  quantity: number;
  reason: string;
  stock_movement_id: string;
  audit_log_id: string;
  expected_catalog_revision: number;
}

export interface CatalogItemEditPayload {
  expected_revision: number;
  audit_log_id: string;
  item: Pick<InventoryItem, "name" | "category" | "price" | "lowStockThreshold" | "barcode" |
    "isReusable" | "sellBaseItem" | "cigarettePack" | "saleVariants">;
  stock?: { expected: number; quantity: number };
}

export type ExpenseCreatePayload = {
  expense: Required<Pick<Expense, "title" | "category" | "amount" | "paymentMode" | "cashAmount" | "upiAmount" | "spentAt">> & Pick<Expense, "notes">;
  audit_log_id: string;
};
export type ExpenseDeletePayload = { expected_revision: string; audit_log_id: string };

export type TemplateKind = "createExpenseTemplate" | "editExpenseTemplate" | "backfillExpenseTemplate";
export type TemplateFields = Pick<ExpenseTemplate, "title" | "category" | "amount" | "frequency" | "startMonth" | "active" | "notes">;
export type TemplatePayload = { audit_log_id: string; expected_revision?: string; template: TemplateFields } |
  { audit_log_id: string; expected_revision: string; january_month: string };

export function isExpenseTemplateCommand(kind: OperationalMutationKind): kind is TemplateKind {
  return kind === "createExpenseTemplate" || kind === "editExpenseTemplate" || kind === "backfillExpenseTemplate";
}

export function isExpenseCommand(kind: OperationalMutationKind) {
  return kind === "createExpense" || kind === "deleteExpense";
}

export function getOperationalConflictRefresh(conflicts: OperationalMutation[]) {
  return {
    expenses: conflicts.some(mutation => isExpenseCommand(mutation.kind)),
    snapshot: conflicts.some(mutation => !isExpenseCommand(mutation.kind) && !isExpenseTemplateCommand(mutation.kind))
  };
}

export type OperationalMutationPayload =
  | FrameCommand
  | TemplatePayload
  | ExpenseCreatePayload
  | ExpenseDeletePayload
  | ComboAvailabilityPayload
  | ComboDefinitionPayload
  | InventoryItemCreationPayload
  | InventoryItemAvailabilityPayload
  | InventoryStockMovementPayload
  | CatalogItemEditPayload
  | StartSessionPayload
  | PauseSessionPayload
  | ResumeSessionPayload
  | EditPauseLogPayload
  | DeletePauseLogPayload
  | RecordSessionAuditPayload
  | AddSessionItemPayload
  | RemoveSessionItemPayload
  | RejectSessionPayload
  | RepeatSessionComboPayload
  | OpenCustomerTabPayload
  | LinkCustomerTabContinuationPayload
  | ApplyCustomerTabComboPayload
  | AddCustomerTabItemPayload
  | UpdateCustomerTabItemQuantityPayload
  | RemoveCustomerTabItemPayload
  | RejectCustomerTabPayload
  | SaveLiveSessionDetailsPayload
  | SaveLiveCustomerTabDetailsPayload;

export interface OperationalMutation {
  taxAssignment?: InventoryTaxAssignment;
  organizationId?: string;
  // Pinned when the command is created so retries retain the same server contract.
  requiresReview?: boolean;
  hopRevision?: string;
  hopLtpOutcome?: LtpOutcome;
  rejectionRevision?: string;
  confirmTabCombo?: boolean;
  tabComboBaseRevision?: string;
  id: string;
  kind: OperationalMutationKind;
  label: string;
  userId: string;
  createdAt: string;
  baseVersion: number;
  status: OperationalSyncStatus;
  templateOfferMonth?: string;
  entityType: "expense_template" | "session" | "customer_tab" | "inventory_item" | "combo" | "expense";
  entityId: string;
  payload: OperationalMutationPayload;
  failureReason?: string;
  retryPolicy?: "automatic" | "manual";
  optimistic?: boolean;
  acknowledgementRequired?: boolean;
}

export interface OperationalValidationResult {
  ok: boolean;
  reason?: string;
}

export interface OperationalRebaseResult {
  appData: AppData;
  pendingMutations: OperationalMutation[];
  conflicts: OperationalMutation[];
}

export function reconcileOperationalServerIdentity(
  source: AppData,
  mutation: OperationalMutation,
  changedRows: Record<string, unknown> = {}
) {
  if (mutation.kind !== "openCustomerTab") {
    return source;
  }
  const payload = mutation.payload as OpenCustomerTabPayload;
  const localCustomerId = payload.customer?.id;
  const changedCustomerIds = changedRows.customers;
  const serverCustomerId = Array.isArray(changedCustomerIds) && typeof changedCustomerIds[0] === "string"
    ? changedCustomerIds[0]
    : undefined;
  if (!localCustomerId || !serverCustomerId || localCustomerId === serverCustomerId) {
    return source;
  }

  const appData = cloneValue(source);
  for (const session of appData.sessions) {
    if (session.customerId === localCustomerId) {
      session.customerId = serverCustomerId;
    }
  }
  for (const tab of appData.customerTabs) {
    if (tab.id === payload.tab.id || tab.customerId === localCustomerId) {
      tab.customerId = serverCustomerId;
    }
  }
  for (const bill of appData.bills) {
    if (bill.customerId === localCustomerId) {
      bill.customerId = serverCustomerId;
    }
  }

  const localCustomer = appData.customers.find((customer) => customer.id === localCustomerId);
  const serverCustomer = appData.customers.find((customer) => customer.id === serverCustomerId);
  if (localCustomer && serverCustomer) {
    serverCustomer.phone = serverCustomer.phone || localCustomer.phone;
    serverCustomer.notes = serverCustomer.notes || localCustomer.notes;
    if (new Date(localCustomer.lastVisitAt).getTime() > new Date(serverCustomer.lastVisitAt).getTime()) {
      serverCustomer.lastVisitAt = localCustomer.lastVisitAt;
    }
    if (new Date(localCustomer.createdAt).getTime() < new Date(serverCustomer.createdAt).getTime()) {
      serverCustomer.createdAt = localCustomer.createdAt;
    }
    appData.customers = appData.customers.filter((customer) => customer.id !== localCustomerId);
  } else if (localCustomer) {
    localCustomer.id = serverCustomerId;
  } else if (!serverCustomer && payload.customer) {
    appData.customers.unshift({
      id: serverCustomerId,
      name: getCustomerDisplayName(payload.customer.name, payload.customer.phone),
      phone: payload.customer.phone?.trim() || undefined,
      createdAt: payload.customer.visitAt,
      lastVisitAt: payload.customer.visitAt
    });
  }
  return appData;
}

export function findPendingInventoryCreation(
  queue: OperationalMutation[], userId: string, organizationId: string, name: string, draftMutationId: string | null
): OperationalMutation | undefined {
  return queue.find((entry) => entry.kind === "createInventoryItem" && entry.userId === userId &&
    (!entry.organizationId || entry.organizationId === organizationId) &&
    (entry.id === draftMutationId ||
      (entry.payload as InventoryItemCreationPayload).item.name.toLowerCase() === name.toLowerCase()));
}

// Never infer a venue or a base revision for work saved by older clients.
// Keep the intent for exact receipt lookup or supervised reconciliation.
export function reviewStoredOrder(entry: OperationalMutation): OperationalMutation {
  if (entry.entityType !== "session" && entry.entityType !== "customer_tab") return entry;
  const missingRevision = entry.kind === "hopSession" ? !entry.hopRevision?.trim()
    : (entry.kind === "rejectSession" || entry.kind === "rejectCustomerTab") && !entry.rejectionRevision?.trim();
  if (entry.organizationId && !missingRevision && !entry.requiresReview) return entry;
  return { ...entry, requiresReview: true, status: "failed", retryPolicy: "manual", optimistic: false,
    acknowledgementRequired: true,
    failureReason: "Earlier action needs review. Check the original till and server record before repeating it." };
}

export function hasPinnedOperationalCommand(mutation: OperationalMutation): boolean {
  if (mutation.requiresReview || (mutation.organizationId && isOrderItemWrite(mutation.kind))) return true;
  return mutation.kind === "frameSession" || mutation.kind === "applySessionConsumablesCombo" || isExpenseTemplateCommand(mutation.kind) || isExpenseCommand(mutation.kind) || (mutation.kind === "applyCustomerTabCombo" && mutation.confirmTabCombo === true) || mutation.kind === "setComboAvailability" || mutation.kind === "saveComboDefinition" || mutation.kind === "createInventoryItem" || mutation.kind === "setInventoryItemAvailability" || mutation.kind === "recordInventoryStockMovement" || mutation.kind === "editInventoryItem" || (mutation.kind === "hopSession" && Boolean(mutation.hopRevision)) ||
    ((mutation.kind === "rejectSession" || mutation.kind === "rejectCustomerTab") && Boolean(mutation.rejectionRevision));
}

export function canRetryFromSyncPanel(mutation: OperationalMutation): boolean {
  if (mutation.requiresReview) return false;
  return mutation.status === "failed" && (mutation.retryPolicy !== "manual" || hasPinnedOperationalCommand(mutation));
}

export function isOperationalMutationSyncable(mutation: OperationalMutation) {
  if (mutation.requiresReview) return false;
  return (
    mutation.status === "pending" ||
    (mutation.status === "failed" && mutation.retryPolicy !== "manual")
  );
}

export function getOperationalMutationForDispatch(
  mutations: OperationalMutation[],
  mutationId: string
) {
  const mutation = mutations.find((entry) => entry.id === mutationId);
  if (
    !mutation ||
    (mutation.status !== "syncing" && !isOperationalMutationSyncable(mutation))
  ) {
    return undefined;
  }
  return mutation;
}

function insertFirstUnique<T extends { id: string }>(collection: T[], entry: T) {
  if (collection.some((candidate) => candidate.id === entry.id)) {
    return;
  }
  collection.unshift(cloneValue(entry));
}

function pushUnique<T extends { id: string }>(collection: T[], entry: T) {
  if (collection.some((candidate) => candidate.id === entry.id)) {
    return;
  }
  collection.push(cloneValue(entry));
}

function getSessionReservedQuantity(appData: AppData, itemId: string, ignoreSessionId?: string) {
  return sumBy(
    appData.sessions.filter((session) => session.status !== "closed" && session.id !== ignoreSessionId),
    (session) =>
      sumBy(
        session.items.filter((item) => item.inventoryItemId === itemId),
        (item) => getLineStockQuantity(item)
      )
  );
}

function getCustomerTabReservedQuantity(
  appData: AppData,
  itemId: string,
  options?: { ignoreCustomerTabId?: string; ignoreCustomerTabItemId?: string }
) {
  return sumBy(
    appData.customerTabs.filter((tab) => {
      if (tab.status !== "open") {
        return false;
      }
      if (options?.ignoreCustomerTabItemId) {
        return true;
      }
      return tab.id !== options?.ignoreCustomerTabId;
    }),
    (tab) =>
      sumBy(
        tab.items.filter(
          (item) =>
            item.inventoryItemId === itemId &&
            !(
              options?.ignoreCustomerTabItemId &&
              tab.id === options.ignoreCustomerTabId &&
              item.id === options.ignoreCustomerTabItemId
            )
        ),
        (item) => getLineStockQuantity(item)
      )
  );
}

function getAvailableStockFromData(
  appData: AppData,
  itemId: string,
  options?: { ignoreSessionId?: string; ignoreCustomerTabId?: string; ignoreCustomerTabItemId?: string }
) {
  const item = appData.inventoryItems.find((entry) => entry.id === itemId);
  if (!item) {
    return 0;
  }
  return Math.max(
    0,
    item.stockQty -
      getSessionReservedQuantity(appData, itemId, options?.ignoreSessionId) -
      getCustomerTabReservedQuantity(appData, itemId, {
        ignoreCustomerTabId: options?.ignoreCustomerTabId,
        ignoreCustomerTabItemId: options?.ignoreCustomerTabItemId
      })
  );
}

function getRequiredStockByItem(lines: Array<{ inventoryItemId: string; quantity: number; soldAsPackOf?: number; stockUnitsPerSale?: number }>) {
  return lines.reduce<Record<string, number>>((totals, line) => {
    totals[line.inventoryItemId] = (totals[line.inventoryItemId] ?? 0) + getLineStockQuantity(line);
    return totals;
  }, {});
}

function validateStockRequirements(
  appData: AppData,
  lines: Array<{ inventoryItemId: string; quantity: number; soldAsPackOf?: number; stockUnitsPerSale?: number }>,
  options?: { ignoreSessionId?: string; ignoreCustomerTabId?: string; ignoreCustomerTabItemId?: string }
): OperationalValidationResult {
  const requiredByItem = getRequiredStockByItem(lines);
  for (const [itemId, required] of Object.entries(requiredByItem)) {
    const item = appData.inventoryItems.find((entry) => entry.id === itemId);
    if (!item) {
      return { ok: false, reason: "An inventory item used by this action no longer exists." };
    }
    if (required > getAvailableStockFromData(appData, itemId, options)) {
      return { ok: false, reason: `${item.name} no longer has enough available stock.` };
    }
  }
  return { ok: true };
}

function resolveOperationalCustomer(appData: AppData, customer?: OperationalCustomerPayload) {
  const name = customer?.name?.trim() ?? "";
  const phone = customer?.phone?.trim() ?? "";
  if (!customer || (!name && !phone)) {
    return undefined;
  }
  const existing = findCustomerProfileMatch(appData, name, phone);
  if (existing) {
    existing.name = getCustomerDisplayName(name, phone);
    existing.phone = phone || existing.phone;
    existing.createdAt = existing.createdAt || existing.lastVisitAt || customer.visitAt;
    existing.lastVisitAt = customer.visitAt;
    return existing.id;
  }
  const nextCustomer: Customer = {
    id: customer.id,
    name: getCustomerDisplayName(name, phone),
    phone: phone || undefined,
    createdAt: customer.visitAt,
    lastVisitAt: customer.visitAt
  };
  appData.customers.unshift(nextCustomer);
  return nextCustomer.id;
}

function hasOpenMatchingCustomerTab(appData: AppData, tab: CustomerTab) {
  const normalizedName = normalizeCustomerName(tab.customerName);
  const normalizedPhone = normalizeCustomerPhone(tab.customerPhone);
  return appData.customerTabs.some((entry) => {
    if (entry.id === tab.id || entry.status !== "open") {
      return false;
    }
    if (tab.customerId && entry.customerId === tab.customerId) {
      return true;
    }
    if (normalizedPhone && normalizeCustomerPhone(entry.customerPhone) === normalizedPhone) {
      return true;
    }
    return normalizedName !== "" && normalizeCustomerName(entry.customerName) === normalizedName;
  });
}

function getSessionPayload(mutation: OperationalMutation): StartSessionPayload {
  return mutation.payload as StartSessionPayload;
}

export function validateOperationalMutation(appData: AppData, mutation: OperationalMutation): OperationalValidationResult {
  switch (mutation.kind) {
    case "frameSession": {
      try { applyFrameCommand(cloneValue(appData), mutation.payload as FrameCommand); return { ok: true }; }
      catch (error) { return { ok: false, reason: error instanceof Error ? error.message : "Invalid frame." }; }
    }
    case "setComboAvailability":
    case "createExpenseTemplate":
    case "editExpenseTemplate":
    case "backfillExpenseTemplate":
    case "createExpense":
    case "deleteExpense":
    case "saveComboDefinition":
    case "createInventoryItem":
    case "setInventoryItemAvailability":
    case "recordInventoryStockMovement":
    case "editInventoryItem":
      return { ok: true }; // Server verifies the captured revision before applying a non-optimistic edit.
    case "startSession": {
      const payload = getSessionPayload(mutation);
      if (appData.sessions.some((session) => session.id === payload.session.id)) {
        return { ok: true };
      }
      const station = appData.stations.find((entry) => entry.id === payload.session.stationId && entry.active);
      if (!station) {
        return { ok: false, reason: "The station is no longer available." };
      }
      const occupied = appData.sessions.some(
        (session) => session.stationId === payload.session.stationId && session.status !== "closed"
      );
      if (occupied) {
        return { ok: false, reason: `${station.name} already has an open session.` };
      }
      return validateStockRequirements(appData, payload.session.items);
    }
    case "pauseSession": {
      const payload = mutation.payload as PauseSessionPayload;
      const session = appData.sessions.find((entry) => entry.id === payload.sessionId);
      if (!session || session.status === "closed") {
        return { ok: false, reason: "The session is no longer open." };
      }
      return session.status === "active" || session.pauseLogIds.includes(payload.pauseLog.id)
        ? { ok: true }
        : { ok: false, reason: "The session is not active." };
    }
    case "resumeSession": {
      const payload = mutation.payload as ResumeSessionPayload;
      const session = appData.sessions.find((entry) => entry.id === payload.sessionId);
      if (!session || session.status === "closed") {
        return { ok: false, reason: "The session is no longer open." };
      }
      if (session.frameState?.pending) return { ok: false, reason: "Save the pending frame before resuming." };
      return session.status === "paused" || session.status === "active"
        ? { ok: true }
        : { ok: false, reason: "The session cannot be resumed." };
    }
    case "editPauseLog": {
      const payload = mutation.payload as EditPauseLogPayload;
      if (payload.pauseLog.id.startsWith("frame-pause-")) return { ok: false, reason: "Frame pause boundaries cannot be edited." };
      const session = appData.sessions.find((entry) => entry.id === payload.sessionId && entry.status !== "closed");
      const pauseLog = appData.sessionPauseLogs.find((entry) => entry.id === payload.pauseLog.id && entry.sessionId === payload.sessionId);
      return session && pauseLog ? { ok: true } : { ok: false, reason: "The pause log is no longer editable." };
    }
    case "deletePauseLog": {
      const payload = mutation.payload as DeletePauseLogPayload;
      if (payload.pauseLogId.startsWith("frame-pause-")) return { ok: false, reason: "Frame pauses cannot be deleted." };
      const session = appData.sessions.find((entry) => entry.id === payload.sessionId && entry.status !== "closed");
      return session ? { ok: true } : { ok: false, reason: "The pause log is no longer editable." };
    }
    case "recordSessionAudit": {
      const payload = mutation.payload as RecordSessionAuditPayload;
      return payload.auditLog.entityId === mutation.entityId
        ? { ok: true }
        : { ok: false, reason: "The session audit is invalid." };
    }
    case "addSessionItem": {
      const payload = mutation.payload as AddSessionItemPayload;
      const session = appData.sessions.find((entry) => entry.id === payload.sessionId && entry.status !== "closed");
      if (!session) {
        return { ok: false, reason: "The session is no longer open." };
      }
      if (session.items.some((item) => item.id === payload.item.id)) {
        return { ok: true };
      }
      return validateStockRequirements(appData, [payload.item]);
    }
    case "removeSessionItem": {
      const payload = mutation.payload as RemoveSessionItemPayload;
      const session = appData.sessions.find((entry) => entry.id === payload.sessionId && entry.status !== "closed");
      const line = session?.items.find(item => item.id === (payload.decrementItemId ?? payload.sessionItemId));
      if (line && (line.comboApplicationId || line.comboId ||
          (payload.decrementItemId && !(Number(payload.expectedQuantity) > 1)) ||
          (payload.expectedQuantity !== undefined && line.quantity !== payload.expectedQuantity &&
            !(payload.decrementItemId && line.quantity === payload.expectedQuantity - 1)))) {
        return { ok: false, reason: "The session item changed. Refresh the order." };
      }
      return session ? { ok: true } : { ok: false, reason: "The session is no longer open." };
    }
    case "hopSession": {
      const payload = mutation.payload as RejectSessionPayload;
      const session = appData.sessions.find((entry) => entry.id === payload.session.id && entry.status !== "closed");
      return session ? { ok: true } : { ok: false, reason: "The session is no longer open." };
    }
    case "rejectSession": {
      const payload = mutation.payload as RejectSessionPayload;
      const session = appData.sessions.find((entry) => entry.id === payload.session.id && entry.status !== "closed");
      return session ? { ok: true } : { ok: false, reason: "The session is no longer open." };
    }
    case "applySessionConsumablesCombo":
    case "repeatSessionCombo": {
      const payload = mutation.payload as RepeatSessionComboPayload;
      const session = appData.sessions.find((entry) => entry.id === payload.sessionId && entry.status !== "closed");
      if (!session) {
        return { ok: false, reason: "The session is no longer open." };
      }
      if ((session.comboApplications ?? []).some((combo) => combo.id === payload.comboApplication.id)) {
        return { ok: true };
      }
      return validateStockRequirements(appData, payload.items);
    }
    case "openCustomerTab": {
      const payload = mutation.payload as OpenCustomerTabPayload;
      if (appData.customerTabs.some((tab) => tab.id === payload.tab.id)) {
        return { ok: true };
      }
      return hasOpenMatchingCustomerTab(appData, payload.tab)
        ? { ok: false, reason: "A matching customer tab is already open." }
        : { ok: true };
    }
    case "linkCustomerTabContinuation": {
      const payload = mutation.payload as LinkCustomerTabContinuationPayload;
      const tab = appData.customerTabs.find((entry) => entry.id === payload.customerTabId && entry.status === "open");
      if (!tab) {
        return { ok: false, reason: "The customer tab is no longer open." };
      }
      const continuationIds = Array.from(new Set(payload.continuedFromSessionIds.filter(Boolean)));
      if (continuationIds.length === 0) {
        return { ok: false, reason: "No hopped session was selected for this customer tab." };
      }
      const alreadyLinked = new Set(tab.continuedFromSessionIds ?? []);
      for (const sessionId of continuationIds) {
        if (alreadyLinked.has(sessionId)) {
          continue;
        }
        const session = appData.sessions.find((entry) => entry.id === sessionId);
        if (!session || session.closeDisposition !== "hopped" || session.closedBillId) {
          return { ok: false, reason: "The hopped session is no longer available for this customer tab." };
        }
      }
      return { ok: true };
    }
    case "applyCustomerTabCombo": {
      const payload = mutation.payload as ApplyCustomerTabComboPayload;
      const tab = appData.customerTabs.find((entry) => entry.id === payload.customerTabId && entry.status === "open");
      if (!tab) {
        return { ok: false, reason: "The customer tab is no longer open." };
      }
      if ((tab.comboApplications ?? []).some((combo) => combo.id === payload.comboApplication.id)) {
        return { ok: true };
      }
      return validateStockRequirements(appData, payload.items);
    }
    case "addCustomerTabItem": {
      const payload = mutation.payload as AddCustomerTabItemPayload;
      const tab = appData.customerTabs.find((entry) => entry.id === payload.customerTabId && entry.status === "open");
      if (!tab) {
        return { ok: false, reason: "The customer tab is no longer open." };
      }
      if (appData.auditLogs.some(log => log.id === payload.auditLog.id) || tab.items.some((line) => line.id === payload.line.id)) {
        return { ok: true };
      }
      const existing = matchingItem(tab.items, payload.line);
      if (payload.expectedQuantity !== undefined) {
        if (existing?.id !== payload.expectedLineId) return {ok: false, reason: "The food item changed. Refresh the order."};
        // An acknowledged merge may already be visible even after its audit ages out.
        if (existing?.quantity === payload.expectedQuantity + payload.quantityDelta) return {ok: true};
        if ((existing?.quantity ?? 0) !== payload.expectedQuantity) return {ok: false, reason: "The food quantity changed. Refresh the order."};
      }
      return validateStockRequirements(appData, [{ ...payload.line, quantity: payload.quantityDelta }]);
    }
    case "updateCustomerTabItemQuantity": {
      const payload = mutation.payload as UpdateCustomerTabItemQuantityPayload;
      const tab = appData.customerTabs.find((entry) => entry.id === payload.customerTabId && entry.status === "open");
      const line = tab?.items.find((entry) => entry.id === payload.lineId);
      if (!tab || !line) {
        return { ok: false, reason: "The customer tab item is no longer available." };
      }
      if (payload.expectedQuantity !== undefined && line.quantity !== payload.expectedQuantity && line.quantity !== payload.quantity) {
        return { ok: false, reason: "The food item changed. Refresh the order." };
      }
      if (payload.quantity > 0 && payload.quantity <= line.quantity) return {ok: true};
      return validateStockRequirements(appData, [{ ...line, quantity: payload.quantity }], {
        ignoreCustomerTabId: payload.customerTabId,
        ignoreCustomerTabItemId: payload.lineId
      });
    }
    case "removeCustomerTabItem": {
      const payload = mutation.payload as RemoveCustomerTabItemPayload;
      const tab = appData.customerTabs.find((entry) => entry.id === payload.customerTabId && entry.status === "open");
      const line = tab?.items.find(item => item.id === payload.lineId);
      if (line && payload.expectedQuantity !== undefined && line.quantity !== payload.expectedQuantity) {
        return { ok: false, reason: "The food item changed. Refresh the order." };
      }
      return tab ? { ok: true } : { ok: false, reason: "The customer tab is no longer open." };
    }
    case "rejectCustomerTab": {
      const payload = mutation.payload as RejectCustomerTabPayload;
      const tab = appData.customerTabs.find((entry) => entry.id === payload.tab.id && entry.status === "open");
      return tab ? { ok: true } : { ok: false, reason: "The customer tab is no longer open." };
    }
    case "saveLiveSessionDetails": {
      const payload = mutation.payload as SaveLiveSessionDetailsPayload;
      const session = appData.sessions.find((entry) => entry.id === payload.sessionId && entry.status !== "closed");
      return session ? { ok: true } : { ok: false, reason: "The session is no longer open." };
    }
    case "saveLiveCustomerTabDetails": {
      const payload = mutation.payload as SaveLiveCustomerTabDetailsPayload;
      const tab = appData.customerTabs.find((entry) => entry.id === payload.customerTabId && entry.status === "open");
      return tab ? { ok: true } : { ok: false, reason: "The customer tab is no longer open." };
    }
    default:
      return { ok: false, reason: "Unsupported pending operation." };
  }
}

export function applyOperationalMutation(
  source: AppData,
  mutation: OperationalMutation,
  options?: { skipValidation?: boolean }
): AppData {
  // The report and Realtime read the committed row. A receipt may predate a peer delete.
  if (isExpenseCommand(mutation.kind) || isExpenseTemplateCommand(mutation.kind)) return source;
  const appData = cloneValue(source);
  if (!options?.skipValidation) {
    const validation = validateOperationalMutation(appData, mutation);
    if (!validation.ok) {
      throw new Error(validation.reason ?? "Pending operation cannot be applied.");
    }
  }

  switch (mutation.kind) {
    case "frameSession": { applyFrameCommand(appData, mutation.payload as FrameCommand); break; }
    case "startSession": {
      const payload = mutation.payload as StartSessionPayload;
      if (!appData.sessions.some((session) => session.id === payload.session.id)) {
        const session = cloneValue(payload.session);
        session.customerId = resolveOperationalCustomer(appData, payload.customer);
        appData.sessions.unshift(session);
      }
      for (const stockMovement of payload.stockMovements) {
        insertFirstUnique(appData.stockMovements, stockMovement);
      }
      for (const auditLog of payload.auditLogs) {
        insertFirstUnique(appData.auditLogs, auditLog);
      }
      break;
    }
    case "pauseSession": {
      const payload = mutation.payload as PauseSessionPayload;
      const session = appData.sessions.find((entry) => entry.id === payload.sessionId);
      if (session && !session.pauseLogIds.includes(payload.pauseLog.id)) {
        pushUnique(appData.sessionPauseLogs, payload.pauseLog);
        session.pauseLogIds.push(payload.pauseLog.id);
        session.status = "paused";
      }
      insertFirstUnique(appData.auditLogs, payload.auditLog);
      break;
    }
    case "resumeSession": {
      const payload = mutation.payload as ResumeSessionPayload;
      const session = appData.sessions.find((entry) => entry.id === payload.sessionId);
      const openPause =
        (payload.pauseLogId
          ? appData.sessionPauseLogs.find((entry) => entry.id === payload.pauseLogId)
          : undefined) ??
        appData.sessionPauseLogs.find((entry) => entry.sessionId === payload.sessionId && !entry.resumedAt);
      if (openPause) {
        openPause.resumedAt = payload.resumedAt;
      }
      if (session) {
        resumeFrame(session, payload.resumedAt);
        session.status = "active";
      }
      insertFirstUnique(appData.auditLogs, payload.auditLog);
      break;
    }
    case "editPauseLog": {
      const payload = mutation.payload as EditPauseLogPayload;
      if (payload.pauseLog.id.startsWith("frame-pause-")) throw new Error("Frame pause boundaries cannot be edited.");
      const pauseLog = appData.sessionPauseLogs.find((entry) => entry.id === payload.pauseLog.id);
      if (pauseLog) {
        pauseLog.pausedAt = payload.pauseLog.pausedAt;
        pauseLog.resumedAt = payload.pauseLog.resumedAt;
      }
      insertFirstUnique(appData.auditLogs, payload.auditLog);
      break;
    }
    case "deletePauseLog": {
      const payload = mutation.payload as DeletePauseLogPayload;
      if (payload.pauseLogId.startsWith("frame-pause-")) throw new Error("Frame pauses cannot be deleted.");
      const pauseLog = appData.sessionPauseLogs.find((entry) => entry.id === payload.pauseLogId);
      appData.sessionPauseLogs = appData.sessionPauseLogs.filter((entry) => entry.id !== payload.pauseLogId);
      const session = appData.sessions.find((entry) => entry.id === payload.sessionId);
      if (session) {
        session.pauseLogIds = session.pauseLogIds.filter((id) => id !== payload.pauseLogId);
        if (pauseLog && !pauseLog.resumedAt && session.status === "paused") {
          session.status = "active";
        }
      }
      insertFirstUnique(appData.auditLogs, payload.auditLog);
      break;
    }
    case "recordSessionAudit": {
      const payload = mutation.payload as RecordSessionAuditPayload;
      insertFirstUnique(appData.auditLogs, payload.auditLog);
      break;
    }
    case "addSessionItem": {
      const payload = mutation.payload as AddSessionItemPayload;
      const session = appData.sessions.find((entry) => entry.id === payload.sessionId && entry.status !== "closed");
      if (session && !session.items.some((item) => item.id === payload.item.id)) {
        session.items.push(cloneValue(payload.item));
      }
      if (payload.stockMovement) {
        insertFirstUnique(appData.stockMovements, payload.stockMovement);
      }
      insertFirstUnique(appData.auditLogs, payload.auditLog);
      break;
    }
    case "removeSessionItem": {
      const payload = mutation.payload as RemoveSessionItemPayload;
      const session = appData.sessions.find((entry) => entry.id === payload.sessionId);
      const line = session?.items.find(item => item.id === (payload.decrementItemId ?? payload.sessionItemId));
      if (!session || !line || (payload.expectedQuantity !== undefined && line.quantity !== payload.expectedQuantity)) break;
      if (payload.decrementItemId) line.quantity -= 1;
      else session.items = session.items.filter(item => item.id !== payload.sessionItemId);
      if (payload.stockMovement) {
        insertFirstUnique(appData.stockMovements, payload.stockMovement);
      }
      if (payload.auditLog) {
        insertFirstUnique(appData.auditLogs, payload.auditLog);
      }
      break;
    }
    case "hopSession": {
      const payload = mutation.payload as RejectSessionPayload;
      const sessionIndex = appData.sessions.findIndex((entry) => entry.id === payload.session.id);
      if (sessionIndex >= 0) {
        appData.sessions[sessionIndex] = cloneValue(payload.session);
      }
      if (payload.pauseLog) {
        const pauseIndex = appData.sessionPauseLogs.findIndex((entry) => entry.id === payload.pauseLog?.id);
        if (pauseIndex >= 0) {
          appData.sessionPauseLogs[pauseIndex] = cloneValue(payload.pauseLog);
        } else {
          pushUnique(appData.sessionPauseLogs, payload.pauseLog);
        }
      }
      insertFirstUnique(appData.auditLogs, payload.auditLog);
      break;
    }
    case "rejectSession": {
      const payload = mutation.payload as RejectSessionPayload;
      const sessionIndex = appData.sessions.findIndex((entry) => entry.id === payload.session.id);
      if (sessionIndex >= 0) {
        appData.sessions[sessionIndex] = {
          ...cloneValue(payload.session),
          continuedFromSessionIds: []
        };
      }
      if (payload.pauseLog) {
        const pauseIndex = appData.sessionPauseLogs.findIndex((entry) => entry.id === payload.pauseLog?.id);
        if (pauseIndex >= 0) {
          appData.sessionPauseLogs[pauseIndex] = cloneValue(payload.pauseLog);
        } else {
          pushUnique(appData.sessionPauseLogs, payload.pauseLog);
        }
      }
      insertFirstUnique(appData.auditLogs, payload.auditLog);
      break;
    }
    case "applySessionConsumablesCombo":
    case "repeatSessionCombo": {
      const payload = mutation.payload as RepeatSessionComboPayload;
      const session = appData.sessions.find((entry) => entry.id === payload.sessionId && entry.status !== "closed");
      if (session) {
        session.comboApplications = session.comboApplications ?? [];
        if (!session.comboApplications.some((combo) => combo.id === payload.comboApplication.id)) {
          session.comboApplications.push(cloneValue(payload.comboApplication));
        }
        for (const item of payload.items) {
          if (!session.items.some((entry) => entry.id === item.id)) {
            session.items.push(cloneValue(item));
          }
        }
      }
      for (const stockMovement of payload.stockMovements) {
        insertFirstUnique(appData.stockMovements, stockMovement);
      }
      insertFirstUnique(appData.auditLogs, payload.auditLog);
      break;
    }
    case "openCustomerTab": {
      const payload = mutation.payload as OpenCustomerTabPayload;
      if (!appData.customerTabs.some((tab) => tab.id === payload.tab.id)) {
        const tab = cloneValue(payload.tab);
        tab.customerId = resolveOperationalCustomer(appData, payload.customer);
        appData.customerTabs.unshift(tab);
      }
      insertFirstUnique(appData.auditLogs, payload.auditLog);
      break;
    }
    case "linkCustomerTabContinuation": {
      const payload = mutation.payload as LinkCustomerTabContinuationPayload;
      const tab = appData.customerTabs.find((entry) => entry.id === payload.customerTabId && entry.status === "open");
      if (tab) {
        tab.continuedFromSessionIds = Array.from(new Set([
          ...(tab.continuedFromSessionIds ?? []),
          ...payload.continuedFromSessionIds.filter(Boolean)
        ]));
      }
      for (const auditLog of payload.auditLogs) {
        insertFirstUnique(appData.auditLogs, auditLog);
      }
      break;
    }
    case "applyCustomerTabCombo": {
      const payload = mutation.payload as ApplyCustomerTabComboPayload;
      const tab = appData.customerTabs.find((entry) => entry.id === payload.customerTabId && entry.status === "open");
      if (tab) {
        tab.comboApplications = tab.comboApplications ?? [];
        if (!tab.comboApplications.some((combo) => combo.id === payload.comboApplication.id)) {
          tab.comboApplications.push(cloneValue(payload.comboApplication));
        }
        for (const item of payload.items) {
          if (!tab.items.some((entry) => entry.id === item.id)) {
            tab.items.push(cloneValue(item));
          }
        }
      }
      insertFirstUnique(appData.auditLogs, payload.auditLog);
      break;
    }
    case "addCustomerTabItem": {
      const payload = mutation.payload as AddCustomerTabItemPayload;
      const tab = appData.customerTabs.find((entry) => entry.id === payload.customerTabId && entry.status === "open");
      if (tab && !appData.auditLogs.some(log => log.id === payload.auditLog.id) && !tab.items.some((line) => line.id === payload.line.id)) {
        const existing = matchingItem(tab.items, payload.line);
        if (existing) {
          if (payload.expectedQuantity !== undefined && existing.quantity !== payload.expectedQuantity) break;
          existing.quantity += payload.quantityDelta;
        } else {
          tab.items.push(cloneValue(payload.line));
        }
      }
      insertFirstUnique(appData.auditLogs, payload.auditLog);
      break;
    }
    case "updateCustomerTabItemQuantity": {
      const payload = mutation.payload as UpdateCustomerTabItemQuantityPayload;
      const line = appData.customerTabs
        .find((tab) => tab.id === payload.customerTabId && tab.status === "open")
        ?.items.find((entry) => entry.id === payload.lineId);
      if (line) {
        line.quantity = payload.quantity;
      }
      break;
    }
    case "removeCustomerTabItem": {
      const payload = mutation.payload as RemoveCustomerTabItemPayload;
      const tab = appData.customerTabs.find((entry) => entry.id === payload.customerTabId && entry.status === "open");
      if (!tab?.items.some(line => line.id === payload.lineId)) break;
      tab.items = tab.items.filter(line => line.id !== payload.lineId);
      if (payload.auditLog) {
        insertFirstUnique(appData.auditLogs, payload.auditLog);
      }
      break;
    }
    case "rejectCustomerTab": {
      const payload = mutation.payload as RejectCustomerTabPayload;
      const tabIndex = appData.customerTabs.findIndex((entry) => entry.id === payload.tab.id);
      if (tabIndex >= 0) {
        appData.customerTabs[tabIndex] = {
          ...cloneValue(payload.tab),
          continuedFromSessionIds: []
        };
      }
      insertFirstUnique(appData.auditLogs, payload.auditLog);
      break;
    }
    case "saveLiveSessionDetails": {
      const payload = mutation.payload as SaveLiveSessionDetailsPayload;
      const session = appData.sessions.find((entry) => entry.id === payload.sessionId && entry.status !== "closed");
      if (session) {
        session.customerId = resolveOperationalCustomer(appData, payload.customer);
        session.customerName = payload.customerName?.trim() || undefined;
        session.customerPhone = payload.customerPhone?.trim() || undefined;
        if (payload.startedAt) {
          session.startedAt = payload.startedAt;
        }
      }
      if (payload.auditLog) {
        insertFirstUnique(appData.auditLogs, payload.auditLog);
      }
      break;
    }
    case "saveLiveCustomerTabDetails": {
      const payload = mutation.payload as SaveLiveCustomerTabDetailsPayload;
      const tab = appData.customerTabs.find((entry) => entry.id === payload.customerTabId && entry.status === "open");
      if (tab) {
        tab.customerId = resolveOperationalCustomer(appData, payload.customer);
        tab.customerName = payload.customerName;
        tab.customerPhone = payload.customerPhone?.trim() || undefined;
      }
      if (payload.auditLog) {
        insertFirstUnique(appData.auditLogs, payload.auditLog);
      }
      break;
    }
  }

  return appData;
}

type OperationalViewer = { userId?: string | null; organizationId?: string };

export function canViewPendingMutation(mutation: OperationalMutation, viewer?: OperationalViewer) {
  if (mutation.requiresReview) return Boolean(viewer?.organizationId && viewer.userId && mutation.userId === viewer.userId && (!mutation.organizationId || mutation.organizationId === viewer.organizationId));
  if ((mutation.entityType === "session" || mutation.entityType === "customer_tab") && mutation.organizationId) {
    return mutation.userId === viewer?.userId && mutation.organizationId === viewer.organizationId;
  }
  if (mutation.kind !== "frameSession" && mutation.kind !== "applySessionConsumablesCombo" && !isExpenseTemplateCommand(mutation.kind) && !isExpenseCommand(mutation.kind) && !(mutation.kind === "applyCustomerTabCombo" && mutation.confirmTabCombo)) return true;
  return Boolean(viewer?.userId && viewer.organizationId &&
    mutation.userId === viewer.userId && mutation.organizationId === viewer.organizationId);
}

export function rebasePendingMutations(remoteData: AppData, mutations: OperationalMutation[], viewer?: OperationalViewer): OperationalRebaseResult {
  let appData = cloneValue(remoteData);
  const pendingMutations: OperationalMutation[] = [];
  const conflicts: OperationalMutation[] = [];

  for (const mutation of mutations.filter((entry) => entry.status !== "conflict")) {
    // A closed row can be the result of our own interrupted command. Only the
    // server ledger can distinguish that outcome from another operator's action.
    if (!canViewPendingMutation(mutation, viewer)) {
      pendingMutations.push(mutation);
      continue;
    }
    if (hasPinnedOperationalCommand(mutation)) {
      // A peer's floor snapshot can predate our previous acknowledged tap.
      // Keep the original command for the locked RPC even when this snapshot
      // cannot yet project it. Only the server may reject a hosted item write.
      if (isOrderItemWrite(mutation.kind) && !mutation.requiresReview && mutation.optimistic !== false &&
          mutation.status !== "failed" && validateOperationalMutation(appData, mutation).ok) {
        appData = applyOperationalMutation(appData, mutation, {skipValidation:true});
      }
      if (mutation.kind === "applyCustomerTabCombo" && mutation.confirmTabCombo && mutation.optimistic !== false &&
          appData.customerTabs.some(tab => tab.id === mutation.entityId && tab.status === "open") && mutation.status !== "failed") {
        appData = applyOperationalMutation(appData, mutation, { skipValidation: true });
      }
      pendingMutations.push({ ...mutation, status: mutation.status === "syncing" ? "pending" : mutation.status });
      continue;
    }
    const validation = validateOperationalMutation(appData, mutation);
    if (!validation.ok) {
      conflicts.push({
        ...mutation,
        status: "conflict",
        failureReason: validation.reason ?? "This pending operation conflicts with the latest server data."
      });
      continue;
    }
    if (mutation.optimistic !== false) {
      appData = applyOperationalMutation(appData, mutation);
    }
    pendingMutations.push({
      ...mutation,
      status:
        mutation.retryPolicy === "manual" && mutation.status === "failed"
          ? "failed"
          : "pending",
      failureReason:
        mutation.retryPolicy === "manual" && mutation.status === "failed"
          ? mutation.failureReason
          : undefined
    });
  }

  return { appData, pendingMutations, conflicts };
}

export function hasPendingOperationalMutationForEntity(
  mutations: OperationalMutation[],
  entityType: OperationalMutation["entityType"],
  entityId?: string,
  viewer?: OperationalViewer
) {
  if (!entityId) {
    return false;
  }
  return mutations.some(
    (mutation) =>
      canViewPendingMutation(mutation, viewer) &&
      mutation.entityType === entityType &&
      mutation.entityId === entityId &&
      (mutation.status === "pending" || mutation.status === "syncing" || mutation.status === "failed")
  );
}

export function getOperationalConflictMessages(mutations: OperationalMutation[]) {
  return mutations
    .filter((mutation) => mutation.status === "conflict")
    .map((mutation) => `${mutation.label}: ${mutation.failureReason ?? "Conflicts with the latest server data."}`);
}

export function loadPendingOperationalMutations(): OperationalMutation[] {
  if (typeof window === "undefined") {
    return [];
  }
  try {
    const storedValue = window.localStorage.getItem(PENDING_OPERATION_STORAGE_KEY);
    if (!storedValue) {
      return [];
    }
    const parsed = JSON.parse(storedValue) as OperationalMutation[];
    return Array.isArray(parsed)
      ? parsed.filter((mutation) => mutation.id && mutation.kind && mutation.payload)
      : [];
  } catch {
    return [];
  }
}

export function savePendingOperationalMutations(mutations: OperationalMutation[], durable = false) {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(PENDING_OPERATION_STORAGE_KEY, JSON.stringify(mutations));
  } catch (error) {
    if (durable) throw new Error("Browser storage is unavailable. Free space or allow site storage before submitting this action.");
    console.warn("Unable to cache pending operational mutations locally.", error);
  }
}
