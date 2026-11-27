import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteAppDataSnapshot } from "../backend";
import type { OperationalEventRow } from "./normalizedRealtime";
import { DEFAULT_BACKEND_FEATURE_FLAGS } from "./featureFlags";
import { createNormalizedRemoteDataGateway } from "./normalizedGateway";

const reads = vi.hoisted(() => ({
  commit: vi.fn(),
  bootstrap: vi.fn(),
  missedCatalog: vi.fn(),
  floor: vi.fn(),
  overlay: vi.fn(),
  subscribe: vi.fn()
}));

vi.mock("./rpcClient", () => ({ invokeOperationalMutationRpc: reads.commit }));
vi.mock("../backend", () => ({
  getSupabaseClient: () => ({}),
  fetchProfiles: async () => [],
  loadRemoteAppStateMetadata: async () => ({ version: 7 }),
  loadRemoteAppDataSnapshot: vi.fn(),
  saveRemoteAppData: vi.fn(),
  subscribeToRemoteAppData: vi.fn()
}));
vi.mock("./normalizedReads", () => ({
  loadNormalizedAppDataOverlay: reads.bootstrap,
  loadMissedCatalogEdits: reads.missedCatalog,
  loadInventoryCategoryNames: async () => ["Drinks"],
  loadNormalizedLiveData: reads.floor,
  loadNormalizedLiveDataByIds: async () => ({ sessions: [], customerTabs: [], sessionPauseLogs: [] }),
  loadNormalizedExpenseAdminData: async () => ({}),
  loadNormalizedStockMovements: async () => [],
  loadNormalizedAuditLogs: async () => []
}));
vi.mock("./normalizedOrganization", () => ({ resolveNormalizedOrganizationId: async () => "org-primary" }));
vi.mock("./normalizedBillRegister", () => ({
  getBusinessDayIssuedAtRange: () => ({}),
  loadNormalizedBillRegisterPage: async () => ({ bills: [], payments: [], hasMore: false }),
  loadNormalizedPendingBills: async () => []
}));
vi.mock("./normalizedReports", () => ({ loadNormalizedBillActivity: async () => ({ bills: [], payments: [] }) }));
vi.mock("./normalizedCustomerSearch", () => ({ loadNormalizedCustomerDirectory: async () => [] }));
vi.mock("./normalizedRealtime", () => ({
  subscribeToOperationalEvents: reads.subscribe,
  loadNormalizedRealtimeOverlay: reads.overlay
}));

const flags = { ...DEFAULT_BACKEND_FEATURE_FLAGS, normalizedBootstrap: true, normalizedRealtime: true, normalizedGameHop: true };
const event: OperationalEventRow = {
  id: "catalog-event", organization_id: "org-primary", event_type: "catalog_updated",
  entity_type: "inventory", entity_id: "item-1", created_at: "2026-11-27T10:00:00Z", metadata: {}
};
const emptyFloor = { sessions: [], customerTabs: [], sessionPauseLogs: [] };

function published(name: string) {
  return { organizationId: "org-primary", appData: { businessProfile: { name } } };
}

function transport() {
  const [, receive, joined] = reads.subscribe.mock.lastCall!;
  return {
    receive: receive as (event: OperationalEventRow) => Promise<void>,
    joined: joined as () => void
  };
}

