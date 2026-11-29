import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { canRetryFromSyncPanel, hasPinnedOperationalCommand, type OperationalMutation } from "../operationalSync";
import { DEFAULT_BACKEND_FEATURE_FLAGS } from "./featureFlags";
import { loadNormalizedComboData, loadNormalizedCombosByIds } from "./normalizedReads";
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
  it.each(["bootstrap", "event"] as const)("hydrates a restored sparse combo as one complete revision during %s", async path => {
    const group = { id: "g", label: "Drinks", requiredQuantity: 1, optionIds: ["tea", "coffee"] };
    const full = { stationIds: ["t1", "t2"], fixedItems: [{ id: "snack", sellableOptionId: "nuts", quantity: 2 }],
      choiceGroups: [group, { ...group, id: "g2", label: "Side dish", optionIds: ["fries"] }] };
    const listed = { organization_id: "org", id: "combo", name: "Old", type: "game", active: false,
      definition_revision: 4, availability_owned: true, definition_owned: false, price: 8, included_minutes: 15,
      raw_data: {}, combo_station_targets: [{ combo_id: "combo", station_id: "t1" }], combo_fixed_items: [],
      combo_choice_groups: [{ combo_id: "combo", id: "g", label: "Drinks", required_quantity: 1, raw_data: {},
        combo_choice_options: [{ combo_id: "combo", choice_group_id: "g", option_id: "tea" }] }] };
    const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(String(url)).pathname.endsWith("/combos")) return Response.json([listed]);
      expect(new URL(String(url)).pathname).toMatch(/rpc\/read_combo_availability_recipes$/);
      expect(JSON.parse(String(init?.body))).toEqual({ p_organization_id: "org", p_ids: ["combo"] });
      // Definition adoption can occur between the listings query and the atomic recipe read.
      return Response.json([{ ...listed, definition_owned: path === "event", definition_revision: 5,
        active: true, name: "Updated", price: 12, raw_data: full }]);
    });
    const client = createClient("https://combo.example.test", "test-key", { auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch } });
    const combos = path === "bootstrap" ? (await loadNormalizedComboData("org", client)).combos :
      await loadNormalizedCombosByIds("org", ["combo"], client);
    expect(combos).toHaveLength(1);
    expect(combos[0]).toMatchObject({ name: "Updated", active: true, definitionRevision: 5, price: 12, ...full });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("bootstraps complete legacy recipes with their historical defaults and checks ownership after the read", async () => {
    const listed = { organization_id: "org", id: "combo", name: "Legacy", active: true, type: "game",
      price: 20, included_minutes: 30, definition_revision: 4, availability_owned: true, definition_owned: false };
    const recipe = { stationIds: ["station"], fixedItems: [{ id: "f", sellableOptionId: "tea" }],
      choiceGroups: [{ id: "g", optionIds: [] }] };
    const read = (raw_data: Record<string, unknown>, definition_owned = false) => {
      const client = createClient("https://combo.example.test", "test-key", { auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: async url => Response.json(new URL(String(url)).pathname.endsWith("/combos")
          ? [listed] : [{ ...listed, definition_revision: 5, definition_owned, raw_data }]) } });
      return loadNormalizedComboData("org", client);
    };
    expect((await read(recipe)).combos[0]).toMatchObject({ definitionRevision: 5, stationIds: ["station"],
      fixedItems: [{ id: "f", sellableOptionId: "tea", quantity: 1 }],
      choiceGroups: [{ id: "g", label: "Choice group", requiredQuantity: 1, optionIds: [] }] });
    await expect(read(recipe, true)).rejects.toThrow("complete recipe");
    await expect(read({ stationIds: [], fixedItems: [] })).rejects.toThrow("complete recipe");
  });

  it("fails closed when a marked sparse row has no complete result", async () => {
    const client = createClient("https://combo.example.test", "test-key", { auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: async url => Response.json(new URL(String(url)).pathname.endsWith("/combos") ?
        [{ id: "combo", definition_revision: 1, availability_owned: true, raw_data: {} }] : []) } });
    await expect(loadNormalizedCombosByIds("org", ["combo"], client)).rejects.toThrow("recipe is missing");
  });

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
