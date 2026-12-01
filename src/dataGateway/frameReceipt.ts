import type { AppData, Session, SessionPauseLog } from "../types";
import type { OperationalMutation } from "../operationalSync";
import type { FrameCommand } from "../frames";
import { tabRevisionToken, matchesIds } from "./tabComboReceipt";
export interface FrameReceipt { before: string; after: string; mutation: OperationalMutation; canonical?: { session: Session; sessionPauseLogs: SessionPauseLog[] } }
export function readFrameReceipt(mutation: OperationalMutation, org: string, row: Record<string, unknown>, changed: Record<string, unknown>): FrameReceipt {
  const command = mutation.payload as FrameCommand;
  const before = tabRevisionToken(row.session_revision_before), after = tabRevisionToken(row.session_revision_after);
  if (!before || !after || after <= before || before !== tabRevisionToken(command.expectedRevision) ||
      row.organization_id !== org || row.actor_id !== mutation.userId || row.mutation_kind !== "frameSession" ||
      row.mutation_id !== mutation.id || row.entity_type !== "session" || row.entity_id !== mutation.entityId ||
      command.sessionId !== mutation.entityId || row.frame_id !== command.frameId || typeof row.event_id !== "string" ||
      !matchesIds(changed.sessions, [mutation.entityId]) || !matchesIds(changed.operational_events, [row.event_id]) ||
      !matchesIds(changed.audit_logs, ["frame-audit-" + mutation.id]) ||
      !matchesIds(changed.session_pause_logs, command.action === "begin" ? ["frame-pause-" + command.frameId] : [])) {
    throw new Error("Unable to confirm this frame. Recover the original action in Live actions.");
  }
  return { before: row.session_revision_before as string, after: row.session_revision_after as string, mutation };
}
export function hasObservedFrame(data: Pick<AppData,"sessions">, receipt: FrameReceipt) {
  const session = data.sessions.find(s => s.id === receipt.mutation.entityId);
  return Boolean(session && (tabRevisionToken(session.remoteRevision) ?? "") >= tabRevisionToken(receipt.after)!);
}
export function reconcileFrame(data: AppData, receipt: FrameReceipt): AppData {
  const canonical = receipt.canonical;
  if (!canonical) return data;
  const current = data.sessions.find(s => s.id === canonical.session.id);
  if (!current) return data;
  if (current.status === "closed" && canonical.session.status !== "closed") return data;
  if ((tabRevisionToken(current?.remoteRevision) ?? "") > (tabRevisionToken(canonical.session.remoteRevision) ?? "")) return data;
  return { ...data, sessions: [...data.sessions.filter(s => s.id !== canonical.session.id), canonical.session],
    sessionPauseLogs: [...data.sessionPauseLogs.filter(p => p.sessionId !== canonical.session.id), ...canonical.sessionPauseLogs] };
}
