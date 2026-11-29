import { describe, expect, it } from "vitest";
import { getNormalizedRealtimeRefreshPlan } from "./normalizedRealtime";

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
