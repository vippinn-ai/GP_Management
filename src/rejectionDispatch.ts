import type { OperationalMutation } from "./operationalSync";
import type { OperationalRpcCommitResult } from "./dataGateway/types";

export function isScopedRejection(entry: OperationalMutation) {
  return (entry.kind === "rejectSession" || entry.kind === "rejectCustomerTab") &&
    Boolean(entry.organizationId && entry.rejectionRevision?.trim());
}

export function rejectionFor(entries: OperationalMutation[], type: "session" | "customer_tab", id: string) {
  return entries.find(entry => entry.entityType === type && entry.entityId === id &&
    entry.status !== "conflict" && isScopedRejection(entry));
}

// Independent work can proceed even if another RPC is stalled. A realtime
// rebase can reset "syncing" to "pending", so status alone cannot guard dispatch.
export function createRejectionDispatcher() {
  const active = new Set<string>();
  return function dispatch(
    entry: OperationalMutation,
    commit: (entry: OperationalMutation) => Promise<OperationalRpcCommitResult>,
    canRetry: (error: unknown) => boolean
  ) {
    const key = JSON.stringify([entry.organizationId, entry.entityType, entry.entityId]);
    if (!isScopedRejection(entry) || active.has(key)) return;
    active.add(key);
    return (async () => {
      try {
        try {
          return await commit(entry);
        } catch (error) {
          // Both dedicated RPCs compare actor, command ID and fingerprint
          // before returning an existing receipt. Never generate a fresh ID.
          if (!canRetry(error)) throw error;
          return await commit(entry);
        }
      } finally {
        active.delete(key);
      }
    })();
  };
}
