import type { AppData, Session, SessionPauseLog } from "../types";
import { applyOperationalMutation, type OperationalMutation, type RepeatSessionComboPayload } from "../operationalSync";
import { matchesIds, tabRevisionToken } from "./tabComboReceipt";

export interface SessionComboReceipt {
  before: string;
  after: string;
  mutation: OperationalMutation;
  canonical?: { session: Session; sessionPauseLogs: SessionPauseLog[] };
}

export function readSessionComboReceipt(mutation: OperationalMutation, org: string, row: Record<string, unknown>,
  changed: Record<string, unknown>): SessionComboReceipt {
  const payload = mutation.payload as RepeatSessionComboPayload;
  const before = tabRevisionToken(row.session_revision_before);
  const after = tabRevisionToken(row.session_revision_after);
  if (!before || !after || after <= before || before !== tabRevisionToken(payload.expectedRevision) ||
      row.mutation_kind !== mutation.kind || row.organization_id !== org || row.entity_type !== "session" || row.entity_id !== mutation.entityId ||
      payload.sessionId !== mutation.entityId || row.actor_id !== mutation.userId || row.mutation_id !== mutation.id ||
      row.combo_application_id !== payload.comboApplication.id || typeof row.event_id !== "string" || !row.event_id ||
      !matchesIds(changed.operational_events, [row.event_id]) || !matchesIds(changed.sessions, [payload.sessionId]) ||
      !matchesIds(changed.session_combo_applications, [payload.comboApplication.id]) ||
      !matchesIds(changed.session_items, payload.items.map(item => item.id)) ||
      !matchesIds(changed.stock_movements, payload.stockMovements.map(movement => movement.id)) ||
      !matchesIds(changed.audit_logs, [payload.auditLog.id])) {
    throw new Error("Unable to verify the food combo. Recover the original action in Live actions.");
  }
  return { before: row.session_revision_before as string, after: row.session_revision_after as string, mutation };
}

export function hasObservedSessionCombo(data: Pick<AppData, "sessions">, receipt: SessionComboReceipt) {
  const payload = receipt.mutation.payload as RepeatSessionComboPayload;
  const session = data.sessions.find(entry => entry.id === payload.sessionId);
  const revision = tabRevisionToken(session?.remoteRevision);
  return session?.status === "closed" || Boolean(revision && revision >= tabRevisionToken(receipt.after)! &&
    session?.comboApplications?.some(app => app.id === payload.comboApplication.id) &&
    payload.items.every(item => session.items.some(line => line.id === item.id && line.comboApplicationId === payload.comboApplication.id)));
}

export function overlaySessionCombo(data: AppData, receipt: SessionComboReceipt): AppData {
  const session = data.sessions.find(entry => entry.id === receipt.mutation.entityId);
  if (!session || session.status === "closed") return data;
  const result = applyOperationalMutation(data, receipt.mutation, { skipValidation: true });
  const target = result.sessions.find(entry => entry.id === session.id)!;
  // Never attach a later revision to a snapshot that missed intervening changes.
  const current = tabRevisionToken(session.remoteRevision);
  if (current === tabRevisionToken(receipt.before)) target.remoteRevision = receipt.after;
  else if (!hasObservedSessionCombo(data, receipt)) target.remoteRevision = undefined;
  return result;
}

export function reconcileSessionCombo(data: AppData, receipt: SessionComboReceipt): AppData {
  const combined = overlaySessionCombo(data, receipt);
  const canonical = receipt.canonical;
  if (!canonical) return combined;
  const current = data.sessions.find(session => session.id === receipt.mutation.entityId);
  if (current?.status === "closed" && canonical.session.status !== "closed") return combined;
  if ((tabRevisionToken(current?.remoteRevision) ?? "") > (tabRevisionToken(canonical.session.remoteRevision) ?? "")) return combined;
  return { ...combined,
    sessions: [...combined.sessions.filter(session => session.id !== canonical.session.id), canonical.session],
    sessionPauseLogs: [...combined.sessionPauseLogs.filter(log => log.sessionId !== canonical.session.id), ...canonical.sessionPauseLogs] };
}
