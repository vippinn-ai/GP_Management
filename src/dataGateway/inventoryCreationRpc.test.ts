import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { canRetryFromSyncPanel, findPendingInventoryCreation, hasPinnedOperationalCommand, type InventoryItemCreationPayload, type OperationalMutation } from "../operationalSync";
import { DEFAULT_BACKEND_FEATURE_FLAGS } from "./featureFlags";
import { loadNormalizedRealtimeOverlay } from "./normalizedRealtime";
import { invokeOperationalMutationRpc } from "./rpcClient";

const item: InventoryItemCreationPayload["item"] = {
  name: "Tea", category: "Tea leaves", price: 12, stockQty: 4, lowStockThreshold: 1, unit: "piece",
  isReusable: false, sellBaseItem: true, saleVariants: []
};
const mutation: OperationalMutation = {
  organizationId: "org", kind: "createInventoryItem", id: "op-1", entityType: "inventory_item", entityId: "item-1",
  baseVersion: 7, createdAt: "2026-11-27T12:00:00Z", userId: "admin", label: "Create item", status: "failed",
  optimistic: false, retryPolicy: "manual", payload: { item, audit_log_id: "audit-1" }
};
const changed = { inventory_items: ["item-1"], inventory_categories: [item.category], audit_logs: ["audit-1"] };

function clientFor(options: { rowVersion?: number; stock?: number; actor?: string } = {}) {
  return createClient("https://inventory.example.test", "test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (url, init) => {
      const location = new URL(String(url));
      const endpoint = location.pathname.split("/").pop();
      if (endpoint === "commit_inventory_item_creation") {
        const command = JSON.parse(String(init?.body)).payload;
        expect(command).toEqual({ organization_id: "org", mutation_id: mutation.id, mutation_kind: mutation.kind,
          entity_id: mutation.entityId, entity_type: mutation.entityType, payload: mutation.payload });
        return Response.json({ ...command, event_id: "event-1", active: true, catalog_revision: 1,
          catalog_row_version: 1, changed_rows: changed, idempotent: true });
      }
      expect(location.searchParams.get("organization_id")).toBe("eq.org");
      if (endpoint === "inventory_items") {
        expect(location.searchParams.get("id")).toBe('in.(item-1)');
        return Response.json([{ id: mutation.entityId, active: true, name: item.name, price: item.price,
          category: item.category, stock_qty: options.stock ?? 4, catalog_revision: 1,
          catalog_row_version: options.rowVersion ?? 1, sale_variants: [] }]);
      }
      if (endpoint === "audit_logs") return Response.json([{ id: "audit-1", entity_id: mutation.entityId,
        entity_type: mutation.entityType, user_id: options.actor ?? "admin", action: "inventory_created" }]);
      if (endpoint === "inventory_categories") return Response.json([{ name: item.category }]);
      throw new Error("Unexpected read " + endpoint);
    } }
  });
}

describe("normalized inventory creation", () => {
  it("recovers the pinned command with its original opening stock, category and actor audit", async () => {
    expect(hasPinnedOperationalCommand(mutation)).toBe(true);
    expect(canRetryFromSyncPanel(mutation)).toBe(true);
    const result = await invokeOperationalMutationRpc(mutation, { organizationId: "org", client: clientFor() });
    expect(result.editedCatalogItem).toMatchObject({ id: "item-1", stockQty: 4, catalogRowVersion: 1 });
    expect(result.canonicalChange).toMatchObject({ auditLogs: [{ userId: "admin" }] });
    expect(result.canonicalChange).not.toHaveProperty("stockMovements");
  });
  it("stops missing-venue and cross-venue retries before sending an RPC", async () => {
    const client = clientFor();
    const rpc = vi.spyOn(client, "rpc");
    for (const pin of [undefined, "other-venue"]) {
      await expect(invokeOperationalMutationRpc({ ...mutation, organizationId: pin },
        { organizationId: "org", client })).rejects.toThrow("venue");
    }
    expect(rpc).not.toHaveBeenCalled();
  });
  it("matches pending forms only for the submitting operator and venue, preserving unidentified old intents", () => {
    const find = (queue: OperationalMutation[]) => findPendingInventoryCreation(queue, "admin", "org", item.name, mutation.id);
    expect(find([{ ...mutation, userId: "other" }, { ...mutation, organizationId: "other" }])).toBeUndefined();
    expect(find([mutation])).toBe(mutation);
    expect(find([{ ...mutation, organizationId: undefined }])).toBeDefined();
  });
  it("reads current stock on replay and rejects a contradictory original row or actor", async () => {
    const call = (options: Parameters<typeof clientFor>[0]) =>
      invokeOperationalMutationRpc(mutation, { organizationId: "org", client: clientFor(options) });
    expect((await call({ stock: 3, rowVersion: 2 })).editedCatalogItem?.stockQty).toBe(3);
    await expect(call({ stock: 3 })).rejects.toThrow("could not be verified");
    await expect(call({ actor: "another-admin" })).rejects.toThrow("could not be verified");
  });
  it("refreshes the created item, audit and custom category on a flag-off catalog observer", async () => {
    const overlay = await loadNormalizedRealtimeOverlay({ id: "event-1", event_type: "inventory_item_created",
      entity_id: mutation.entityId, entity_type: mutation.entityType, organization_id: "org",
      created_at: mutation.createdAt, metadata: { changed_rows: changed, mutation_id: mutation.id } },
      { ...DEFAULT_BACKEND_FEATURE_FLAGS, normalizedCatalogEdit: true, normalizedInventoryCreation: false }, clientFor());
    expect(overlay.requiresFullRefresh).toBe(false);
    expect(overlay.appData.inventoryCategories).toEqual([item.category]);
    expect(overlay.editedCatalogItem?.id).toBe(mutation.entityId);
    expect(overlay.appData.auditLogs?.[0].id).toBe("audit-1");
  });
});
