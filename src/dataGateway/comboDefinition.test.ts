import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { canRetryFromSyncPanel, hasPinnedOperationalCommand, type ComboDefinitionPayload, type OperationalMutation } from "../operationalSync";
import { buildComboApplication, repeatComboChoices } from "../utils";
import type { ComboPackage } from "../types";
import { DEFAULT_BACKEND_FEATURE_FLAGS } from "./featureFlags";
import { loadMissedComboDefinitions, mapNormalizedComboPackage } from "./normalizedReads";
import { loadNormalizedRealtimeOverlay } from "./normalizedRealtime";
import { invokeOperationalMutationRpc } from "./rpcClient";

const combo: ComboDefinitionPayload["combo"] = { name: "Table hour", type: "game", active: true, stationIds: ["station"],
  price: 25, includedMinutes: 60, fixedItems: [], choiceGroups: [] };
const mutation: OperationalMutation = { kind: "saveComboDefinition", id: "save", entityId: "combo", entityType: "combo",
  organizationId: "org", userId: "admin", baseVersion: 7, createdAt: "2026-11-29T12:00:00Z", label: "Save combo",
  status: "failed", optimistic: false, retryPolicy: "manual", payload: { combo, action: "edit", expected_revision: 2, audit_log_id: "audit" } };
const event = { id: "event", entity_type: "combo", entity_id: "combo", event_type: "combo_definition_saved",
  organization_id: "org", created_at: mutation.createdAt, metadata: { changed_rows: { combos: ["combo"], audit_logs: ["audit"] } } };

function clientFor(revision = 3, conflict = false) {
  return createClient("https://combo.example.test", "test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (url, init) => {
      const location = new URL(String(url));
      const endpoint = location.pathname.split("/").pop();
      if (endpoint === "commit_combo_definition") {
        const command = JSON.parse(String(init?.body)).payload;
        expect(command).toMatchObject({ mutation_id: "save", organization_id: "org", entity_id: "combo", user_id: "admin",
          payload: { action: "edit", expected_revision: 2, audit_log_id: "audit" } });
        if (conflict) return Response.json({ code: "P0001", message: "combo_definition_changed" }, { status: 400 });
        return Response.json({ ...command, event_id: "event", action: "edit", active: true, definition_revision: 3 });
      }
      expect(location.searchParams.get("organization_id")).toBe("eq.org");
      if (endpoint === "audit_logs") return Response.json([{ id: "audit", entity_id: "combo", entity_type: "combo",
        user_id: "admin", action: "combo_updated" }]);
      if (endpoint !== "combos") throw new Error("Unexpected endpoint " + endpoint);
      const columns = location.searchParams.get("select");
      if (columns === "id,definition_revision") {
        expect(location.searchParams.get("definition_revision")).toBe("gt.0");
        return Response.json([{ id: "combo", definition_revision: revision }]);
      }
      if (columns === "id,updated_at") return Response.json([{ id: "combo", updated_at: mutation.createdAt }]);
      expect(columns).toContain("combo_choice_groups(");
      expect(columns).toContain("combo_choice_options(");
      expect(location.searchParams.get("id")).toBe("in.(combo)");
      return Response.json([{ id: "combo", name: combo.name, active: true, type: "game", price: revision === 3 ? 25 : 30,
        definition_revision: revision, included_minutes: 60, created_at: mutation.createdAt, updated_at: mutation.createdAt,
        combo_station_targets: [{ combo_id: "combo", station_id: "station" }], combo_fixed_items: [], combo_choice_groups: [] }]);
    } }
  });
}

