import { isOrderItemWrite } from "../operationalSync";
import { missingEvents, recentIds } from "./posChanges";
import { loadNormalizedFinancialDelta } from "./financialDelta";
import { venueStaff } from "./venueStaff";
import { transactionProfileEnabled } from "./featureFlags";
import { changedOrders, watchFloor } from "./orderRecovery";
import { hasObservedFrame, reconcileFrame } from "./frameReceipt";
import { hasObservedSessionCombo, overlaySessionCombo } from "./sessionComboReceipt";
import { applyRecurringChanges, replaceExpenseTemplate } from "../recurringTemplate";
import { overlayTabComboReceipt, hasObservedTabCombo, tabRevisionToken } from "./tabComboReceipt";
import type { BackendFeatureFlags } from "./featureFlags";
import { invokeAdminDataChangeRpc } from "./adminDataRpcClient";
import { appStateRemoteDataGateway } from "./appStateGateway";
import { invokeFinancialAdjustmentRpc, invokeFinancialCheckoutRpc } from "./financialRpcClient";
import {
  getBusinessDayIssuedAtRange,
  loadNormalizedBillRegisterPage,
  loadNormalizedPendingBills,
  type NormalizedBillRegisterCursor,
  type NormalizedBillRegisterQuery
} from "./normalizedBillRegister";
import { loadNormalizedBillActivity } from "./normalizedReports";
import { loadNormalizedCustomerDirectory } from "./normalizedCustomerSearch";
import {
  emitGenericAppStateSaveEvent,
  loadNormalizedRealtimeOverlay,
  subscribeToOperationalEvents,
  type OperationalEventRow
} from "./normalizedRealtime";
import {
  readCoherentCustomerTab,
  readCoherentComboSession,
  loadMissedCatalogEdits,
  loadMissedComboDefinitions,
  loadInventoryCategoryNames,
  loadNormalizedActiveOrganization,
  loadNormalizedAppDataOverlay,
  loadNormalizedAuditLogs,
  loadNormalizedExpenseAdminData,
  loadRecentExpenseRows,
  loadRecurringExpenseData,
  recurringReportMatches,
  loadExpenseTemplateById,
  mapNormalizedExpense,
  loadNormalizedLiveData,
  loadNormalizedLiveDataByIds,
  loadNormalizedStockMovements
} from "./normalizedReads";
import { resolveNormalizedOrganizationId } from "./normalizedOrganization";
import { invokeOperationalMutationRpc } from "./rpcClient";
import type { OperationalRpcCommitResult, RemoteDataGateway } from "./types";
import {
  fetchProfiles,
  getSupabaseClient,
  loadRemoteAppStateMetadata,
  type RemoteAppDataSnapshot
} from "../backend";
import { hydrateAppData } from "../storage";
import { recordCompactRealtimeTelemetry, recordStartupBootstrapTelemetry } from "../syncTelemetry";
import type { AppData, Bill, Customer, CustomerTab, Payment, Session, SessionPauseLog } from "../types";
import { addDays, toBusinessDayKey } from "../utils";

const NORMALIZED_BOOTSTRAP_RECENT_BUSINESS_DAYS = 1;
const NORMALIZED_BOOTSTRAP_STOCK_MOVEMENT_BUSINESS_DAYS = 30;
const NORMALIZED_BOOTSTRAP_PAGE_SIZE = 200;
const NORMALIZED_BOOTSTRAP_MAX_RECENT_BILLS = 5_000;
const NORMALIZED_BOOTSTRAP_MAX_STOCK_MOVEMENTS = 5_000;
const NORMALIZED_BOOTSTRAP_RECENT_AUDIT_LOGS = 20;

function mergeLiveSessions(baseSessions: Session[], normalizedSessions: Session[]): Session[] {
  const baseSessionsById = new Map(baseSessions.map((session) => [session.id, session]));
  const effectiveNormalizedSessions = normalizedSessions.filter((session) => {
    const existing = baseSessionsById.get(session.id);
    if (existing?.closedBillId && !session.closedBillId) return false;
    return !(existing?.status === "closed" && session.status !== "closed");
  });
  const normalizedSessionIds = new Set(effectiveNormalizedSessions.map((session) => session.id));
  const normalizedOpenStationIds = new Set(
    effectiveNormalizedSessions
      .filter((session) => session.status !== "closed")
      .map((session) => session.stationId)
      .filter(Boolean)
  );
  const retainedBaseSessions = baseSessions.filter((session) => {
    if (normalizedSessionIds.has(session.id)) {
      return false;
    }
    if (session.status !== "closed" && normalizedOpenStationIds.has(session.stationId)) {
      return false;
    }
    return true;
  });
  return [...retainedBaseSessions, ...effectiveNormalizedSessions];
}

function mergeLiveCustomerTabs(baseTabs: CustomerTab[], normalizedTabs: CustomerTab[]): CustomerTab[] {
  const closedBaseTabIds = new Set(baseTabs.filter((tab) => tab.status === "closed").map((tab) => tab.id));
  const effectiveNormalizedTabs = normalizedTabs.filter((tab) => !closedBaseTabIds.has(tab.id));
  const normalizedTabIds = new Set(effectiveNormalizedTabs.map((tab) => tab.id));
  return [...baseTabs.filter((tab) => !normalizedTabIds.has(tab.id)), ...effectiveNormalizedTabs];
}

function mergeLiveSessionPauseLogs(
  basePauseLogs: SessionPauseLog[],
  normalizedPauseLogs: SessionPauseLog[],
  refreshedSessions: Session[] | undefined,
  retainedSessions: Session[] | undefined
): SessionPauseLog[] {
  const normalizedPauseLogIds = new Set(normalizedPauseLogs.map((log) => log.id));
  const refreshedSessionIds = refreshedSessions ? new Set(refreshedSessions.map((session) => session.id)) : undefined;
  const retainedSessionIds = retainedSessions ? new Set(retainedSessions.map((session) => session.id)) : undefined;
  return [
    ...basePauseLogs.filter(
      (log) =>
        !normalizedPauseLogIds.has(log.id)
        && (!refreshedSessionIds || !refreshedSessionIds.has(log.sessionId))
        && (!retainedSessionIds || retainedSessionIds.has(log.sessionId))
    ),
    ...normalizedPauseLogs
  ];
}

