// Persist only the identities needed for a read-only status lookup after reload.
import type { FinancialAdjustmentPatch, FinancialCheckoutPatch } from "./dataGateway/types";

const prefix = "gp/financial-recovery/v1/";
type Patch = FinancialCheckoutPatch | FinancialAdjustmentPatch;
export interface FinancialIntent {
  venue: string;
  actor: string;
  id: string;
  kind: string;
  sources: string[];
  entity?: string;
  primaryBillId?: string;
  paymentIds?: string[];
}
const key = (entry: FinancialIntent) => prefix + JSON.stringify([entry.venue, entry.actor, entry.id]);

function storedIntents(storage: Storage, venue: string, actor?: string): FinancialIntent[] {
  const entries: FinancialIntent[] = [];
  const scope = prefix + JSON.stringify(actor ? [venue, actor] : [venue]).slice(0, -1) + ",";
  for (let index = 0; index < storage.length; index++) {
    const name = storage.key(index);
    if (!name?.startsWith(scope)) continue;
    const entry = JSON.parse(storage.getItem(name) ?? "null") as FinancialIntent | null;
    if (!entry || key(entry) !== name || !Array.isArray(entry.sources)) {
      throw new Error("Financial recovery data needs inspection on this till.");
    }
    entries.push(entry);
  }
  return entries;
}

export function financialIntents(storage: Storage, venue: string, actor: string) {
  return storedIntents(storage, venue, actor);
}

export function hasPendingFinancialSource(storage: Storage, venue: string, source: string) {
  return storedIntents(storage, venue).some(entry => entry.sources.includes(source));
}

export function beginFinancialIntent(storage: Storage, venue: string, patch: Patch): FinancialIntent {
  const sources = new Set(patch.bills.map(bill => "bill/" + bill.id));
  if ("sessions" in patch) {
    for (const id of patch.sourceSessionIds ?? patch.sessions.map(s => s.id)) sources.add("session/" + id);
    for (const id of patch.sourceCustomerTabIds ?? patch.customerTabs.map(t => t.id)) sources.add("customer_tab/" + id);
  }
  sources.add(patch.entityType + "/" + patch.entityId);
  const existing = storedIntents(storage, venue)
    .find(entry => entry.id === patch.mutationId || entry.sources.some(source => sources.has(source)));
  if (existing && existing.actor !== patch.userId) throw new Error("An earlier financial operation on this till needs reconciliation by its original operator.");
  if (existing) throw new Error("Checking the previous financial operation. Reference " + existing.id);
  const entry = { venue, actor: patch.userId, id: patch.mutationId,
    primaryBillId: "bill" in patch ? patch.bill.id : undefined,
    paymentIds: patch.payments?.map(payment => payment.id) ?? [],
    kind: "kind" in patch ? patch.kind : "commitCheckoutBill", entity: patch.entityType + "/" + patch.entityId, sources: [...sources] };
  storage.setItem(key(entry), JSON.stringify(entry));
  return entry;
}
export function finishFinancialIntent(storage: Storage, entry: FinancialIntent) {
  storage.removeItem(key(entry));
}

const definitiveFailures = new Set([
  "financial_not_sent", "57014", "40001", "40P01", "session_not_billable", "session_not_found", "customer_tab_not_billable",
  "customer_tab_not_found", "carried_session_not_billable", "bill_not_replaceable", "bill_not_found",
  "financial_adjustment_conflict", "inventory_conflict", "inventory_item_not_found", "settlement_conflict",
  "invalid_bill_lines", "invalid_bill_scope", "invalid_bill_source", "invalid_bill_state", "invalid_payload",
  "invalid_payments", "invalid_rounding", "invalid_session_timing", "invalid_status_transition",
  "invalid_settlement_linkage", "payment_totals_mismatch", "bill_totals_mismatch", "session_charge_mismatch",
  "role_access_denied", "organization_access_denied", "source_item_mismatch", "source_combo_mismatch"
]);
export const isDefinitiveFinancialFailure = (code?: string) => !!code && definitiveFailures.has(code);

export function verifiedFinancialRows(intent: FinancialIntent, raw: unknown) {
  const row = raw as Record<string, unknown> | null;
  if (!row || row.organization_id !== intent.venue || row.mutation_id !== intent.id ||
      (intent.entity ? intent.entity !== row.entity_type + "/" + row.entity_id : !intent.sources.includes(row.entity_type + "/" + row.entity_id)) ||
      typeof row.event_id !== "string" || !row.event_id ||
      (intent.kind !== "commitCheckoutBill" && row.mutation_kind !== intent.kind)) {
    throw new Error("Financial acknowledgement needs verification on this till.");
  }
  const changed = row.changed_rows as Record<string, unknown> | undefined;
  function ids(key: string, required = false): string[] {
    const value = changed?.[key];
    if (value === undefined && !required) return [];
    if (!Array.isArray(value) || value.some(id => typeof id !== "string" || !id)) {
      throw new Error("Financial acknowledgement has incomplete affected records.");
    }
    return value;
  }
  const billIds = ids("bills", true);
  const paymentIds = ids("payments", true);
  if (!billIds.length || intent.sources.filter(s => s.startsWith("bill/")).some(s => !billIds.includes(s.slice(5)))) {
    throw new Error("Financial acknowledgement is missing an affected bill.");
  }
  if (intent.paymentIds?.some(id => !paymentIds.includes(id))) throw new Error("Financial acknowledgement is missing an affected payment.");
  if (intent.kind === "commitCheckoutBill") {
    const bill = row.canonical_bill as import("./types").Bill | undefined;
    const payments = row.canonical_payments as import("./types").Payment[] | undefined;
    if (!bill || typeof bill.id !== "string" || !intent.sources.includes("bill/" + bill.id) || (intent.primaryBillId && intent.primaryBillId !== bill.id) ||
        bill.id !== row.bill_id || !bill.billNumber || bill.billNumber !== row.bill_number ||
        bill.issuedByUserId !== intent.actor || !Array.isArray(bill.lines) || bill.lines.length === 0 ||
        ![bill.total, bill.amountDue, bill.amountPaid].every(Number.isFinite) ||
        !Array.isArray(payments) || payments.some(p => !p?.id || p.billId !== bill.id || !paymentIds.includes(p.id) ||
          !Number.isFinite(p.amount) || p.receivedByUserId !== intent.actor) ||
        new Set(payments.map(p => p.id)).size !== payments.length ||
        Math.round(payments.reduce((sum, p) => sum + p.amount, 0) * 100) !== Math.round(bill.amountPaid * 100)) {
      throw new Error("The server receipt is incomplete. Check the original financial operation.");
    }
  }
  return { billIds, paymentIds, sessionIds: ids("sessions"), customerTabIds: ids("customer_tabs"),
    inventoryItemIds: ids("inventory_items"), stockMovementIds: ids("stock_movements"),
    customerIds: ids("customers"), auditLogIds: ids("audit_logs") };
}

export function requireFinancialRows(ids: string[], rows: { id: string }[]) {
  const present = new Set(rows.map(row => row.id));
  if (ids.some(id => !present.has(id))) throw new Error("Waiting for the confirmed financial records.");
}


// Runs receipt work after its supporting reads. The cashier action can finish at commit.
export function afterFinancialRows<T>(rows: Promise<T | undefined> | undefined,
  sameViewer: () => boolean, publish: (value: T) => void, unavailable: () => void) {
  void rows?.then(value => {
    if (!sameViewer()) return;
    if (value === undefined) unavailable();
    else publish(value);
  }).catch(() => { if (sameViewer()) unavailable(); });
}
