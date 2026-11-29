import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { canRetryFromSyncPanel, canViewPendingMutation, type ExpenseCreatePayload, type OperationalMutation } from "../operationalSync";
import { DEFAULT_BACKEND_FEATURE_FLAGS } from "./featureFlags";
import { loadNormalizedRealtimeOverlay } from "./normalizedRealtime";
import { invokeOperationalMutationRpc } from "./rpcClient";

const expense: ExpenseCreatePayload["expense"] = {
  title: "Milk", category: "Kitchen", amount: 0.3, cashAmount: 0.1, upiAmount: 0.2, paymentMode: "split",
  spentAt: "2026-11-29T06:30:00.000Z"
};
const revision = "2026-11-29T12:00:00.123456+00:00";
const create: OperationalMutation = { id: "command", kind: "createExpense", userId: "manager", organizationId: "org",
  entityType: "expense", entityId: "expense", baseVersion: 101, createdAt: revision, label: "Saving expense",
  status: "failed", optimistic: false, retryPolicy: "manual", payload: { expense, audit_log_id: "audit" } };

function commandData(mutation: OperationalMutation) {
  const { id, kind, entityType, entityId, userId, organizationId, payload } = mutation;
  return { organization_id: organizationId, user_id: userId, mutation_id: id, mutation_kind: kind,
    entity_type: entityType, entity_id: entityId, payload };
}

const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
function server(mutation: OperationalMutation, override: Record<string, unknown> = {}) {
  return createClient("https://example.invalid", "public-anon", { global: { fetch: async (input, init) => {
    expect(new URL(String(input)).pathname).toBe("/rest/v1/rpc/commit_one_off_expense");
    expect(JSON.parse(String(init?.body))).toEqual({ payload: commandData(mutation) });
    const deleted = mutation.kind === "deleteExpense";
    return json({ ...commandData(mutation), actor_id: mutation.userId, event_id: "event",
      changed_rows: { expenses: ["expense"], audit_logs: ["audit"], operational_events: ["event"] },
      expense: deleted ? null : { ...expense, id: "expense", createdByUserId: mutation.userId, remoteRevision: revision },
      audit_log: { id: "audit", entityId: "expense", entityType: "expense", userId: mutation.userId,
        action: deleted ? "expense_deleted" : "expense_created" }, ...override });
  } } });
}

describe("normalized one-off expense commands", () => {
  it("retries either command with its original IDs and a precise displayed delete revision", async () => {
    const remove: OperationalMutation = { ...create, kind: "deleteExpense", userId: "admin",
      payload: { audit_log_id: "audit", expected_revision: revision } };
    for (const command of [create, remove]) {
      expect(canRetryFromSyncPanel(command)).toBe(true);
      const receipt = await invokeOperationalMutationRpc(command, { organizationId: "org", client: server(command) });
      expect(receipt.eventId).toBe("event");
      // A delayed create receipt must never reinsert an expense a peer deleted.
      expect(receipt.canonicalChange).toBeUndefined();
    }
  });
  it("does not display or send a queued expense under another identity or venue", async () => {
    expect(canViewPendingMutation(create, { userId: "peer", organizationId: "org" })).toBe(false);
    expect(canViewPendingMutation(create, { userId: "manager", organizationId: "other" })).toBe(false);
    expect(canViewPendingMutation(create, { userId: "manager", organizationId: "org" })).toBe(true);
    const client = server(create);
    const rpc = vi.spyOn(client, "rpc");
    await expect(invokeOperationalMutationRpc(create, { client, organizationId: "other" })).rejects.toThrow("venue");
    expect(rpc).not.toHaveBeenCalled();
  });
  it("refuses contradictory expense, audit, and event receipts", async () => {
    for (const malformed of [{ actor_id: "peer" }, { entity_id: "different" }, { expense: null },
      { audit_log: { id: "wrong" } }, { changed_rows: { expenses: [], audit_logs: [], operational_events: [] } }]) {
      await expect(invokeOperationalMutationRpc(create, { client: server(create, malformed), organizationId: "org" }))
        .rejects.toThrow("could not be verified");
    }
  });
  it("resolves a delayed create notification to the current absence without a full-state read", async () => {
    const client = createClient("https://example.invalid", "public-anon", { global: { fetch: async input => {
      const u = new URL(String(input));
      expect(u.searchParams.get("organization_id")).toBe("eq.org");
      if (u.pathname === "/rest/v1/expenses") {
        expect(u.searchParams.get("id")).toBe("eq.expense");
        return json([]);
      }
      expect(u.pathname).toBe("/rest/v1/audit_logs");
      return json([{ id: "audit", entity_type: "expense", entity_id: "expense", action: "expense_created", user_id: "manager" }]);
    } } });
    const overlay = await loadNormalizedRealtimeOverlay({ organization_id: "org", id: "event", event_type: "create_one_off_expense",
      entity_type: "expense", entity_id: "expense", created_at: revision, metadata: { mutation_id: "command",
        changed_rows: { expenses: ["expense"], audit_logs: ["audit"] } } }, DEFAULT_BACKEND_FEATURE_FLAGS, client);
    expect(overlay.expenseChange).toEqual({ id: "expense", current: null });
    expect(overlay.refreshedSlices).toContain("expenses");
    expect(overlay.requiresFullRefresh).toBe(false);
  });
});