function mergeRecordsById<T extends { id: string }>(baseRecords: T[], overlayRecords: T[]): T[] {
  if (overlayRecords.length === 0) {
    return baseRecords;
  }
  const overlayById = new Map(overlayRecords.map((record) => [record.id, record]));
  const merged = baseRecords.map((record) => overlayById.get(record.id) ?? record);
  const existingIds = new Set(baseRecords.map((record) => record.id));
  return [...overlayRecords.filter((record) => !existingIds.has(record.id)), ...merged];
}

function appendUniqueRecordsById<T extends { id: string }>(baseRecords: T[], nextRecords: T[]): T[] {
  if (nextRecords.length === 0) {
    return baseRecords;
  }
  const existingIds = new Set(baseRecords.map((record) => record.id));
  return [...baseRecords, ...nextRecords.filter((record) => !existingIds.has(record.id))];
}

export function mergeNormalizedAppDataOverlay(baseAppData: AppData, overlayAppData: Partial<AppData>, editedCatalogItem?: AppData["inventoryItems"][number], savedCombo?: AppData["combos"][number]): AppData {
  const merged = {
    ...baseAppData,
    ...overlayAppData
  };
  if (savedCombo) {
    const current = merged.combos.find(combo => combo.id === savedCombo.id);
    if ((savedCombo.definitionRevision ?? 0) >= (current?.definitionRevision ?? 0)) {
      merged.combos = mergeRecordsById(merged.combos, [savedCombo]);
    }
  }
  if (editedCatalogItem) {
    const current = merged.inventoryItems.find(item => item.id === editedCatalogItem.id);
    if ((editedCatalogItem.catalogRowVersion ?? 0) >= (current?.catalogRowVersion ?? 0)) {
      merged.inventoryItems = mergeRecordsById(merged.inventoryItems, [editedCatalogItem]);
      if (!merged.inventoryCategories.includes(editedCatalogItem.category)) {
        merged.inventoryCategories = [...merged.inventoryCategories, editedCatalogItem.category];
      }
    }
  }
  if (overlayAppData.bills) {
    merged.bills = mergeRecordsById<Bill>(baseAppData.bills, overlayAppData.bills);
  }
  if (overlayAppData.payments) {
    merged.payments = mergeRecordsById<Payment>(baseAppData.payments, overlayAppData.payments);
  }
  if (overlayAppData.customers) {
    merged.customers = mergeRecordsById(baseAppData.customers, overlayAppData.customers);
  }
  if (overlayAppData.stockMovements) {
    merged.stockMovements = mergeRecordsById(baseAppData.stockMovements, overlayAppData.stockMovements);
  }
  if (overlayAppData.auditLogs) {
    merged.auditLogs = mergeRecordsById(baseAppData.auditLogs, overlayAppData.auditLogs);
  }
  if (overlayAppData.sessions) {
    merged.sessions = mergeLiveSessions(baseAppData.sessions, overlayAppData.sessions);
  }
  if (overlayAppData.customerTabs) {
    merged.customerTabs = mergeLiveCustomerTabs(baseAppData.customerTabs, overlayAppData.customerTabs);
  }
  if (overlayAppData.sessionPauseLogs) {
    merged.sessionPauseLogs = mergeLiveSessionPauseLogs(
      baseAppData.sessionPauseLogs,
      overlayAppData.sessionPauseLogs,
      overlayAppData.sessions,
      overlayAppData.sessions ? merged.sessions : undefined
    );
  }
  return merged;
}

export async function loadNormalizedBillPages(
  query: NormalizedBillRegisterQuery,
  client: ReturnType<typeof getSupabaseClient>,
  maxBills: number
): Promise<{ bills: Bill[]; payments: Payment[] }> {
  let cursor: NormalizedBillRegisterCursor | undefined;
  let bills: Bill[] = [];
  let payments: Payment[] = [];

  while (bills.length < maxBills) {
    const remaining = maxBills - bills.length;
    const page = await loadNormalizedBillRegisterPage(
      {
        ...query,
        limit: Math.min(NORMALIZED_BOOTSTRAP_PAGE_SIZE, remaining),
        cursor
      },
      client
    );
    bills = appendUniqueRecordsById(bills, page.bills);
    payments = appendUniqueRecordsById(payments, page.payments);
    if (!page.hasMore) {
      break;
    }
    if (!page.nextCursor || page.bills.length === 0) {
      throw new Error("Normalized bill history reported more rows without a usable cursor; refusing to return partial financial data.");
    }
    if (bills.length >= maxBills) {
      throw new Error(
        `Normalized bill history exceeded the safe bootstrap limit of ${maxBills}; refusing to return partial financial data.`
      );
    }
    cursor = page.nextCursor;
  }

  return { bills, payments };
}

function getBusinessDayRangeForTrailingDays(days: number): { fromDate: string; toDate: string } {
  const currentBusinessDay = toBusinessDayKey(new Date());
  return {
    fromDate: toBusinessDayKey(addDays(new Date(`${currentBusinessDay}T12:00:00`), -(days - 1))),
    toDate: currentBusinessDay
  };
}

