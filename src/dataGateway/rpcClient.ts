import { readFrameReceipt } from "./frameReceipt";
import { readSessionComboReceipt } from "./sessionComboReceipt";
import { inventoryTaxRpcArgs } from "../taxCatalog";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ExpenseTemplate } from "../types";
import { isExpenseTemplateCommand, type TemplatePayload, isExpenseCommand, type ExpenseCreatePayload, type ExpenseDeletePayload } from "../operationalSync";
import { matchesIds, tabRevisionToken } from "./tabComboReceipt";
import { getSupabaseClient } from "../backend";
import type { ComboAvailabilityPayload, ComboDefinitionPayload, CatalogItemEditPayload, InventoryItemCreationPayload, InventoryItemAvailabilityPayload, InventoryStockMovementPayload, OperationalMutation, OperationalMutationKind } from "../operationalSync";
import { loadNormalizedCombosByIds, loadNormalizedLiveDataByIds, loadNormalizedAuditLogsByIds, loadNormalizedInventoryItemsByIds, loadNormalizedStockMovementsByIds } from "./normalizedReads";
import { readTabComboReceipt } from "./tabComboReceipt";
import { resolveNormalizedOrganizationId } from "./normalizedOrganization";
import type { OperationalRpcCommitResult } from "./types";

const OPERATIONAL_RPC_TIMEOUT_MS = 15_000;

export const OPERATIONAL_RPC_FUNCTION_NAMES: Record<OperationalMutationKind, string> = Object.freeze({
  createExpenseTemplate: "commit_recurring_expense_template",
  editExpenseTemplate: "commit_recurring_expense_template",
  backfillExpenseTemplate: "commit_recurring_expense_template",
  createExpense: "commit_one_off_expense",
  deleteExpense: "commit_one_off_expense",
  setComboAvailability: "commit_combo_availability",
  saveComboDefinition: "commit_combo_definition",
  createInventoryItem: "commit_inventory_item_creation",
  setInventoryItemAvailability: "commit_inventory_item_availability",
  recordInventoryStockMovement: "commit_inventory_stock_movement",
  editInventoryItem: "commit_inventory_item_edit",
  frameSession: "commit_session_frame",
  startSession: "start_session",
  pauseSession: "pause_session",
  resumeSession: "resume_session",
  editPauseLog: "edit_pause_log",
  deletePauseLog: "delete_pause_log",
  recordSessionAudit: "record_session_audit",
  addSessionItem: "add_session_item",
  removeSessionItem: "remove_session_item",
  hopSession: "hop_session",
  rejectSession: "reject_session",
  applySessionConsumablesCombo: "apply_session_consumables_combo",
  repeatSessionCombo: "repeat_session_combo",
  openCustomerTab: "open_customer_tab",
  linkCustomerTabContinuation: "link_customer_tab_continuation",
  applyCustomerTabCombo: "apply_customer_tab_combo",
  addCustomerTabItem: "add_customer_tab_item",
  updateCustomerTabItemQuantity: "update_customer_tab_item_quantity",
  removeCustomerTabItem: "remove_customer_tab_item",
  rejectCustomerTab: "reject_customer_tab",
  saveLiveSessionDetails: "save_live_session_details",
  saveLiveCustomerTabDetails: "save_live_customer_tab_details"
});

export interface OperationalRpcPayloadEnvelope {
  organization_id: string;
  mutation_id: string;
  mutation_kind: OperationalMutationKind;
  label: string;
  entity_type: OperationalMutation["entityType"];
  entity_id: string;
  user_id: string;
  client_created_at: string;
  base_app_state_version: number;
  payload: OperationalMutation["payload"];
}

interface RpcResult<T> {
  data: T | null;
  error: {
    code?: string;
    message: string;
    details?: string;
    hint?: string;
  } | null;
}

interface RpcErrorResponse {
  code?: string;
  message: string;
  details?: string;
  hint?: string;
}

export class OperationalRpcError extends Error {
  readonly code?: string;
  readonly rpcName: string;
  readonly mutationId: string;
  readonly details?: string;

  constructor(params: {
    message: string;
    code?: string;
    rpcName: string;
    mutationId: string;
    details?: string;
  }) {
    super(params.message);
    this.name = "OperationalRpcError";
    this.code = params.code;
    this.rpcName = params.rpcName;
    this.mutationId = params.mutationId;
    this.details = params.details;
  }
}

function toRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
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

