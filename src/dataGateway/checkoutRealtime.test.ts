import { createClient } from "@supabase/supabase-js";
import { DEFAULT_BACKEND_FEATURE_FLAGS } from "./featureFlags";
import { describe, expect, it } from "vitest";
import { getNormalizedRealtimeRefreshPlan, loadNormalizedRealtimeOverlay } from "./normalizedRealtime";

function checkoutPlan(changedRows: Record<string, unknown>, eventType = "financial_checkout_committed_v2") {
  return getNormalizedRealtimeRefreshPlan({
    organization_id: "venue",
    id: "event",
    created_at: "2026-11-27T09:00:00Z",
    event_type: eventType,
    entity_type: "session",
    entity_id: "game",
    metadata: { changed_rows: { bills: ["bill"], sessions: ["game"], ...changedRows } }
  });
}

describe("checkout realtime reads", () => {
  it("releases a game and refreshes its bill without fetching the catalog for an empty stock delta", () => {
    expect(checkoutPlan({ inventory_items: [] })).toMatchObject({
      normalizedCatalogReads: false,
      requiresFullRefresh: false,
      changedSessionIds: ["game"],
      billIds: ["bill"]
    });
  });

  it("preserves catalog refresh for changed stock, variants, malformed metadata and legacy events", () => {
    for (const changedRows of [{ inventory_items: ["item"] }, { inventory_items: [], sale_variants: [] }, { inventory_items: null }]) {
      expect(checkoutPlan(changedRows).normalizedCatalogReads).toBe(true);
    }
    expect(checkoutPlan({ inventory_items: [] }, "financial_checkout_committed").normalizedCatalogReads).toBe(true);
  });
});


describe("stock checkout push hydration", () => {
  async function hydrate(ids: unknown, opts: { scopedMissing?: boolean; enabled?: boolean; variants?: boolean } = {}) {
    const reads: string[] = [];
    const client = createClient("https://fixture.example.test", "key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: async input => {
        const url = new URL(String(input)), table = url.pathname.split("/").pop();
        if (table === "organizations") {
          reads.push("venue");
          return Response.json({ id: "venue" });
        }
        expect(table).toBe("inventory_items");
        expect(url.searchParams.get("organization_id")).toBe("eq.venue");
        expect(url.searchParams.get("select")).toContain("sale_variants(");
        const scope = url.searchParams.get("id")!;
        reads.push(scope);
        const items = opts.scopedMissing && scope.startsWith("in.") ? ["one"] : ["one","two"];
        return Response.json(items.map(id => ({ id, category: "Food", name: id, stock_qty: 2, catalog_revision: 1,
          catalog_row_version: 3, sale_variants: [{ inventory_item_id: id, id: "half", name: "half", price: 2 }] })));
      }}
    });
    const result = await loadNormalizedRealtimeOverlay({
      organization_id: "venue", id: "event", event_type: "financial_checkout_committed_v2", created_at: "2026-12-02T00:00:00Z",
      entity_type: "bill", entity_id: "", metadata: { changed_rows: { inventory_items: ids, ...(opts.variants ? { sale_variants: [] } : {}) } }
    }, { ...DEFAULT_BACKEND_FEATURE_FLAGS, normalizedPeerRecovery: opts.enabled ?? true }, client);
    return { result, reads };
  }

  it("loads only affected items and their variants in a single venue-scoped request", async () => {
    const { result, reads } = await hydrate(["one","two","one"]);
    expect(reads).toEqual(["in.(one,two)"]);
    expect(result.refreshedSlices).toContain("catalog");
    expect(result.appData.inventoryItems).toBeUndefined();
    expect(result.changedCheckoutItems?.map(i => [i.id, i.stockQty, i.catalogRowVersion, i.saleVariants?.[0].id]))
      .toEqual([["one",2,3,"half"],["two",2,3,"half"]]);
  });

  it("falls back to the full catalog for missing IDs, unusual payloads and clients outside F13", async () => {
    for (const args of [
      [["one","two"],{ scopedMissing: true }], [["one",null],{}], [["one"],{variants:true}],
      [Array.from({length:41},(_,i) => String(i)),{}], [["one"],{enabled:false}]
    ] as const) {
      const { result, reads } = await hydrate(args[0], args[1]);
      expect(reads.slice(-2)).toEqual(["venue","gt."]);
      expect(result.changedCheckoutItems).toBeUndefined();
      expect(result.appData.inventoryItems?.map(i => i.id)).toEqual(["one","two"]);
    }
  });
});