async function loadNormalizedBootstrapHistory(
  organizationId: string,
  client: ReturnType<typeof getSupabaseClient>
): Promise<{ bills: Bill[]; payments: Payment[] }> {
  const { fromDate: recentFrom, toDate: currentBusinessDay } = getBusinessDayRangeForTrailingDays(
    NORMALIZED_BOOTSTRAP_RECENT_BUSINESS_DAYS
  );
  const [recent, paymentDateActivity, pendingBills] = await Promise.all([
    loadNormalizedBillPages(
      {
        organizationId,
        businessDateFrom: recentFrom,
        businessDateTo: currentBusinessDay
      },
      client,
      NORMALIZED_BOOTSTRAP_MAX_RECENT_BILLS
    ),
    loadNormalizedBillActivity(
      {
        organizationId,
        fromDate: recentFrom,
        toDate: currentBusinessDay
      },
      client
    ),
    loadNormalizedPendingBills({ organizationId }, client)
  ]);

  return {
    bills: mergeRecordsById(mergeRecordsById(recent.bills, paymentDateActivity.bills), pendingBills),
    payments: mergeRecordsById(recent.payments, paymentDateActivity.payments)
  };
}

export async function loadNormalizedBootstrapStockMovements(
  organizationId: string,
  client: ReturnType<typeof getSupabaseClient>
) {
  const stockMovementRange = getBusinessDayRangeForTrailingDays(NORMALIZED_BOOTSTRAP_STOCK_MOVEMENT_BUSINESS_DAYS);
  const dateRange = getBusinessDayIssuedAtRange(stockMovementRange.fromDate, stockMovementRange.toDate);
  const movements = await loadNormalizedStockMovements(
    organizationId,
    {
      fromIso: dateRange.fromIso,
      toIsoExclusive: dateRange.toIsoExclusive,
      limit: NORMALIZED_BOOTSTRAP_MAX_STOCK_MOVEMENTS
    },
    client
  );
  if (movements.length >= NORMALIZED_BOOTSTRAP_MAX_STOCK_MOVEMENTS) {
    throw new Error(
      `Normalized stock-movement history reached the safe bootstrap limit of ${NORMALIZED_BOOTSTRAP_MAX_STOCK_MOVEMENTS}; refusing to return partial inventory audit data.`
    );
  }
  return movements;
}

function upsertStartupCustomer(
  customersById: Map<string, Customer>,
  source: {
    customerId?: string;
    customerName?: string;
    customerPhone?: string;
    visitAt?: string;
  }
) {
  const id = source.customerId?.trim();
  if (!id) {
    return;
  }
  const name = source.customerName?.trim() || source.customerPhone?.trim() || "Walk-in customer";
  const visitAt = source.visitAt || new Date().toISOString();
  const existing = customersById.get(id);
  if (!existing) {
    customersById.set(id, {
      id,
      name,
      phone: source.customerPhone?.trim() || undefined,
      createdAt: visitAt,
      lastVisitAt: visitAt
    });
    return;
  }
  if (source.customerPhone?.trim()) {
    existing.phone = source.customerPhone.trim();
  }
  if (source.customerName?.trim()) {
    existing.name = source.customerName.trim();
  }
  if (new Date(visitAt).getTime() > new Date(existing.lastVisitAt).getTime()) {
    existing.lastVisitAt = visitAt;
  }
  if (new Date(visitAt).getTime() < new Date(existing.createdAt).getTime()) {
    existing.createdAt = visitAt;
  }
}

function deriveStartupCustomers(appData: Partial<AppData>): Customer[] {
  const customersById = new Map<string, Customer>();
  (appData.customerTabs ?? []).forEach((tab) =>
    upsertStartupCustomer(customersById, {
      customerId: tab.customerId,
      customerName: tab.customerName,
      customerPhone: tab.customerPhone,
      visitAt: tab.createdAt
    })
  );
  (appData.sessions ?? []).forEach((session) =>
    upsertStartupCustomer(customersById, {
      customerId: session.customerId,
      customerName: session.customerName,
      customerPhone: session.customerPhone,
      visitAt: session.startedAt
    })
  );
  (appData.bills ?? []).forEach((bill) =>
    upsertStartupCustomer(customersById, {
      customerId: bill.customerId,
      customerName: bill.customerName,
      customerPhone: bill.customerPhone,
      visitAt: bill.issuedAt
    })
  );
  return Array.from(customersById.values()).sort((left, right) => right.lastVisitAt.localeCompare(left.lastVisitAt));
}

