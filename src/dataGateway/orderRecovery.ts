import type { AppData } from "../types";
import type { OperationalMutation } from "../operationalSync";
import { tabRevisionToken } from "./tabComboReceipt";

function differences(local: {id:string; remoteRevision?:string}[], remote: unknown) {
  if (!remote || typeof remote !== "object" || Array.isArray(remote)) throw new Error("Incomplete floor version response.");
  const remaining = new Map(Object.entries(remote));
  const changed = new Set<string>();
  for (const [id,value] of remaining) {
    if (!id || !tabRevisionToken(value)) throw new Error("Invalid floor revision.");
  }
  for (const row of local) {
    const token = tabRevisionToken(row.remoteRevision);
    if (!token || token !== tabRevisionToken(remaining.get(row.id))) changed.add(row.id);
    remaining.delete(row.id);
  }
  return [...changed, ...remaining.keys()];
}

export function changedOrders(data: Pick<AppData,"sessions"|"customerTabs">, versions: {sessions:unknown; tabs:unknown}) {
  return {
    sessionIds: differences(data.sessions.filter(s=>s.status !== "closed" ||
      (s.closeDisposition === "hopped" && !s.closedBillId)), versions.sessions),
    customerTabIds: differences(data.customerTabs.filter(t=>t.status==="open"), versions.tabs)
  };
}

export function receiptQuery(entry: OperationalMutation, org: string, actor: string) {
  if (entry.userId !== actor || (entry.organizationId && entry.organizationId !== org) ||
      !["rejectSession","rejectCustomerTab","hopSession"].includes(entry.kind) ||
      !["failed","conflict"].includes(entry.status)) return;
  const audit = "auditLog" in entry.payload ? entry.payload.auditLog : undefined;
  if (!audit?.id || audit.entityId !== entry.entityId || audit.userId !== actor) return;
  return { p_org: org, p_id: entry.id, p_entity: entry.entityId, p_kind: entry.kind, p_audit: audit.id };
}

// Only visible, connected terminals check for missed notifications. Never
// accumulate work behind a slow read or publish after a user change.
export function watchFloor(check: () => Promise<void>, unavailable: (error: Error) => void) {
  let busy = false;
  let stopped = false;
  let failures = 0;
  async function probe() {
    if (stopped || busy || document.hidden || !navigator.onLine) return;
    busy = true;
    try {
      await check();
      failures = 0;
    } catch {
      if (!stopped && navigator.onLine && ++failures === 2) {
        unavailable(new Error("Cannot reach the live floor. Changes paused while reconnecting."));
      }
    } finally {
      busy = false;
    }
  }
  const timer = window.setInterval(probe, 1600 + Math.floor(Math.random() * 400));
  window.addEventListener("focus", probe);
  window.addEventListener("online", probe);
  document.addEventListener("visibilitychange", probe);
  return () => {
    stopped = true;
    window.clearInterval(timer);
    window.removeEventListener("focus", probe);
    window.removeEventListener("online", probe);
    document.removeEventListener("visibilitychange", probe);
  };
}
