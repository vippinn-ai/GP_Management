import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { hasPinnedOperationalCommand, type OperationalMutation } from "../operationalSync";
import { invokeOperationalMutationRpc } from "./rpcClient";

function scenario(action: "restore" | "archive", currentActive: boolean, revision = 4, receiptActive = action === "restore") {
  const active = action === "restore";
  const payload = { action, expected_catalog_revision: 3, audit_log_id: "audit-1" };
  const mutation: OperationalMutation = {
    id: "op-1", kind: "setInventoryItemAvailability", label: action, entityType: "inventory_item", entityId: "item-1",
    userId: "admin", baseVersion: 100, createdAt: "2026-11-27T12:00:00Z", status: "pending", optimistic: false, payload
  };
  const client = createClient("https://availability.example.test", "test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (url, init) => {
      const endpoint = new URL(String(url)).pathname.split("/").pop();
      if (endpoint === "commit_inventory_item_availability") {
        const command = JSON.parse(String(init?.body)).payload;
        expect(command).toEqual({ organization_id: "org", mutation_id: "op-1", mutation_kind: mutation.kind,
          entity_type: mutation.entityType, entity_id: mutation.entityId, payload });
        return Response.json({ ...command, event_id: "evt", catalog_row_version: 12, catalog_revision: 4,
          active: receiptActive, idempotent: true });
      }
      if (endpoint === "inventory_items") return Response.json([{ id: "item-1", name: "Water", active: currentActive,
        catalog_revision: revision, catalog_row_version: revision + 8, stock_qty: 2, sale_variants: [] }]);
      if (endpoint === "audit_logs") return Response.json([{ id: "audit-1", entity_type: "inventory_item",
        entity_id: "item-1", user_id: "admin", action: active ? "inventory_restored" : "inventory_archived" }]);
      throw new Error("Unexpected endpoint " + endpoint);
    } }
  });
  expect(hasPinnedOperationalCommand(mutation)).toBe(true);
  return invokeOperationalMutationRpc(mutation, { organizationId: "org", client });
}

describe("archive and restore acknowledgement", () => {
  it.each(["archive", "restore"] as const)("verifies the %s receipt and current item", async action => {
    const result = await scenario(action, action === "restore");
    expect(result.editedCatalogItem).toMatchObject({ catalogRevision: 4, stockQty: 2, active: action === "restore" });
  });
  it("recovers an archive receipt after another operator has restored the item", async () => {
    expect((await scenario("archive", true, 5)).editedCatalogItem?.active).toBe(true);
  });
  it("rejects contradictory receipts and same-revision item rows", async () => {
    await expect(scenario("restore", true, 4, false)).rejects.toThrow("could not be verified");
    await expect(scenario("archive", true)).rejects.toThrow("could not be verified");
  });
});
