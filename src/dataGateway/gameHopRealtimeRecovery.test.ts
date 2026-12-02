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
  peer: vi.fn(),
  coherentTab: vi.fn(),
  coherentSession: vi.fn(),
  recurring: vi.fn(),
  reportMatches: vi.fn(),
  templateById: vi.fn(),
  overlay: vi.fn(),
  registerWake: vi.fn(),
  subscribe: vi.fn()
}));

vi.mock("./peerView", () => ({readPeerFloor: reads.peer, isFloorSession: (s: {status: string}) => s.status !== "closed"}));
vi.mock("./registerWake", () => ({subscribeToRegisterWake: reads.registerWake}));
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
  readCoherentCustomerTab: reads.coherentTab,
  readCoherentComboSession: reads.coherentSession,
  loadNormalizedLiveDataByIds: async () => ({ sessions: [], customerTabs: [], sessionPauseLogs: [] }),
  loadRecurringExpenseData: reads.recurring,
  recurringReportMatches: reads.reportMatches,
  loadExpenseTemplateById: reads.templateById,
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
    reads.recurring.mockResolvedValue({ expenseTemplates: [], expenseTemplateOverrides: [] });
    reads.overlay.mockResolvedValue({ appData: {}, refreshedSlices: [], requiresFullRefresh: false });
  });

  it("ignores a delayed rejection parent after the operator subscription is disposed", async () => {
    reads.bootstrap.mockResolvedValue({organizationId:"org-primary",appData:{sessions:[{id:"s",stationId:"pool",status:"active"}]}});
    const gateway=createNormalizedRemoteDataGateway({...flags,normalizedPeerRecovery:true});
    await gateway.loadAppDataSnapshot();
    const changed=vi.fn(), dispose=gateway.subscribeToAppData(changed);
    let finish!: () => void;
    reads.overlay.mockImplementationOnce(async (_event,_flags,_client,_version,publish) => {
      await new Promise<void>(resolve=>{finish=resolve;});
      publish({sessionId:"s",stationId:"pool",endedAt:"today",reason:"QA",revision:"rev"});
      return {appData:{},refreshedSlices:[]};
    });
    const pending=transport().receive({...event,id:"evt-ended",entity_type:"session",entity_id:"s",event_type:"reject_session_v2"});
    await vi.waitFor(()=>expect(finish).toBeDefined());
    dispose(); finish(); await pending;
    expect(changed).not.toHaveBeenCalled();
  });

  it.each([true, false])("publishes only the verified source while rejection hydration is pending (success=%s)", async (succeeds) => {
    const original = { id: "old", stationId: "pool", status: "paused", items: [{ id: "line" }] };
    const occupant = { id: "new", stationId: "pool", status: "active" };
    reads.bootstrap.mockResolvedValue({organizationId: "org-primary", appData: {sessions: [original, occupant]}});
    const gateway = createNormalizedRemoteDataGateway({...flags, normalizedPeerRecovery: true});
    await gateway.loadAppDataSnapshot();
    const changed = vi.fn<(s: RemoteAppDataSnapshot) => void>(), failed = vi.fn();
    const dispose = gateway.subscribeToAppData(changed, failed);
    const rejection = {...event, id:"evt-reject", entity_type:"session", entity_id:"old", event_type:"reject_session_v2"};
    const terminal = {sessionId:"old", stationId:"pool", endedAt:"2026-12-01T12:01:00Z", reason:"QA", revision:"2026-12-01T12:01:00Z"};
    let finish!: () => void;
    reads.overlay.mockImplementationOnce(async (_event, _flags, _client, _version, publish) => {
      publish({...terminal, sessionId:"different"});
      publish({...terminal, stationId:"different"});
      expect(changed).not.toHaveBeenCalled();
      publish(terminal);
      await new Promise<void>(resolve => { finish = resolve; });
      if (!succeeds) throw new Error("audit read timed out");
      return {appData:{auditLogs:[]},refreshedSlices:["changed_live_rows","audit_logs"]};
    });
    await transport().receive({...rejection, organization_id:"other"});
    expect(reads.overlay).not.toHaveBeenCalled();
    const first = transport().receive(rejection);
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    const closed = {...original, status:"closed", closeDisposition:"rejected", closeReason:"QA", remoteRevision:terminal.revision};
    expect(changed.mock.lastCall?.[0]).toMatchObject({appData:{sessions:[closed,occupant]},sourceMutationId:undefined,sourceEventId:undefined});
    finish(); await first;
    if (succeeds) {
      await transport().receive(rejection);
      expect(reads.overlay).toHaveBeenCalledTimes(1);
      expect(changed.mock.lastCall?.[0].sourceEventId).toBe(rejection.id);
    } else {
      expect(failed).toHaveBeenCalledOnce();
      // A late non-terminal overlay cannot reopen the terminal source.
      reads.overlay.mockResolvedValueOnce({appData:{sessions:[original]},refreshedSlices:["changed_live_rows"]});
      await transport().receive({...event, id:"older"});
    }
    expect(changed.mock.lastCall?.[0].appData.sessions).toEqual(expect.arrayContaining([expect.objectContaining(closed),expect.objectContaining(occupant)]));
    dispose();
  });

  it.each(["broadcast", "wal"])("deduplicates %s-first delivery while still applying the financial event", async (first) => {
    const gateway = createNormalizedRemoteDataGateway({...flags, normalizedPeerRecovery: true});
    await gateway.loadAppDataSnapshot();
    const change = vi.fn(), wake = vi.fn();
    window.addEventListener("bp-peer-bills", wake);
    const dispose = gateway.subscribeToAppData(change);
    try {
      gateway.subscribeToRegisterWake!("other");
      reads.registerWake.mock.lastCall![2]("same-id");
      expect(wake).not.toHaveBeenCalled();
      gateway.subscribeToRegisterWake!("org-primary");
      const hint = reads.registerWake.mock.lastCall![2];
      const financial = {...event, id: "same-id", event_type: "financial_checkout_committed_v2"};
      if (first === "broadcast") hint(financial.id);
      await transport().receive(financial);
      hint(financial.id);
      expect(wake).toHaveBeenCalledTimes(1);
      expect(change.mock.lastCall?.[0].sourceEventId).toBe("same-id");
      dispose();
      hint("after-unmount");
      expect(wake).toHaveBeenCalledTimes(1);
    } finally { dispose(); window.removeEventListener("bp-peer-bills", wake); }
  });

  it("wakes only the venue's bill observer before a blocked gateway read and deduplicates the financial event", async () => {
    const gateway = createNormalizedRemoteDataGateway({...flags,normalizedPeerRecovery:true});
    await gateway.loadAppDataSnapshot();
    const changed = vi.fn(), wake = vi.fn();
    window.addEventListener("bp-peer-bills", wake);
    const dispose = gateway.subscribeToAppData(changed);
    try {
      let release!: (snapshot: unknown) => void;
      reads.overlay.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
      const pending = transport().receive(event);
      await vi.waitFor(() => expect(reads.overlay).toHaveBeenCalledTimes(1));
      const financial = {...event,id:"evt-checkout",event_type:"financial_checkout_committed_v2"};
      const foreign = transport().receive({...financial,organization_id:"other"});
      expect(wake).not.toHaveBeenCalled();
      const first = transport().receive(financial), duplicate = transport().receive(financial);
      expect(wake).toHaveBeenCalledTimes(1);
      expect((wake.mock.calls[0][0] as CustomEvent).detail).toBe("org-primary");
      expect(changed).not.toHaveBeenCalled();
      release({appData:{},refreshedSlices:[]});
      await Promise.all([pending,foreign,first,duplicate]);
      expect(changed.mock.lastCall?.[0].registerWokenForEvent).toBe(true);
    } finally { window.removeEventListener("bp-peer-bills",wake); dispose(); }
  });

  it("keeps a confirmed bill, payment and closed station when an older read completes, then accepts later changes", async () => {
    const activeSession = {id:"s", stationId:"table1", status:"active"};
    const pendingBill = {id:"b", status:"pending", amountDue:50};
    reads.bootstrap.mockResolvedValue({organizationId:"org-primary",appData:{sessions:[activeSession], bills:[pendingBill]}});
    const gateway = createNormalizedRemoteDataGateway({...flags,normalizedPeerRecovery:true});
    await gateway.loadAppDataSnapshot();
    const changed = vi.fn<(s: RemoteAppDataSnapshot) => void>();
    const dispose = gateway.subscribeToAppData(changed);
    let release!: (snapshot: unknown) => void;
    reads.overlay.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const older = transport().receive(event);
    await vi.waitFor(() => expect(reads.overlay).toHaveBeenCalledTimes(1));
    const closed = {...activeSession,status:"closed",closeDisposition:"billed",closedBillId:"b"};
    const paid = {...pendingBill,status:"paid", amountDue:0};
    const payment = {id:"p",billId:"b",amount:50};
    gateway.retainConfirmedFinancialRows!("org-primary",{sessions:[closed],bills:[paid],payments:[payment]} as never);
    release({appData:{sessions:[activeSession],bills:[pendingBill],payments:[]},refreshedSlices:["live","bills"]});
    await older;
    expect(changed.mock.lastCall?.[0].appData).toMatchObject({sessions:[closed],bills:[paid],payments:[payment]});
    await transport().receive(event);
    expect(changed.mock.lastCall?.[0].appData).toMatchObject({sessions:[closed],bills:[paid],payments:[payment]});
    const refunded = {...paid,status:"refunded"};
    reads.overlay.mockResolvedValueOnce({appData:{bills:[refunded]},refreshedSlices:["bills"]});
    await transport().receive(event);
    expect(changed.mock.lastCall?.[0].appData.bills).toEqual([refunded]);
    dispose();
  });

  it("protects an acknowledged frame revision during a quiet floor scan with game hop off", async () => {
    const before = "2026-12-01T00:00:00.000001Z", after = "2026-12-01T00:00:01.000002Z";
    const original = {id:"s",status:"active",remoteRevision:before,items:[]};
    const confirmed = {...original, status:"paused", remoteRevision:after};
    reads.bootstrap.mockResolvedValue({organizationId:"org-primary",appData:{sessions:[original]}});
    const gateway = createNormalizedRemoteDataGateway({...flags, normalizedGameHop:false,normalizedPeerRecovery:true,rpcOperationalWrites:true});
    await gateway.loadAppDataSnapshot();
    const mutation = {id:"f",kind:"frameSession",entityId:"s"};
    reads.commit.mockResolvedValue({entityId:"s",organizationId:"org-primary",frameCommit:{mutation,before,after}});
    reads.coherentSession.mockResolvedValue({session:confirmed,sessionPauseLogs:[]});
    await gateway.commitOperationalMutation!(mutation as never);
    reads.peer.mockResolvedValue({digest:"d",sessions:["s"], tabs:[], floor:{...emptyFloor,sessions:[original]}});
    const repair = await gateway.reconcilePeerFloor!("org-primary",null,new AbortController().signal);
    expect(repair?.floor?.sessions.find(s => s.id === "s")).toMatchObject(confirmed);
    expect(reads.coherentSession).toHaveBeenCalledTimes(1);
  });

  it("removes a vanished session and does not publish an abandoned venue read", async () => {
    reads.bootstrap.mockResolvedValue({organizationId:"org-primary",appData:{sessions:[{id:"s", status:"active"}]}});
    const gateway = createNormalizedRemoteDataGateway({...flags,normalizedGameHop:false,normalizedPeerRecovery:true});
    await gateway.loadAppDataSnapshot();
    expect(await gateway.reconcilePeerFloor!("other",null,new AbortController().signal)).toBeUndefined();
    expect(reads.peer).not.toHaveBeenCalled();
    const cancel = new AbortController();
    const gone = {digest:"d",sessions:["s"],tabs:[],floor:emptyFloor};
    reads.peer.mockImplementationOnce(async () => { cancel.abort(); return gone; }).mockResolvedValue(gone);
    expect(await gateway.reconcilePeerFloor!("org-primary",null,cancel.signal)).toBeUndefined();
    expect((await gateway.reconcilePeerFloor!("org-primary",null,new AbortController().signal))?.floor?.sessions).toEqual([]);
  });

  it.each([true, false])("recovers templates and overrides on first join with the writer set to %s", async enabled => {
    const gateway = createNormalizedRemoteDataGateway({ ...flags, normalizedExpenseTemplates: enabled });
    await gateway.loadAppDataSnapshot();
    const slice = { expenseTemplates: [{ id: "t", title: "Peer edit" }], expenseTemplateOverrides: [{ id: "skip", templateId: "t" }] };
    reads.recurring.mockResolvedValue(slice);
    const changed = vi.fn<(s: RemoteAppDataSnapshot) => void>();
    const dispose = gateway.subscribeToAppData(changed);
    transport().joined();
    await vi.waitFor(() => expect(changed.mock.lastCall?.[0].appData).toMatchObject(slice));
    dispose();
  });

  it.each([true, false])("repairs a silent delete on Reports with writer %s and cancels an obsolete venue read", async enabled => {
    const gateway = createNormalizedRemoteDataGateway({ ...flags, normalizedReportReads: true, normalizedExpenseTemplates: enabled });
    await gateway.loadAppDataSnapshot();
    const changed = vi.fn();
    const dispose = gateway.subscribeToAppData(changed);
    const original = { expenseTemplates: [{ id: "t", title: "Missed final delete" }], expenseTemplateOverrides: [{ id: "skip", templateId: "t" }] };
    reads.recurring.mockResolvedValue(original);
    transport().joined();
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    const reconcile = gateway.reconcileRecurringReport!;
    reads.reportMatches.mockResolvedValue(false);
    const request = new AbortController();
    reads.recurring.mockImplementationOnce(() => { request.abort(); return Promise.resolve({ expenseTemplates: [], expenseTemplateOverrides: [] }); });
    expect(await reconcile("org-primary", request.signal)).toBeUndefined();
    expect(gateway.getRecurringExpenseData!("org-primary")).toEqual(original);
    const fresh = new AbortController();
    expect(await reconcile("other", fresh.signal)).toBeUndefined();
    expect(reads.reportMatches).toHaveBeenCalledTimes(1);
    reads.recurring.mockResolvedValue({ expenseTemplates: [], expenseTemplateOverrides: [] });
    expect(await reconcile("org-primary", fresh.signal)).toBeUndefined(); // unstable repair
    expect(gateway.getRecurringExpenseData!("org-primary")).toEqual(original);
    reads.reportMatches.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await reconcile("org-primary", fresh.signal)).toEqual({ expenseTemplates: [], expenseTemplateOverrides: [] });
    expect(reads.bootstrap).toHaveBeenCalledTimes(1);
    reads.reportMatches.mockResolvedValue(true);
    reads.recurring.mockClear();
    await reconcile("org-primary", fresh.signal);
    expect(reads.recurring).not.toHaveBeenCalled();
    dispose();
  });

  it("orders a delayed receipt read before a queued peer deletion and removes its overrides", async () => {
    const gateway = createNormalizedRemoteDataGateway({ ...flags, rpcOperationalWrites: true });
    await gateway.loadAppDataSnapshot();
    const changed = vi.fn<(s: RemoteAppDataSnapshot) => void>();
    const dispose = gateway.subscribeToAppData(changed);
    reads.recurring.mockResolvedValue({ expenseTemplates: [{ id: "t" }], expenseTemplateOverrides: [{ id: "skip", templateId: "t" }] });
    transport().joined();
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    let release!: (value: unknown) => void;
    reads.templateById.mockReturnValue(new Promise(resolve => { release = resolve; }));
    reads.commit.mockResolvedValue({ organizationId: "org-primary", confirmedTemplate: { id: "t" } });
    const ack = gateway.commitOperationalMutation!({ id: "m", entityId: "t", kind: "editExpenseTemplate" } as never);
    await vi.waitFor(() => expect(reads.templateById).toHaveBeenCalled());
    reads.overlay.mockResolvedValue({ appData: {}, templateChange: { id: "t", current: null }, refreshedSlices: ["expense_templates"] });
    const peer = transport().receive({ ...event, entity_type: "expense_template", entity_id: "t" });
    release({ id: "t", title: "Receipt" });
    await Promise.all([ack, peer]);
    expect(gateway.getRecurringExpenseData!("org-primary")).toEqual({ expenseTemplates: [], expenseTemplateOverrides: [] });
    expect(changed.mock.lastCall?.[0].appData.expenseTemplates).toEqual([]);
    dispose();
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

  it("chains two confirmed Apply receipts over the original floor and requires complete later peer rows", async () => {
    const times = [0, 1, 2, 3].map(n => "2026-11-29T00:00:00.00000" + n + "Z");
    const tab = { id: "tab", status: "open", items: [], comboApplications: [], remoteRevision: times[0] };
    reads.bootstrap.mockResolvedValue({ organizationId: "org-primary", appData: { customerTabs: [tab] } });
    const gateway = createNormalizedRemoteDataGateway({ ...flags, rpcOperationalWrites: true });
    await gateway.loadAppDataSnapshot();
    const changed = vi.fn<(s: RemoteAppDataSnapshot) => void>();
    const dispose = gateway.subscribeToAppData(changed);
    for (const n of [1, 2]) {
      reads.commit.mockResolvedValueOnce({ organizationId: "org-primary", tabComboCommit: {
        before: times[n - 1], after: times[n], applied: { customerTabId: "tab", comboApplication: { id: "app" + n },
          auditLog: { id: "audit" + n }, items: [{ id: "line" + n, comboApplicationId: "app" + n }] }
      } });
      await gateway.commitOperationalMutation!({ id: "apply" + n, kind: "applyCustomerTabCombo" } as never);
    }
    const latest = () => changed.mock.lastCall![0].appData.customerTabs.find(t => t.id === tab.id)!;
    for (const _ of [1, 2]) {
      await transport().receive(event);
      expect(latest().remoteRevision).toBe(times[2]);
      expect(latest().items.map(item => item.id)).toEqual(["line1", "line2"]);
    }
    expect(reads.coherentTab).not.toHaveBeenCalled();
    const later = { ...latest(), remoteRevision: times[3] };
    reads.overlay.mockResolvedValueOnce({ appData: { customerTabs: [later] }, refreshedSlices: ["live"] });
    reads.coherentTab.mockResolvedValueOnce(undefined);
    await transport().receive(event);
    expect(latest().remoteRevision).toBeUndefined();
    reads.coherentTab.mockResolvedValueOnce({ ...later, items: [...later.items, { id: "peer-item" }] });
    await transport().receive(event);
    expect(latest().remoteRevision).toBe(times[3]);
    expect(latest().items.map(item => item.id)).toEqual(["line1", "line2", "peer-item"]);
    await transport().receive(event);
    expect(latest().items.map(item => item.id)).toContain("peer-item");
    expect(reads.coherentTab).toHaveBeenCalledTimes(2);
    dispose();
  });

  it("recovers a session combo after an unseen close without reopening the source", async () => {
    const before = "2026-12-01T00:00:00.000001Z";
    const after = "2026-12-01T00:00:00.000002Z";
    const command = { id: "purchase", kind: "applySessionConsumablesCombo", entityId: "s",
      payload: { sessionId: "s", comboApplication: { id: "app" }, items: [], stockMovements: [], auditLog: { id: "audit" } } };
    const receipt = { before, after, mutation: command };
    const closed = { id: "s", status: "closed", remoteRevision: after, items: [], comboApplications: [] };
    reads.coherentSession.mockResolvedValue({ session: closed, sessionPauseLogs: [] });
    reads.commit.mockResolvedValue({ organizationId: "org-primary", entityId: "s", sessionComboCommit: receipt });
    const gateway = createNormalizedRemoteDataGateway({ ...flags, rpcOperationalWrites: true });
    await gateway.loadAppDataSnapshot();
    const saved = await gateway.commitOperationalMutation!(command as never);
    expect(saved.sessionComboCommit?.canonical?.session).toEqual(closed);
    const restored = await gateway.loadAppDataSnapshot();
    expect(restored.appData.sessions.find(s => s.id === "s")?.status).toBe("closed");
    await gateway.loadAppDataSnapshot();
    expect(reads.coherentSession).toHaveBeenCalledTimes(2);
  });

  it("serializes explicit refresh with a delayed peer recovery and includes receipts received during the read", async () => {
    const times = [0, 1, 2].map(n => "2026-11-29T00:00:00.00000" + n + "Z");
    const base = { id: "tab", status: "open", items: [], comboApplications: [], remoteRevision: times[0] };
    const peer = { ...base, remoteRevision: times[1], items: [{ id: "line1", comboApplicationId: "app1" }],
      comboApplications: [{ id: "app1" }] };
    const complete = { ...peer, items: [...peer.items, { id: "peer-item" }] };
    const makeCommand = (n: number, requiresCoherentRead = false) => {
      reads.commit.mockResolvedValueOnce({ organizationId: "org-primary", tabComboCommit: { requiresCoherentRead,
        before: times[n - 1], after: times[n], applied: { customerTabId: "tab", comboApplication: { id: "app" + n },
          auditLog: { id: "audit" + n }, items: [{ id: "line" + n, comboApplicationId: "app" + n }] } } });
      return gateway.commitOperationalMutation!({ id: "apply" + n, kind: "applyCustomerTabCombo" } as never);
    };
    reads.bootstrap.mockResolvedValue({ organizationId: "org-primary", appData: { customerTabs: [base] } });
    const gateway = createNormalizedRemoteDataGateway({ ...flags, rpcOperationalWrites: true });
    await gateway.loadAppDataSnapshot();
    const changed = vi.fn<(s: RemoteAppDataSnapshot) => void>();
    const dispose = gateway.subscribeToAppData(changed);
    await makeCommand(1, true);
    reads.overlay.mockResolvedValueOnce({ appData: { customerTabs: [peer] }, refreshedSlices: ["live"] });
    let finish!: (value: unknown) => void;
    reads.coherentTab.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValue(complete);
    const delayed = transport().receive(event);
    await vi.waitFor(() => expect(reads.coherentTab).toHaveBeenCalledTimes(1));
    reads.bootstrap.mockResolvedValue({ organizationId: "org-primary", appData: { customerTabs: [complete] } });
    const refresh = gateway.loadAppDataSnapshot();
    await makeCommand(2);
    expect(reads.bootstrap).toHaveBeenCalledTimes(1);
    finish(complete);
    await delayed;
    const recovered = changed.mock.lastCall![0].appData.customerTabs[0];
    expect(recovered.remoteRevision).toBe(times[2]);
    expect(recovered.items.map(line => line.id)).toEqual(["line1", "peer-item", "line2"]);
    expect((await refresh).appData.customerTabs[0].remoteRevision).toBe(times[2]);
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