function parseJsonRecord(value: string | undefined): Record<string, unknown> {
  if (!value) {
    return {};
  }
  try {
    return toRecord(JSON.parse(value));
  } catch {
    return {};
  }
}

function stringifyDetail(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === "string") {
    return value;
  }
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

async function withOperationalRpcTimeout<T>(request: PromiseLike<T>, rpcName: string): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error(`Unable to reach the server while running ${rpcName}.`));
    }, OPERATIONAL_RPC_TIMEOUT_MS);
  });

  try {
    return await Promise.race([Promise.resolve(request), timeout]);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
}

function createOperationalRpcError(params: {
  error: RpcErrorResponse | Error;
  rpcName: string;
  mutationId: string;
}) {
  if (params.error instanceof Error) {
    return new OperationalRpcError({
      message: params.error.message,
      rpcName: params.rpcName,
      mutationId: params.mutationId
    });
  }
  const parsedDetails = parseJsonRecord(params.error.details);
  const parsedNestedDetails = parsedDetails.details;
  const rawMessage = toOptionalString(parsedDetails.message) ?? params.error.message;
  const message = rawMessage || "The server rejected this operational change.";
  return new OperationalRpcError({
    message,
    code: toOptionalString(parsedDetails.code) ?? params.error.code,
    details: stringifyDetail(parsedNestedDetails) ?? params.error.details ?? params.error.hint,
    rpcName: params.rpcName,
    mutationId: params.mutationId
  });
}

export function getOperationalRpcFunctionName(kind: OperationalMutationKind): string {
  return OPERATIONAL_RPC_FUNCTION_NAMES[kind];
}

export function buildOperationalRpcPayload(
  mutation: OperationalMutation,
  organizationId: string
): OperationalRpcPayloadEnvelope {
  return {
    organization_id: organizationId,
    mutation_id: mutation.id,
    mutation_kind: mutation.kind,
    label: mutation.label,
    entity_type: mutation.entityType,
    entity_id: mutation.entityId,
    user_id: mutation.userId,
    client_created_at: mutation.createdAt,
    base_app_state_version: mutation.baseVersion,
    payload: mutation.payload
  };
}

export function mapOperationalRpcResult(params: {
  data: unknown;
  mutation: OperationalMutation;
  organizationId: string;
  rpcName: string;
}): OperationalRpcCommitResult {
  const row = toRecord(params.data);
  return {
    mutationId: toOptionalString(row.mutationId) ?? toOptionalString(row.mutation_id) ?? params.mutation.id,
    rpcName: params.rpcName,
    organizationId:
      toOptionalString(row.organizationId) ?? toOptionalString(row.organization_id) ?? params.organizationId,
    entityType:
      (toOptionalString(row.entityType) ?? toOptionalString(row.entity_type) ?? params.mutation.entityType) as OperationalMutation["entityType"],
    entityId: toOptionalString(row.entityId) ?? toOptionalString(row.entity_id) ?? params.mutation.entityId,
    eventId: toOptionalString(row.eventId) ?? toOptionalString(row.event_id),
    serverTime: toOptionalString(row.serverTime) ?? toOptionalString(row.server_time),
    appStateVersion: toOptionalNumber(row.appStateVersion ?? row.app_state_version),
    serverDurationMs: toOptionalNumber(row.serverDurationMs ?? row.server_duration_ms),
    changedRows: toRecord(row.changedRows ?? row.changed_rows),
    raw: params.data
  };
}

