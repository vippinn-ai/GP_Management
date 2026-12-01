import type { AppData, CustomerTab } from "../types";
import type { ApplyCustomerTabComboPayload, OperationalMutation } from "../operationalSync";
import type { OperationalRpcCommitResult } from "./types";

// Normalize the time zone at whole-second precision and keep PostgreSQL's fractional digits intact.
export function tabRevisionToken(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const parts = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(Z|[+-]\d\d(?::?\d\d)?)$/i.exec(value);
  if (!parts) return;
  const zone = parts[4].length === 3 ? parts[4] + ":00" : parts[4];
  const seconds = Date.parse(parts[1] + "T" + parts[2] + zone);
  if (Number.isFinite(seconds)) return new Date(seconds).toISOString().slice(0, 19) + "." + (parts[3] ?? "").padEnd(6, "0");
}

export function matchesIds(value: unknown, ids: string[]) {
  return Array.isArray(value) && value.length === ids.length && new Set(value).size === ids.length && new Set(ids).size === ids.length &&
    ids.every(id => value.includes(id));
}

export function readTabComboReceipt(mutation: OperationalMutation, org: string, row: Record<string, unknown>,
  changed: Record<string, unknown>): OperationalRpcCommitResult["tabComboCommit"] {
  const applied = mutation.payload as ApplyCustomerTabComboPayload;
  if (row.organization_id !== org || row.entity_type !== "customer_tab" || row.entity_id !== mutation.entityId ||
      applied.customerTabId !== mutation.entityId || row.mutation_id !== mutation.id ||
      typeof row.event_id !== "string" || !row.event_id || !matchesIds(changed.operational_events, [row.event_id]) ||
      !matchesIds(changed.customer_tabs, [mutation.entityId]) ||
      !matchesIds(changed.customer_tab_combo_applications, [applied.comboApplication.id]) ||
      !matchesIds(changed.customer_tab_items, applied.items.map(item => item.id)) || !matchesIds(changed.audit_logs, [applied.auditLog.id])) {
    throw new Error("The applied combo could not be verified. Recover the original action in Live actions.");
  }
  // Legacy event receipts acknowledge the application without supplying a new rejection token.
  if (!["tab_revision_before", "tab_revision_after", "actor_id", "combo_application_id"].some(key => key in row)) return;
  const beforeToken = tabRevisionToken(row.tab_revision_before);
  const afterToken = tabRevisionToken(row.tab_revision_after);
  if (typeof row.tab_revision_before !== "string" || !beforeToken ||
      typeof row.tab_revision_after !== "string" || !afterToken || afterToken <= beforeToken ||
      row.actor_id !== mutation.userId || row.combo_application_id !== applied.comboApplication.id) {
    throw new Error("The tab revision could not be verified. Recover the original action in Live actions.");
  }
  // A peer may have committed between the operator seeing this tab and our server lock.
  return { before: row.tab_revision_before, after: row.tab_revision_after, applied,
    requiresCoherentRead: tabRevisionToken(mutation.tabComboBaseRevision) !== beforeToken };
}

export function hasObservedTabCombo(tab: CustomerTab | undefined, commit: NonNullable<OperationalRpcCommitResult["tabComboCommit"]>) {
  const observed = tabRevisionToken(tab?.remoteRevision);
  const after = tabRevisionToken(commit.after);
  return Boolean(tab && observed && after && observed >= after &&
    tab.comboApplications?.some(app => app.id === commit.applied.comboApplication.id) &&
    commit.applied.items.every(item => tab.items.some(line => line.id === item.id &&
      line.comboApplicationId === commit.applied.comboApplication.id)));
}

// Only the direct, unrepaired snapshot can prove receipt convergence. The overlay
// itself may include predecessors from earlier receipts for this same tab.
export function overlayTabComboReceipt(data: AppData, commit: NonNullable<OperationalRpcCommitResult["tabComboCommit"]>) {
  const tab = data.customerTabs.find(entry => entry.id === commit.applied.customerTabId);
  if (!tab || tab.status !== "open") return data;
  if (!commit.requiresCoherentRead && tabRevisionToken(tab.remoteRevision) === tabRevisionToken(commit.before)) return applyConfirmedTabCombo(data, commit);
  return { ...data, customerTabs: data.customerTabs.map(entry => entry.id === tab.id ? { ...entry, remoteRevision: undefined } : entry) };
}

export function applyConfirmedTabCombo(data: AppData, commit: NonNullable<OperationalRpcCommitResult["tabComboCommit"]>): AppData {
  const { before, after, applied } = commit;
  const tab = data.customerTabs.find(entry => entry.id === applied.customerTabId);
  if (!tab || tab.status !== "open") return data;
  if (commit.requiresCoherentRead) return { ...data, customerTabs: data.customerTabs.map(entry =>
    entry.id === tab.id ? { ...entry, remoteRevision: undefined } : entry) };
  if (tabRevisionToken(tab.remoteRevision) !== tabRevisionToken(before)) return data;
  const applications = tab.comboApplications ?? [];
  const newItems = applied.items.filter(item => !tab.items.some(existing => existing.id === item.id));
  const current = { ...tab, remoteRevision: after, items: [...tab.items, ...newItems],
    comboApplications: applications.some(app => app.id === applied.comboApplication.id) ? applications : [...applications, applied.comboApplication] };
  return { ...data, customerTabs: data.customerTabs.map(entry => entry.id === tab.id ? current : entry),
    auditLogs: data.auditLogs.some(audit => audit.id === applied.auditLog.id) ? data.auditLogs : [applied.auditLog, ...data.auditLogs] };
}
