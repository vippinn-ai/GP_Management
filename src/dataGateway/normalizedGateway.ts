import { applySessionRejectionReceipt } from "./sessionRejectionReceipt";
import { subscribeToRegisterWake } from "./registerWake";
import { isFloorSession, readPeerFloor } from "./peerView";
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

export function mergeNormalizedAppDataOverlay(baseAppData: AppData, overlayAppData: Partial<AppData>, changedCatalog?: AppData["inventoryItems"][number] | AppData["inventoryItems"], savedCombo?: AppData["combos"][number]): AppData {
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
  if (changedCatalog) {
    const rows = Array.isArray(changedCatalog) ? changedCatalog : [changedCatalog];
    const versions = new Map(merged.inventoryItems.map(item => [item.id, item.catalogRowVersion ?? 0]));
    const currentRows = rows.filter(item => (item.catalogRowVersion ?? 0) >= (versions.get(item.id) ?? 0));
    merged.inventoryItems = mergeRecordsById(merged.inventoryItems, currentRows);
    for (const item of currentRows) {
      if (!merged.inventoryCategories.includes(item.category)) {
        merged.inventoryCategories = [...merged.inventoryCategories, item.category];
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
    const [users, metadata, overlay] = await Promise.all([
      fetchProfiles(),
      loadRemoteAppStateMetadata(),
      loadNormalizedAppDataOverlay({
        normalizedConfigReads: true,
        normalizedCatalogReads: true,
        normalizedComboReads: true,
        normalizedLiveReads: true,
        client
      })
    ]);
    const [history, expenses, stockMovements, auditLogs, customers] = overlay.organizationId
      ? await Promise.all([
          loadNormalizedBootstrapHistory(overlay.organizationId, client),
          loadNormalizedExpenseAdminData(overlay.organizationId, client),
          loadNormalizedBootstrapStockMovements(overlay.organizationId, client),
          loadNormalizedAuditLogs(
            overlay.organizationId,
            { limit: NORMALIZED_BOOTSTRAP_RECENT_AUDIT_LOGS },
            client
          ),
          loadNormalizedCustomerDirectory(overlay.organizationId, client)
        ])
      : [
          { bills: [], payments: [] },
          { expenses: [], expenseTemplates: [], expenseTemplateOverrides: [] },
          [],
          [],
          []
        ];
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
  let onPrivateRegisterWake: ((org: string, id: string) => void) | undefined;
  let needsFullRecovery = false;
  let ordered = Promise.resolve();
  type ConfirmedRows = Parameters<NonNullable<RemoteDataGateway["retainConfirmedFinancialRows"]>>[1];
  // Only reads already in flight can predate a locally confirmed result. A later
  // authoritative read is free to publish new payments, refunds and adjustments.
  let confirmationsDuringRead: Array<{org: string; rows: ConfirmedRows}> | undefined;
  function protectInFlightSnapshot(snapshot: RemoteAppDataSnapshot) {
    let published = snapshot;
    for (const {org, rows} of confirmationsDuringRead ?? []) {
      if (org !== snapshot.organizationId) continue;
      published = {...published, appData: mergeNormalizedAppDataOverlay(published.appData, rows)};

    }
    return published;
  }
  // Reconnect and explicit login/refresh reads publish through the same sequence.
  function inSnapshotOrder<T>(work: () => Promise<T>): Promise<T> {
    const result = ordered.then(async () => {
      confirmationsDuringRead = [];
      try { return await work(); }
      finally {
        if (lastSnapshot && confirmationsDuringRead.length) lastSnapshot = protectInFlightSnapshot(lastSnapshot);
        confirmationsDuringRead = undefined;
      }
    });
    ordered = result.then(() => undefined, () => undefined);
    return result;
  }
  let receiptGeneration = 0;
  // An unrelated event can publish an older catalog between the RPC receipt
  // and this terminal receiving its own creation event. Keep confirmed rows
  // visible while the independently maintained subscription catches up.
  const unobservedDefinitions = new Map<string, OperationalRpcCommitResult>();
  async function withAcknowledgedDefinitions(snapshot: RemoteAppDataSnapshot, coherentFloor = false): Promise<RemoteAppDataSnapshot> {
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
      if (!coherentFloor && current?.status !== "closed" && tabRevisionToken(current?.remoteRevision) !== tabRevisionToken(commit.before)) {
        const canonical = await readCoherentComboSession(receipt.organizationId, receipt.entityId);
        direct = { ...direct,
          sessions: [...direct.sessions.filter(s => s.id !== receipt.entityId), canonical.session],
          sessionPauseLogs: [...direct.sessionPauseLogs.filter(log => log.sessionId !== receipt.entityId), ...canonical.sessionPauseLogs] };
        coherentSessions.add(receipt.entityId);
      }
    }
    for (const id of laterTabs) {
      if (coherentFloor) { coherentTabs.add(id); continue; }
      const tab = await readCoherentCustomerTab(snapshot.organizationId!, id);
      if (tab) {
        coherentTabs.add(id);
        direct = { ...direct, customerTabs: direct.customerTabs.map(entry => entry.id === id ? tab : entry) };
      }
    }
    if (receiptGeneration !== generation) return withAcknowledgedDefinitions(snapshot, coherentFloor);
    if (direct !== snapshot.appData && lastSnapshot === snapshot) lastSnapshot = { ...snapshot, appData: direct };
    let data = direct;
    for (const [id, receipt] of receipts) {
      if (receipt.organizationId !== snapshot.organizationId) continue;
      if (receipt.confirmedRejection) {
        const rejection = receipt.confirmedRejection;
        const observed = direct.sessions.find(s => s.id === rejection.sessionId);
        if (observed?.status === "closed" && observed.closeDisposition === "rejected" && observed.closeReason === rejection.reason) {
          unobservedDefinitions.delete(id);
        } else data = applySessionRejectionReceipt(data, rejection);
        continue;
      }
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
    retainConfirmedFinancialRows(org, rows) {
      if (lastSnapshot?.organizationId !== org) return;
      lastSnapshot = {...lastSnapshot, appData: mergeNormalizedAppDataOverlay(lastSnapshot.appData, rows)};
      confirmationsDuringRead?.push({org, rows});
    },
    getRecurringExpenseData(org) {
      if (!org || lastSnapshot?.organizationId !== org) return undefined;
      return { expenseTemplates: lastSnapshot.appData.expenseTemplates, expenseTemplateOverrides: lastSnapshot.appData.expenseTemplateOverrides };
    },
    loadAppDataSnapshot() {
      return inSnapshotOrder(async () => protectInFlightSnapshot(await withAcknowledgedDefinitions(await loadDirectSnapshot())));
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
        function enqueue(work: () => Promise<void>) {
          return inSnapshotOrder(async () => { if (active) await work(); })
            .catch((error) => {
              if (active) {
                needsFullRecovery = true;
                onError?.(error instanceof Error ? error : new Error("Unable to refresh the game floor."));
              }
            });
        }
        const completedRejections = new Set<string>();
        const applyEvent = async (event: OperationalEventRow, registerWoken: boolean) => {
          const startedAt = Date.now();
          try {
            if (!lastSnapshot) {
              lastSnapshot = await loadDirectSnapshot();
            }
            // A staff member can receive events from more than one organization.
            // Apply changes only to the organization selected by this snapshot.
            if ((_flags.normalizedCatalogEdit || event.entity_type === "expense" || event.entity_type === "expense_template") && event.organization_id !== await resolveNormalizedOrganizationId(client)) return;
            if (_flags.normalizedBootstrap && lastSnapshot.organizationId !== event.organization_id) return;
            const rejectionKey = _flags.normalizedPeerRecovery && event.event_type === "reject_session_v2" && event.id
              ? JSON.stringify([event.organization_id, event.id]) : undefined;
            if (rejectionKey && completedRejections.has(rejectionKey) && !needsFullRecovery) return;
            const overlay = await loadNormalizedRealtimeOverlay(event, _flags, client, needsFullRecovery ? undefined : lastSnapshot.version,
              rejectionKey && !needsFullRecovery ? (row) => {
                if (!active || !lastSnapshot || lastSnapshot.organizationId !== event.organization_id ||
                    row.sessionId !== event.entity_id || unobservedDefinitions.size) return;
                const current = protectInFlightSnapshot(lastSnapshot);
                const source = current.appData.sessions.find(s => s.id === row.sessionId);
                if (!source || source.stationId !== row.stationId || source.status === "closed" || source.closedBillId) return;
                // Preserve the operation queue, the occupant of any newer session, and
                // all child data until the normal ordered overlay finishes.
                lastSnapshot = { ...current, sourceEventId: undefined, sourceMutationId: undefined,
                  refreshedSlices: ["changed_live_rows"], appData: { ...current.appData, sessions: current.appData.sessions.map(s =>
                    s.id === source.id ? { ...s, status: "closed", closeDisposition: "rejected", closeReason: row.reason,
                      endedAt: row.endedAt, remoteRevision: row.revision, continuedFromSessionIds: [] } : s) } };
                onChange(lastSnapshot);
              } : undefined);
            if (!active) return;
            if (overlay.requiresFullRefresh) {
              lastSnapshot = {
                ...(await loadDirectSnapshot()),
                refreshedSlices: overlay.refreshedSlices
              };
            } else {
              let appData = mergeNormalizedAppDataOverlay(lastSnapshot.appData, overlay.appData, overlay.changedCheckoutItems ?? overlay.editedCatalogItem, overlay.savedCombo);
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
            if (active) {
              const next = protectInFlightSnapshot(published);
              onChange(registerWoken ? { ...next, registerWokenForEvent: true } : next);
              if (rejectionKey) {
                completedRejections.add(rejectionKey);
                if (completedRejections.size > 64) completedRejections.delete(completedRejections.values().next().value!);
              }
            }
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
            if (_flags.normalizedGameHop || _flags.normalizedPeerRecovery) throw error;
            console.warn("Unable to apply compact realtime event.", error);
          }
        };
        const recentRegisterHints = new Set<string>();
        function wakeRegister(org: string, id: string) {
          if (!active || !id || org !== lastSnapshot?.organizationId || recentRegisterHints.has(id)) return;
          recentRegisterHints.add(id);
          if (recentRegisterHints.size > 64) recentRegisterHints.delete(recentRegisterHints.values().next().value!);
          window.dispatchEvent(new CustomEvent("bp-peer-bills", { detail: org }));
        }
        if (_flags.normalizedPeerRecovery) onPrivateRegisterWake = wakeRegister;
        const unsubscribe = subscribeToOperationalEvents(client,
          (event) => {
            const registerWoken = _flags.normalizedPeerRecovery && active && !!event.id &&
              !!lastSnapshot?.organizationId && event.organization_id === lastSnapshot.organizationId &&
              (event.event_type === "financial_checkout_committed_v2" || event.event_type === "financial_adjustment_committed_v2") &&
              typeof window !== "undefined";
            if (registerWoken) wakeRegister(event.organization_id, event.id);
            return enqueue(() => applyEvent(event, registerWoken));
          },
          (_flags.normalizedGameHop || _flags.normalizedPeerRecovery) ? () => {
            if (_flags.normalizedPeerRecovery && active && typeof window !== "undefined") window.dispatchEvent(new Event("bp-peer-rejoined"));
            void enqueue(async () => {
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
              if (_flags.normalizedCatalogEdit) snapshot = { ...snapshot, refreshedSlices: ["catalog", ...(_flags.normalizedStockMovement ? ["stock_movements"] : [])] };
            }
            if (_flags.normalizedOneOffExpenses) snapshot = { ...snapshot, refreshedSlices: [...(snapshot.refreshedSlices ?? []), "expenses"] };
            if (_flags.normalizedPeerRecovery) snapshot = { ...snapshot, refreshedSlices: [...(snapshot.refreshedSlices ?? []), "bills"] };
            joined = true;
            if (active) {
              needsFullRecovery = false;
              lastSnapshot = snapshot;
              const published = await withAcknowledgedDefinitions(snapshot);
              if (active) onChange(protectInFlightSnapshot(published));
            }
          }); } : undefined,
          _flags.normalizedPeerRecovery ? () => {
            if (active && typeof window !== "undefined") window.dispatchEvent(new Event("bp-peer-interrupted"));
          } : undefined
        );
        return () => {
          active = false;
          if (onPrivateRegisterWake === wakeRegister) onPrivateRegisterWake = undefined;
          unsubscribe();
        };
      }
      return appStateRemoteDataGateway.subscribeToAppData(onChange);
    }
  };
  if (_flags.normalizedPeerRecovery) {
    gateway.subscribeToRegisterWake = (org) =>
      subscribeToRegisterWake(getSupabaseClient(), org, (id) => onPrivateRegisterWake?.(org, id));
    let verifiedSnapshot: RemoteAppDataSnapshot | undefined;
    gateway.reconcilePeerFloor = (org, digest, signal) => inSnapshotOrder(async () => {
      const before = lastSnapshot;
      if (signal.aborted || !before || before.organizationId !== org) return;
      const checked = await readPeerFloor(org, before.appData, before === verifiedSnapshot ? digest : null, signal);
      if (signal.aborted || lastSnapshot !== before) return;
      if (checked.floor) {
        const sessionIds = new Set(checked.sessions);
        // Retain history. Open rows missing in the authoritative result must leave the floor.
        const history = { ...before.appData,
          sessions: before.appData.sessions.filter(row => !isFloorSession(row)),
          customerTabs: before.appData.customerTabs.filter(row => row.status !== "open"),
          sessionPauseLogs: before.appData.sessionPauseLogs.filter(row => !sessionIds.has(row.sessionId))
        };
        const candidate = { ...before, appData: mergeNormalizedAppDataOverlay(history, checked.floor) };
        const protectedSnapshot = await withAcknowledgedDefinitions(candidate, true);
        if (signal.aborted || lastSnapshot !== before) return;
        const next = protectedSnapshot.appData;
        lastSnapshot = protectedSnapshot;
        verifiedSnapshot = lastSnapshot;
        return { digest: checked.digest, floor: {
          sessions: next.sessions, customerTabs: next.customerTabs, sessionPauseLogs: next.sessionPauseLogs
        } };
      }
      verifiedSnapshot = before;
      return { digest: checked.digest };
    });
  }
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
      const receipt = _flags.normalizedPeerRecovery && mutation.kind === "rejectSession"
        ? await invokeOperationalMutationRpc(mutation, {acknowledgeSessionRejection: true})
        : await invokeOperationalMutationRpc(mutation);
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
      if ((mutation.kind === "createInventoryItem" && receipt.editedCatalogItem) || receipt.savedCombo || receipt.tabComboCommit || receipt.sessionComboCommit || receipt.frameCommit || receipt.confirmedRejection) {
        unobservedDefinitions.set(mutation.id, receipt);
        receiptGeneration++;
      }
      return receipt;
    };
  }
  if (_flags.rpcFinancialWrites || _flags.financialRpcV2) {
    gateway.commitFinancialCheckout = (patch, origin) => invokeFinancialCheckoutRpc(patch, { useV2: _flags.financialRpcV2, ...origin });
    gateway.commitFinancialAdjustment = (patch, origin) => invokeFinancialAdjustmentRpc(patch, { useV2: _flags.financialRpcV2, ...origin });
  }
  gateway.commitAdminDataChange = (patch) => invokeAdminDataChangeRpc(patch);
  return gateway;
}
