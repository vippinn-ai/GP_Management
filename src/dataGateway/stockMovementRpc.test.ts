import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { OperationalMutation, InventoryStockMovementPayload } from "../operationalSync";
import { hasPinnedOperationalCommand } from "../operationalSync";
import { invokeOperationalMutationRpc } from "./rpcClient";

const payload: InventoryStockMovementPayload = {
  stock_movement_id: "stock-1", audit_log_id: "audit-1", movement_type: "adjustment",
  quantity: 2, reason: "Damaged", expected_catalog_revision: 3
};
const mutation: OperationalMutation = {
  id: "op-1", kind: "recordInventoryStockMovement", label: "Recording stock movement",
  userId: "admin", entityType: "inventory_item", entityId: "item-1", baseVersion: 88,
  createdAt: "2026-11-27T11:00:00Z", status: "pending", retryPolicy: "manual", optimistic: false, payload
};

function transport(historyQuantity: number) {
  const calls: string[] = [];
  const client = createClient("https://stock.example.test", "test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (url, init) => {
      const endpoint = new URL(String(url)).pathname.split("/").pop()!;
      calls.push(endpoint);
      if (endpoint === "commit_inventory_stock_movement") {
        const command = JSON.parse(String(init?.body)).payload;
        expect(command).toEqual({ organization_id: "org", mutation_id: "op-1",
          mutation_kind: mutation.kind, entity_type: mutation.entityType, entity_id: "item-1", payload });
        return Response.json({ ...command, event_id: "evt", catalog_row_version: 8, stock_before: 15, stock_after: 13, idempotent: true });
      }
      const rows: Record<string, unknown[]> = {
        inventory_items: [{ id: "item-1", name: "Water", catalog_revision: 3, catalog_row_version: 9,
          stock_qty: 12, sale_variants: [] }],
        audit_logs: [{ id: "audit-1", action: "stock_movement", entity_type: "inventory_item",
          entity_id: "item-1", user_id: "admin" }],
        stock_movements: [{ id: "stock-1", item_id: "item-1", user_id: "admin", type: "adjustment",
          quantity: historyQuantity, reason: "Damaged" }]
      };
      if (!rows[endpoint]) throw new Error("Unexpected read " + endpoint);
      return Response.json(rows[endpoint]);
    } }
  });
  return { calls, client };
}

describe("pinned manual stock movement", () => {
  it("recovers the exact adjustment and reads the current item after a subsequent sale", async () => {
    const { calls, client } = transport(-2);
    expect(hasPinnedOperationalCommand(mutation)).toBe(true);
    const result = await invokeOperationalMutationRpc(mutation, { organizationId: "org", client });
    expect(result.editedCatalogItem).toMatchObject({ catalogRowVersion: 9, stockQty: 12 });
    expect(result.canonicalChange?.stockMovements).toMatchObject([{ quantity: -2, id: "stock-1" }]);
    expect(calls.sort()).toEqual(["audit_logs", "commit_inventory_stock_movement", "inventory_items", "stock_movements"]);
  });

  it("does not acknowledge a receipt with a mismatched movement", async () => {
    const { client } = transport(2);
    await expect(invokeOperationalMutationRpc(mutation, { organizationId: "org", client }))
      .rejects.toThrow("stock movement could not be verified");
  });
});
