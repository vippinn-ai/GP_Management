import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { canRetryFromSyncPanel, hasPinnedOperationalCommand, type OperationalMutation } from "../operationalSync";
import { DEFAULT_BACKEND_FEATURE_FLAGS } from "./featureFlags";
import { loadNormalizedRealtimeOverlay } from "./normalizedRealtime";
import { invokeOperationalMutationRpc } from "./rpcClient";

function scenario(action: "archive" | "restore", options: { revision?: number; active?: boolean; actor?: string } = {}) {
  const active = action === "restore";
  const mutation: OperationalMutation = { kind: "setComboAvailability", organizationId: "org", id: "operation",
    entityId: "combo", entityType: "combo", label: action, userId: "operator", createdAt: "2026-11-29T12:00:00Z",
    baseVersion: 77, status: "failed", retryPolicy: "manual", optimistic: false, acknowledgementRequired: true,
    payload: { action, expected_revision: 3, audit_log_id: "audit" } };
  const client = createClient("https://combo.example.test", "test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (url, init) => {
      const location = new URL(String(url));
      const endpoint = location.pathname.split("/").pop();
      if (endpoint === "commit_combo_availability") {
        const command = JSON.parse(String(init?.body)).payload;
        expect(command).toEqual({ mutation_kind: mutation.kind, mutation_id: mutation.id, entity_type: "combo", entity_id: "combo",
          organization_id: "org", user_id: "operator", payload: mutation.payload });
        return Response.json({ ...command, action, active, definition_revision: 4, event_id: "event", idempotent: true });
      }
      expect(location.searchParams.get("organization_id")).toBe("eq.org");
      if (endpoint === "audit_logs") return Response.json([{ id: "audit", entity_id: "combo", entity_type: "combo",
        user_id: options.actor ?? "operator", action: active ? "combo_restored" : "combo_archived" }]);
      if (endpoint !== "combos") throw new Error("Unexpected read " + endpoint);
      expect(location.searchParams.get("id")).toBe("in.(combo)");
      return Response.json([{ id: "combo", name: "Game", active: options.active ?? active, type: "game", price: 20,
        definition_revision: options.revision ?? 4, included_minutes: 60, created_at: mutation.createdAt, updated_at: mutation.createdAt,
        combo_station_targets: [{ combo_id: "combo", station_id: "station" }], combo_fixed_items: [], combo_choice_groups: [] }]);
    } }
  });
  return { mutation, client };
}

describe("normalized combo availability", () => {
  it.each(["archive", "restore"] as const)("pins and recovers an explicit %s command with its actor audit", async action => {
    const { mutation, client } = scenario(action);
    expect(hasPinnedOperationalCommand(mutation)).toBe(true);
    expect(canRetryFromSyncPanel(mutation)).toBe(true);
    const result = await invokeOperationalMutationRpc(mutation, { client, organizationId: "org" });
    expect(result.savedCombo).toMatchObject({ active: action === "restore", definitionRevision: 4, price: 20, stationIds: ["station"] });
    expect(result.canonicalChange).toEqual({ auditLogs: [expect.objectContaining({ id: "audit", userId: "operator" })] });
  });

  it("keeps subsequent restores on replay and rejects contradictory rows, audits and venue", async () => {
    const call = (options: Parameters<typeof scenario>[1]) => {
      const { mutation, client } = scenario("archive", options);
      return invokeOperationalMutationRpc(mutation, { client, organizationId: "org" });
    };
    expect((await call({ active: true, revision: 5 })).savedCombo?.active).toBe(true);
    await expect(call({ active: true })).rejects.toThrow("could not be verified");
    await expect(call({ actor: "different" })).rejects.toThrow("could not be verified");
    const { mutation, client } = scenario("archive");
    const rpc = vi.spyOn(client, "rpc");
    await expect(invokeOperationalMutationRpc(mutation, { client, organizationId: "other" })).rejects.toThrow("venue");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("applies one current definition and audit on a feature-off observer", async () => {
    const { client, mutation } = scenario("archive");
    const overlay = await loadNormalizedRealtimeOverlay({ id: "event", event_type: "combo_availability_changed",
      entity_type: "combo", entity_id: "combo", organization_id: "org", created_at: mutation.createdAt,
      metadata: { changed_rows: { combos: ["combo"], audit_logs: ["audit"] } } },
      { ...DEFAULT_BACKEND_FEATURE_FLAGS, normalizedComboReads: true }, client);
    expect(overlay.requiresFullRefresh).toBe(false);
    expect(overlay.savedCombo?.active).toBe(false);
    expect(overlay.appData.auditLogs?.[0].action).toBe("combo_archived");
  });
});