describe("combo definition save and applications", () => {
  it("reads complete owned recipes even when each embedded relationship is truncated", () => {
    const fixed = { id: "fixed-1", sellableOptionId: "soda", quantity: 2 };
    const group = { id: "drinks", label: "Drink", requiredQuantity: 1, optionIds: ["water", "tea"] };
    const raw = { stationIds: ["station", "station-2"], fixedItems: [fixed, { ...fixed, id: "fixed-2" }],
      choiceGroups: [group, { ...group, id: "snacks" }] };
    const partial = { stationIds: ["station"], fixedItems: [fixed], choiceGroups: [{ ...group, optionIds: ["water"] }] };
    const row = { id: "combo", type: "game", name: "Game", price: 25, active: true, included_minutes: 30,
      definition_owned: true, definition_revision: 3, raw_data: raw, created_at: "", updated_at: "" };
    expect(mapNormalizedComboPackage(row, partial)).toMatchObject(raw);
    expect(mapNormalizedComboPackage({ ...row, raw_data: { ...raw, fixedItems: [], choiceGroups: [] } }, partial))
      .toMatchObject({ fixedItems: [], choiceGroups: [] });
    expect(mapNormalizedComboPackage({ ...row, definition_owned: false }, partial)).toMatchObject(partial);
    expect(() => mapNormalizedComboPackage({ ...row, raw_data: { stationIds: raw.stationIds, fixedItems: [] } }, partial))
      .toThrow("complete recipe");
    expect(() => mapNormalizedComboPackage({ ...row, raw_data: { ...raw, choiceGroups: [{ ...group, optionIds: null }] } }, partial))
      .toThrow("complete recipe");
  });
  it("retains the opened edit revision and recovers its original intent while accepting a newer canonical row", async () => {
    expect(hasPinnedOperationalCommand(mutation)).toBe(true);
    expect(canRetryFromSyncPanel(mutation)).toBe(true);
    const result = await invokeOperationalMutationRpc(mutation, { organizationId: "org", client: clientFor(4) });
    expect(result.savedCombo).toMatchObject({ definitionRevision: 4, price: 30, stationIds: ["station"] });
    expect(result.canonicalChange).toMatchObject({ auditLogs: [{ id: "audit", userId: "admin" }] });
    await expect(invokeOperationalMutationRpc(mutation, { organizationId: "org", client: clientFor(4, true) })).rejects.toThrow();
    const client = clientFor();
    const send = vi.spyOn(client, "rpc");
    await expect(invokeOperationalMutationRpc(mutation, { organizationId: "other", client })).rejects.toThrow("venue");
    expect(send).not.toHaveBeenCalled();
  });
  it("refreshes one definition and audit on a flag-off observer and recovers missed joins", async () => {
    const client = clientFor();
    const result = await loadNormalizedRealtimeOverlay(event, { ...DEFAULT_BACKEND_FEATURE_FLAGS, normalizedComboReads: true }, client);
    expect(result.savedCombo?.definitionRevision).toBe(3);
    expect(result.requiresFullRefresh).toBe(false);
    expect(result.appData.auditLogs?.[0].id).toBe("audit");
    for (const schemaInstalled of [true, false]) {
      expect((await loadMissedComboDefinitions("org", [], client, schemaInstalled))[0]).toEqual(result.savedCombo);
    }
  });
  it("preserves a prior sale, snapshots edited terms for repetition, and refuses missing new choices", () => {
    const original: ComboPackage = { ...combo, id: "combo", definitionRevision: 2,
      createdAt: mutation.createdAt, updatedAt: mutation.createdAt };
    const past = buildComboApplication(original, [])!;
    const latest = { ...original, name: "Extended", price: 40, includedMinutes: 90, definitionRevision: 3 };
    expect(buildComboApplication(latest, [], repeatComboChoices(past))).toMatchObject({ comboName: "Extended",
      price: 40, includedMinutes: 90, definitionRevision: 3 });
    expect(past).toMatchObject({ comboName: "Table hour", price: 25, includedMinutes: 60, definitionRevision: 2 });
    expect(buildComboApplication({ ...latest, choiceGroups: [{ id: "required", label: "Drink",
      requiredQuantity: 1, optionIds: ["water"] }] }, [], repeatComboChoices(past))).toBeNull();
  });
});