async function loadNormalizedBootstrapSnapshot(): Promise<RemoteAppDataSnapshot> {
  const startedAt = Date.now();
  try {
    const client = getSupabaseClient();
    const options = {
      normalizedConfigReads: true, normalizedCatalogReads: true,
      normalizedComboReads: true, normalizedLiveReads: true, client
    };
    // Start independent reads with the same verified venue, without publishing
    // a partial directory, staff list, or incomplete floor.
    let posHead: string | null | undefined;
    const venue = transactionProfileEnabled ? loadNormalizedActiveOrganization(client).then(async row => {
      // Establish a cursor before any dependent reads, including initial subscription gaps.
      const { data, error } = await client.rpc("read_pos_versions",{p_org:row.id}).abortSignal(AbortSignal.timeout(5000));
      if (error || !data) throw new Error("Cannot verify the register at sign-in.");
      posHead = recentIds(data.recent)[0] ?? null;
      return row;
    }) : undefined;
    async function loadFloor() {
      if (!venue) return { overlay: await loadNormalizedAppDataOverlay(options) };
      const selectedOrganization = await venue;
      const [overlay, members] = await Promise.all([
        loadNormalizedAppDataOverlay({...options, selectedOrganization}),
        client.from("organization_members").select("user_id, role, active")
          .eq("organization_id", selectedOrganization.id).abortSignal(AbortSignal.timeout(7000))
      ]);
      if (members.error || !members.data?.length || overlay.organizationId !== selectedOrganization.id)
        throw new Error("Unable to verify staff permissions for this venue.");
      return { overlay, staff: members.data };
    }
    const floorRead = loadFloor();
    const directoryRead = venue
      ? venue.then(row => loadNormalizedCustomerDirectory(row.id, client))
      : floorRead.then(({overlay}) => overlay.organizationId ? loadNormalizedCustomerDirectory(overlay.organizationId, client) : []);
    const historyRead = floorRead.then(async ({overlay}) => {
      const org = overlay.organizationId;
      if (!org) return {history:{bills:[],payments:[]},expenses:{expenses:[],expenseTemplates:[],expenseTemplateOverrides:[]},stockMovements:[],auditLogs:[]};
      const [history, expenses, stockMovements, auditLogs] = await Promise.all([
        loadNormalizedBootstrapHistory(org, client),
        loadNormalizedExpenseAdminData(org, client),
        loadNormalizedBootstrapStockMovements(org, client),
        loadNormalizedAuditLogs(org, {limit:NORMALIZED_BOOTSTRAP_RECENT_AUDIT_LOGS}, client)
      ]);
      return {history, expenses, stockMovements, auditLogs};
    });
    const [profiles, metadata, {overlay, staff}, customers, {history, expenses, stockMovements, auditLogs}] = await Promise.all([
      fetchProfiles(), loadRemoteAppStateMetadata(), floorRead, directoryRead, historyRead
    ]);
    const users = staff ? venueStaff(profiles, staff) : profiles;
    const startupAppData = {
      ...overlay.appData,
      ...history,
      ...expenses,
      stockMovements,
      auditLogs
    };
    const appData = hydrateAppData({
      ...startupAppData,
      customers: customers.length > 0 ? customers : deriveStartupCustomers(startupAppData),
      users
    });
    recordStartupBootstrapTelemetry({
      appData,
      source: "normalized_bootstrap",
      version: metadata.version,
      startedAt,
      status: "success",
      skippedFullAppStateData: true
    });
    return {
      appData,
      posHead,
      organizationId: overlay.organizationId,
      version: metadata.version,
      source: "normalized_bootstrap"
    };
  } catch (error) {
    recordStartupBootstrapTelemetry({
      appData: {},
      source: "normalized_bootstrap",
      startedAt,
      status: "error",
      errorMessage: error instanceof Error ? error.message : "Unable to load normalized startup data.",
      skippedFullAppStateData: true
    });
    throw error;
  }
}