export async function invokeOperationalMutationRpc(
  mutation: OperationalMutation,
  options: {
    organizationId?: string;
    client?: SupabaseClient;
    acknowledgeSessionRejection?: boolean;
  } = {}
): Promise<OperationalRpcCommitResult> {
  const client = options.client ?? getSupabaseClient();
  const organizationId = options.organizationId ?? (await resolveNormalizedOrganizationId(client));
  const templateCommand = isExpenseTemplateCommand(mutation.kind);
  const expenseCommand = isExpenseCommand(mutation.kind) || templateCommand;
  const comboCommand = mutation.kind === "saveComboDefinition" || mutation.kind === "setComboAvailability";
  if ((expenseCommand || comboCommand || mutation.kind === "createInventoryItem" || mutation.confirmTabCombo || mutation.kind === "applySessionConsumablesCombo" || mutation.kind === "frameSession") && (!mutation.organizationId || mutation.organizationId !== organizationId)) {
    throw new Error("This command belongs to a different or unverified venue. Restore the original venue before retrying.");
  }
  let rejectionAccessToken: string | undefined;
  if (mutation.kind === "rejectSession") {
    if (!mutation.organizationId || mutation.organizationId !== organizationId) {
      throw new Error("The original venue of this rejection cannot be verified. Have a manager reconcile the saved action on this till.");
    }
    const { data, error } = await client.auth.getSession();
    if (error || !data.session?.access_token || data.session.user.id !== mutation.userId) {
      throw new Error("Sign in as the operator who submitted this rejection.");
    }
    // Pin the JWT for this request in case the browser switches accounts during dispatch.
    rejectionAccessToken = data.session.access_token;
  }
  const canonicalHop = mutation.kind === "hopSession" && Boolean(mutation.hopRevision);
  const canonicalRejection = mutation.kind === "rejectSession" && Boolean(mutation.rejectionRevision);
  const tabRejection = mutation.kind === "rejectCustomerTab" && Boolean(mutation.rejectionRevision);
  const rejection = canonicalRejection || tabRejection;
  let rpcName = getOperationalRpcFunctionName(mutation.kind);
  if (canonicalHop) rpcName = "commit_game_hop";
  if (canonicalRejection) rpcName = "commit_session_rejection";
  if (tabRejection) rpcName = "commit_customer_tab_rejection";
  const source = toRecord(mutation.payload);
  const auditId = toOptionalString(toRecord(source.auditLog).id);
  const session = toRecord(source.session);
  const rejectedEntity = tabRejection ? toRecord(source.tab) : session;
  const catalogEdit = mutation.kind === "editInventoryItem";
  const stockCommand = mutation.kind === "recordInventoryStockMovement";
  const availability = mutation.kind === "setInventoryItemAvailability" ? mutation.payload as InventoryItemAvailabilityPayload : undefined;
  const creation = mutation.kind === "createInventoryItem" ? mutation.payload as InventoryItemCreationPayload : undefined;
  const inventoryCommand = Boolean(creation) || catalogEdit || stockCommand || Boolean(availability);
  const payload = canonicalHop || rejection || inventoryCommand || comboCommand || expenseCommand ? {
    organization_id: organizationId, mutation_id: mutation.id, mutation_kind: mutation.kind,
    ...(comboCommand || expenseCommand ? { user_id: mutation.userId } : {}),
    entity_type: mutation.entityType, entity_id: mutation.entityId,
    payload: inventoryCommand || comboCommand || expenseCommand ? mutation.payload : rejection
      ? { reason: rejectedEntity.closeReason, audit_log_id: auditId, expected_revision: mutation.rejectionRevision }
      : { effective_ended_at: session.endedAt, audit_log_id: auditId, expected_revision: mutation.hopRevision,
          ...(mutation.hopLtpOutcome !== undefined ? { ltp_outcome: mutation.hopLtpOutcome } : {}) }
  } : buildOperationalRpcPayload(mutation, organizationId);

  let result: RpcResult<unknown>;
  try {
    const request = client.rpc(mutation.taxAssignment ? "commit_tax_inventory_change" : rpcName, { payload, ...(mutation.taxAssignment ? inventoryTaxRpcArgs(mutation.taxAssignment) : {}) });
    if (rejectionAccessToken) request.setHeader("Authorization", `Bearer ${rejectionAccessToken}`);
    result = await withOperationalRpcTimeout(
      request as unknown as PromiseLike<RpcResult<unknown>>,
      rpcName
    );
  } catch (error) {
    throw createOperationalRpcError({
      error: error instanceof Error ? error : new Error("Unable to run this operational change."),
      rpcName,
      mutationId: mutation.id
    });
  }

  if (result.error) {
    throw createOperationalRpcError({ error: result.error, rpcName, mutationId: mutation.id });
  }

  const mapped = mapOperationalRpcResult({
    data: result.data,
    mutation,
    organizationId,
    rpcName
  });
  if (mutation.kind === "startSession" && mapped.eventId && mapped.entityId === mutation.entityId &&
      mapped.organizationId === organizationId && mapped.mutationId === mutation.id) {
    // A replay can arrive after a peer edits the session. Never attach that later
    // revision to the original start payload.
    try {
      const { data, error } = await withOperationalRpcTimeout(client.from("sessions")
        .select("created_at,updated_at").eq("organization_id", organizationId)
        .eq("id", mutation.entityId).maybeSingle(), "reading the started session revision");
      if (!error && data?.created_at && data.created_at === data.updated_at) {
        mapped.startedSessionRevision = data.updated_at;
      }
    } catch {
      // Start already committed. A failed read leaves the normal refresh guard in place.
    }
  }
  if (mutation.kind === "frameSession") mapped.frameCommit = readFrameReceipt(mutation, organizationId, toRecord(result.data), mapped.changedRows ?? {});
  if (mutation.kind === "applySessionConsumablesCombo") {
    mapped.sessionComboCommit = readSessionComboReceipt(mutation, organizationId, toRecord(result.data), mapped.changedRows ?? {});
  }
  if (mutation.kind === "applyCustomerTabCombo" && mutation.confirmTabCombo) {
    mapped.tabComboCommit = readTabComboReceipt(mutation, organizationId, toRecord(result.data), mapped.changedRows ?? {});
  }
  if (isExpenseTemplateCommand(mutation.kind)) {
    const row = toRecord(result.data);
    const template = toRecord(row.template);
    const audit = toRecord(row.audit_log);
    const command = mutation.payload as TemplatePayload;
    const action = { createExpenseTemplate: "expense_template_created", editExpenseTemplate: "expense_template_updated",
      backfillExpenseTemplate: "expense_template_backfilled" }[mutation.kind];
    const changed = (key: string, id: string) => {
      const ids = mapped.changedRows?.[key];
      return Array.isArray(ids) && ids.length === 1 && ids[0] === id;
    };
    if (!mapped.eventId || row.organization_id !== organizationId || row.actor_id !== mutation.userId ||
        row.mutation_kind !== mutation.kind || row.entity_type !== "expense_template" ||
        row.entity_id !== mutation.entityId || row.mutation_id !== mutation.id ||
        !changed("expense_templates", mutation.entityId) || !changed("audit_logs", command.audit_log_id) ||
        !changed("operational_events", mapped.eventId) || audit.id !== command.audit_log_id ||
        audit.entityType !== "expense_template" || audit.entityId !== mutation.entityId ||
        audit.action !== action || audit.userId !== mutation.userId || template.id !== mutation.entityId ||
        template.remoteOrganizationId !== organizationId || !tabRevisionToken(template.remoteRevision) ||
        (mutation.kind === "createExpenseTemplate" && template.createdByUserId !== mutation.userId) ||
        ("template" in command
          ? Object.entries(command.template).some(([key, value]) => (template[key] ?? undefined) !== value)
          : template.startMonth !== command.january_month)) {
      throw new Error("The recurring template receipt could not be verified. Recover the original action in Live actions.");
    }
    mapped.confirmedTemplate = template as unknown as ExpenseTemplate;
  }
  if (isExpenseCommand(mutation.kind)) {
    const row = toRecord(result.data);
    const audit = toRecord(row.audit_log);
    const command = mutation.payload as ExpenseCreatePayload | ExpenseDeletePayload;
    const action = mutation.kind === "createExpense" ? "expense_created" : "expense_deleted";
    const expense = toRecord(row.expense);
    const checkedIds = (key: string, id: unknown) => {
      const values = mapped.changedRows?.[key];
      return Array.isArray(values) && values.length === 1 && values[0] === id;
    };
    if (row.organization_id !== organizationId || row.actor_id !== mutation.userId || row.mutation_kind !== mutation.kind ||
        row.entity_type !== "expense" || row.entity_id !== mutation.entityId || row.mutation_id !== mutation.id || !mapped.eventId ||
        !checkedIds("expenses", mutation.entityId) || !checkedIds("audit_logs", command.audit_log_id) || !checkedIds("operational_events", mapped.eventId) ||
        audit.id !== command.audit_log_id || audit.entityId !== mutation.entityId || audit.entityType !== "expense" ||
        audit.action !== action || audit.userId !== mutation.userId ||
        ("expense" in command ? (expense.id !== mutation.entityId || !tabRevisionToken(expense.remoteRevision) ||
          expense.createdByUserId !== mutation.userId || expense.title !== command.expense.title || expense.category !== command.expense.category ||
          expense.paymentMode !== command.expense.paymentMode || expense.amount !== command.expense.amount ||
          expense.cashAmount !== command.expense.cashAmount || expense.upiAmount !== command.expense.upiAmount ||
          tabRevisionToken(expense.spentAt) !== tabRevisionToken(command.expense.spentAt) ||
          (expense.notes ?? undefined) !== command.expense.notes) : row.expense !== null)) {
      throw new Error("The expense receipt could not be verified. Recover the original action in Live actions.");
    }
  }
  if (comboCommand) {
    const row = toRecord(result.data);
    const command = mutation.payload as ComboDefinitionPayload | ComboAvailabilityPayload;
    const desiredActive = "combo" in command ? command.combo.active : command.action === "restore";
    const auditAction = { create: "combo_created", edit: "combo_updated", archive: "combo_archived", restore: "combo_restored" }[command.action];
    const revision = command.action === "create" ? 1 : (command.expected_revision ?? NaN) + 1;
    if (row.organization_id !== organizationId || row.entity_id !== mutation.entityId || row.entity_type !== "combo" ||
        row.mutation_id !== mutation.id || row.mutation_kind !== mutation.kind || !mapped.eventId ||
        row.action !== command.action || row.definition_revision !== revision || row.active !== desiredActive) {
      throw new Error("The combo save receipt could not be verified. Recover it in Live actions.");
    }
    const [combos, audits] = await Promise.all([loadNormalizedCombosByIds(organizationId, [mutation.entityId], client),
      loadNormalizedAuditLogsByIds(organizationId, [command.audit_log_id], client)]);
    const combo = combos[0];
    if (combos.length !== 1 || combo.id !== mutation.entityId || combo.definitionRevision === undefined ||
        combo.definitionRevision < revision || (combo.definitionRevision === revision && combo.active !== row.active) ||
        audits.length !== 1 || audits[0].id !== command.audit_log_id || audits[0].userId !== mutation.userId ||
        audits[0].entityType !== "combo" || audits[0].entityId !== combo.id ||
        audits[0].action !== auditAction) {
      throw new Error("The saved combo and audit could not be verified. Recover them in Live actions.");
    }
    mapped.savedCombo = combo;
    mapped.canonicalChange = { auditLogs: audits };
  }
  if (inventoryCommand) {
    const row = toRecord(result.data);
    const edit = mutation.payload as CatalogItemEditPayload | InventoryItemCreationPayload | InventoryStockMovementPayload | InventoryItemAvailabilityPayload;
    const movement = stockCommand ? mutation.payload as InventoryStockMovementPayload : undefined;
    if (row.mutation_id !== mutation.id || row.entity_id !== mutation.entityId ||
        row.entity_type !== "inventory_item" || row.organization_id !== organizationId || !mapped.eventId) {
      throw new Error("The inventory edit response could not be verified. Retry in Live actions.");
    }
    const [items, audits, movements] = await Promise.all([
      loadNormalizedInventoryItemsByIds(organizationId, [mutation.entityId], client),
      loadNormalizedAuditLogsByIds(organizationId, [edit.audit_log_id], client),
      movement ? loadNormalizedStockMovementsByIds(organizationId, [movement.stock_movement_id], client) : []
    ]);
    const expectedAction = availability
      ? (availability.action === "archive" ? "inventory_archived" : "inventory_restored")
      : (movement ? "stock_movement" : creation ? "inventory_created" : "inventory_updated");
    if (items.length !== 1 || items[0].id !== mutation.entityId || audits.length !== 1 ||
        audits[0].id !== edit.audit_log_id || audits[0].userId !== mutation.userId ||
        audits[0].entityId !== mutation.entityId || audits[0].entityType !== "inventory_item" ||
        audits[0].action !== expectedAction) {
      throw new Error("The inventory edit records could not be verified. Retry in Live actions.");
    }
    const committedVersion = toOptionalNumber(row.catalog_row_version);
    if (creation) {
      const item = items[0];
      if (row.mutation_kind !== mutation.kind || row.active !== true || row.catalog_revision !== 1 ||
          committedVersion !== 1 || !Number.isSafeInteger(item.catalogRowVersion) || (item.catalogRowVersion ?? 0) < 1 ||
          !Number.isSafeInteger(item.catalogRevision) || (item.catalogRevision ?? 0) < 1 ||
          (item.catalogRowVersion === 1 && (item.catalogRevision !== 1 || !item.active ||
            item.stockQty !== creation.item.stockQty || item.name !== creation.item.name ||
            item.price !== creation.item.price || item.category !== creation.item.category))) {
        throw new Error("The new inventory item could not be verified. Retry in Live actions.");
      }
    }
    if (availability) {
      const active = availability.action === "restore";
      const revision = availability.expected_catalog_revision + 1;
      const item = items[0];
      if (row.mutation_kind !== mutation.kind || row.active !== active || row.catalog_revision !== revision ||
          committedVersion === undefined || !Number.isSafeInteger(committedVersion) ||
          item.catalogRowVersion === undefined || item.catalogRowVersion < committedVersion ||
          item.catalogRevision === undefined || item.catalogRevision < revision ||
          (item.catalogRevision === revision && item.active !== active)) {
        throw new Error("The inventory availability change could not be verified. Retry in Live actions.");
      }
    }
    const before = toOptionalNumber(row.stock_before);
    const after = toOptionalNumber(row.stock_after);
    const signedQuantity = movement?.movement_type === "adjustment" ? -movement.quantity : movement?.quantity;
    if (movement && (before === undefined || after === undefined ||
        Math.round(after * 1000) - Math.round(before * 1000) !== signedQuantity! * 1000 ||
        row.mutation_kind !== mutation.kind || committedVersion === undefined ||
        items[0].catalogRowVersion === undefined || items[0].catalogRowVersion < committedVersion ||
        (items[0].catalogRowVersion === committedVersion && items[0].stockQty !== after) ||
        movements.length !== 1 || movements[0].id !== movement.stock_movement_id ||
        movements[0].itemId !== mutation.entityId || movements[0].userId !== mutation.userId ||
        movements[0].type !== movement.movement_type || movements[0].reason !== movement.reason ||
        movements[0].quantity !== signedQuantity)) {
      throw new Error("The stock movement could not be verified. Retry in Live actions.");
    }
    mapped.editedCatalogItem = items[0];
    mapped.canonicalChange = { auditLogs: audits, ...(movement ? { stockMovements: movements } : {}) };
  }
  if (canonicalHop || rejection) {
    const row = toRecord(result.data);
    if (row.mutation_id !== mutation.id || row.entity_id !== mutation.entityId ||
        row.organization_id !== organizationId || !mapped.eventId || !auditId) {
      throw new Error("The server response could not be verified. Recover the same action.");
    }
    if (canonicalRejection && options.acknowledgeSessionRejection) {
      const changed = mapped.changedRows ?? {};
      const pauseIds = changed.session_pause_logs;
      if (row.entity_type !== "session" || !matchesIds(changed.sessions, [mutation.entityId]) ||
          !matchesIds(changed.operational_events, [mapped.eventId]) || !matchesIds(changed.audit_logs, [auditId]) ||
          !Array.isArray(pauseIds) || pauseIds.length > 1 || !pauseIds.every(id => typeof id === "string" && id) ||
          !tabRevisionToken(row.server_time) || typeof rejectedEntity.closeReason !== "string") {
        throw new Error("The rejection receipt could not be verified. Recover the same action.");
      }
      mapped.confirmedRejection = { sessionId: mutation.entityId, pauseIds, endedAt: row.server_time as string,
        reason: rejectedEntity.closeReason.trim() };
      return mapped;
    }
    const changedIds = tabRejection ? { customerTabIds: [mutation.entityId] } : { sessionIds: [mutation.entityId] };
    const [live, auditLogs] = await Promise.all([
      loadNormalizedLiveDataByIds(organizationId, changedIds, client),
      loadNormalizedAuditLogsByIds(organizationId, [auditId], client)
    ]);
    const entities = tabRejection ? live.customerTabs : live.sessions;
    if (entities.length !== 1 || entities[0].status !== "closed" || auditLogs.length !== 1) {
      throw new Error("The change was acknowledged, but its records are not available yet. Recover the same action.");
    }
    if (rejection && (row.entity_type !== mutation.entityType || entities[0].closedBillId ||
        entities[0].continuedFromSessionIds?.length)) {
      throw new Error("The rejected record has inconsistent billing or continuation records. Recover the same action.");
    }
    if (rejection && (entities[0].id !== mutation.entityId ||
        entities[0].closeDisposition !== "rejected" || entities[0].closeReason !== rejectedEntity.closeReason ||
        auditLogs[0].id !== auditId || auditLogs[0].action !== (tabRejection ? "customer_tab_rejected" : "session_rejected") ||
        auditLogs[0].entityType !== mutation.entityType || auditLogs[0].entityId !== mutation.entityId ||
        auditLogs[0].userId !== mutation.userId)) {
      throw new Error("The rejection records could not be verified. Recover the same action.");
    }
    mapped.canonicalChange = tabRejection
      ? { customerTabs: live.customerTabs, auditLogs }
      : { sessions: live.sessions, sessionPauseLogs: live.sessionPauseLogs, auditLogs };
  }
  return mapped;
}
