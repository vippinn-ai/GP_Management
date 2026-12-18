import { isOperationalMutationSyncable, type OperationalMutation } from "./operationalSync";

// One outstanding write for each game or food tab. Keep non-order operations
// together until their cross-catalog dependencies have their own sequencing.
export function orderKey(entry: OperationalMutation) {
  return entry.entityType === "session" || entry.entityType === "customer_tab"
    ? JSON.stringify([entry.entityType, entry.entityId]) : "shared";
}

export function nextWrites(queue: OperationalMutation[], active: ReadonlySet<string>) {
  const seen = new Set(active);
  const ready: OperationalMutation[] = [];
  for (const entry of queue) {
    const key = orderKey(entry);
    if (seen.has(key)) continue;
    if (entry.status === "conflict" && key === "shared") continue;
    if (key === "shared" && !isOperationalMutationSyncable(entry)) continue;
    seen.add(key);
    if (isOperationalMutationSyncable(entry)) ready.push(entry);
  }
  return ready;
}