export function createNormalizedRemoteDataGateway(_flags: BackendFeatureFlags): RemoteDataGateway {
  let lastSnapshot: RemoteAppDataSnapshot | null = null;
  let needsFullRecovery = false;
  let ordered = Promise.resolve();
  // Reconnect and explicit login/refresh reads publish through the same sequence.
  function inSnapshotOrder<T>(work: () => Promise<T>): Promise<T> {
    const result = ordered.then(work);
    ordered = result.then(() => undefined, () => undefined);
    return result;
  }
  let receiptGeneration = 0;
  // An unrelated event can publish an older catalog between the RPC receipt
  // and this terminal receiving its own creation event. Keep confirmed rows
  // visible while the independently maintained subscription catches up.
  const unobservedDefinitions = new Map<string, OperationalRpcCommitResult>();
  async function withAcknowledgedDefinitions(snapshot: RemoteAppDataSnapshot): Promise<RemoteAppDataSnapshot> {
    const generation = receiptGeneration;
    let direct = snapshot.appData;
    const receipts = [...unobservedDefinitions];
    const laterTabs = new Set<string>();
    const coherentTabs = new Set<string>();
    for (const [, receipt] of receipts) {
      const commit = receipt.tabComboCommit;
      if (!commit || !snapshot.organizationId || receipt.organizationId !== snapshot.organizationId) continue;
      const tab = direct.customerTabs.find(row => row.id === commit.applied.customerTabId);
      const token = tabRevisionToken(tab?.remoteRevision);
      const after = tabRevisionToken(commit.after);
      if (tab?.status === "open" && (commit.requiresCoherentRead || (token && after && token > after))) laterTabs.add(tab.id);
    }
    const coherentSessions = new Set<string>();
    for (const [, receipt] of receipts) {
      const commit = receipt.sessionComboCommit ?? receipt.frameCommit;
      if (!commit || receipt.organizationId !== snapshot.organizationId || coherentSessions.has(receipt.entityId)) continue;
      const current = direct.sessions.find(session => session.id === receipt.entityId);
      // Independent parent and child queries can straddle a concurrent purchase or checkout.
      if (current?.status !== "closed" && tabRevisionToken(current?.remoteRevision) !== tabRevisionToken(commit.before)) {
        const canonical = await readCoherentComboSession(receipt.organizationId, receipt.entityId);
        direct = { ...direct,
          sessions: [...direct.sessions.filter(s => s.id !== receipt.entityId), canonical.session],
          sessionPauseLogs: [...direct.sessionPauseLogs.filter(log => log.sessionId !== receipt.entityId), ...canonical.sessionPauseLogs] };
        coherentSessions.add(receipt.entityId);
      }
    }
    for (const id of laterTabs) {
      const tab = await readCoherentCustomerTab(snapshot.organizationId!, id);
      if (tab) {
        coherentTabs.add(id);
        direct = { ...direct, customerTabs: direct.customerTabs.map(entry => entry.id === id ? tab : entry) };
      }
    }
    if (receiptGeneration !== generation) return withAcknowledgedDefinitions(snapshot);
    if (direct !== snapshot.appData && lastSnapshot === snapshot) lastSnapshot = { ...snapshot, appData: direct };
    let data = direct;
    for (const [id, receipt] of receipts) {
      if (receipt.organizationId !== snapshot.organizationId) continue;
      if (receipt.frameCommit) {
        if (hasObservedFrame(direct, receipt.frameCommit)) unobservedDefinitions.delete(id);
        else data = reconcileFrame(data, receipt.frameCommit);
        continue;
      }
      if (receipt.sessionComboCommit) {
        if (hasObservedSessionCombo(direct, receipt.sessionComboCommit)) unobservedDefinitions.delete(id);
        else data = overlaySessionCombo(data, receipt.sessionComboCommit);
        continue;
      }
      if (receipt.tabComboCommit) {
        const commit = receipt.tabComboCommit;
        const observed = direct.customerTabs.find(tab => tab.id === commit.applied.customerTabId);
        if (observed?.status === "closed" || (hasObservedTabCombo(observed, commit) &&
            (!laterTabs.has(observed!.id) || coherentTabs.has(observed!.id)))) {
          unobservedDefinitions.delete(id);
        } else {
          data = overlayTabComboReceipt(data, commit);
        }
        continue;
      }
      // A concurrent floor event can still contain the old open row. Keep
      // this closure until the live feed closes or removes that exact ID.
      if (receipt.rpcName === "commit_session_rejection" || receipt.rpcName === "commit_customer_tab_rejection") {
        const rows = receipt.rpcName === "commit_session_rejection" ? direct.sessions : direct.customerTabs;
        if (rows.some(row => row.id === receipt.entityId && row.status !== "closed")) {
          data = mergeNormalizedAppDataOverlay(data, receipt.canonicalChange ?? {});
        } else {
          unobservedDefinitions.delete(id);
        }
        continue;
      }
      if (receipt.savedCombo) {
        const observed = snapshot.appData.combos.find(combo => combo.id === receipt.savedCombo!.id);
        if (observed && (observed.definitionRevision ?? 0) >= (receipt.savedCombo.definitionRevision ?? 0) &&
            snapshot.appData.auditLogs.some(audit => audit.id === receipt.canonicalChange?.auditLogs?.[0]?.id)) {
          unobservedDefinitions.delete(id);
        } else {
          data = mergeNormalizedAppDataOverlay(data, receipt.canonicalChange ?? {}, undefined, receipt.savedCombo);
        }
        continue;
      }
      const item = receipt.editedCatalogItem!;
      const observed = snapshot.appData.inventoryItems.find(entry => entry.id === item.id);
      if (observed && (observed.catalogRowVersion ?? 0) >= (item.catalogRowVersion ?? 0)) {
        unobservedDefinitions.delete(id);
      } else {
        data = mergeNormalizedAppDataOverlay(data, receipt.canonicalChange ?? {}, item);
      }
    }
    return data === snapshot.appData ? snapshot : { ...snapshot, appData: data };
  }
  async function loadDirectSnapshot() {
    if (_flags.normalizedBootstrap) {
      lastSnapshot = await loadNormalizedBootstrapSnapshot();
      return lastSnapshot;
    }
    const snapshot = await appStateRemoteDataGateway.loadAppDataSnapshot();
    const overlay = await loadNormalizedAppDataOverlay({
      normalizedConfigReads: _flags.normalizedConfigReads,
      normalizedCatalogReads: _flags.normalizedCatalogReads,
      normalizedComboReads: _flags.normalizedComboReads,
      normalizedLiveReads: _flags.normalizedLiveReads
    });
    lastSnapshot = {
      ...snapshot,
      appData: mergeNormalizedAppDataOverlay(snapshot.appData, overlay.appData)
    };
    return lastSnapshot;
  }
  const gateway: RemoteDataGateway = {
    getRecurringExpenseData(org) {
      if (!org || lastSnapshot?.organizationId !== org) return undefined;
      return { expenseTemplates: lastSnapshot.appData.expenseTemplates, expenseTemplateOverrides: lastSnapshot.appData.expenseTemplateOverrides };
    },
    loadAppDataSnapshot() {
      return inSnapshotOrder(async () => withAcknowledgedDefinitions(await loadDirectSnapshot()));
    },
    async saveAppData(appData, activeUserId, expectedVersion, telemetryOptions) {
      if (_flags.normalizedBootstrap) {
        throw new Error(
          "Full app-state saves are disabled while normalized startup bootstrap is enabled. Use RPC-backed actions or disable VITE_BACKEND_NORMALIZED_BOOTSTRAP."
        );
      }
      const nextVersion = await appStateRemoteDataGateway.saveAppData(appData, activeUserId, expectedVersion, telemetryOptions);
      if (_flags.normalizedRealtime) {
        try {
          await emitGenericAppStateSaveEvent({
            client: getSupabaseClient(),
            activeUserId,
            appStateVersion: nextVersion,
            actionLabel: telemetryOptions?.actionLabel
          });
        } catch (error) {
          console.warn("Unable to publish compact app-state save event.", error);
        }
      }
      return nextVersion;
    },
    subscribeToAppData(onChange, onError) {
      if (_flags.normalizedRealtime) {
        const client = getSupabaseClient();
        let active = true;
        let joined = false;
        const processed = new Set<string>();
        function enqueue(work: () => Promise<void>) {
          return inSnapshotOrder(async () => { if (active) await work(); })
            .catch((error) => {
              if (active) {
                needsFullRecovery = true;
                onError?.(error instanceof Error ? error : new Error("Unable to refresh the game floor."));
              }
            });
        }
        const applyEvent = async (event: OperationalEventRow) => {
          const startedAt = Date.now();
          try {
            if (!lastSnapshot) {
              lastSnapshot = await loadDirectSnapshot();
            }
            // A staff member can receive events from more than one organization.
            // Apply changes only to the organization selected by this snapshot.
            if ((_flags.normalizedCatalogEdit || event.entity_type === "expense" || event.entity_type === "expense_template") && event.organization_id !== await resolveNormalizedOrganizationId(client)) return;
            if (_flags.normalizedBootstrap && lastSnapshot.organizationId !== event.organization_id) return;
            const overlay = await loadNormalizedRealtimeOverlay(event, _flags, client, needsFullRecovery ? undefined : lastSnapshot.version);
            if (!active) return;
            if (overlay.requiresFullRefresh) {
              lastSnapshot = {
                ...(await loadDirectSnapshot()),
                refreshedSlices: _flags.normalizedBootstrap ? [...overlay.refreshedSlices,"bills"] : overlay.refreshedSlices
              };
            } else {
              let appData = mergeNormalizedAppDataOverlay(lastSnapshot.appData, overlay.appData, overlay.editedCatalogItem, overlay.savedCombo);
              if (overlay.recurringChanges) appData = applyRecurringChanges(appData, overlay.recurringChanges);
              if (overlay.templateChange) appData = replaceExpenseTemplate(appData, overlay.templateChange.id, overlay.templateChange.current);
              if (overlay.expenseChange) {
                const { id, current } = overlay.expenseChange;
                appData.expenses = appData.expenses.filter(expense => expense.id !== id);
                if (current) appData.expenses.unshift(current);
              }
              lastSnapshot = {
                ...lastSnapshot,
                appData,
                version: overlay.appStateVersion ?? lastSnapshot.version,
                sourceMutationId: overlay.sourceMutationId,
                refreshedSlices: overlay.refreshedSlices
              };
            }
            lastSnapshot = { ...lastSnapshot, sourceEventId: event.id };
            recordCompactRealtimeTelemetry({
              eventPayload: event,
              eventType: event.event_type,
              entityType: event.entity_type,
              entityId: event.entity_id,
              refreshedSlices: overlay.refreshedSlices,
              startedAt,
              status: "success",
              skippedFullSnapshot: !overlay.requiresFullRefresh
            });
            const published = await withAcknowledgedDefinitions(lastSnapshot);
            if (active) onChange(published);
            processed.add(event.id);
            if (processed.size > 64) processed.delete(processed.values().next().value!);
          } catch (error) {
            recordCompactRealtimeTelemetry({
              eventPayload: event,
              eventType: event.event_type,
              entityType: event.entity_type,
              entityId: event.entity_id,
              refreshedSlices: [],
              startedAt,
              status: "error",
              errorMessage: error instanceof Error ? error.message : "Unable to refresh compact realtime event.",
              skippedFullSnapshot: true
            });
            if (_flags.normalizedGameHop) throw error;
            console.warn("Unable to apply compact realtime event.", error);
          }
        };
        const unsubscribe = subscribeToOperationalEvents(client,
          (event) => enqueue(() => applyEvent(event)),
          _flags.normalizedGameHop ? () => { void enqueue(async () => {
            // Cover changes while disconnected and between initial load and subscribe.
            const previous = lastSnapshot;
            let snapshot: RemoteAppDataSnapshot;
            if (!joined && previous && !needsFullRecovery) {
              const org = await resolveNormalizedOrganizationId(client);
              const [live, catalogEdits, categories, combos, expenses, recurring] = await Promise.all([
                loadNormalizedLiveData(org, client),
                _flags.normalizedCatalogEdit ? loadMissedCatalogEdits(org, previous.appData.inventoryItems, client) : [],
                _flags.normalizedCatalogEdit ? loadInventoryCategoryNames(org, client) : undefined,
                _flags.normalizedComboReads ? loadMissedComboDefinitions(org, previous.appData.combos, client,
                  _flags.normalizedComboDefinition || previous.appData.combos.some(combo => combo.definitionRevision !== undefined)) : [],
                _flags.normalizedOneOffExpenses ? loadRecentExpenseRows(org, client) : undefined,
                _flags.normalizedBootstrap ? loadRecurringExpenseData(org, client) : undefined
              ]);
              // Snapshot stock history is read after the catalog. Repair both history
              // slices when the first subscription finds intervening item writes.
              const catalogChanged = catalogEdits.length > 0;
              const [movements, audits] = await Promise.all([
                catalogChanged && _flags.normalizedStockMovement ? loadNormalizedBootstrapStockMovements(org, client) : undefined,
                (catalogChanged && _flags.normalizedCatalogEdit) || combos.length
                  ? loadNormalizedAuditLogs(org, { limit: NORMALIZED_BOOTSTRAP_RECENT_AUDIT_LOGS }, client) : undefined
              ]);
              const present = new Set(live.sessions.map((row) => row.id));
              const tabs = new Set(live.customerTabs.map((row) => row.id));
              const gone = await loadNormalizedLiveDataByIds(org, {
                sessionIds: previous.appData.sessions.filter((row) => !present.has(row.id) &&
                  (row.status !== "closed" || (row.closeDisposition === "hopped" && !row.closedBillId))).map((row) => row.id),
                customerTabIds: previous.appData.customerTabs.filter((row) => row.status === "open" && !tabs.has(row.id)).map((row) => row.id)
              }, client);
              const appData = mergeNormalizedAppDataOverlay(previous.appData, { ...live, ...recurring, ...(expenses ? { expenses: expenses.map(mapNormalizedExpense) } : {}), ...(movements ? { stockMovements: movements } : {}), ...(audits ? { auditLogs: audits } : {}), ...(categories ? { inventoryCategories: categories } : {}) });
              const withCombos = combos.reduce((data, combo) => mergeNormalizedAppDataOverlay(data, {}, undefined, combo), appData);
              snapshot = { ...previous, refreshedSlices: combos.length ? ["combos", "audit_logs", ...(catalogChanged ? ["catalog", ...(_flags.normalizedStockMovement ? ["stock_movements"] : [])] : [])] : catalogChanged ? ["catalog", "audit_logs", ...(movements ? ["stock_movements"] : [])] : [], appData: catalogEdits.reduce(
                (data, item) => mergeNormalizedAppDataOverlay(data, {}, item), mergeNormalizedAppDataOverlay(withCombos, gone)
              ) };
            } else {
              snapshot = await loadNormalizedBootstrapSnapshot();
              snapshot = {...snapshot, refreshedSlices:["bills"]};
              if (_flags.normalizedCatalogEdit) snapshot = { ...snapshot, refreshedSlices: ["bills","catalog", ...(_flags.normalizedStockMovement ? ["stock_movements"] : [])] };
            }
            if (_flags.normalizedOneOffExpenses) snapshot = { ...snapshot, refreshedSlices: [...(snapshot.refreshedSlices ?? []), "expenses"] };
            joined = true;
            if (active) {
              needsFullRecovery = false;
              lastSnapshot = snapshot;
              const published = await withAcknowledgedDefinitions(snapshot);
              if (active) onChange(published);
            }
          }); } : undefined
        );
        // Probe only the active floor. A missed event should not force a
        // history reload. Always re-evaluate the delta in publication order.
        if (!transactionProfileEnabled) return () => { active = false; unsubscribe(); };
        const stopWatch = watchFloor(async () => {
          const org = lastSnapshot?.organizationId;
          if (!active || !org) return;
          const baseline = lastSnapshot?.posHead;
          const {data,error} = await client.rpc("read_pos_versions",{p_org:org}).abortSignal(AbortSignal.timeout(4000));
          if (error || !data) throw new Error("Floor check failed.");
          await enqueue(async () => {
            if (!lastSnapshot || lastSnapshot.organizationId !== org) return;
            if (baseline !== lastSnapshot.posHead) return;
            const recent = recentIds(data.recent);
            const missed = baseline === undefined ? null : missingEvents(baseline, recent, processed);
            if (missed === null) {
              const rebuilt = await loadNormalizedBootstrapSnapshot();
              if (!active || rebuilt.organizationId !== org) return;
              lastSnapshot = {...rebuilt, refreshedSlices:["live","bills","catalog","stock_movements","combos"]};
              const published = await withAcknowledgedDefinitions(lastSnapshot);
              if (active) onChange(published);
              return;
            }
            if (missed.length) {
              const result = await client.from("operational_events").select("*")
                .eq("organization_id",org).in("id",missed).abortSignal(AbortSignal.timeout(5000));
              if (result.error || !result.data) throw new Error("Cannot verify missing register changes.");
              for (const id of missed) {
                const event = result.data.find(row => row.id === id);
                if (!event) throw new Error("Register history changed. Refresh before continuing.");
                if (!active) return;
                await applyEvent(event);
              }
            }
            if (!active || lastSnapshot.organizationId !== org || lastSnapshot.posHead !== baseline) return;
            lastSnapshot = {...lastSnapshot, posHead: recent[0] ?? null};
            const ids = changedOrders(lastSnapshot.appData, data);
            if (!ids.sessionIds.length && !ids.customerTabIds.length) return;
            const patch = await loadNormalizedLiveDataByIds(org,ids,client);
            if (!active || lastSnapshot.organizationId !== org) return;
            lastSnapshot = { ...lastSnapshot, appData: mergeNormalizedAppDataOverlay(lastSnapshot.appData,patch),
              sourceMutationId: undefined, sourceEventId: undefined, refreshedSlices:["live"] };
            const published = await withAcknowledgedDefinitions(lastSnapshot);
            if (active) onChange(published);
          });
        }, error => {
          needsFullRecovery = true;
          onError?.(error);
        });
        return () => { active = false; stopWatch(); unsubscribe(); };
      }
      return appStateRemoteDataGateway.subscribeToAppData(onChange);
    }
  };
  if (_flags.normalizedBootstrap && _flags.normalizedReportReads) {
    gateway.reconcileRecurringReport = (org, signal) => inSnapshotOrder(async () => {
      if (signal.aborted || lastSnapshot?.organizationId !== org) return;
      const client = getSupabaseClient();
      if (org !== await resolveNormalizedOrganizationId(client) || signal.aborted) return;
      if (!await recurringReportMatches(org, lastSnapshot.appData, client, signal)) {
        if (signal.aborted) return;
        const recurring = await loadRecurringExpenseData(org, client, signal);
        // Both paged tables may have changed during the repair. Publish the pair
        // only if a fresh revision scan still agrees with the fetched records.
        if (signal.aborted || !await recurringReportMatches(org, recurring, client, signal) || signal.aborted) return;
        lastSnapshot = { ...lastSnapshot, appData: { ...lastSnapshot.appData, ...recurring } };
      }
      if (!signal.aborted) return gateway.getRecurringExpenseData!(org);
    });
  }
  gateway.refreshFinancial = (org, query, publish) => inSnapshotOrder(async () => {
    if (!lastSnapshot || org !== lastSnapshot.organizationId || org !== await resolveNormalizedOrganizationId())
      throw new Error("Restore the original venue to confirm payment.");
    const delta = await loadNormalizedFinancialDelta(query);
    const {inventoryItems, ...rows} = delta;
    const appData = mergeNormalizedAppDataOverlay(lastSnapshot.appData, rows);
    appData.inventoryItems = mergeRecordsById(appData.inventoryItems, inventoryItems);
    lastSnapshot = {...lastSnapshot, appData, sourceEventId: undefined, sourceMutationId: undefined,
      refreshedSlices: ["bills", "live", ...(inventoryItems.length ? ["catalog"] : [])]};
    publish(await withAcknowledgedDefinitions(lastSnapshot));
    return delta;
  });
  gateway.refreshOrders = (org, ids) => inSnapshotOrder(async () => {
    if (lastSnapshot?.organizationId !== org) throw new Error("Refresh the current venue before continuing.");
    const patch = await loadNormalizedLiveDataByIds(org, ids);
    if (ids.sessionIds.some(id => !patch.sessions.some(row => row.id === id)) ||
        ids.customerTabIds.some(id => !patch.customerTabs.some(row => row.id === id))) {
      throw new Error("Could not verify all transferred orders.");
    }
    lastSnapshot = {...lastSnapshot, appData: mergeNormalizedAppDataOverlay(lastSnapshot.appData, patch),
      sourceMutationId: undefined, sourceEventId: undefined, refreshedSlices: ["live"]};
    return withAcknowledgedDefinitions(lastSnapshot);
  });
  gateway.refreshExpenseTemplate = (org, id) => inSnapshotOrder(async () => {
    const client = getSupabaseClient();
    if (org !== await resolveNormalizedOrganizationId(client)) throw new Error("Restore the original venue to refresh this template.");
    const current = await loadExpenseTemplateById(org, id, client);
    if (lastSnapshot?.organizationId === org) {
      lastSnapshot = { ...lastSnapshot, appData: replaceExpenseTemplate(lastSnapshot.appData, id, current) };
    }
    return current;
  });
  if (_flags.rpcOperationalWrites) {
    gateway.commitOperationalMutation = async (mutation) => {
      // Never send an old, revisionless local command through the legacy RPC
      // after upgrading. Its outcome needs reconciliation with the original ID.
      if ((mutation.kind === "rejectSession" && _flags.normalizedSessionRejection && !mutation.rejectionRevision?.trim()) ||
          (mutation.kind === "rejectCustomerTab" && _flags.normalizedTabRejection && !mutation.rejectionRevision?.trim()) ||
          (mutation.kind === "hopSession" && _flags.normalizedGameHop && !mutation.hopRevision?.trim())) {
        throw new Error("Missing original revision. Check the previous action before continuing.");
      }
      const receipt = await invokeOperationalMutationRpc(mutation);
      // Advance the ordered floor cache before enabling another tap. A peer
      // snapshot can otherwise replace the first item before its event arrives.
      // A replay also needs the current order if another till reversed the tap.
      if (isOrderItemWrite(mutation.kind) && (mutation.organizationId || (receipt.raw as {idempotent?: boolean} | null)?.idempotent === true)) {
        if (receipt.mutationId !== mutation.id || receipt.entityId !== mutation.entityId ||
            receipt.entityType !== mutation.entityType || (mutation.organizationId && receipt.organizationId !== mutation.organizationId)) {
          throw new Error("The saved order could not be verified.");
        }
        receipt.canonicalChange = await inSnapshotOrder(async () => {
          const patch: NonNullable<typeof receipt.canonicalChange> = {};
          if (mutation.entityType === "session") {
            const current = await readCoherentComboSession(receipt.organizationId, mutation.entityId);
            patch.sessions = [current.session];
            patch.sessionPauseLogs = current.sessionPauseLogs;
          } else {
            const tab = await readCoherentCustomerTab(receipt.organizationId, mutation.entityId);
            if (!tab) throw new Error("The food tab changed during recovery. Retry to refresh it.");
            patch.customerTabs = [tab];
          }
          if (lastSnapshot?.organizationId === receipt.organizationId) {
            lastSnapshot = {...lastSnapshot, appData: mergeNormalizedAppDataOverlay(lastSnapshot.appData, patch)};
          }
          return patch;
        });
      }
      if ((mutation.kind === "pauseSession" || mutation.kind === "resumeSession") &&
          lastSnapshot?.appData.sessions.some(s => s.id === mutation.entityId && s.frameState)) {
        const canonical = await inSnapshotOrder(() => readCoherentComboSession(receipt.organizationId, receipt.entityId));
        if (!canonical.session.remoteRevision) throw new Error("Refresh to confirm the session timer.");
        receipt.frameCommit = { before: canonical.session.remoteRevision, after: canonical.session.remoteRevision, mutation, canonical };
      }
      if (receipt.frameCommit) {
        const commit = receipt.frameCommit;
        commit.canonical = await inSnapshotOrder(async () => {
          const current = await readCoherentComboSession(receipt.organizationId, receipt.entityId);
          if (!hasObservedFrame({ sessions: [current.session] }, commit)) throw new Error("Refresh to confirm the original frame action in Live actions.");
          if (lastSnapshot?.organizationId === receipt.organizationId) lastSnapshot = { ...lastSnapshot, appData: reconcileFrame(lastSnapshot.appData, { ...commit, canonical: current }) };
          return current;
        });
      }
      if (receipt.sessionComboCommit) {
        const commit = receipt.sessionComboCommit;
        const canonical = await inSnapshotOrder(async () => {
          const current = await readCoherentComboSession(receipt.organizationId, receipt.entityId);
          if (!hasObservedSessionCombo({ sessions: [current.session] }, commit)) {
            throw new Error("The session has not confirmed this purchase. Recover the original action in Live actions.");
          }
          if (lastSnapshot?.organizationId === receipt.organizationId) {
            lastSnapshot = { ...lastSnapshot, appData: { ...lastSnapshot.appData,
              sessions: [...lastSnapshot.appData.sessions.filter(row => row.id !== receipt.entityId), current.session],
              sessionPauseLogs: [...lastSnapshot.appData.sessionPauseLogs.filter(row => row.sessionId !== receipt.entityId), ...current.sessionPauseLogs] } };
          }
          return current;
        });
        commit.canonical = canonical;
      }
      if (receipt.confirmedTemplate) receipt.currentTemplate = await gateway.refreshExpenseTemplate!(receipt.organizationId, mutation.entityId);
      const confirmedRejection = receipt.canonicalChange &&
        (receipt.rpcName === "commit_session_rejection" || receipt.rpcName === "commit_customer_tab_rejection");
      if (confirmedRejection || (mutation.kind === "createInventoryItem" && receipt.editedCatalogItem) || receipt.savedCombo || receipt.tabComboCommit || receipt.sessionComboCommit || receipt.frameCommit) {
        unobservedDefinitions.set(mutation.id, receipt);
        receiptGeneration++;
      }
      return receipt;
    };
  }
  if (_flags.rpcFinancialWrites || _flags.financialRpcV2) {
    gateway.commitFinancialCheckout = (patch) => invokeFinancialCheckoutRpc(patch, { useV2: _flags.financialRpcV2 });
    gateway.commitFinancialAdjustment = (patch) => invokeFinancialAdjustmentRpc(patch, { useV2: _flags.financialRpcV2 });
  }
  gateway.commitAdminDataChange = (patch) => invokeAdminDataChangeRpc(patch);
  return gateway;
}