describe("normalized game floor recovery", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    reads.subscribe.mockReturnValue(() => undefined);
    reads.bootstrap.mockResolvedValue(published("At startup"));
    reads.floor.mockResolvedValue(emptyFloor);
    reads.overlay.mockResolvedValue({ appData: {}, refreshedSlices: [], requiresFullRefresh: false });
  });

  it("applies an item edit missed between bootstrap and the first subscription", async () => {
    const gateway = createNormalizedRemoteDataGateway({ ...flags, normalizedCatalogEdit: true });
    await gateway.loadAppDataSnapshot();
    const item = { id: "item-1", category: "Drinks", catalogRevision: 2 };
    reads.missedCatalog.mockResolvedValue([item]);
    const changed = vi.fn<(s: RemoteAppDataSnapshot) => void>();
    const dispose = gateway.subscribeToAppData(changed);
    transport().joined();
    await vi.waitFor(() => expect(changed.mock.lastCall?.[0].appData.inventoryItems).toContainEqual(item));
    expect(reads.bootstrap).toHaveBeenCalledTimes(1);
    dispose();
  });

  it("retains a creation receipt across an unrelated event until the catalog sees the item", async () => {
    const gateway = createNormalizedRemoteDataGateway({ ...flags, rpcOperationalWrites: true, normalizedCatalogEdit: true });
    await gateway.loadAppDataSnapshot();
    const changed = vi.fn<(s: RemoteAppDataSnapshot) => void>();
    const dispose = gateway.subscribeToAppData(changed);
    const item = { id: "new", category: "New category", catalogRowVersion: 1 };
    reads.commit.mockResolvedValue({ organizationId: "org-primary", editedCatalogItem: item, canonicalChange: { auditLogs: [] } });
    await gateway.commitOperationalMutation!({ id: "new-command", kind: "createInventoryItem" } as never);
    await transport().receive(event);
    expect(changed.mock.lastCall?.[0].appData.inventoryItems).toContainEqual(item);
    expect(changed.mock.lastCall?.[0].appData.inventoryCategories).toContain(item.category);
    const updated = { ...item, catalogRowVersion: 2 };
    reads.overlay.mockResolvedValueOnce({ appData: {}, editedCatalogItem: updated, refreshedSlices: ["catalog"] });
    await transport().receive({ ...event, event_type: "inventory_item_created" });
    await transport().receive(event);
    expect(changed.mock.lastCall?.[0].appData.inventoryItems).toContainEqual(updated);
    dispose();
  });

  it("ignores a second organization’s movement while viewing the selected inventory", async () => {
    const gateway = createNormalizedRemoteDataGateway({ ...flags, normalizedCatalogEdit: true, normalizedStockMovement: true });
    await gateway.loadAppDataSnapshot();
    const changed = vi.fn();
    const dispose = gateway.subscribeToAppData(changed);
    await transport().receive({ ...event, event_type: "inventory_stock_movement_recorded", organization_id: "other-org" });
    expect(reads.overlay).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    dispose();
  });

  it("repairs movement history and invalidates stock reports for a write missed during startup", async () => {
    const gateway = createNormalizedRemoteDataGateway({ ...flags, normalizedCatalogEdit: true, normalizedStockMovement: true });
    await gateway.loadAppDataSnapshot();
    reads.missedCatalog.mockResolvedValue([{ id: "item-1", category: "Drinks", catalogRowVersion: 2 }]);
    const changed = vi.fn<(s: RemoteAppDataSnapshot) => void>();
    const dispose = gateway.subscribeToAppData(changed);
    transport().joined();
    await vi.waitFor(() => expect(changed.mock.lastCall?.[0].refreshedSlices).toContain("stock_movements"));
    expect(changed.mock.lastCall?.[0].appData.inventoryItems[0].catalogRowVersion).toBe(2);
    dispose();
  });

  it("resolves a failed non-floor event from authoritative bootstrap after re-subscription", async () => {
    const gateway = createNormalizedRemoteDataGateway(flags);
    await gateway.loadAppDataSnapshot();
    const changed = vi.fn<(s: RemoteAppDataSnapshot) => void>();
    const failed = vi.fn();
    const unsubscribe = gateway.subscribeToAppData(changed, failed);
    const connection = transport();
    connection.joined();
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(reads.bootstrap).toHaveBeenCalledTimes(1);
    expect(reads.floor).toHaveBeenCalledTimes(1);

    const problem = new Error("Catalog unavailable");
    reads.overlay.mockRejectedValueOnce(problem);
    await connection.receive(event);
    expect(failed).toHaveBeenCalledWith(problem);
    expect(changed).toHaveBeenCalledTimes(1);
    unsubscribe();

    reads.bootstrap.mockResolvedValue(published("Recovered settings"));
    const dispose = gateway.subscribeToAppData(changed, failed);
    transport().joined();
    await vi.waitFor(() => expect(changed.mock.lastCall?.[0].appData.businessProfile.name).toBe("Recovered settings"));
    expect(reads.bootstrap).toHaveBeenCalledTimes(2);
    expect(reads.floor).toHaveBeenCalledTimes(1);
    dispose();
  });

  it("applies events received during rejoin after the recovered snapshot", async () => {
    const gateway = createNormalizedRemoteDataGateway(flags);
    await gateway.loadAppDataSnapshot();
    const changed = vi.fn<(s: RemoteAppDataSnapshot) => void>();
    const dispose = gateway.subscribeToAppData(changed);
    const connection = transport();
    connection.joined();
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));

    let resume!: (value: ReturnType<typeof published>) => void;
    reads.bootstrap.mockReturnValueOnce(new Promise(resolve => { resume = resolve; }));
    connection.joined();
    const pendingEvent = connection.receive(event);
    await vi.waitFor(() => expect(reads.bootstrap).toHaveBeenCalledTimes(2));
    expect(reads.overlay).not.toHaveBeenCalled();
    resume(published("After reconnect"));
    await pendingEvent;
    expect(changed.mock.calls.map(([snapshot]) => [snapshot.appData.businessProfile.name, snapshot.sourceEventId])).toEqual([
      ["At startup", undefined], ["After reconnect", undefined], ["After reconnect", event.id]
    ]);
    dispose();
  });
});
