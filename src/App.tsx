import { checkDues, checkRevision, checkInputError } from "./customerCheck";
import { CustomerCheck, useCustomerCheck } from "./components/CustomerCheck";
import { matchingItem, orderRows } from "./itemQuantities";
import { loadProfileSnapshot } from "./dataGateway/normalizedCustomerSearch";
import type { ProfileBill } from "./dataGateway/normalizedBillRegister";
import { financialIntents, finishFinancialIntent, isDefinitiveFinancialFailure, requireFinancialRows,
  reserveFinancialIntent, sameBalances, verifiedFinancialRows, type FinancialIntent } from "./financialRecovery";
import { FinancialCheckoutRpcError, lookupFinancialMutationResult } from "./dataGateway/financialRpcClient";
import { receiptQuery } from "./dataGateway/orderRecovery";
import { nextWrites, orderKey } from "./orderDispatch";
import { ShiftTransfer } from "./components/ShiftTransfer";
import { transactionProfileEnabled } from "./dataGateway/featureFlags";
import { createRejectionDispatcher, isScopedRejection, rejectionFor } from "./rejectionDispatch";
import { NavigationIcon } from "./components/NavigationIcon";
import { brand, displayProfile } from "./brand";
import { SidebarAppearance, useAppearance } from "./Appearance";
import { billPriceDisclosure } from "./billPriceDisclosure";
import { FrameCheckoutReconciliation } from "./components/FrameCheckoutReconciliation";
import { reconcileFrame } from "./dataGateway/frameReceipt";
import { frameEligible, type FrameCommand } from "./frames";
import { FramePanel } from "./components/FramePanel";
import { reconcileSessionCombo } from "./dataGateway/sessionComboReceipt";
import { applyLtpWinDiscounts, checkoutLtpOutcome, checkoutLtpSources, isLtpOutcome, requiresLtpResult, LTP_WIN_REASON } from "./ltp";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { applyRecurringReportCheck, canBackfillReviewedStart, dismissBackfillOffer, offeredJanuary, readBackfillOffers, reconcileLegacyRecurringPatch, rememberBackfillOffer, replaceExpenseTemplate } from "./recurringTemplate";
import { watchVisibleRecurringReport } from "./hooks/watchVisibleRecurringReport";
import { useClock } from "./hooks/useClock";
import { useAppSync, type RemoteRestoreState } from "./hooks/useAppSync";
import { SessionFoodComboPicker } from "./components/SessionFoodComboPicker";
import { RepeatComboAction } from "./components/RepeatComboAction";
import { DraftReceiptPreview } from "./components/DraftReceiptPreview";
import { Modal } from "./components/Modal";
import "./panels/posDialogs.css";
import { LoadingOverlay } from "./components/LoadingOverlay";
import { AppLoadingScreen } from "./components/AppLoadingScreen";
import { LoginScreen } from "./components/LoginScreen";
import { MetricCard, TodayMetricCard } from "./components/MetricCard";
import { NumericInput } from "./components/NumericInput";
import { CustomerAutocompleteFields, type CustomerAutocompleteSuggestionProps } from "./components/CustomerAutocompleteFields";
import { SellableInventoryPicker } from "./components/SellableInventoryPicker";
import { UsersPanel } from "./panels/UsersPanel";
import { useTaxCatalog } from "./hooks/useTaxCatalog";
import { TaxationPanel } from "./panels/TaxationPanel";
import type { InventoryTaxAssignment } from "./taxCatalog";
import { SettingsPanel } from "./panels/SettingsPanel";
import { InventoryPanel } from "./panels/InventoryPanel";
import { CustomersPanel } from "./panels/CustomersPanel";
import { ReportsPanel } from "./panels/ReportsPanel";
import { SalePanel } from "./panels/SalePanel";
import { PosPanel, type PosOrder } from "./panels/PosPanel";
import { DashboardPanel } from "./panels/DashboardPanel";
import { BillRegisterPanel } from "./panels/BillRegisterPanel";
import { ActivityPanel } from "./panels/ActivityPanel";
import { useActivityFeed } from "./hooks/useActivityFeed";
import { useReceiptPrinter } from "./hooks/useReceiptPrinter";
import brandLogo from "../Branding/wordmark.png";
import {
  buildReceiptPreviewModel,
  receiptCopies,
  venueReprint,
  type ReportRow
} from "./exporters";
import { calculateSessionCharge, getLockedSessionRate, snapshotSessionRates } from "./pricing";
import {
  clearStoredAppData,
  createLocalOrderStore,
  hasStoredAppData,
  loadAppData,
  saveAppData,
  setFullAppDataCacheEnabled
} from "./storage";
import {
  adminChangePasswordRemote,
  changeOwnPasswordRemote,
  adminCreateUserRemote,
  adminToggleUserActiveRemote,
  adminUpdateUserRemote,
  fetchCurrentProfile,
  getSupabaseClient,
  isBackendConfigured,
  type RemoteAppDataSnapshot,
  signInWithUsername,
  signOutRemote
} from "./backend";
import {
  defaultRemoteDataGateway,
  adminDataChangePatchHasChanges,
  adminDataChangePatchHasUnsupportedChanges,
  buildAdminDataChangePatch,
  buildFinancialAdjustmentPatch,
  buildFinancialCheckoutPatch,
  createCheckoutDraft,
  clearCachedNormalizedOrganizationId,
  loadInventoryReportSummaryData,
  loadAnalyticsSummaryData,
  isAnalyticsSummaryDataReady,
  loadNormalizedCustomerSearch,
  loadNormalizedCustomerHistoryData,
  loadNormalizedReportData,
  loadNormalizedBillRegisterPage,
  loadNormalizedPendingBills,
  loadNormalizedFinancialDelta,
  mergeNormalizedAppDataOverlay,
  resolveBackendFeatureFlags,
  type FinancialAdjustmentCommitResult,
  type FinancialAdjustmentKind,
  type FinancialAdjustmentPatch,
  type FinancialCheckoutCommitResult,
  type FinancialCheckoutPatch,
  type AnalyticsSummaryData,
  type ActivityFeedFilters,
  type NormalizedBillRegisterCursor,
  type NormalizedBillRegisterQuery,
  type NormalizedReportData,
  type OperationalRpcCommitResult,
  OperationalRpcError
} from "./dataGateway";
import {
  estimateCheckoutPayloadBytes,
  recordCheckoutTelemetrySample
} from "./checkoutTelemetry";
import { applyConfirmedTabCombo, tabRevisionToken } from "./dataGateway/tabComboReceipt";
import { getCachedNormalizedOrganizationId, resolveNormalizedOrganizationId } from "./dataGateway/normalizedOrganization";
import { runQaControlledNormalizedRead } from "./qa/normalizedReadFailure";
import type {
  AppData,
  AppliedDiscount,
  Bill,
  CollectionMode,
  BusinessProfile,
  CheckoutState,
  Customer,
  CustomerTab,
  CustomerTabDraft,
  CustomerTabEditDraft,
  CustomerTabItem,
  CustomerProfileEditDraft,
  ComboPackage,
  DiscountType,
  DraftLineDiscountMap,
  ExpensePaymentMode,
  InventoryReportFilterState,
  InventoryReportModel,
  InventoryPanelView,
  InventoryItem,
  InventoryState,
  SaleVariant,
  ExpenseTemplate,
  SellableInventoryOption,
  PendingSettlementDraft,
  Payment,

  PlayMode,
  ReportFilterState,
  Role,
  Session,
  SessionComboApplication,
  SessionEditDraft,
  SessionItem,
  SessionPauseLog,
  StartSessionDraft,
  Station,
  StationEditDraft,
  StockMovementType,
  TabId,
  User,
  UserEditDraft,
  UserPasswordDraft,
  SettlementDraft,
  VoidPendingDraft,
  VoidPendingGroupDraft
} from "./types";
import { replacementTaxCatalog, sectionCheckout } from "./sectionPricing";

import { DEFAULT_INVENTORY_CATEGORIES, DEFAULT_EXPENSE_CATEGORIES, tabsByRole, ALL_TABS, getCategoryIcon } from "./constants";
import { getCategoryImage } from "./categoryImages";
import {
  addAuditLog,
  clampNumber,
  cloneBillLinesForReplacement,
  cloneValue,
  createId,
  currency,
  findExactCustomerProfileMatch,
  findCustomerProfileMatch,
  formatAuditValue,
  formatBillNumber,
  formatDateTimeInputValue,
  formatDateTime,
  formatMinutes,
  formatTime,
  getCustomerTabCheckoutLines,
  getDiscountAmount,
  getActiveInventoryItems,
  getArchivedInventoryItems,
  getInventoryItemOpenUsage,
  getInventoryReportRange,
  filterInventoryReportModel,
  getInventoryQuantityMap,
  getLineStockQuantity,
  getCombosForStation,
  getConsumablesCombos,
  getComboInventorySelections,
  getComboApplicationsTotal,
  getComboIncludedMinutes,
  getMonthKeysInRange,
  getPreviousRange,
  prorateFactor,
  getReportRange,
  buildComboApplication,
  getSellableInventoryOptions,
  getStockUnitsPerSale,
  getSessionCheckoutLines,
  normalizeAppDataCustomers,
  paymentRevenueInRange,
  computeExpensePaymentModeTotals,
  computePaymentModeTotals,
  filterPaymentsByBusinessDate,
  getRevenueCountedPayments,
  getDirectlyLinkedHoppedSessions,
  getCustomerTabContinuationCandidates,
  getPendingBillsForCustomer as findPendingBillsForCustomer,
  getPendingReceivableGroups,
  buildInventoryReportModel,
  getUnbilledHoppedSessionsForCustomer,
  hasHoppedSessionContinuationTerminalEvidence,
  isHoppedSessionContinuationRecoverable,
  isReleasedRejectedContinuationConsumer,
  shouldClearHoppedSessionContinuation,
  normalizeCustomerName,
  normalizeCustomerPhone,
  parseDateTimeInputValue,
  resolveCustomerTabWorkspaceSelection,
  resolveCustomerProfile,
  checkoutCustomerPhone,
  checkoutCustomerId,
  sumBy,
  toBusinessDayKey,
  toLocalDateKey,
  toMinuteOfDay,
  resolveEffectiveAmount
} from "./utils";
import {
  buildCheckoutPaymentResult,
  computeReceivableSettlement,
  getSettlementDue,
  validateCheckoutPayment
} from "./billing";
import { updatePendingDueSelection, type PendingDueSelectionAction } from "./pendingDueSelection";
import { PaymentMethod, PaymentAmount, SettlementFields, focusPaymentField, settlementField } from "./components/PaymentFields";

import {
  applyOperationalMutation,
  canRetryFromSyncPanel,
  createOperationalMutationAcknowledgementRegistry,
  getOperationalMutationForDispatch,
  getOperationalConflictMessages,
  hasPendingOperationalMutationForEntity,
  canViewPendingMutation,
  hasPinnedOperationalCommand,
  findPendingInventoryCreation,
  isOperationalMutationSyncable,
  loadPendingOperationalMutations,
  reviewStoredOrder,
  reconcileOperationalServerIdentity,
  rebasePendingMutations,
  savePendingOperationalMutations,
  isOrderItemWrite, shouldReapplyAcknowledgedOperationalMutation,
  type ComboDefinitionPayload,
  isExpenseCommand, isExpenseTemplateCommand, type TemplateKind, type TemplatePayload, type TemplateFields,
  getOperationalConflictRefresh,
  type ExpenseCreatePayload,
  type ExpenseDeletePayload,
  type InventoryItemCreationPayload,
  type OperationalMutation,
  type OperationalMutationKind,
  type OperationalMutationPayload
} from "./operationalSync";

type PostHopContinuationMode = "gaming" | "consumables";
type SessionItemFormState = Record<string, { sellableOptionId: string; quantity: number; sellAsPackOf?: number }>;
type InventoryArchiveView = "active" | "archived";
type BillRegisterServerQuery = Omit<NormalizedBillRegisterQuery, "organizationId" | "cursor" | "limit">;
type CustomerIdentityDraft = {
  customerId?: string;
  customerName: string;
  customerPhone: string;
};

const BACKEND_FEATURE_FLAGS = resolveBackendFeatureFlags();
const BILL_REGISTER_PAGE_SIZE = 50;
const CUSTOMER_SEARCH_PAGE_SIZE = 8;
const CUSTOMER_SEARCH_DEBOUNCE_MS = 180;
const CRITICAL_OPERATION_ACK_TIMEOUT_MS = 20_000;

interface InventoryArchiveDraft {
  itemId: string;
  catalogRevision?: number;
  reason: string;
  remainingStock: number;
}

interface PostHopTabLinkDraft {
  continuedFromSessionIds: string[];
  candidateTabIds: string[];
  selectedTabId: string;
}

function splitRemainder(total: number, amount: number) {
  return Number.isFinite(amount) ? Math.max(0, Math.round(total * 100) - Math.round(amount * 100)) / 100 : 0;
}

const blankPayment = {
  paymentMode: "", collectMode: "", splitCashAmount: 0, splitUpiAmount: 0, collectAmount: 0
} as const;

function createBlankStartSessionDraft(): StartSessionDraft {
  return {
    stationId: "",
    customerId: undefined,
    customerName: "",
    customerPhone: "",
    playMode: "group",
    arcadeItemId: "",
    arcadeQuantity: 1,
    comboId: "",
    comboChoices: {}
  };
}

interface NormalizedBillRegisterState {
  bills: Bill[];
  relatedBills: Bill[];
  payments: Payment[];
  nextCursor?: NormalizedBillRegisterCursor;
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  error: string;
  loaded: boolean;
  queryKey: string;
}

interface NormalizedCustomerSearchState {
  query: string;
  customers: Customer[];
  loading: boolean;
  error: string;
}

interface NormalizedCustomerHistoryState extends Awaited<ReturnType<typeof loadProfileSnapshot>> {
  scope?: string;
  loading: boolean;
  error: string;
  loaded: boolean;
}

interface NormalizedReportState extends NormalizedReportData {
  loading: boolean;
  error: string;
  loaded: boolean;
  queryKey: string;
}

interface AnalyticsSummaryState {
  data: AnalyticsSummaryData | null;
  loading: boolean;
  error: string;
  loaded: boolean;
  queryKey: string;
  dataQueryKey: string;
}

interface InventoryReportSummaryState {
  data: InventoryReportModel | null;
  loading: boolean;
  error: string;
  loaded: boolean;
  queryKey: string;
  dataQueryKey: string;
}

function createEmptyNormalizedBillRegisterState(): NormalizedBillRegisterState {
  return {
    bills: [],
    relatedBills: [],
    payments: [],
    hasMore: false,
    loading: false,
    loadingMore: false,
    error: "",
    loaded: false,
    queryKey: "{}"
  };
}

function createEmptyNormalizedCustomerSearchState(): NormalizedCustomerSearchState {
  return {
    query: "",
    customers: [],
    loading: false,
    error: ""
  };
}

function createEmptyNormalizedCustomerHistoryState(): NormalizedCustomerHistoryState {
  return { customers: [], bills: [], billVisitAt: {}, loading: false, error: "", loaded: false };
}

function createEmptyNormalizedReportState(): NormalizedReportState {
  return {
    bills: [],
    payments: [],
    expenses: [],
    billBusinessDates: {},
    loading: false,
    error: "",
    loaded: false,
    queryKey: "{}"
  };
}

function createEmptyAnalyticsSummaryState(): AnalyticsSummaryState {
  return {
    data: null,
    loading: false,
    error: "",
    loaded: false,
    queryKey: "{}",
    dataQueryKey: "{}"
  };
}

function createEmptyInventoryReportSummaryState(): InventoryReportSummaryState {
  return {
    data: null,
    loading: false,
    error: "",
    loaded: false,
    queryKey: "{}",
    dataQueryKey: "{}"
  };
}

function mergeBillsById(primary: Bill[], fallback: Bill[]): Bill[] {
  const map = new Map(fallback.map((bill) => [bill.id, bill]));
  primary.forEach((bill) => map.set(bill.id, bill));
  return Array.from(map.values());
}

function mergePaymentsById(primary: Payment[], fallback: Payment[]): Payment[] {
  const map = new Map(fallback.map((payment) => [payment.id, payment]));
  primary.forEach((payment) => map.set(payment.id, payment));
  return Array.from(map.values());
}

function mergeRecordsById<T extends { id: string }>(primary: T[], fallback: T[]): T[] {
  const map = new Map(fallback.map((entry) => [entry.id, entry]));
  primary.forEach((entry) => map.set(entry.id, entry));
  return Array.from(map.values());
}

function keepNewerInventoryRows(incoming: InventoryItem[], current: InventoryItem[]) {
  const byId = new Map(current.map(item => [item.id, item]));
  return incoming.map(item => {
    const existing = byId.get(item.id);
    return existing && (existing.catalogRowVersion ?? 0) > (item.catalogRowVersion ?? 0) ? existing : item;
  });
}

function createComboDraft(): ComboPackage {
  const now = new Date().toISOString();
  return {
    id: "",
    name: "",
    type: "game",
    active: true,
    stationIds: [],
    price: 0,
    includedMinutes: 60,
    fixedItems: [],
    choiceGroups: [],
    createdAt: now,
    updatedAt: now
  };
}

async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: 100_000, hash: "SHA-256" }, key, 256);
  const toB64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf)));
  return `pbkdf2:${toB64(salt.buffer)}:${toB64(bits)}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (!stored.startsWith("pbkdf2:")) return password === stored; // backward compat: plaintext
  const parts = stored.split(":");
  if (parts.length !== 3) return false;
  const salt = Uint8Array.from(atob(parts[1]), (c) => c.charCodeAt(0));
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: 100_000, hash: "SHA-256" }, key, 256);
  return btoa(String.fromCharCode(...new Uint8Array(bits))) === parts[2];
}

function getOperationalAttentionMessage(mutation: OperationalMutation) {
  const reason = mutation.failureReason ?? (
    mutation.status === "conflict"
      ? "Conflicts with the latest server data."
      : "Unable to sync this pending operation."
  );
  return `${mutation.label}: ${reason}`;
}

function showLiveSyncAlert(message: string) {
  if (!message.trim()) {
    return;
  }
  window.alert(message);
}

export default function App() {
  const backendConfigured = isBackendConfigured();
  const hostedOrders = backendConfigured && transactionProfileEnabled;
  setFullAppDataCacheEnabled(!backendConfigured);
  const [localStore] = useState(() => backendConfigured ? null : createLocalOrderStore());
  const [appData, setAppData] = useState<AppData>(() =>
    normalizeAppDataCustomers(loadAppData({ useStoredCache: !backendConfigured }))
  );
  const [activeUserId, updateActiveUserId] = useState<string | null>(null);
  const verifyingTabRef = useRef(false);
  const activeUserIdRef = useRef<string | null>(null);
  const displayedOrganizationRef = useRef<string | undefined>(undefined);
  const setActiveUserId = useCallback((id: string | null) => {
    activeUserIdRef.current = id;
    if (!id) displayedOrganizationRef.current = undefined;
    updateActiveUserId(id);
  }, []);
  const operationalViewer = () => ({ userId: activeUserIdRef.current, organizationId: displayedOrganizationRef.current });
  const [activeTab, setActiveTab] = useState<TabId>(backendConfigured ? "dashboard" : "pos");
  const [posId, setPosId] = useState<string | null>(null);
  const [posNewTab, setPosNewTab] = useState(false);
  const [activityFilters, setActivityFilters] = useState<ActivityFeedFilters>({});
  const [online, setOnline] = useState<boolean>(navigator.onLine);
  const now = useClock();
  const [loginUsername, setLoginUsername] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginError, setLoginError] = useState("");
  const [remoteLoading, setRemoteLoading] = useState(backendConfigured);
  const [remoteRestoreState, setRemoteRestoreState] = useState<RemoteRestoreState>(backendConfigured ? "checking" : "ready");
  const [restoreRetrySignal, setRestoreRetrySignal] = useState(0);
  const [hasCachedAppData] = useState(() => hasStoredAppData({ useStoredCache: !backendConfigured }));
  const [remoteError, setRemoteError] = useState("");
  const [remoteVersion, setRemoteVersion] = useState(0);
  const [latestActivityEventId, setLatestActivityEventId] = useState("none");
  const [remoteSaving, setRemoteSaving] = useState(false);
  const [blockingActionLabel, setBlockingActionLabel] = useState<string | null>(null);
  const [pendingOperationalMutations, setPendingOperationalMutations] = useState<OperationalMutation[]>(() =>
    hostedOrders ? loadPendingOperationalMutations().map(reviewStoredOrder) : loadPendingOperationalMutations()
  );
  const [lastOperationalSyncAt, setLastOperationalSyncAt] = useState<string | null>(null);
  const [startSessionDraft, setStartSessionDraft] = useState<StartSessionDraft>({
    stationId: "",
    customerName: "",
    customerPhone: "",
    playMode: "group",
    arcadeItemId: "",
    arcadeQuantity: 1,
    comboId: "",
    comboChoices: {}
  });
  const [showStartSessionModal, setShowStartSessionModal] = useState(false);
  const [manageSessionId, setManageSessionId] = useState<string | null>(null);
  const [checkoutState, setCheckoutState] = useState<CheckoutState | null>(null);
  const [checkoutSubmissionError, setCheckoutSubmissionError] = useState("");
  const [checkoutAttempted, setCheckoutAttempted] = useState(false);
  const [settlementAttempted, setSettlementAttempted] = useState(false);
  const collecting = useRef(false);
  const [settling, setSettling] = useState(false);

  function openSettlement(ids: Pick<SettlementDraft, "billId" | "billIds">) {
    setSettlementAttempted(false);
    setSettlementDraft({ ...ids, paymentMode: "", cashAmount: 0, upiAmount: 0 });
  }
  const [isHopMode, setIsHopMode] = useState(false);
  const [lastHoppedSessionId, setLastHoppedSessionIdState] = useState<string | null>(null);
  const lastHoppedSessionIdRef = useRef<string | null>(null);
  const setLastHoppedSessionId = useCallback((sessionId: string | null) => {
    lastHoppedSessionIdRef.current = sessionId;
    setLastHoppedSessionIdState(sessionId);
  }, []);
  const [postHopContinuationMode, setPostHopContinuationMode] = useState<PostHopContinuationMode>("gaming");
  const [postHopCustomerLocked, setPostHopCustomerLocked] = useState(true);
  const [postHopTabLinkDraft, setPostHopTabLinkDraft] = useState<PostHopTabLinkDraft | null>(null);
  const [customerTabSearch, setCustomerTabSearch] = useState("");
  const [customerProfileSearch, setCustomerProfileSearch] = useState("");
  const [customerProfileSort, setCustomerProfileSort] = useState<"last_visit" | "total_spend" | "visit_count">("last_visit");
  const [inventoryItemSearch, setInventoryItemSearch] = useState("");
  const [inventoryArchiveView, setInventoryArchiveView] = useState<InventoryArchiveView>("active");
  const availabilityInFlightRef = useRef(new Set<string>());
  const [availabilitySavingIds, setAvailabilitySavingIds] = useState<string[]>([]);
  const [availabilityError, setAvailabilityError] = useState<{ itemId: string; message: string } | null>(null);
  const [inventoryArchiveDraft, setInventoryArchiveDraft] = useState<InventoryArchiveDraft | null>(null);
  const [activeInventoryPanelView, setActiveInventoryPanelView] = useState<InventoryPanelView>("catalog");
  const [inventoryReportSearch, setInventoryReportSearch] = useState("");
  const [debouncedInventoryReportSearch, setDebouncedInventoryReportSearch] = useState("");
  const comboSaveInFlightRef = useRef(false);
  const comboDraftMutationIdRef = useRef<string | null>(null);
  const comboAvailabilityInFlightRef = useRef(new Set<string>());
  const [comboAvailabilitySaving, setComboAvailabilitySaving] = useState<string[]>([]);
  const [comboAvailabilityErrors, setComboAvailabilityErrors] = useState<Record<string, string>>({});
  const [comboSaveError, setComboSaveError] = useState("");
  const [comboSaving, setComboSaving] = useState(false);
  const [comboDraft, setComboDraft] = useState<ComboPackage>(() => createComboDraft());
  const [selectedCustomerTabId, setSelectedCustomerTabId] = useState<string | null>(null);
  const [selectedCustomerProfileId, setSelectedCustomerProfileId] = useState<string | null>(null);
  const [editSessionDraft, setEditSessionDraft] = useState<SessionEditDraft | null>(null);
  const [editCustomerTabDraft, setEditCustomerTabDraft] = useState<CustomerTabEditDraft | null>(null);
  const [editCustomerProfileDraft, setEditCustomerProfileDraft] = useState<CustomerProfileEditDraft | null>(null);
  const [customerTabDraft, setCustomerTabDraft] = useState<CustomerTabDraft>({
    customerName: "",
    customerPhone: ""
  });
  const [dashboardCustomerTabDraft, setDashboardCustomerTabDraft] = useState<CustomerTabDraft>({
    customerName: "",
    customerPhone: ""
  });
  const [replacementItemForm, setReplacementItemForm] = useState({ sellableOptionId: "", quantity: 1 });
  const [sessionItemForm, setSessionItemForm] = useState<SessionItemFormState>({});
  const [selectedReceiptBillId, setSelectedReceiptBillId] = useState<string | null>(null);
  const [billRegisterFocus, setBillRegisterFocus] = useState<{ token: number; search: string } | null>(null);
  const [normalizedBillRegisterQuery, setNormalizedBillRegisterQuery] = useState<BillRegisterServerQuery>({});
  const [normalizedBillRegisterState, setNormalizedBillRegisterState] = useState<NormalizedBillRegisterState>(
    createEmptyNormalizedBillRegisterState
  );
  const [normalizedBillRegisterRefreshSignal, setNormalizedBillRegisterRefreshSignal] = useState(0);
  const [customerSuggestionQuery, setCustomerSuggestionQuery] = useState("");
  const [normalizedCustomerSearchState, setNormalizedCustomerSearchState] = useState<NormalizedCustomerSearchState>(
    createEmptyNormalizedCustomerSearchState
  );
  const [normalizedCustomerHistoryState, setNormalizedCustomerHistoryState] = useState<NormalizedCustomerHistoryState>(
    createEmptyNormalizedCustomerHistoryState
  );
  const [normalizedCustomerHistoryRefreshSignal, setNormalizedCustomerHistoryRefreshSignal] = useState(0);
  const [normalizedReportState, setNormalizedReportState] = useState<NormalizedReportState>(
    createEmptyNormalizedReportState
  );
  const [analyticsSummaryState, setAnalyticsSummaryState] = useState<AnalyticsSummaryState>(
    createEmptyAnalyticsSummaryState
  );
  const [inventoryReportSummaryState, setInventoryReportSummaryState] = useState<InventoryReportSummaryState>(
    createEmptyInventoryReportSummaryState
  );
  const [normalizedReportRefreshSignal, setNormalizedReportRefreshSignal] = useState(0);
  const [inventoryReportRefreshSignal, setInventoryReportRefreshSignal] = useState(0);
  const receiptPreviewBlockRef = useRef<HTMLDivElement | null>(null);
  const [, setReceiptPreviewBlockHeight] = useState<number | null>(null);
  const skipRemotePersistRef = useRef(false);
  const remoteSaveTimerRef = useRef<number | null>(null);
  const appDataRef = useRef(appData);
  const remoteVersionRef = useRef(remoteVersion);
  const pendingOperationalMutationsRef = useRef(pendingOperationalMutations);
  const operationalSyncTimerRef = useRef<number | null>(null);
  const rejectionDispatcher = useRef(createRejectionDispatcher());
  const activeWrites = useRef(new Set<string>());
  const criticalOperationalActionsRef = useRef<Set<string>>(new Set());
  const operationalMutationAcknowledgementsRef = useRef<ReturnType<
    typeof createOperationalMutationAcknowledgementRegistry
  > | null>(null);
  if (!operationalMutationAcknowledgementsRef.current) {
    operationalMutationAcknowledgementsRef.current = createOperationalMutationAcknowledgementRegistry();
  }
  const alertedOperationalMutationIdsRef = useRef<Set<string>>(new Set());
  const financialAdjustmentMutationIdsRef = useRef<Map<string, string>>(new Map());
  const todayDateKey = toLocalDateKey(new Date());
  const [reportFilter, setReportFilter] = useState<ReportFilterState>({
    preset: "today",
    fromDate: todayDateKey,
    toDate: todayDateKey
  });
  const [inventoryReportFilter, setInventoryReportFilter] = useState<InventoryReportFilterState>({
    preset: "today",
    fromDate: todayDateKey,
    toDate: todayDateKey
  });
  const itemCreationInFlightRef = useRef(false);
  const itemCreationDraftIdRef = useRef<string | null>(null);
  const [itemCreationSaving, setItemCreationSaving] = useState(false);
  const [itemCreationError, setItemCreationError] = useState("");
  const [itemForm, setItemForm] = useState<InventoryItem>({
    id: "",
    name: "",
    category: "",
    price: 0,
    stockQty: 0,
    lowStockThreshold: 5,
    unit: "piece",
    isReusable: false,
    barcode: "",
    active: true,
    sellBaseItem: true,
    saleVariants: []
  });
  const [useCustomItemCategory, setUseCustomItemCategory] = useState(false);
  const [customItemCategory, setCustomItemCategory] = useState("");
  const editItemOpeningRef = useRef<InventoryItem | null>(null);
  const [editItemError, setEditItemError] = useState("");
  const [editItemSaving, setEditItemSaving] = useState(false);
  const [editItemForm, setEditItemForm] = useState<InventoryItem | null>(null);
  const [useCustomEditItemCategory, setUseCustomEditItemCategory] = useState(false);
  const [customEditItemCategory, setCustomEditItemCategory] = useState("");
  const stockMovementSelectionRevisionRef = useRef<number | undefined>(undefined);
  const stockMovementDraftIdRef = useRef<string | null>(null);
  const [stockMovementSaving, setStockMovementSaving] = useState(false);
  const [stockMovementError, setStockMovementError] = useState("");
  const [inventoryAction, setInventoryAction] = useState({
    itemId: "",
    quantity: 1,
    reason: ""
  });
  const [frameTap, setFrameTap] = useState<Record<string,string>>({});
  const [stationForm, setStationForm] = useState<Station>({
    id: "",
    name: "",
    mode: "timed",
    active: true,
    ltpEnabled: false
  });
  const [editStationDraft, setEditStationDraft] = useState<StationEditDraft | null>(null);
  const [pricingDraft, setPricingDraft] = useState({
    stationId: "",
    label: "",
    startTime: "10:00",
    endTime: "21:00",
    hourlyRate: 0
  });
  const [businessDraft, setBusinessDraft] = useState<BusinessProfile>(appData.businessProfile);
  const [userForm, setUserForm] = useState({
    name: "",
    username: "",
    password: "",
    role: "receptionist" as Role
  });
  const [editUserDraft, setEditUserDraft] = useState<UserEditDraft | null>(null);
  const [passwordDraft, setPasswordDraft] = useState<UserPasswordDraft | null>(null);
  const [passwordError, setPasswordError] = useState("");
  const [ownPasswordDraft, setOwnPasswordDraft] = useState<{ password: string; confirm: string } | null>(null);
  const [ownPasswordError, setOwnPasswordError] = useState("");
  const [settlementDraft, setSettlementDraft] = useState<SettlementDraft | null>(null);
  const [voidPendingDraft, setVoidPendingDraft] = useState<VoidPendingDraft | null>(null);
  const [voidPendingGroupDraft, setVoidPendingGroupDraft] = useState<VoidPendingGroupDraft | null>(null);
  const [voidRefundDraft, setVoidRefundDraft] = useState<{
    billId: string;
    reason: string;
    action: "void" | "refund";
  } | null>(null);
  const [pendingWarningDraft, setPendingWarningDraft] = useState<{
    pendingBills: Bill[];
    customerLabel: string;
    intent:
      | { type: "session"; draftValue: StartSessionDraft }
      | { type: "tab"; draftValue: CustomerTabDraft; options?: { updateSaleDraft?: boolean; clearDraft?: boolean; switchToSale?: boolean; continuedFromSessionIds?: string[]; onSuccess?: () => void } };
  } | null>(null);
  const [expenseForm, setExpenseForm] = useState({
    title: "",
    category: "Utilities",
    amount: 0,
    paymentMode: "cash" as ExpensePaymentMode,
    cashAmount: 0,
    upiAmount: 0,
    spentAt: todayDateKey,
    notes: ""
  });
  const expenseDraftRef = useRef<{ id: string; form: typeof expenseForm } | null>(null);
  const [expenseTemplateForm, setExpenseTemplateForm] = useState<ExpenseTemplate>({
    id: "",
    title: "",
    category: "Rent",
    amount: 0,
    frequency: "monthly",
    startMonth: todayDateKey.slice(0, 7),
    active: true,
    notes: "",
    createdByUserId: ""
  });
  const [pendingBackfillTemplate, setPendingBackfillTemplate] = useState<{ templateId: string; january: string; userId: string; venue?: string; startMonth: string } | null>(null);
  const templateDraftRef = useRef<{ id: string; form: ExpenseTemplate } | null>(null);
  const [offerVersion, setOfferVersion] = useState(0);
  const displayedVenue = displayedOrganizationRef.current;
  const backfillOffers = useMemo(() => readBackfillOffers(window.localStorage, activeUserId, displayedVenue),
    [offerVersion, activeUserId, displayedVenue]);
  useEffect(() => {
    const changed = () => setOfferVersion(n => n + 1);
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, []);
  const legacyOffer = pendingBackfillTemplate?.userId === activeUserId && pendingBackfillTemplate?.venue === displayedVenue ? pendingBackfillTemplate : null;
  const backfillOffer = backfillOffers.find(offer => appData.expenseTemplates.some(row =>
    row.id === offer.templateId && row.remoteOrganizationId === offer.organizationId &&
    tabRevisionToken(row.remoteRevision) === tabRevisionToken(offer.revision)) &&
    !pendingOperationalMutations.some(mutation => mutation.kind === "backfillExpenseTemplate" &&
      mutation.entityId === offer.templateId && canViewPendingMutation(mutation, operationalViewer())));
  const [editingPauseLogId, setEditingPauseLogId] = useState<string | null>(null);
  const [pauseLogEditDraft, setPauseLogEditDraft] = useState<{ pausedAt: string; resumedAt: string }>({ pausedAt: "", resumedAt: "" });
  const [pauseLogDeleteConfirmId, setPauseLogDeleteConfirmId] = useState<string | null>(null);
  const [pendingRetryData, setPendingRetryData] = useState<AppData | null>(null);
  const activeInventoryItems = getActiveInventoryItems(appData.inventoryItems);
  const archivedInventoryItems = getArchivedInventoryItems(appData.inventoryItems);
  const visibleInventoryItems = inventoryArchiveView === "archived" ? archivedInventoryItems : activeInventoryItems;
  const filteredInventoryItems = visibleInventoryItems.filter((item) =>
    `${item.name} ${item.category}`.toLowerCase().includes(inventoryItemSearch.trim().toLowerCase())
  );
  const remoteReadOnly =
    backendConfigured && (!online || remoteRestoreState === "stale-cache" || remoteRestoreState === "retrying");
  const remoteReadOnlyMessage = !online
    ? "Internet connection lost. Reconnect before making changes."
    : "Latest remote data is still loading. Cached data is read-only until sync recovers.";

  function retryRemoteRestore() {
    setRemoteError("");
    setRestoreRetrySignal((previous) => previous + 1);
  }

  function guardRemoteWrite(): boolean {
    if (backendConfigured && (!online || !navigator.onLine)) {
      return false;
    }
    if (!remoteReadOnly) {
      return true;
    }
    setRemoteError(remoteReadOnlyMessage);
    return false;
  }

  function getRestoreRecoveryMessage() {
    if (remoteError) {
      return remoteError;
    }
    if (remoteRestoreState === "retrying") {
      return "Checking the remote backend again. Your Supabase session is still being preserved.";
    }
    if (hasCachedAppData) {
      return "Your Supabase session is still active, but the cached user profile cannot be opened safely. Retry remote restore or sign out.";
    }
    return "Your Supabase session is still active, but no usable cached app data is available. Retry remote restore or sign out.";
  }

  function updatePendingOperationalMutations(
    nextValue:
      | OperationalMutation[]
      | ((previous: OperationalMutation[]) => OperationalMutation[]),
    durable = false
  ) {
    const nextMutations =
      typeof nextValue === "function"
        ? (nextValue as (previous: OperationalMutation[]) => OperationalMutation[])(pendingOperationalMutationsRef.current)
        : nextValue;
    savePendingOperationalMutations(nextMutations, durable);
    pendingOperationalMutationsRef.current = nextMutations;
    setPendingOperationalMutations(nextMutations);
  }

  function dedupeOperationalMutations(mutations: OperationalMutation[]) {
    const seen = new Set<string>();
    return mutations.filter((mutation) => {
      if (seen.has(mutation.id)) {
        return false;
      }
      seen.add(mutation.id);
      return true;
    });
  }

  function isSameCustomerTabQuantityMutation(candidate: OperationalMutation, nextMutation: OperationalMutation) {
    if (candidate.kind !== "updateCustomerTabItemQuantity" || nextMutation.kind !== "updateCustomerTabItemQuantity") {
      return false;
    }
    const candidatePayload = candidate.payload as { customerTabId?: string; lineId?: string };
    const nextPayload = nextMutation.payload as { customerTabId?: string; lineId?: string };
    return (
      candidate.entityType === nextMutation.entityType &&
      candidate.entityId === nextMutation.entityId &&
      candidatePayload.customerTabId === nextPayload.customerTabId &&
      candidatePayload.lineId === nextPayload.lineId
    );
  }

  function appendPendingOperationalMutation(previous: OperationalMutation[], mutation: OperationalMutation) {
    if (mutation.kind !== "updateCustomerTabItemQuantity" || "expectedQuantity" in mutation.payload) {
      return [...previous, mutation];
    }
    return [
      ...previous.filter(
        (candidate) =>
          candidate.status === "syncing" ||
          "expectedQuantity" in candidate.payload ||
          !isSameCustomerTabQuantityMutation(candidate, mutation)
      ),
      mutation
    ];
  }

  function getOperationalErrorMessage(error: unknown) {
    return error instanceof Error ? error.message : "Unable to sync this pending operation.";
  }

  function isOperationalBusinessConflict(error: unknown) {
    const code = error instanceof OperationalRpcError ? error.code : undefined;
    return code ? code === "42501" || !/^[A-Z0-9]{5}$/i.test(code) : false;
  }

  function getFirstChangedRowId(result: OperationalRpcCommitResult, collectionName: string) {
    const changedRows = result.changedRows ?? {};
    const collection = changedRows[collectionName];
    return Array.isArray(collection) && typeof collection[0] === "string" ? collection[0] : undefined;
  }

  function getCustomerTabLineIdReconciliation(mutation: OperationalMutation, result: OperationalRpcCommitResult) {
    if (mutation.kind !== "addCustomerTabItem") {
      return null;
    }
    const payload = mutation.payload as { customerTabId?: string; line?: CustomerTabItem };
    const localLineId = payload.line?.id;
    const serverLineId = getFirstChangedRowId(result, "customer_tab_items");
    if (!payload.customerTabId || !localLineId || !serverLineId || serverLineId === localLineId) {
      return null;
    }
    return {
      customerTabId: payload.customerTabId,
      localLineId,
      serverLineId
    };
  }

  function isCustomerTabLineReferenceMutation(
    mutation: OperationalMutation
  ): mutation is OperationalMutation & {
    kind: "updateCustomerTabItemQuantity" | "removeCustomerTabItem";
    payload: { customerTabId: string; lineId: string };
  } {
    return mutation.kind === "updateCustomerTabItemQuantity" || mutation.kind === "removeCustomerTabItem";
  }

  function rewriteCustomerTabLineReference(
    mutation: OperationalMutation,
    lineReconciliation: { customerTabId: string; localLineId: string; serverLineId: string }
  ): OperationalMutation {
    if (!isCustomerTabLineReferenceMutation(mutation)) {
      return mutation;
    }
    if (mutation.payload.customerTabId !== lineReconciliation.customerTabId ||
      mutation.payload.lineId !== lineReconciliation.localLineId) {
      return mutation;
    }
    return {
      ...mutation,
      payload: {
        ...mutation.payload,
        lineId: lineReconciliation.serverLineId
      }
    };
  }

  function reconcileOperationalRpcResult(
    source: AppData,
    mutation: OperationalMutation,
    result: OperationalRpcCommitResult
  ) {
    const identityReconciledSource = reconcileOperationalServerIdentity(
      source,
      mutation,
      result.changedRows
    );
    const lineReconciliation = getCustomerTabLineIdReconciliation(mutation, result);
    if (!lineReconciliation) {
      return identityReconciledSource;
    }
    const sourceTab = identityReconciledSource.customerTabs.find((tab) => tab.id === lineReconciliation.customerTabId);
    const sourceLine = sourceTab?.items.find((line) => line.id === lineReconciliation.localLineId);
    if (!sourceTab || !sourceLine) {
      return identityReconciledSource;
    }

    const nextAppData = cloneValue(identityReconciledSource);
    const tab = nextAppData.customerTabs.find((entry) => entry.id === lineReconciliation.customerTabId);
    if (!tab) {
      return identityReconciledSource;
    }
    const localLine = tab.items.find((line) => line.id === lineReconciliation.localLineId);
    const serverLine = tab.items.find((line) => line.id === lineReconciliation.serverLineId);
    if (!localLine) {
      return identityReconciledSource;
    }
    if (serverLine) {
      serverLine.quantity += localLine.quantity;
      tab.items = tab.items.filter((line) => line.id !== lineReconciliation.localLineId);
    } else {
      localLine.id = lineReconciliation.serverLineId;
    }
    return nextAppData;
  }

  const applyRemoteSnapshotWithPending = useCallback((snapshot: RemoteAppDataSnapshot, viewerId = activeUserIdRef.current) => {
    const sameVenue = snapshot.organizationId === displayedOrganizationRef.current;
    displayedOrganizationRef.current = snapshot.organizationId;
    const activePending = pendingOperationalMutationsRef.current.filter(
      (mutation) => mutation.status !== "conflict" && (mutation.id !== snapshot.sourceMutationId || hasPinnedOperationalCommand(mutation))
    );
    const normalizedRemoteData = normalizeAppDataCustomers({
      ...snapshot.appData,
      ...defaultRemoteDataGateway.getRecurringExpenseData?.(snapshot.organizationId),
      inventoryItems: sameVenue ? keepNewerInventoryRows(snapshot.appData.inventoryItems, appDataRef.current.inventoryItems) : snapshot.appData.inventoryItems
    });
    const rebased = rebasePendingMutations(normalizedRemoteData, activePending, { userId: viewerId, organizationId: snapshot.organizationId });
    const nextMutations = [
      ...rebased.pendingMutations,
      ...rebased.conflicts,
      ...pendingOperationalMutationsRef.current.filter((mutation) => mutation.status === "conflict")
    ];
    pendingOperationalMutationsRef.current = nextMutations;
    setPendingOperationalMutations(nextMutations);
    savePendingOperationalMutations(nextMutations);
    skipRemotePersistRef.current = true;
    appDataRef.current = rebased.appData;
    setAppData(rebased.appData);
    saveAppData(rebased.appData);
    remoteVersionRef.current = snapshot.version;
    setRemoteVersion(snapshot.version);
    if (snapshot.sourceEventId) {
      setLatestActivityEventId(snapshot.sourceEventId);
    }
    if (snapshot.refreshedSlices?.includes("stock_movements") ||
        (BACKEND_FEATURE_FLAGS.normalizedCatalogEdit && snapshot.refreshedSlices?.includes("catalog"))) {
      setInventoryReportRefreshSignal(previous => previous + 1);
    }
    if (snapshot.refreshedSlices?.some(slice =>
      slice === "bills" || slice === "expenses" || slice === "full_app_state"
    )) {
      setNormalizedReportRefreshSignal(previous => previous + 1);
    }
    if (snapshot.refreshedSlices?.includes("bills")) {
      setNormalizedBillRegisterRefreshSignal((previous) => previous + 1);
    }
    if (rebased.conflicts.length > 0) {
      setRemoteError(getOperationalConflictMessages(rebased.conflicts).join(" "));
    }
  }, []);

  useEffect(() => {
    setFullAppDataCacheEnabled(!backendConfigured);
    if (backendConfigured) {
      clearStoredAppData();
    }
  }, [backendConfigured]);

  useEffect(() => {
    appDataRef.current = appData;
  }, [appData]);

  useEffect(() => {
    remoteVersionRef.current = remoteVersion;
  }, [remoteVersion]);

  useEffect(() => {
    pendingOperationalMutationsRef.current = pendingOperationalMutations;
    savePendingOperationalMutations(pendingOperationalMutations);
  }, [pendingOperationalMutations]);

  useEffect(() => {
    if (!isHopMode || checkoutState?.mode !== "session" || !checkoutState.sessionId) {
      return;
    }
    const hoppedSession = appData.sessions.find((session) => session.id === checkoutState.sessionId);
    if (
      !hoppedSession ||
      hoppedSession.status !== "closed" ||
      (hoppedSession.closeDisposition !== "hopped" && !hoppedSession.closedBillId)
    ) {
      return;
    }
    if (pendingOperationalMutations.some((mutation) => mutation.hopRevision && mutation.entityId === hoppedSession.id && mutation.status !== "conflict")) return;
    const continuationConsumed =
      appData.sessions.some(
        (session) =>
          !isReleasedRejectedContinuationConsumer(session) &&
          session.continuedFromSessionIds?.includes(hoppedSession.id)
      ) ||
      appData.customerTabs.some(
        (tab) =>
          !isReleasedRejectedContinuationConsumer(tab) &&
          tab.continuedFromSessionIds?.includes(hoppedSession.id)
      );
    setManageSessionId((previous) => previous === hoppedSession.id ? null : previous);
    if (hoppedSession.closedBillId || continuationConsumed) {
      setCheckoutState(null);
      setIsHopMode(false);
      return;
    }
    setCheckoutState(null);
    setIsHopMode(false);
    setLastHoppedSessionId(hoppedSession.id);
    setPostHopContinuationMode("gaming");
    setPostHopCustomerLocked(true);
    setStartSessionDraft((previous) => ({
      ...previous,
      customerId: hoppedSession.customerId,
      customerName: hoppedSession.customerName ?? "",
      customerPhone: hoppedSession.customerPhone ?? ""
    }));
    setShowStartSessionModal(true);
  }, [appData.customerTabs, appData.sessions, checkoutState, isHopMode, pendingOperationalMutations, setLastHoppedSessionId]);

  // A billed local order may retain its historical continuation links even
  // when the cashier explicitly excluded one game from the final bill.
  const consumedHoppedSessionIds = useMemo(() => new Set(
    [...appData.sessions, ...appData.customerTabs]
      .filter(order => !isReleasedRejectedContinuationConsumer(order))
      .filter(order => backendConfigured || order.closeDisposition !== "billed" || !order.closedBillId)
      .flatMap(order => order.continuedFromSessionIds ?? [])
  ), [appData.sessions, appData.customerTabs, backendConfigured]);

  useEffect(() => {
    if (!lastHoppedSessionId) {
      return;
    }
    const continuationRecoverable = isHoppedSessionContinuationRecoverable(
      appData.sessions,
      appData.customerTabs,
      lastHoppedSessionId
    );
    const localSource = !backendConfigured && appData.sessions.find(session => session.id === lastHoppedSessionId);
    if (localSource && localSource.closeDisposition === "hopped" && !localSource.closedBillId &&
        !consumedHoppedSessionIds.has(localSource.id)) return;
    if (continuationRecoverable) {
      return;
    }
    const reconciledSessionId = lastHoppedSessionId;
    if (!hasHoppedSessionContinuationTerminalEvidence(
      appData.sessions,
      appData.customerTabs,
      reconciledSessionId
    )) {
      return;
    }
    const reconciliationTimer = window.setTimeout(() => {
      const latestAppData = appDataRef.current;
      if (!shouldClearHoppedSessionContinuation(
        lastHoppedSessionIdRef.current,
        reconciledSessionId,
        hasHoppedSessionContinuationTerminalEvidence(
          latestAppData.sessions,
          latestAppData.customerTabs,
          reconciledSessionId
        )
      )) {
        return;
      }
      setShowStartSessionModal(false);
      setLastHoppedSessionId(null);
      setPostHopContinuationMode("gaming");
      setPostHopCustomerLocked(true);
      setPostHopTabLinkDraft(null);
      setStartSessionDraft(createBlankStartSessionDraft());
    }, 0);
    return () => window.clearTimeout(reconciliationTimer);
  }, [appData.customerTabs, appData.sessions, lastHoppedSessionId, setLastHoppedSessionId, backendConfigured, consumedHoppedSessionIds]);

  useEffect(() => {
    const attentionMutations = pendingOperationalMutations.filter(
      (mutation) =>
        canViewPendingMutation(mutation, operationalViewer()) && (mutation.status === "failed" || mutation.status === "conflict") &&
        !mutation.acknowledgementRequired &&
        !alertedOperationalMutationIdsRef.current.has(mutation.id)
    );
    if (attentionMutations.length === 0) {
      return;
    }
    attentionMutations.forEach((mutation) => alertedOperationalMutationIdsRef.current.add(mutation.id));
    showLiveSyncAlert(`Live action could not sync:\n\n${attentionMutations.map(getOperationalAttentionMessage).join("\n\n")}`);
  }, [pendingOperationalMutations, activeUserId]);

  useAppSync({
    saveLocal: localStore ? value => localStore.commit(value, () => value === appDataRef.current, true) : undefined,
    backendConfigured,
    online,
    activeUserId,
    appData,
    remoteLoading,
    remoteReadOnly,
    remoteRestoreState,
    restoreRetrySignal,
    hasCachedAppData,
    remoteVersion,
    allowFullAppDataPersist: !BACKEND_FEATURE_FLAGS.normalizedBootstrap,
    skipRemotePersistRef,
    remoteSaveTimerRef,
    setAppData,
    setActiveUserId,
    setRemoteVersion,
    setRemoteLoading,
    setRemoteError,
    setRemoteSaving,
    setRemoteRestoreState,
    setRestoreRetrySignal,
    setActiveTab,
    applyRemoteSnapshot: applyRemoteSnapshotWithPending
  });

  useEffect(() => {
    if (online && activeUserId && backendConfigured && !remoteReadOnly) {
      scheduleOperationalSync(0);
    }
  }, [activeUserId, backendConfigured, online, remoteReadOnly, displayedVenue]); // eslint-disable-line react-hooks/exhaustive-deps

  // Resolve uncertain commands by reading their receipts, never by inventing
  // a new revision for a legacy command. Only clear after a current snapshot.
  const unresolvedCloseIds = hostedOrders && displayedVenue && activeUserId
    ? JSON.stringify(pendingOperationalMutations.filter(m => receiptQuery(m, displayedVenue, activeUserId)).map(m => m.id))
    : "[]";
  useEffect(() => {
    if (!activeUserId || !displayedVenue || !online || remoteReadOnly || unresolvedCloseIds === "[]") return;
    let cancelled = false;
    let running = false;
    let timer: number;
    let attempts = 0;
    const current = () => !cancelled && activeUserIdRef.current === activeUserId &&
      displayedOrganizationRef.current === displayedVenue;
    async function reconcile() {
      if (running || !current() || !navigator.onLine) return;
      running = true;
      window.clearTimeout(timer);
      try {
        const confirmed = new Set<string>();
        for (const entry of pendingOperationalMutationsRef.current) {
          const query = receiptQuery(entry, displayedVenue!, activeUserId!);
          if (!query || !current()) continue;
          const { data, error } = await getSupabaseClient().rpc("read_order_receipt",query);
          if (!error && data === true) confirmed.add(entry.id);
        }
        if (!current() || !confirmed.size) return;
        const snapshot = await defaultRemoteDataGateway.loadAppDataSnapshot();
        if (!current() || snapshot.organizationId !== displayedVenue) return;
        applyRemoteSnapshotWithPending(snapshot);
        updatePendingOperationalMutations(entries => entries.filter(entry =>
          !confirmed.has(entry.id) || !receiptQuery(entry,displayedVenue!,activeUserId!)));
        setLastOperationalSyncAt(new Date().toISOString());
      } catch {
        // Leave the durable command visible until its exact receipt is available.
      } finally {
        running = false;
        if (current() && ++attempts < 4) timer = window.setTimeout(reconcile, 1000 * 2 ** attempts);
      }
    }
    void reconcile();
    window.addEventListener("focus", reconcile);
    return () => { cancelled = true; window.clearTimeout(timer); window.removeEventListener("focus", reconcile); };
  }, [activeUserId, displayedVenue, online, remoteReadOnly, unresolvedCloseIds, applyRemoteSnapshotWithPending]);

  async function refreshRemoteState(options?: { keepUser?: boolean }) {
    const snapshot = await defaultRemoteDataGateway.loadAppDataSnapshot();
    skipRemotePersistRef.current = true;
    setAppData(normalizeAppDataCustomers(snapshot.appData));
    setRemoteVersion(snapshot.version);
    setRemoteRestoreState("ready");
    setRemoteError("");
    if (!options?.keepUser) {
      const profile = await fetchCurrentProfile();
      setActiveUserId(profile?.id ?? null);
    }
  }

  async function saveRemoteSnapshot(
    nextAppData: AppData,
    expectedVersion = remoteVersion,
    isRetry = false,
    actionLabel = "Blocking app data save"
  ) {
    if (!activeUserId) {
      return;
    }
    if (remoteReadOnly) {
      setRemoteError(remoteReadOnlyMessage);
      throw new Error(remoteReadOnlyMessage);
    }
    setRemoteSaving(true);
    try {
      const nextVersion = await defaultRemoteDataGateway.saveAppData(nextAppData, activeUserId, expectedVersion, {
        actionLabel: isRetry ? `${actionLabel} retry` : actionLabel,
        source: "blocking"
      });
      setRemoteVersion(nextVersion);
      setRemoteError("");
      setPendingRetryData(null);
    } catch (error) {
      await refreshRemoteState({ keepUser: true });
      const isVersionConflict =
        error instanceof Error && error.message.toLowerCase().includes("remote data changed");
      if (isVersionConflict && !isRetry) {
        setPendingRetryData(nextAppData);
        setRemoteError("Another device updated this data. Your changes were not saved.");
      } else {
        const message =
          isRetry
            ? "Could not save - please check the latest data and try again."
            : error instanceof Error
              ? error.message
              : "Remote data changed in another browser. Please retry after the latest data loads.";
        setRemoteError(message);
        setPendingRetryData(null);
      }
      throw error;
    } finally {
      setRemoteSaving(false);
    }
  }

  useEffect(() => {
    setBusinessDraft(appData.businessProfile);
  }, [appData.businessProfile]);

  // One-time migration: create session_reservation audit movements for items that were already in
  // open sessions before this feature shipped. Runs once per device via localStorage flag.
  useEffect(() => {
    if (!activeUserId) return;
    if (backendConfigured && BACKEND_FEATURE_FLAGS.normalizedBootstrap) return;
    const flagKey = "inv_reservation_migrated_v1";
    if (localStorage.getItem(flagKey)) return;
    const openSessions = appData.sessions.filter((s) => s.status !== "closed");
    if (openSessions.length === 0) {
      try {
        localStorage.setItem(flagKey, "1");
      } catch {
        // The migration flag is a best-effort local cache marker.
      }
      return;
    }
    mutateAppData((draft) => {
      const now = new Date().toISOString();
      for (const session of draft.sessions.filter((s) => s.status !== "closed")) {
        for (const sessionItem of session.items) {
          const inventoryEntry = draft.inventoryItems.find((e) => e.id === sessionItem.inventoryItemId);
          if (!inventoryEntry || inventoryEntry.isReusable) continue;
          const alreadyHasReservation = draft.stockMovements.some(
            (m) => m.type === "session_reservation" && m.itemId === sessionItem.inventoryItemId
              && m.reason?.includes(session.stationNameSnapshot)
          );
          if (alreadyHasReservation) continue;
          const qty = getLineStockQuantity(sessionItem);
          draft.stockMovements.push({
            id: createId("stock"),
            itemId: sessionItem.inventoryItemId,
            type: "session_reservation",
            quantity: -qty,
            reason: `Reserved for ${session.stationNameSnapshot} (migrated)`,
            createdAt: now,
            userId: activeUserId
          });
        }
      }
    });
    try {
      localStorage.setItem(flagKey, "1");
    } catch {
      // The migration flag is a best-effort local cache marker.
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeUserId]);

  useEffect(() => {
    const handleOnlineChange = () => setOnline(navigator.onLine);
    window.addEventListener("online", handleOnlineChange);
    window.addEventListener("offline", handleOnlineChange);
    return () => {
      window.removeEventListener("online", handleOnlineChange);
      window.removeEventListener("offline", handleOnlineChange);
    };
  }, []);

  const activeUser = appData.users.find((user) => user.id === activeUserId && user.active) ?? null;
  const appearance = useAppearance(activeUser?.id, displayedVenue);
  const { taxConfig, taxCatalogReady, taxCatalogError, refreshTaxCatalog, saveTaxCatalog } =
    useTaxCatalog(backendConfigured, activeUser?.id, displayedOrganizationRef.current);
  const inventoryTaxRevision = useRef(0);
  const printer = useReceiptPrinter(activeUser?.id);
  const activityFeedEnabled = !backendConfigured || BACKEND_FEATURE_FLAGS.activityFeed;
  const visibleTabs = useMemo(() => {
    if (!activeUser) return [];
    const roleTabs = tabsByRole[activeUser.role].filter(tab => tab.id !== "pos" || !backendConfigured || hostedOrders).filter((tab) => tab.id !== "activity" || activityFeedEnabled);
    if (!activeUser.tabPermissions?.length) return roleTabs;
    const roleIds = new Set(roleTabs.map((t) => t.id));
    const extras = ALL_TABS.filter((t) =>
      (t.id !== "pos" || !backendConfigured || hostedOrders) && (t.id !== "activity" || activityFeedEnabled)
      && activeUser.tabPermissions!.includes(t.id)
      && !roleIds.has(t.id)
    );
    return [...roleTabs, ...extras];
  }, [activeUser, activityFeedEnabled, backendConfigured, hostedOrders]);
  const canAccessTab = useCallback((tabId: TabId) => visibleTabs.some((tab) => tab.id === tabId), [visibleTabs]);
  const normalizedBillHistoryReadsEnabled = backendConfigured && BACKEND_FEATURE_FLAGS.normalizedBillHistoryReads;
  const normalizedCustomerSearchReadsEnabled = backendConfigured && BACKEND_FEATURE_FLAGS.normalizedCustomerSearchReads;
  const normalizedCustomerHistoryReadsEnabled = backendConfigured && (BACKEND_FEATURE_FLAGS.normalizedBootstrap || BACKEND_FEATURE_FLAGS.normalizedCustomerSearchReads);
  // The cached analytics RPC predates section discounts. Load the bounded
  // normalized report rows to compute category revenue for affected periods.
  const normalizedReportReadsEnabled = backendConfigured &&
    (BACKEND_FEATURE_FLAGS.normalizedReportReads || BACKEND_FEATURE_FLAGS.analyticsSummaryReads);
  const watchRecurringReport = normalizedReportReadsEnabled && online && activeTab === "reports" && canAccessTab("reports");
  useEffect(() => {
    const gateway = defaultRemoteDataGateway;
    if (!watchRecurringReport || !activeUserId || !displayedVenue || !gateway.reconcileRecurringReport) return;
    return watchVisibleRecurringReport(async signal => {
      const viewerMatches = () => activeUserIdRef.current === activeUserId && displayedOrganizationRef.current === displayedVenue;
      if (!viewerMatches()) return;
      const before = appDataRef.current;
      const checked = await gateway.reconcileRecurringReport!(displayedVenue, signal);
      if (!checked || signal.aborted || !viewerMatches()) return;
      const current = gateway.getRecurringExpenseData?.(displayedVenue) ?? checked;
      const data = appDataRef.current;
      const next = applyRecurringReportCheck(before, data, current);
      if (next === data) return;
      skipRemotePersistRef.current = true;
      appDataRef.current = next;
      setAppData(next);
    });
  }, [watchRecurringReport, activeUserId, displayedVenue]);
  const analyticsSummaryReadsEnabled = backendConfigured && BACKEND_FEATURE_FLAGS.analyticsSummaryReads;
  const inventoryReportReadsEnabled = backendConfigured && BACKEND_FEATURE_FLAGS.inventoryReportReads;
  const canEditInventory = activeUser?.role === "admin" || (hostedOrders && activeUser?.role === "manager");
  const canCreateExpenses = activeUser?.role === "admin" || activeUser?.role === "manager";
  const canDeleteExpenses = activeUser?.role === "admin";
  const canManageExpenseTemplates = activeUser?.role === "admin";
  const canEditSettings = activeUser?.role === "admin";
  const canManageUsers = activeUser?.role === "admin";
  const canVoidRefundBills = activeUser?.role === "admin";
  const canReplaceIssuedBills = activeUser?.role === "admin";
  const canSettlePendingBills = activeUser?.role === "admin" || activeUser?.role === "manager" || activeUser?.role === "receptionist";
  const canEditSessionTiming = activeUser?.role === "admin";
  const canEditSessionCustomerDetails = activeUser?.role === "admin" || activeUser?.role === "manager" || activeUser?.role === "receptionist"; // all roles: admin, manager, receptionist can edit customer details
  const isManagerReadOnly = activeUser?.role === "manager";
  const activityRefreshKey = `${remoteVersion}:${latestActivityEventId}:${appData.auditLogs[0]?.id ?? "none"}:${appData.auditLogs.length}`;
  const dashboardActivity = useActivityFeed({
    active: Boolean(activeUser && activeTab === "dashboard"),
    remoteEnabled: backendConfigured && BACKEND_FEATURE_FLAGS.activityFeed,
    pageSize: 10,
    auditLogs: appData.auditLogs,
    users: appData.users,
    refreshKey: activityRefreshKey
  });
  const detailedActivity = useActivityFeed({
    active: Boolean(activeUser && activeTab === "activity" && activityFeedEnabled),
    remoteEnabled: backendConfigured && BACKEND_FEATURE_FLAGS.activityFeed,
    filters: activityFilters,
    pageSize: 50,
    auditLogs: appData.auditLogs,
    users: appData.users,
    refreshKey: activityRefreshKey
  });
  const posGame = appData.sessions.find(s => s.id === posId && s.status !== "closed");
  const posFood = appData.customerTabs.find(t => t.id === posId && t.status === "open");
  const posOrder = posGame ?? posFood;
  const orderOwners = useMemo(() => {
    const owners = new Map<string, string>();
    for (const log of appData.auditLogs) {
      if (log.action !== "session_started" && log.action !== "customer_tab_opened") continue;
      const type = log.action === "session_started" ? "session" : "customer_tab";
      if (log.entityType !== type) continue;
      const key = type + "/" + log.entityId;
      // Inconsistent creation records cannot establish an initiator.
      const previous = owners.get(key);
      owners.set(key, previous === undefined || previous === log.userId ? log.userId : "");
    }
    return owners;
  }, [appData.auditLogs]);
  const posOwner = (record: PosOrder) =>
    hostedOrders ? record.orderOwnerId : orderOwners.get(("stationId" in record ? "session/" : "customer_tab/") + record.id);

  function canOperate(type: "session" | "customer_tab", id?: string) {
    if (hostedOrders) {
      const record = type === "session" ? appData.sessions.find(s => s.id === id) : appData.customerTabs.find(t => t.id === id);
      return Boolean(record && activeUser && !rejectionStatus(type, record.id) &&
        (activeUser.role !== "receptionist" || record.orderOwnerId === activeUser.id));
    }
    return backendConfigured || Boolean(activeUser && id && orderOwners.get(type + "/" + id) === activeUser.id);
  }
  function canEditOrder(record: PosOrder) {
    return canOperate("stationId" in record ? "session" : "customer_tab", record.id);
  }
  function ownsSources(ids: string[] = []) {
    return ids.every(id => canOperate("session", id));
  }
  const carriedOrders = (record: PosOrder) => "stationId" in record ? getUnbilledHoppedSessionsForSession(record) : getUnbilledHoppedSessionsForTab(record);
  const posDue = (record: PosOrder) => sumBy(
    getPendingBillsForCustomerDetails(record.customerId, record.customerName, record.customerPhone),
    bill => bill.amountDue
  );
  function posSessionEstimate(session: Session, endAt = session.endedAt) {
    const gross = getSessionLiveTotal(session, endAt);
    if (!requiresLtpResult(session) || session.ltpOutcome !== "won") return gross;
    const lines = getSessionCheckoutLines(session, getSessionChargeSummary(session, endAt));
    const discounts = applyLtpWinDiscounts(lines, {}, [session]);
    return gross - sumBy(Object.values(discounts), discount => discount?.value ?? 0);
  }
  const posTotal = (record: PosOrder) => ("stationId" in record ? getSessionLiveTotal(record, getFrozenEndAtForSession(record.id)) : getCustomerTabTotal(record)) +
    sumBy(carriedOrders(record), session => posSessionEstimate(session));
  const pageTitle =
    activeTab === "sale"
      ? "Consumables Tab"
      : visibleTabs.find((tab) => tab.id === activeTab)?.label ?? brand.name;
  const stations = [...appData.stations.filter((station) => station.active)].sort((a, b) =>
    (getActiveSessionForStation(b.id) ? 1 : 0) - (getActiveSessionForStation(a.id) ? 1 : 0)
  );
  const activeSessions = appData.sessions.filter((session) => session.status !== "closed");
  const openCustomerTabs = appData.customerTabs.filter((tab) => tab.status === "open");
  const visibleRejections = pendingOperationalMutations.filter(entry =>
    isScopedRejection(entry) && canViewPendingMutation(entry, operationalViewer()));
  function rejectionStatus(type: "session" | "customer_tab", id: string) {
    const pending = rejectionFor(visibleRejections, type, id);
    if (!pending) return;
    return pending.status === "failed" ? "Rejection unconfirmed. Check Live actions." : "Confirming rejection…";
  }
  const selectedTab = resolveCustomerTabWorkspaceSelection(openCustomerTabs, selectedCustomerTabId);
  const selectedCustomerTab = selectedTab && !rejectionStatus("customer_tab", selectedTab.id) ? selectedTab : null;
  // Build O(1) index maps so getBillBusinessDate is O(n) total, not O(n^2).
  const sessionById = new Map(appData.sessions.map((s) => [s.id, s]));
  const tabByBillId = new Map(
    appData.customerTabs.filter((t) => t.closedBillId).map((t) => [t.closedBillId!, t])
  );
  // Revenue is attributed to the business day of the session/tab start time,
  // not the bill issue time. Bills issued after midnight (before 7 AM) belong
  // to the previous business day.
  function getBillBusinessDate(bill: Bill): string {
    const session = bill.sessionId ? sessionById.get(bill.sessionId) : undefined;
    if (session) return toBusinessDayKey(session.startedAt);
    const tab = tabByBillId.get(bill.id);
    if (tab) return toBusinessDayKey(tab.createdAt);
    return toBusinessDayKey(bill.issuedAt);
  }
  // Precomputed map: billId -> business date key. Built once per render so
  // downstream consumers (BillRegisterPanel, topbar metric) don't re-derive it.
  const billBusinessDates: Record<string, string> = {};
  for (const bill of appData.bills) {
    billBusinessDates[bill.id] = getBillBusinessDate(bill);
  }
  const billPaymentBusinessDates: Record<string, string[]> = {};
  for (const payment of appData.payments) {
    const dates = billPaymentBusinessDates[payment.billId] ?? [];
    dates.push(toBusinessDayKey(payment.createdAt));
    billPaymentBusinessDates[payment.billId] = dates;
  }
  const currentBusinessDay = toBusinessDayKey(now);
  const resolvedReportRange = getReportRange(reportFilter, now);
  const reportFromDate = resolvedReportRange.from <= resolvedReportRange.to ? resolvedReportRange.from : resolvedReportRange.to;
  const reportToDate = resolvedReportRange.from <= resolvedReportRange.to ? resolvedReportRange.to : resolvedReportRange.from;
  const previousRange = getPreviousRange(reportFromDate, reportToDate);
  const normalizedReportQueryKey = useMemo(
    () =>
      JSON.stringify({
        fromDate: reportFromDate,
        toDate: reportToDate,
        previousFromDate: previousRange.from,
        previousToDate: previousRange.to,
        refresh: normalizedReportRefreshSignal
      }),
    [normalizedReportRefreshSignal, previousRange.from, previousRange.to, reportFromDate, reportToDate]
  );
  const resolvedInventoryReportRange = getInventoryReportRange(inventoryReportFilter, now);
  const inventoryReportFromDate = resolvedInventoryReportRange.from <= resolvedInventoryReportRange.to ? resolvedInventoryReportRange.from : resolvedInventoryReportRange.to;
  const inventoryReportToDate = resolvedInventoryReportRange.from <= resolvedInventoryReportRange.to ? resolvedInventoryReportRange.to : resolvedInventoryReportRange.from;
  const inventoryReportQueryKey = useMemo(
    () =>
      JSON.stringify({
        fromDate: inventoryReportFromDate,
        toDate: inventoryReportToDate,
        search: debouncedInventoryReportSearch.trim(),
        refresh: inventoryReportRefreshSignal
      }),
    [debouncedInventoryReportSearch, inventoryReportFromDate, inventoryReportRefreshSignal, inventoryReportToDate]
  );
  const inventoryReportDataReady =
    inventoryReportReadsEnabled &&
    inventoryReportSummaryState.loaded &&
    !inventoryReportSummaryState.error &&
    !!inventoryReportSummaryState.data &&
    inventoryReportSummaryState.dataQueryKey === inventoryReportQueryKey;
  function getInventoryReportModel() {
    if (inventoryReportDataReady) return inventoryReportSummaryState.data!;
    const report = buildInventoryReportModel(
      appData.inventoryItems,
      appData.stockMovements,
      appData.sessions,
      appData.customerTabs,
      appData.bills,
      inventoryReportFromDate,
      inventoryReportToDate
    );
    return filterInventoryReportModel(report, inventoryReportSearch);
  }
  const normalizedReportDataReady =
    normalizedReportReadsEnabled &&
    normalizedReportState.loaded &&
    !normalizedReportState.loading &&
    !normalizedReportState.error &&
    normalizedReportState.queryKey === normalizedReportQueryKey;
  const analyticsSummaryDataReady =
    analyticsSummaryReadsEnabled &&
    isAnalyticsSummaryDataReady(analyticsSummaryState, normalizedReportQueryKey);
  const analyticsSummaryData = analyticsSummaryDataReady ? analyticsSummaryState.data : null;
  const financialReportDataReady =
    (!analyticsSummaryReadsEnabled || analyticsSummaryDataReady) &&
    (!normalizedReportReadsEnabled || normalizedReportDataReady);
  const financialReportLoading =
    (analyticsSummaryReadsEnabled && analyticsSummaryState.loading) ||
    (normalizedReportReadsEnabled && normalizedReportState.loading);
  const financialReportError =
    (analyticsSummaryReadsEnabled ? analyticsSummaryState.error : "") ||
    (normalizedReportReadsEnabled ? normalizedReportState.error : "");
  const reportSourceBills = normalizedReportReadsEnabled ? normalizedReportState.bills : appData.bills;
  const reportSourcePayments = normalizedReportReadsEnabled ? normalizedReportState.payments : appData.payments;
  const reportSourceExpenses = normalizedReportReadsEnabled ? normalizedReportState.expenses : appData.expenses;
  const reportBillBusinessDates = normalizedReportReadsEnabled ? normalizedReportState.billBusinessDates : billBusinessDates;
  const filteredBills = reportSourceBills.filter((bill) => {
    const billDate = reportBillBusinessDates[bill.id] ?? toBusinessDayKey(bill.issuedAt);
    return billDate >= reportFromDate && billDate <= reportToDate;
  });
  const filteredExpenses = reportSourceExpenses.filter((expense) => {
    const expenseDate = toLocalDateKey(expense.spentAt);
    return expenseDate >= reportFromDate && expenseDate <= reportToDate;
  });
  const dashboardRevenueCountedPayments = getRevenueCountedPayments(appData.bills, appData.payments);
  const reportRevenueCountedPayments = getRevenueCountedPayments(reportSourceBills, reportSourcePayments);
  const filteredRevenuePayments = filterPaymentsByBusinessDate(reportRevenueCountedPayments, reportFromDate, reportToDate);
  const expenseCategoryOptions = Array.from(
    new Set([
      ...DEFAULT_EXPENSE_CATEGORIES,
      ...reportSourceExpenses.map((expense) => expense.category),
      ...appData.expenseTemplates.map((template) => template.category),
      expenseForm.category,
      expenseTemplateForm.category
    ].filter(Boolean))
  );
  const currentDateLabel = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium" }).format(new Date(now));
  const reportRows: ReportRow[] = filteredBills.map((bill) => ({
    billNumber: bill.billNumber,
    date: formatDateTime(bill.issuedAt),
    station:
      (bill.stationId && appData.stations.find((station) => station.id === bill.stationId)?.name) ||
      (bill.customerName ? "Customer tab" : "Counter sale"),
    customer: bill.customerName || "Walk-in",
    paymentMode: bill.paymentMode,
    total: bill.total,
    status: bill.status
  }));
  const inventoryCategoryOptions = Array.from(
    new Set([
      ...DEFAULT_INVENTORY_CATEGORIES,
      ...appData.inventoryCategories,
      ...appData.inventoryItems.map((item) => item.category),
      itemForm.category
    ].filter(Boolean))
  );
  const arcadeInventoryItems = appData.inventoryItems.filter(
    (item) => item.active && item.category === "Arcade"
  );
  const sellableInventoryOptions = useMemo(
    () => getSellableInventoryOptions(appData.inventoryItems),
    [appData.inventoryItems]
  );
  const sellableOptionById = useMemo(
    () => new Map(sellableInventoryOptions.map((option) => [option.id, option])),
    [sellableInventoryOptions]
  );
  const defaultArcadeInventoryItem = arcadeInventoryItems[0] ?? null;
  const profileScope = JSON.stringify([activeUserId, displayedVenue, normalizedCustomerHistoryRefreshSignal]);
  const normalizedCustomerHistoryReady =
    normalizedCustomerHistoryReadsEnabled && normalizedCustomerHistoryState.scope === profileScope && normalizedCustomerHistoryState.loaded && !normalizedCustomerHistoryState.error;
  const customerAnalyticsCustomers = normalizedCustomerHistoryReadsEnabled
    ? normalizedCustomerHistoryState.customers
    : appData.customers;
  const customerAnalyticsBills = normalizedCustomerHistoryReadsEnabled
    ? normalizedCustomerHistoryState.bills
    : appData.bills;
  const activeFinancialBills = customerAnalyticsBills.filter((bill) => bill.status === "issued" || bill.status === "pending");

  const customerAnalytics = (() => {
    const statsMap = new Map<
      string,
      {
        customer: Customer;
        bills: ProfileBill[];
        totalSpend: number;
        visitCount: number;
        lastVisitAt: string;
        favoriteStationName?: string;
      }
    >();
    const stationTotals = new Map<string, { name: string; count: number }>();
    const hourTotals = new Map<number, number>();
    const weekdayTotals = new Map<number, number>();

    function getBillVisitAt(bill: ProfileBill) {
      if (normalizedCustomerHistoryReadsEnabled) {
        return normalizedCustomerHistoryState.billVisitAt[bill.id] ?? bill.issuedAt;
      }
      const linkedSession = bill.sessionId
        ? appData.sessions.find((session) => session.id === bill.sessionId)
        : undefined;
      if (linkedSession?.startedAt) {
        return linkedSession.startedAt;
      }
      const linkedTab = appData.customerTabs.find((tab) => tab.closedBillId === bill.id);
      if (linkedTab?.createdAt) {
        return linkedTab.createdAt;
      }
      return bill.issuedAt;
    }

    for (const customer of customerAnalyticsCustomers) {
      statsMap.set(customer.id, {
        customer,
        bills: [],
        totalSpend: 0,
        visitCount: 0,
        lastVisitAt: customer.lastVisitAt,
        favoriteStationName: undefined
      });
    }

    for (const bill of activeFinancialBills) {
      if (!bill.customerId) {
        continue;
      }
      const current = statsMap.get(bill.customerId);
      if (!current) continue;
      const visitAt = getBillVisitAt(bill);
      current.bills.push(bill);
      current.totalSpend += bill.amountPaid;
      current.visitCount += 1;
      if (new Date(visitAt).getTime() > new Date(current.lastVisitAt).getTime()) {
        current.lastVisitAt = visitAt;
      }
      if (bill.stationId) {
        const stationName =
          appData.stations.find((station) => station.id === bill.stationId)?.name ??
          "Unknown station";
        const existingStation = stationTotals.get(stationName) ?? { name: stationName, count: 0 };
        existingStation.count += 1;
        stationTotals.set(stationName, existingStation);
      }
      const visitDate = new Date(visitAt);
      hourTotals.set(visitDate.getHours(), (hourTotals.get(visitDate.getHours()) ?? 0) + 1);
      weekdayTotals.set(visitDate.getDay(), (weekdayTotals.get(visitDate.getDay()) ?? 0) + 1);

    }

    for (const stats of statsMap.values()) {
      const stationCounts = new Map<string, number>();
      for (const bill of stats.bills) {
        const stationName =
          (bill.stationId && appData.stations.find((station) => station.id === bill.stationId)?.name) ||
          "Consumables Tab";
        stationCounts.set(stationName, (stationCounts.get(stationName) ?? 0) + 1);
      }
      stats.favoriteStationName = Array.from(stationCounts.entries()).sort((left, right) => right[1] - left[1])[0]?.[0];
    }

    const stats = Array.from(statsMap.values()).sort(
      (left, right) => new Date(right.lastVisitAt).getTime() - new Date(left.lastVisitAt).getTime()
    );
    const repeatCustomers = stats.filter((entry) => entry.visitCount > 1);
    const totalSpend = sumBy(stats, (entry) => entry.totalSpend);
    const nowDate = new Date(now);
    const thirtyDaysAgo = new Date(nowDate);
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    const topSpend = [...stats].filter((entry) => entry.totalSpend > 0).sort((left, right) => right.totalSpend - left.totalSpend)[0];
    const topVisits = [...stats].filter((entry) => entry.visitCount > 0).sort((left, right) => right.visitCount - left.visitCount)[0];
    const recentHighValueCustomers = [...stats]
      .filter((entry) => entry.totalSpend > 0)
      .sort((left, right) => right.totalSpend - left.totalSpend)
      .slice(0, 5);
    const atRiskCustomers = stats.filter(
      (entry) => entry.visitCount > 1 && new Date(entry.lastVisitAt).getTime() < thirtyDaysAgo.getTime()
    );
    const peakHourEntry = Array.from(hourTotals.entries()).sort((left, right) => right[1] - left[1])[0];
    const peakWeekdayEntry = Array.from(weekdayTotals.entries()).sort((left, right) => right[1] - left[1])[0];
    const mostPlayedStation = Array.from(stationTotals.values()).sort((left, right) => right.count - left.count)[0];

    return {
      stats,
      topSpend,
      topVisits,
      totalProfiles: customerAnalyticsCustomers.length,
      repeatCustomersCount: repeatCustomers.length,
      repeatRate: stats.length ? (repeatCustomers.length / stats.length) * 100 : 0,
      averageSpendPerCustomer: customerAnalyticsCustomers.length ? totalSpend / customerAnalyticsCustomers.length : 0,
      oneTimeCustomersCount: stats.filter((entry) => entry.visitCount === 1).length,
      activeCustomersCount: stats.filter(
        (entry) => new Date(entry.lastVisitAt).getTime() >= thirtyDaysAgo.getTime()
      ).length,
      mostPlayedStation: mostPlayedStation?.name,
      peakHourLabel:
        peakHourEntry !== undefined
          ? new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit" }).format(
              new Date(2026, 0, 1, peakHourEntry[0], 0, 0)
            )
          : "No data",
      peakWeekdayLabel:
        peakWeekdayEntry !== undefined
          ? new Intl.DateTimeFormat("en-IN", { weekday: "long" }).format(new Date(2026, 0, 4 + peakWeekdayEntry[0]))
          : "No data",
      recentHighValueCustomers,
      atRiskCustomers
    };
  })();
  const selectedCustomerProfile =
    (selectedCustomerProfileId
      ? customerAnalyticsCustomers.find((customer) => customer.id === selectedCustomerProfileId)
      : undefined) ??
    customerAnalytics.stats[0]?.customer ??
    null;
  const selectedCustomerProfileStats =
    (selectedCustomerProfile
      ? customerAnalytics.stats.find((entry) => entry.customer.id === selectedCustomerProfile.id)
      : undefined) ?? null;
  const filteredCustomerProfiles = [...customerAnalytics.stats]
    .filter((entry) => {
      const searchValue = customerProfileSearch.trim().toLowerCase();
      if (!searchValue) {
        return true;
      }
      return (
        entry.customer.name.toLowerCase().includes(searchValue) ||
        (entry.customer.phone ?? "").toLowerCase().includes(searchValue)
      );
    })
    .sort((left, right) => {
      if (customerProfileSort === "total_spend") {
        return right.totalSpend - left.totalSpend;
      }
      if (customerProfileSort === "visit_count") {
        return right.visitCount - left.visitCount;
      }
      return new Date(right.lastVisitAt).getTime() - new Date(left.lastVisitAt).getTime();
    });

  useEffect(() => {
    if (selectedCustomerTabId && !openCustomerTabs.some((tab) => tab.id === selectedCustomerTabId)) {
      setSelectedCustomerTabId(openCustomerTabs.length === 1 ? openCustomerTabs[0].id : null);
    }
    if (!selectedCustomerTabId && openCustomerTabs.length === 1) {
      setSelectedCustomerTabId(openCustomerTabs[0].id);
    }
  }, [openCustomerTabs, selectedCustomerTabId]);

  useEffect(() => {
    setSelectedCustomerProfileId(null);
    setCustomerProfileSearch("");
    setEditCustomerProfileDraft(null);
  }, [activeUserId, displayedVenue]);

  useEffect(() => {
    if (normalizedCustomerHistoryReadsEnabled && !normalizedCustomerHistoryReady) return;
    if (selectedCustomerProfileId && !customerAnalyticsCustomers.some((customer) => customer.id === selectedCustomerProfileId)) {
      setSelectedCustomerProfileId(customerAnalytics.stats[0]?.customer.id ?? null);
      return;
    }
    if (!selectedCustomerProfileId && customerAnalytics.stats[0]) {
      setSelectedCustomerProfileId(customerAnalytics.stats[0].customer.id);
    }
  }, [customerAnalyticsCustomers, customerAnalytics.stats, selectedCustomerProfileId, normalizedCustomerHistoryReadsEnabled, normalizedCustomerHistoryReady]);

  useEffect(() => {
    if (!activeUser) {
      return;
    }
    if (!canAccessTab(activeTab)) {
      setActiveTab(visibleTabs[0]?.id ?? "dashboard");
    }
  }, [activeTab, activeUser, canAccessTab, visibleTabs]);

  const normalizedBillRegisterQueryKey = useMemo(
    () => JSON.stringify(normalizedBillRegisterQuery),
    [normalizedBillRegisterQuery]
  );
  const normalizedBillRegisterQueryKeyRef = useRef(normalizedBillRegisterQueryKey);
  const normalizedBillRegisterGenerationRef = useRef(0);
  normalizedBillRegisterQueryKeyRef.current = normalizedBillRegisterQueryKey;
  const handleNormalizedBillRegisterQueryChange = useCallback((query: BillRegisterServerQuery) => {
    const nextKey = JSON.stringify(query);
    setNormalizedBillRegisterQuery((previous) => (JSON.stringify(previous) === nextKey ? previous : query));
  }, []);

  const hydrateNormalizedBillRegisterPage = useCallback((page: { bills: Bill[]; payments: Payment[] }) => {
    skipRemotePersistRef.current = true;
    setAppData((previous) => mergeNormalizedAppDataOverlay(previous, {
      bills: page.bills,
      payments: page.payments
    }));
  }, []);

  useEffect(() => {
    if (!normalizedCustomerHistoryReadsEnabled || activeTab !== "customers" || !activeUserId || !canAccessTab("customers")) {
      return;
    }
    if (hostedOrders && !displayedVenue) return;
    const controller = new AbortController();
    setNormalizedCustomerHistoryState({ ...createEmptyNormalizedCustomerHistoryState(), loading: true });
    runQaControlledNormalizedRead("customers", async () => {
      if (hostedOrders && displayedVenue) return loadProfileSnapshot(displayedVenue, controller.signal);
      return loadNormalizedCustomerHistoryData();
    })
      .then((data) => {
        if (!controller.signal.aborted) setNormalizedCustomerHistoryState({ ...data, scope: profileScope, loading: false, error: "", loaded: true });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setNormalizedCustomerHistoryState({
            ...createEmptyNormalizedCustomerHistoryState(),
            error: error instanceof Error ? error.message : "Unable to load normalized customer history."
          });
        }
      });
    return () => controller.abort();
  }, [activeTab, activeUserId, canAccessTab, normalizedCustomerHistoryReadsEnabled, normalizedCustomerHistoryRefreshSignal, hostedOrders, displayedVenue, profileScope]);

  useEffect(() => {
    if (!normalizedCustomerSearchReadsEnabled || !activeUserId) {
      return;
    }

    const query = customerSuggestionQuery.trim();
    if (!query) {
      setNormalizedCustomerSearchState(createEmptyNormalizedCustomerSearchState());
      return;
    }

    let cancelled = false;
    setNormalizedCustomerSearchState((previous) => ({
      ...previous,
      query,
      loading: true,
      error: ""
    }));

    const timeoutId = window.setTimeout(() => {
      loadNormalizedCustomerSearch({
        search: query,
        limit: CUSTOMER_SEARCH_PAGE_SIZE
      })
        .then((customers) => {
          if (cancelled) {
            return;
          }
          setNormalizedCustomerSearchState({
            query,
            customers,
            loading: false,
            error: ""
          });
        })
        .catch((error: unknown) => {
          if (cancelled) {
            return;
          }
          setNormalizedCustomerSearchState({
            query,
            customers: [],
            loading: false,
            error: error instanceof Error ? error.message : "Unable to search normalized customers."
          });
        });
    }, CUSTOMER_SEARCH_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
    };
  }, [activeUserId, customerSuggestionQuery, normalizedCustomerSearchReadsEnabled]);

  const customerAutocompleteSuggestions = useMemo<CustomerAutocompleteSuggestionProps | undefined>(() => {
    if (!normalizedCustomerSearchReadsEnabled) {
      return undefined;
    }
    return {
      serverSuggestionsEnabled: true,
      suggestionCustomers: normalizedCustomerSearchState.error ? undefined : normalizedCustomerSearchState.customers,
      suggestionQuery: normalizedCustomerSearchState.query,
      suggestionsLoading: normalizedCustomerSearchState.loading,
      suggestionsError: normalizedCustomerSearchState.error,
      onSuggestionQueryChange: setCustomerSuggestionQuery
    };
  }, [normalizedCustomerSearchReadsEnabled, normalizedCustomerSearchState]);

  useEffect(() => {
    if (!analyticsSummaryReadsEnabled || activeTab !== "reports" || !activeUserId || !canAccessTab("reports")) {
      return;
    }

    const controller = new AbortController();
    setAnalyticsSummaryState((previous) => ({
      ...previous,
      loading: true,
      error: "",
      queryKey: normalizedReportQueryKey
    }));

    runQaControlledNormalizedRead("reports", () => loadAnalyticsSummaryData({
      signal: controller.signal,
      fromDate: reportFromDate,
      toDate: reportToDate,
      previousFromDate: previousRange.from,
      previousToDate: previousRange.to
    }))
      .then((data) => {
        if (controller.signal.aborted) {
          return;
        }
        setAnalyticsSummaryState({
          data,
          loading: false,
          error: "",
          loaded: true,
          queryKey: normalizedReportQueryKey,
          dataQueryKey: normalizedReportQueryKey
        });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        setAnalyticsSummaryState((previous) => ({
          ...previous,
          loading: false,
          error: error instanceof Error ? error.message : "Unable to load analytics summary data.",
          loaded: previous.loaded,
          queryKey: previous.queryKey,
          dataQueryKey: previous.dataQueryKey
        }));
      });

    return () => {
      controller.abort();
    };
  }, [
    activeTab,
    activeUserId,
    analyticsSummaryReadsEnabled,
    canAccessTab,
    normalizedReportQueryKey,
    normalizedReportRefreshSignal,
    previousRange.from,
    previousRange.to,
    reportFromDate,
    reportToDate
  ]);

  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      setDebouncedInventoryReportSearch(inventoryReportSearch.trim());
    }, 180);
    return () => window.clearTimeout(timeoutId);
  }, [inventoryReportSearch]);

  useEffect(() => {
    if (
      !inventoryReportReadsEnabled ||
      activeTab !== "inventory" ||
      activeInventoryPanelView !== "report" ||
      !activeUserId ||
      !canAccessTab("inventory")
    ) {
      return;
    }

    let cancelled = false;
    setInventoryReportSummaryState((previous) => ({
      ...previous,
      loading: true,
      error: "",
      queryKey: inventoryReportQueryKey
    }));

    runQaControlledNormalizedRead("inventory", () => loadInventoryReportSummaryData({
      fromDate: inventoryReportFromDate,
      toDate: inventoryReportToDate,
      searchQuery: debouncedInventoryReportSearch
    }))
      .then((data) => {
        if (cancelled) {
          return;
        }
        setInventoryReportSummaryState({
          data,
          loading: false,
          error: "",
          loaded: true,
          queryKey: inventoryReportQueryKey,
          dataQueryKey: inventoryReportQueryKey
        });
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        setInventoryReportSummaryState((previous) => ({
          ...previous,
          loading: false,
          error: error instanceof Error ? error.message : "Unable to load inventory report data.",
          loaded: previous.loaded,
          queryKey: previous.queryKey,
          dataQueryKey: previous.dataQueryKey
        }));
      });

    return () => {
      cancelled = true;
    };
  }, [
    activeInventoryPanelView,
    activeTab,
    activeUserId,
    canAccessTab,
    debouncedInventoryReportSearch,
    inventoryReportFromDate,
    inventoryReportQueryKey,
    inventoryReportReadsEnabled,
    inventoryReportToDate
  ]);

  useEffect(() => {
    if (
      !normalizedReportReadsEnabled ||
      activeTab !== "reports" ||
      !activeUserId ||
      !canAccessTab("reports")
    ) {
      return;
    }

    let cancelled = false;
    setNormalizedReportState((previous) => ({
      ...previous,
      loading: true,
      error: "",
      queryKey: normalizedReportQueryKey
    }));

    runQaControlledNormalizedRead("reports", () => loadNormalizedReportData({
      fromDate: reportFromDate,
      toDate: reportToDate,
      previousFromDate: previousRange.from,
      previousToDate: previousRange.to
    }))
      .then((data) => {
        if (cancelled) {
          return;
        }
        setNormalizedReportState({
          ...data,
          loading: false,
          error: "",
          loaded: true,
          queryKey: normalizedReportQueryKey
        });
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        setNormalizedReportState((previous) => ({
          ...previous,
          loading: false,
          error: error instanceof Error ? error.message : "Unable to load normalized report data.",
          loaded: false,
          queryKey: normalizedReportQueryKey
        }));
      });

    return () => {
      cancelled = true;
    };
  }, [
    activeTab,
    activeUserId,
    canAccessTab,
    normalizedReportReadsEnabled,
    normalizedReportQueryKey,
    normalizedReportRefreshSignal,
    previousRange.from,
    previousRange.to,
    reportFromDate,
    reportToDate
  ]);

  const refreshNormalizedReport = useCallback(() => {
    setNormalizedReportState((previous) => ({
      ...previous,
      loaded: false,
      queryKey: `${previous.queryKey}:refresh:${Date.now()}`
    }));
    setAnalyticsSummaryState((previous) => ({
      ...previous,
      queryKey: `${previous.queryKey}:refresh:${Date.now()}`
    }));
    setNormalizedReportRefreshSignal((previous) => previous + 1);
  }, []);

  const refreshInventoryReport = useCallback(() => {
    setInventoryReportSummaryState((previous) => ({
      ...previous,
      queryKey: `${previous.queryKey}:refresh:${Date.now()}`
    }));
    setInventoryReportRefreshSignal((previous) => previous + 1);
  }, []);

  useEffect(() => {
    if (!normalizedBillHistoryReadsEnabled || activeTab !== "bills" || !activeUserId || !canAccessTab("bills")) {
      return;
    }
    let cancelled = false;
    const requestGeneration = ++normalizedBillRegisterGenerationRef.current;
    setNormalizedBillRegisterState((previous) => ({
      ...previous,
      loading: true,
      loadingMore: false,
      error: "",
      queryKey: normalizedBillRegisterQueryKey
    }));

    runQaControlledNormalizedRead("bill-history", () => loadNormalizedBillRegisterPage({
      ...normalizedBillRegisterQuery,
      limit: BILL_REGISTER_PAGE_SIZE
    }))
      .then((page) => {
        if (cancelled || normalizedBillRegisterGenerationRef.current !== requestGeneration) {
          return;
        }
        hydrateNormalizedBillRegisterPage(page);
        setNormalizedBillRegisterState({
          bills: page.bills,
          relatedBills: page.relatedBills,
          payments: page.payments,
          nextCursor: page.nextCursor,
          hasMore: page.hasMore,
          loading: false,
          loadingMore: false,
          error: "",
          loaded: true,
          queryKey: normalizedBillRegisterQueryKey
        });
      })
      .catch((error: unknown) => {
        if (cancelled || normalizedBillRegisterGenerationRef.current !== requestGeneration) {
          return;
        }
        setNormalizedBillRegisterState((previous) => ({
          ...previous,
          bills: previous.loaded ? previous.bills : [],
          relatedBills: previous.loaded ? previous.relatedBills : [],
          payments: previous.loaded ? previous.payments : [],
          nextCursor: previous.loaded ? previous.nextCursor : undefined,
          hasMore: previous.loaded ? previous.hasMore : false,
          loading: false,
          loadingMore: false,
          error: error instanceof Error ? error.message : "Unable to load normalized bill history.",
          loaded: previous.loaded,
          queryKey: normalizedBillRegisterQueryKey
        }));
      });

    return () => {
      cancelled = true;
    };
  }, [
    activeTab,
    activeUserId,
    canAccessTab,
    normalizedBillHistoryReadsEnabled,
    normalizedBillRegisterQuery,
    normalizedBillRegisterQueryKey,
    normalizedBillRegisterRefreshSignal,
    hydrateNormalizedBillRegisterPage
  ]);

  const loadMoreNormalizedBillRegister = useCallback(() => {
    if (
      !normalizedBillHistoryReadsEnabled ||
      !normalizedBillRegisterState.nextCursor ||
      normalizedBillRegisterState.loading ||
      normalizedBillRegisterState.loadingMore
    ) {
      return;
    }
    const cursor = normalizedBillRegisterState.nextCursor;
    const requestedQueryKey = normalizedBillRegisterQueryKey;
    const requestedGeneration = normalizedBillRegisterGenerationRef.current;
    setNormalizedBillRegisterState((previous) => ({ ...previous, loadingMore: true, error: "" }));
    runQaControlledNormalizedRead("bill-history", () => loadNormalizedBillRegisterPage({
      ...normalizedBillRegisterQuery,
      cursor,
      limit: BILL_REGISTER_PAGE_SIZE
    }))
      .then((page) => {
        if (
          normalizedBillRegisterQueryKeyRef.current !== requestedQueryKey ||
          normalizedBillRegisterGenerationRef.current !== requestedGeneration
        ) {
          return;
        }
        hydrateNormalizedBillRegisterPage(page);
        setNormalizedBillRegisterState((previous) => {
          if (previous.queryKey !== requestedQueryKey) {
            return previous;
          }
          return {
            ...previous,
            bills: mergeBillsById(page.bills, previous.bills),
            relatedBills: mergeBillsById(page.relatedBills, previous.relatedBills),
            payments: mergePaymentsById(page.payments, previous.payments),
            nextCursor: page.nextCursor,
            hasMore: page.hasMore,
            loading: false,
            loadingMore: false,
            error: "",
            loaded: true,
            queryKey: requestedQueryKey
          };
        });
      })
      .catch((error: unknown) => {
        if (
          normalizedBillRegisterQueryKeyRef.current !== requestedQueryKey ||
          normalizedBillRegisterGenerationRef.current !== requestedGeneration
        ) {
          return;
        }
        setNormalizedBillRegisterState((previous) => {
          if (previous.queryKey !== requestedQueryKey) {
            return previous;
          }
          return {
            ...previous,
            loadingMore: false,
            error: error instanceof Error ? error.message : "Unable to load more normalized bill history."
          };
        });
      });
  }, [
    normalizedBillHistoryReadsEnabled,
    normalizedBillRegisterQuery,
    normalizedBillRegisterQueryKey,
    normalizedBillRegisterState.loading,
    normalizedBillRegisterState.loadingMore,
    normalizedBillRegisterState.nextCursor,
    hydrateNormalizedBillRegisterPage
  ]);

  const refreshNormalizedBillRegister = useCallback(() => {
    normalizedBillRegisterGenerationRef.current += 1;
    setNormalizedBillRegisterState((previous) => ({
      ...previous,
      queryKey: `${previous.queryKey}:refresh:${Date.now()}`
    }));
    setNormalizedBillRegisterRefreshSignal((previous) => previous + 1);
  }, []);

  function mutateAppData(mutator: (draft: AppData) => void) {
    setAppData((previous) => {
      const next = cloneValue(previous);
      mutator(next);
      return next;
    });
  }

  async function runBlockingAction<T>(label: string, action: () => Promise<T>) {
    setBlockingActionLabel(label);
    try {
      return await action();
    } finally {
      setBlockingActionLabel(null);
    }
  }

  async function commitAppDataChange(
    label: string,
    mutator: (draft: AppData) => void | false,
    onSuccess?: (nextAppData: AppData) => void,
    taxAssignment?: InventoryTaxAssignment
  ) {
    if (backendConfigured && !guardRemoteWrite()) {
      return false;
    }
    const nextAppData = cloneValue(appData);
    const result = mutator(nextAppData);
    if (result === false) {
      return false;
    }
    try {
      await runBlockingAction(label, async () => {
        let handledByAdminDataRpc = false;
        if (backendConfigured && defaultRemoteDataGateway.commitAdminDataChange) {
          const patch = buildAdminDataChangePatch({
            baseAppData: appData,
            nextAppData,
            baseVersion: remoteVersionRef.current,
            createdAt: new Date().toISOString(),
            userId: activeUser?.id ?? activeUserId ?? "",
            mutationId: createId("admin-change"),
            actionLabel: label
          });
          if (taxAssignment) patch.taxAssignment = taxAssignment;
          const hasAdminPatchChanges = adminDataChangePatchHasChanges(patch);
          const hasUnsupportedChanges = adminDataChangePatchHasUnsupportedChanges(appData, nextAppData);
          if (hasAdminPatchChanges && !hasUnsupportedChanges) {
            const commitResult = await defaultRemoteDataGateway.commitAdminDataChange(patch);
            const nextVersion = commitResult.appStateVersion ?? remoteVersionRef.current + 1;
            remoteVersionRef.current = nextVersion;
            setRemoteVersion(nextVersion);
            setRemoteError("");
            setPendingRetryData(null);
            handledByAdminDataRpc = true;
          } else if (!hasAdminPatchChanges && !hasUnsupportedChanges) {
            handledByAdminDataRpc = true;
          }
          if (handledByAdminDataRpc) {
            Object.assign(nextAppData, reconcileLegacyRecurringPatch(appData, appDataRef.current, patch));
            skipRemotePersistRef.current = true;
          }
        }
        if (backendConfigured && !handledByAdminDataRpc) {
          if (taxAssignment) throw new Error("The shared tax catalog requires the normalized inventory writer.");
          await saveRemoteSnapshot(nextAppData, remoteVersion, false, label);
          skipRemotePersistRef.current = true;
        }
        if (taxAssignment) {
          if (backendConfigured) void refreshTaxCatalog().catch(() => {});
          else await saveTaxCatalog({ ...taxConfig, revision: taxAssignment.revision, assignments: { ...taxConfig.assignments, [taxAssignment.itemId]: taxAssignment.categoryId } });
        }
        const committed = normalizeAppDataCustomers(nextAppData);
        if (localStore) await localStore.commit(committed, () => appDataRef.current === appData);
        appDataRef.current = committed;
        setAppData(committed);
        onSuccess?.(nextAppData);
      });
      return true;
    } catch (error) {
      setRemoteError(error instanceof Error ? error.message : "Unable to save changes.");
      return false;
    }
  }

  function hasPendingOperationalForSession(sessionId?: string) {
    return hasPendingOperationalMutationForEntity(pendingOperationalMutations, "session", sessionId, operationalViewer());
  }

  function hasPendingOperationalForCustomerTab(customerTabId?: string) {
    return hasPendingOperationalMutationForEntity(pendingOperationalMutations, "customer_tab", customerTabId, operationalViewer());
  }

  const inFlightPayments = useRef(new Set<string>());
  const [paymentCheck, requestPaymentCheck] = useState(0);
  const [paymentNotice, setPaymentNotice] = useState("");
  const currentOperator = () => activeUserIdRef.current === activeUserId &&
    displayedOrganizationRef.current === displayedVenue;
  useEffect(() => {
    setPaymentNotice("");
    if (!hostedOrders || !activeUserId || !displayedVenue || !online) return;
    let cancelled = false;
    let timer: number | undefined;
    const current = () => !cancelled && currentOperator();
    let delay = 3000;
    async function verify() {
      if (!current()) return;
      const unresolved: string[] = [];
      let notice = "";
      try {
        const intents = financialIntents(localStorage, displayedVenue!, activeUserId!);
        for (const intent of intents) {
          if (!current()) return;
          if (inFlightPayments.current.has(intent.id)) { unresolved.push(intent.id); continue; }
          try {
            const row = await lookupFinancialMutationResult({client:getSupabaseClient(), organizationId:intent.venue,
              mutationId:intent.id, mutationKind:intent.kind});
            if (!current()) return;
            if (!row) { unresolved.push(intent.id); continue; }
            const query = verifiedFinancialRows(intent, row);
            const delta = await defaultRemoteDataGateway.refreshFinancial!(intent.venue, query, snapshot => {
              if (current()) applyRemoteSnapshotWithPending(snapshot);
            });
            if (!current()) return;
            requireFinancialRows(query.billIds, delta.bills);
            requireFinancialRows(query.paymentIds, delta.payments);
            const bill = delta.bills.find(b => b.id === intent.primaryBillId) ?? delta.bills[0];
            finishFinancialIntent(localStorage, intent);
            financialAdjustmentMutationIdsRef.current.forEach((id, key) => {
              if (id === intent.id) financialAdjustmentMutationIdsRef.current.delete(key);
            });
            setCheckoutState(old => old?.mutationId === intent.id ? null : old);
            setSettlementDraft(old => old && (old.billIds ?? [old.billId]).some(id => query.billIds.includes(id ?? "")) ? null : old);
            notice = "Server confirmed " + (query.billIds.length > 1 ? query.billIds.length + " bills" : bill.billNumber) +
              ". Check Bill Register before collecting. For a missing venue copy, check the queue and use Reprint venue copy on the settled bill.";
          } catch {
            unresolved.push(intent.id);
          }
        }
      } catch {
        unresolved.push("local receipt storage unavailable");
      }
      if (!current()) return;
      if (unresolved.length) {
        notice += " Payment verification pending. Do not collect again. Check Bill Register with a manager. Reference " + unresolved.join(", ");
        timer = window.setTimeout(verify, delay);
        delay = Math.min(60000, delay * 2);
      }
      setPaymentNotice(notice);
    }
    void verify();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [hostedOrders, activeUserId, displayedVenue, online, paymentCheck, applyRemoteSnapshotWithPending]);

  async function checkBalances(ids: string[]) {
    if (!hostedOrders) return true;
    if (!displayedVenue || !guardRemoteWrite()) return false;
    try {
      const delta = await runBlockingAction("Checking balances…", () =>
        defaultRemoteDataGateway.refreshFinancial!(displayedVenue, {billIds:ids}, snapshot => {
          if (currentOperator()) applyRemoteSnapshotWithPending(snapshot);
        }));
      if (!currentOperator()) return false;
      if (sameBalances(ids, appData.bills, delta.bills)) return true;
    } catch { /* A failed read must never enable a collection. */ }
    window.alert("Balances changed or could not be verified. Review the register before proceeding.");
    return false;
  }

  async function hydrateNormalizedFinancialDelta(
    patch: FinancialCheckoutPatch | FinancialAdjustmentPatch,
    result?: FinancialCheckoutCommitResult | FinancialAdjustmentCommitResult
  ) {
    const checkoutPatch = "sessions" in patch ? patch : null;
    const changedRows = result?.changedRows ?? {};
    const changedIds = (key: string) =>
      Array.isArray(changedRows[key])
        ? (changedRows[key] as unknown[]).filter((value): value is string => typeof value === "string" && Boolean(value))
        : [];
    const query = {
      billIds: Array.from(new Set([
        ...patch.bills.map((bill) => bill.id),
        ...changedIds("bills"),
        ...(result && "billId" in result ? [result.billId] : [])
      ])),
      paymentIds: Array.from(new Set([...patch.payments.map((payment) => payment.id), ...changedIds("payments")])),
      sessionIds: checkoutPatch?.sourceSessionIds ?? checkoutPatch?.sessions.map((session) => session.id),
      customerTabIds:
        checkoutPatch?.sourceCustomerTabIds ?? checkoutPatch?.customerTabs.map((tab) => tab.id),
      inventoryItemIds: Array.from(new Set([...patch.inventoryItems.map((item) => item.id), ...changedIds("inventory_items")])),
      customerIds: Array.from(new Set([...(checkoutPatch?.customers ?? []).map((customer) => customer.id), ...changedIds("customers")])),
      stockMovementIds: Array.from(new Set([...patch.stockMovements.map((movement) => movement.id), ...changedIds("stock_movements")])),
      auditLogIds: Array.from(new Set([...patch.auditLogs.map((audit) => audit.id), ...changedIds("audit_logs")]))
    };
    if (hostedOrders && displayedVenue) {
      const delta = await defaultRemoteDataGateway.refreshFinancial!(displayedVenue, query, snapshot => {
        if (currentOperator()) applyRemoteSnapshotWithPending(snapshot);
      });
      if (!currentOperator()) throw new Error("Restore the original operator to verify the receipt.");
      if (result) {
        requireFinancialRows(query.billIds, delta.bills);
        requireFinancialRows(query.paymentIds, delta.payments);
      }
      return delta;
    }
    const delta = await loadNormalizedFinancialDelta(query);
    setAppData((previous) => ({
      ...previous,
      bills: mergeBillsById(delta.bills, previous.bills),
      payments: mergePaymentsById(delta.payments, previous.payments),
      sessions: mergeRecordsById(delta.sessions, previous.sessions),
      sessionPauseLogs: mergeRecordsById(delta.sessionPauseLogs, previous.sessionPauseLogs),
      customerTabs: mergeRecordsById(delta.customerTabs, previous.customerTabs),
      inventoryItems: mergeRecordsById(keepNewerInventoryRows(delta.inventoryItems, previous.inventoryItems), previous.inventoryItems),
      customers: mergeRecordsById(delta.customers, previous.customers),
      stockMovements: mergeRecordsById(delta.stockMovements, previous.stockMovements),
      auditLogs: mergeRecordsById(delta.auditLogs, previous.auditLogs)
    }));
    return delta;
  }

  async function commitFinancialCheckoutPatch(patch: FinancialCheckoutPatch): Promise<(FinancialCheckoutCommitResult & { confirmedBills?: Bill[]; confirmedPayments?: Payment[] }) | null> {
    if (!activeUserId || !defaultRemoteDataGateway.commitFinancialCheckout) {
      return null;
    }
    if (remoteReadOnly) {
      setRemoteError(remoteReadOnlyMessage);
      throw new Error(remoteReadOnlyMessage);
    }
    setRemoteSaving(true);
    let intent: FinancialIntent | undefined;
    let acknowledged = false;
    try {
      if (hostedOrders) {
        if (!displayedVenue || patch.userId !== activeUserId) throw new Error("Verify your venue and account.");
        intent = await reserveFinancialIntent(displayedVenue, patch, currentOperator);
        inFlightPayments.current.add(intent.id);
      }
      const result = await defaultRemoteDataGateway.commitFinancialCheckout(patch);
      acknowledged = true;
      if (intent && (!currentOperator() || result.organizationId !== intent.venue || result.mutationId !== intent.id))
        throw new Error("Verify this payment with the original cashier.");
      if (intent) verifiedFinancialRows(intent, result.raw);
      setNormalizedReportRefreshSignal(previous => previous + 1);
      if (patch.stockMovements.length) setInventoryReportRefreshSignal(previous => previous + 1);
      const nextVersion =
        result.appStateVersion ??
        (BACKEND_FEATURE_FLAGS.financialRpcV2 ? remoteVersionRef.current : patch.baseAppStateVersion + 1);
      if (nextVersion !== remoteVersionRef.current) {
        remoteVersionRef.current = nextVersion;
        setRemoteVersion(nextVersion);
      }
      setRemoteError("");
      setPendingRetryData(null);
      if (BACKEND_FEATURE_FLAGS.financialRpcV2) {
        const delta = await hydrateNormalizedFinancialDelta(patch, result);
        if (intent) finishFinancialIntent(localStorage, intent);
        return { ...result, confirmedBills: delta.bills, confirmedPayments: delta.payments };
      }
      return result;
    } catch (error) {
      if (intent && !acknowledged && error instanceof FinancialCheckoutRpcError && isDefinitiveFinancialFailure(error.code)) {
        finishFinancialIntent(localStorage, intent);
      } else if (intent && currentOperator()) {
        requestPaymentCheck(n => n + 1);
      }
      if (hostedOrders && (!currentOperator() || !intent)) {
        if (currentOperator()) setPaymentNotice(error instanceof Error ? error.message : "Verify payment before retrying.");
        throw error;
      }
      if (!BACKEND_FEATURE_FLAGS.financialRpcV2) {
        await refreshRemoteState({ keepUser: true });
      } else {
        try {
          await hydrateNormalizedFinancialDelta(patch);
        } catch (hydrationError) {
          console.warn("Unable to hydrate the affected financial rows after checkout failure.", hydrationError);
        }
      }
      setRemoteError(error instanceof Error ? error.message : "Could not issue the bill. Please check the latest data and try again.");
      setPendingRetryData(null);
      throw error;
    } finally {
      if (intent) inFlightPayments.current.delete(intent.id);
      setRemoteSaving(false);
    }
  }

  async function commitFinancialAdjustmentPatch(patch: FinancialAdjustmentPatch): Promise<(FinancialAdjustmentCommitResult & { confirmedBills?: Bill[]; confirmedPayments?: Payment[] }) | null> {
    if (!activeUserId || !defaultRemoteDataGateway.commitFinancialAdjustment) {
      return null;
    }
    if (remoteReadOnly) {
      setRemoteError(remoteReadOnlyMessage);
      throw new Error(remoteReadOnlyMessage);
    }
    setRemoteSaving(true);
    let intent: FinancialIntent | undefined;
    let acknowledged = false;
    try {
      if (hostedOrders) {
        if (!displayedVenue || patch.userId !== activeUserId) throw new Error("Verify your venue and account.");
        intent = await reserveFinancialIntent(displayedVenue, patch, currentOperator);
        inFlightPayments.current.add(intent.id);
      }
      const result = await defaultRemoteDataGateway.commitFinancialAdjustment(patch);
      acknowledged = true;
      if (intent && (!currentOperator() || result.organizationId !== intent.venue || result.mutationId !== intent.id))
        throw new Error("Verify this payment with the original cashier.");
      if (intent) verifiedFinancialRows(intent, result.raw);
      setNormalizedReportRefreshSignal(previous => previous + 1);
      if (patch.stockMovements.length) setInventoryReportRefreshSignal(previous => previous + 1);
      const nextVersion =
        result.appStateVersion ??
        (BACKEND_FEATURE_FLAGS.financialRpcV2 ? remoteVersionRef.current : patch.baseAppStateVersion + 1);
      if (nextVersion !== remoteVersionRef.current) {
        remoteVersionRef.current = nextVersion;
        setRemoteVersion(nextVersion);
      }
      setRemoteError("");
      setPendingRetryData(null);
      if (BACKEND_FEATURE_FLAGS.financialRpcV2) {
        const delta = await hydrateNormalizedFinancialDelta(patch, result);
        if (intent) finishFinancialIntent(localStorage, intent);
        return { ...result, confirmedBills: delta.bills, confirmedPayments: delta.payments };
      }
      return result;
    } catch (error) {
      if (intent && !acknowledged && error instanceof FinancialCheckoutRpcError && isDefinitiveFinancialFailure(error.code)) {
        finishFinancialIntent(localStorage, intent);
      } else if (intent && currentOperator()) {
        requestPaymentCheck(n => n + 1);
      }
      if (hostedOrders && (!currentOperator() || !intent)) {
        if (currentOperator()) setPaymentNotice(error instanceof Error ? error.message : "Verify payment before retrying.");
        throw error;
      }
      if (!BACKEND_FEATURE_FLAGS.financialRpcV2) {
        await refreshRemoteState({ keepUser: true });
      } else {
        try {
          await hydrateNormalizedFinancialDelta(patch);
        } catch (hydrationError) {
          console.warn("Unable to hydrate the affected rows after financial adjustment failure.", hydrationError);
        }
      }
      setRemoteError(error instanceof Error ? error.message : "Could not save the financial update. Please check the latest data and try again.");
      setPendingRetryData(null);
      throw error;
    } finally {
      if (intent) inFlightPayments.current.delete(intent.id);
      setRemoteSaving(false);
    }
  }

  async function commitFinancialAdjustmentChange(
    label: string,
    kind: FinancialAdjustmentKind,
    entityType: FinancialAdjustmentPatch["entityType"],
    entityId: string,
    mutator: (draft: AppData) => void | false,
    onSuccess?: (nextAppData: AppData) => void
  ) {
    if (!backendConfigured || !defaultRemoteDataGateway.commitFinancialAdjustment) {
      return commitAppDataChange(label, mutator, onSuccess);
    }
    if (!guardRemoteWrite()) {
      return false;
    }

    const baseAppData = appData;
    const nextAppData = cloneValue(appData);
    const result = mutator(nextAppData);
    if (result === false) {
      return false;
    }

    const mutationKey = `${kind}:${entityType}:${entityId}`;
    const mutationId = financialAdjustmentMutationIdsRef.current.get(mutationKey) ?? createId("financial-adjustment");
    financialAdjustmentMutationIdsRef.current.set(mutationKey, mutationId);
    const patch = buildFinancialAdjustmentPatch({
      baseAppData,
      nextAppData,
      kind,
      entityType,
      entityId,
      baseVersion: remoteVersionRef.current,
      createdAt: new Date().toISOString(),
      userId: activeUser?.id ?? activeUserId ?? "",
      mutationId
    });
    if (patch.bills.length === 0) {
      return false;
    }

    try {
      await runBlockingAction(label, async () => {
        const result = await commitFinancialAdjustmentPatch(patch);
        skipRemotePersistRef.current = true;
        if (!BACKEND_FEATURE_FLAGS.financialRpcV2) {
          setAppData(normalizeAppDataCustomers(nextAppData));
        }
        if (normalizedBillHistoryReadsEnabled) {
          refreshNormalizedBillRegister();
        }
        financialAdjustmentMutationIdsRef.current.delete(mutationKey);
        if (onSuccess && result?.confirmedBills) {
          const updatedIds = new Set(patch.bills.map(bill => bill.id));
          onSuccess({
            ...nextAppData,
            bills: mergeBillsById(result.confirmedBills, nextAppData.bills.filter(b => !updatedIds.has(b.id))),
            payments: mergePaymentsById(result.confirmedPayments ?? [], baseAppData.payments.filter(p => !updatedIds.has(p.billId)))
          });
        } else {
          onSuccess?.(nextAppData);
        }
      });
      return true;
    } catch {
      return false;
    }
  }

  function createOperationalMutation(
    kind: OperationalMutationKind,
    label: string,
    entityType: OperationalMutation["entityType"],
    entityId: string,
    payload: OperationalMutationPayload,
    options?: Pick<OperationalMutation, "retryPolicy" | "optimistic" | "acknowledgementRequired">
  ): OperationalMutation | null {
    if (!activeUser) {
      return null;
    }
    return {
      id: createId("op"),
      ...(hostedOrders && (entityType === "session" || entityType === "customer_tab")
        ? { organizationId: displayedVenue } : {}),
      kind,
      label,
      userId: activeUser.id,
      createdAt: new Date().toISOString(),
      baseVersion: remoteVersionRef.current,
      status: "pending",
      entityType,
      entityId,
      payload,
      ...options
    };
  }

  function settleOperationalMutationAcknowledgement(
    mutation: OperationalMutation | undefined,
    outcome: Parameters<ReturnType<typeof createOperationalMutationAcknowledgementRegistry>["settle"]>[1]
  ) {
    if (mutation?.acknowledgementRequired) {
      operationalMutationAcknowledgementsRef.current?.settle(mutation.id, outcome);
    }
  }

  function scheduleOperationalSync(delayMs = 400) {
    if (operationalSyncTimerRef.current) {
      window.clearTimeout(operationalSyncTimerRef.current);
    }
    operationalSyncTimerRef.current = window.setTimeout(() => {
      void syncOperationalQueue();
    }, delayMs);
  }

  async function dispatchRejection(entry: OperationalMutation) {
    const commit = defaultRemoteDataGateway.commitOperationalMutation;
    if (!commit || !BACKEND_FEATURE_FLAGS.normalizedBootstrap) {
      setRemoteError("Restore the transaction service to confirm this rejection.");
      return;
    }
    const stillCurrent = () => canViewPendingMutation(entry, operationalViewer()) &&
      pendingOperationalMutationsRef.current.some(item => item.id === entry.id);
    const request = rejectionDispatcher.current(entry, commit, error =>
      stillCurrent() && navigator.onLine && error instanceof OperationalRpcError && !error.code);
    if (!request) return;
    updatePendingOperationalMutations(items => items.map(item =>
      item.id === entry.id ? { ...item, status: "syncing" } : item));
    try {
      const result = await request;
      if (!stillCurrent()) return;
      if (!result.canonicalChange) throw new Error("Missing confirmed rejection details.");
      const next = mergeNormalizedAppDataOverlay(appDataRef.current, result.canonicalChange);
      skipRemotePersistRef.current = true;
      appDataRef.current = next;
      setAppData(next);
      saveAppData(next);
      updatePendingOperationalMutations(items => items.filter(item => item.id !== entry.id));
      setLastOperationalSyncAt(new Date().toISOString());
      settleOperationalMutationAcknowledgement(entry, { status: "synced" });
    } catch (error) {
      if (!stillCurrent()) return;
      const status = isOperationalBusinessConflict(error) ? "conflict" : "failed";
      const failureReason = getOperationalErrorMessage(error);
      updatePendingOperationalMutations(items => items.map(item =>
        item.id === entry.id ? { ...item, status, failureReason } : item));
      settleOperationalMutationAcknowledgement(entry, { status, failureReason });
      if (status === "conflict") {
        void defaultRemoteDataGateway.loadAppDataSnapshot().then(snapshot => {
          if (canViewPendingMutation(entry, operationalViewer()) && snapshot.organizationId === entry.organizationId) {
            applyRemoteSnapshotWithPending(snapshot);
          }
        }).catch(() => setRemoteError("Refresh to review the latest table status."));
      }
    }
  }

  async function syncOperationalQueue() {
    if (!backendConfigured || !activeUserId || !online || !navigator.onLine || remoteReadOnly) {
      return;
    }
    const ready = pendingOperationalMutationsRef.current.filter(
      mutation => isOperationalMutationSyncable(mutation) && canViewPendingMutation(mutation, operationalViewer())
    );
    if (hostedOrders && defaultRemoteDataGateway.commitOperationalMutation) {
      const visible = pendingOperationalMutationsRef.current.filter(entry => canViewPendingMutation(entry, operationalViewer()));
      const dispatchable = nextWrites(visible, activeWrites.current);
      for (const entry of dispatchable.filter(isScopedRejection)) void dispatchRejection(entry);
      await Promise.all(dispatchable.filter(entry => !isScopedRejection(entry)).map(entry =>
        syncOperationalBatch([entry], orderKey(entry))));
      return;
    }
    for (const entry of ready.filter(isScopedRejection)) void dispatchRejection(entry);
    if (activeWrites.current.size) return;
    await syncOperationalBatch(ready.filter(entry => !isScopedRejection(entry)), "legacy");
  }

  async function syncOperationalBatch(syncableMutations: OperationalMutation[], key: string) {
    if (!activeUserId || syncableMutations.length === 0) {
      return;
    }
    if (syncableMutations.some(hasPinnedOperationalCommand) &&
        (!defaultRemoteDataGateway.commitOperationalMutation || !BACKEND_FEATURE_FLAGS.normalizedBootstrap)) {
      setRemoteError("Restore normalized sync to recover the pending action.");
      return;
    }
    if (!BACKEND_FEATURE_FLAGS.financialRpcV2 && syncableMutations.some(entry => entry.kind === "applySessionConsumablesCombo")) {
      setRemoteError("Restore financial v2 to recover the food combo.");
      return;
    }
    const syncIds = new Set(syncableMutations.map((mutation) => mutation.id));
    activeWrites.current.add(key);
    updatePendingOperationalMutations((previous) =>
      previous.map((mutation) =>
        syncIds.has(mutation.id)
          ? { ...mutation, status: "syncing", failureReason: undefined }
          : mutation
      )
    );
    setRemoteSaving(true);
    try {
      if (defaultRemoteDataGateway.commitOperationalMutation) {
        const syncedIds = new Set<string>();
        const failedMutations: OperationalMutation[] = [];
        const conflictMutations: OperationalMutation[] = [];
        for (let syncIndex = 0; syncIndex < syncableMutations.length; syncIndex += 1) {
          const mutation = getOperationalMutationForDispatch(
            pendingOperationalMutationsRef.current,
            syncableMutations[syncIndex].id
          );
          if (!mutation) {
            continue;
          }
          if (!canViewPendingMutation(mutation, operationalViewer())) {
            updatePendingOperationalMutations(queue => queue.map(entry =>
              entry.id === mutation.id ? { ...entry, status: "pending" } : entry));
            continue;
          }
          try {
            if (hasPinnedOperationalCommand(mutation) && mutation.userId !== activeUserId) {
              throw new Error("Sign in as the operator who submitted this action to recover it.");
            }
            const result = await defaultRemoteDataGateway.commitOperationalMutation(mutation);
            // A queued peer event may already have advanced the ordered gateway cache since this GET.
            if (result.currentTemplate !== undefined) {
              const observed = defaultRemoteDataGateway.getRecurringExpenseData?.(mutation.organizationId);
              if (observed) result.currentTemplate = observed.expenseTemplates.find(row => row.id === mutation.entityId) ?? null;
            }
            if (result.confirmedTemplate && mutation.organizationId) {
              const receipt = result.confirmedTemplate;
              const january = offeredJanuary(mutation.templateOfferMonth, receipt.startMonth);
              if (mutation.kind === "createExpenseTemplate" && january && receipt.remoteRevision &&
                  tabRevisionToken(receipt.remoteRevision) === tabRevisionToken(result.currentTemplate?.remoteRevision)) {
                rememberBackfillOffer(window.localStorage, { templateId: receipt.id, userId: mutation.userId,
                  organizationId: mutation.organizationId, revision: receipt.remoteRevision, january });
                setOfferVersion(n => n + 1);
              }
              if (mutation.kind === "backfillExpenseTemplate") {
                const offer = readBackfillOffers(window.localStorage, mutation.userId, mutation.organizationId)
                  .find(entry => entry.templateId === mutation.entityId);
                if (offer) dismissBackfillOffer(window.localStorage, offer);
                setOfferVersion(n => n + 1);
              }
            }
            if (!canViewPendingMutation(mutation, operationalViewer())) {
              syncedIds.add(mutation.id);
              continue;
            }
            const lineReconciliation = getCustomerTabLineIdReconciliation(mutation, result);
            let reconciledData = reconcileOperationalRpcResult(appDataRef.current, mutation, result);
            if (result.currentTemplate !== undefined) {
              reconciledData = replaceExpenseTemplate(reconciledData, mutation.entityId, result.currentTemplate);
              const draft = templateDraftRef.current;
              if (draft?.id === mutation.id) {
                templateDraftRef.current = null;
                setExpenseTemplateForm(current => current === draft.form ? blankTemplateForm() : current);
              }
            }
            if (result.tabComboCommit) {
              reconciledData = applyConfirmedTabCombo(reconciledData, result.tabComboCommit);
            }
            if (result.frameCommit) {
              reconciledData = reconcileFrame(reconciledData, result.frameCommit);
            } else if (result.sessionComboCommit) {
              reconciledData = reconcileSessionCombo(reconciledData, result.sessionComboCommit);
            } else if (result.canonicalChange) {
              reconciledData = mergeNormalizedAppDataOverlay(reconciledData, result.canonicalChange, result.editedCatalogItem, result.savedCombo);
            } else if (mutation.optimistic === false || shouldReapplyAcknowledgedOperationalMutation(mutation.kind)) {
              reconciledData = applyOperationalMutation(reconciledData, mutation, { skipValidation: true });
            }
            if (result.startedSessionRevision) {
              const revision = result.startedSessionRevision;
              reconciledData = { ...reconciledData, sessions: reconciledData.sessions.map(session =>
                session.id === mutation.entityId && !session.remoteRevision
                  ? { ...session, remoteRevision: revision }
                  : session) };
            }
            if (result.appStateVersion) {
              remoteVersionRef.current = result.appStateVersion;
              setRemoteVersion(result.appStateVersion);
            }
            if (reconciledData !== appDataRef.current) {
              skipRemotePersistRef.current = true;
              appDataRef.current = reconciledData;
              setAppData(reconciledData);
              saveAppData(reconciledData);
            }
            if (lineReconciliation) {
              syncableMutations = syncableMutations.map((entry) =>
                rewriteCustomerTabLineReference(entry, lineReconciliation)
              );
              updatePendingOperationalMutations((previous) =>
                previous.map((entry) => rewriteCustomerTabLineReference(entry, lineReconciliation))
              );
            }
            if (isExpenseCommand(mutation.kind)) {
              setNormalizedReportRefreshSignal(previous => previous + 1);
              const draft = expenseDraftRef.current;
              if (draft?.id === mutation.id) {
                expenseDraftRef.current = null;
                setExpenseForm(current => current === draft.form ? blankExpenseForm() : current);
              }
            }
            if (mutation.kind === "recordInventoryStockMovement" && stockMovementDraftIdRef.current === mutation.id) {
              stockMovementDraftIdRef.current = null;
              setInventoryAction({ itemId: "", quantity: 1, reason: "" });
              setStockMovementError("");
            }
            if (mutation.kind === "setInventoryItemAvailability") {
              setAvailabilityError((error) => error?.itemId === mutation.entityId ? null : error);
              const command = mutation.payload as { action: "archive" | "restore" };
              if (command.action === "archive") {
                setInventoryArchiveDraft((draft) => draft?.itemId === mutation.entityId ? null : draft);
                if (reconciledData.inventoryItems.find((item) => item.id === mutation.entityId)?.active === false) {
                  clearArchivedStockSelection(mutation.entityId);
                }
              }
            }
            if (mutation.kind === "createInventoryItem" && itemCreationDraftIdRef.current === mutation.id) {
              itemCreationDraftIdRef.current = null;
              setItemCreationError("");
              if (mutation.taxAssignment) void refreshTaxCatalog().catch(() => {});
              resetItemForm();
            }
            if (mutation.kind === "setComboAvailability") {
              setComboAvailabilityErrors(errors => ({ ...errors, [mutation.entityId]: "" }));
            }
            if (mutation.kind === "saveComboDefinition" && comboDraftMutationIdRef.current === mutation.id) {
              changeComboDraft(createComboDraft());
            }
            syncedIds.add(mutation.id);
          } catch (error) {
            const rejectedMutation: OperationalMutation = {
              ...mutation,
              status: isOperationalBusinessConflict(error) ? "conflict" : "failed",
              failureReason: getOperationalErrorMessage(error)
            };
            if (rejectedMutation.status === "conflict") {
              conflictMutations.push(rejectedMutation);
            } else {
              failedMutations.push(rejectedMutation);
            }
          }
        }
        const refresh = getOperationalConflictRefresh(conflictMutations);
        for (const conflict of conflictMutations.filter(entry => isExpenseTemplateCommand(entry.kind))) {
          if (!canViewPendingMutation(conflict, operationalViewer()) || !conflict.organizationId || !defaultRemoteDataGateway.refreshExpenseTemplate) continue;
          try {
            const current = await defaultRemoteDataGateway.refreshExpenseTemplate(conflict.organizationId, conflict.entityId);
            if (canViewPendingMutation(conflict, operationalViewer())) {
              const observed = defaultRemoteDataGateway.getRecurringExpenseData?.(conflict.organizationId);
              const next = replaceExpenseTemplate(appDataRef.current, conflict.entityId,
                observed ? observed.expenseTemplates.find(row => row.id === conflict.entityId) ?? null : current);
              skipRemotePersistRef.current = true;
              appDataRef.current = next;
              setAppData(next);
              saveAppData(next);
            }
          } catch (error) {
            conflict.failureReason += " " + getOperationalErrorMessage(error);
          }
        }
        if (refresh.expenses) setNormalizedReportRefreshSignal(previous => previous + 1);
        if (refresh.snapshot) {
          const conflictIds = new Set(conflictMutations.map((mutation) => mutation.id));
          const failedIds = new Set(failedMutations.map((mutation) => mutation.id));
          try {
            const snapshot = await defaultRemoteDataGateway.loadAppDataSnapshot();
            const rebaseQueue = pendingOperationalMutationsRef.current
              .filter(
                (mutation) =>
                  !syncedIds.has(mutation.id) &&
                  !conflictIds.has(mutation.id) &&
                  !failedIds.has(mutation.id) &&
                  mutation.status !== "conflict"
              )
              .map((mutation) =>
                mutation.status === "syncing" ? { ...mutation, status: "pending" as const } : mutation
              );
            const rebased = rebasePendingMutations(normalizeAppDataCustomers(snapshot.appData), rebaseQueue, { userId: activeUserIdRef.current, organizationId: snapshot.organizationId });
            skipRemotePersistRef.current = true;
            appDataRef.current = rebased.appData;
            setAppData(rebased.appData);
            saveAppData(rebased.appData);
            remoteVersionRef.current = snapshot.version;
            setRemoteVersion(snapshot.version);
            const rebaseConflictIds = new Set(rebased.conflicts.map((mutation) => mutation.id));
            updatePendingOperationalMutations((previous) =>
              dedupeOperationalMutations([
                ...rebased.pendingMutations,
                ...failedMutations,
                ...conflictMutations,
                ...rebased.conflicts,
                ...previous.filter(
                  (mutation) =>
                    mutation.status === "conflict" &&
                    !conflictIds.has(mutation.id) &&
                    !rebaseConflictIds.has(mutation.id)
                )
              ])
            );
            const conflictMessage = getOperationalConflictMessages([
              ...conflictMutations,
              ...rebased.conflicts
            ]).join(" ");
            const failureMessage = failedMutations.map((mutation) => mutation.failureReason).filter(Boolean).join(" ");
            setRemoteError([failureMessage, conflictMessage].filter(Boolean).join(" "));
          } catch (refreshError) {
            updatePendingOperationalMutations((previous) =>
              dedupeOperationalMutations([
                ...previous.filter(
                  (mutation) =>
                    !syncedIds.has(mutation.id) &&
                    !conflictIds.has(mutation.id) &&
                    !failedIds.has(mutation.id)
                ),
                ...failedMutations,
                ...conflictMutations
              ])
            );
            setRemoteError(
              [
                getOperationalErrorMessage(refreshError),
                getOperationalConflictMessages(conflictMutations).join(" ")
              ].filter(Boolean).join(" ")
            );
          }
        } else {
          const unresolved = new Map([...failedMutations, ...conflictMutations].map(entry => [entry.id, entry]));
          updatePendingOperationalMutations((previous) =>
            previous
              .filter((mutation) => !syncedIds.has(mutation.id))
              .map((mutation) => unresolved.get(mutation.id) ?? mutation)
          );
          const failureMessage = failedMutations.map((mutation) => mutation.failureReason).filter(Boolean).join(" ");
          const remainingConflicts = getOperationalConflictMessages(pendingOperationalMutationsRef.current.filter(entry => canViewPendingMutation(entry, operationalViewer())));
          setRemoteError(failureMessage || (remainingConflicts.length > 0 ? remainingConflicts.join(" ") : ""));
        }
        syncedIds.forEach((mutationId) => {
          settleOperationalMutationAcknowledgement(
            syncableMutations.find((mutation) => mutation.id === mutationId),
            { status: "synced" }
          );
        });
        failedMutations.forEach((mutation) => {
          settleOperationalMutationAcknowledgement(mutation, {
            status: "failed",
            failureReason: mutation.failureReason ?? "Unable to sync this pending operation."
          });
        });
        conflictMutations.forEach((mutation) => {
          settleOperationalMutationAcknowledgement(mutation, {
            status: "conflict",
            failureReason: mutation.failureReason ?? "This operation conflicts with the latest server data."
          });
        });
        if (syncedIds.size > 0) {
          setLastOperationalSyncAt(new Date().toISOString());
        }
      } else {
        const nextVersion = await defaultRemoteDataGateway.saveAppData(appDataRef.current, activeUserId, remoteVersionRef.current, {
          actionLabel: syncableMutations.map((mutation) => mutation.kind).join(", "),
          source: "operational_queue",
          pendingOperationCount: syncableMutations.length
        });
        remoteVersionRef.current = nextVersion;
        setRemoteVersion(nextVersion);
        updatePendingOperationalMutations((previous) => previous.filter((mutation) => !syncIds.has(mutation.id)));
        setLastOperationalSyncAt(new Date().toISOString());
        syncIds.forEach((mutationId) => {
          settleOperationalMutationAcknowledgement(
            syncableMutations.find((mutation) => mutation.id === mutationId),
            { status: "synced" }
          );
        });
        const remainingConflicts = getOperationalConflictMessages(pendingOperationalMutationsRef.current.filter(entry => canViewPendingMutation(entry, operationalViewer())));
        setRemoteError(remainingConflicts.length > 0 ? remainingConflicts.join(" ") : "");
      }
    } catch (error) {
      const isVersionConflict =
        error instanceof Error && error.message.toLowerCase().includes("remote data changed");
      if (isVersionConflict) {
        try {
          const snapshot = await defaultRemoteDataGateway.loadAppDataSnapshot();
          const currentQueue = pendingOperationalMutationsRef.current.filter(
            (mutation) =>
              syncIds.has(mutation.id) && !hasPinnedOperationalCommand(mutation) &&
              (mutation.status === "syncing" || isOperationalMutationSyncable(mutation))
          );
          const rebased = rebasePendingMutations(normalizeAppDataCustomers(snapshot.appData), currentQueue, { userId: activeUserIdRef.current, organizationId: snapshot.organizationId });
          skipRemotePersistRef.current = true;
          appDataRef.current = rebased.appData;
          setAppData(rebased.appData);
          saveAppData(rebased.appData);
          remoteVersionRef.current = snapshot.version;
          setRemoteVersion(snapshot.version);
          if (rebased.pendingMutations.length > 0) {
            const savedVersion = await defaultRemoteDataGateway.saveAppData(rebased.appData, activeUserId, snapshot.version, {
              actionLabel: `Rebased ${rebased.pendingMutations.map((mutation) => mutation.kind).join(", ")}`,
              source: "operational_queue",
              pendingOperationCount: rebased.pendingMutations.length
            });
            remoteVersionRef.current = savedVersion;
            setRemoteVersion(savedVersion);
            const savedIds = new Set(rebased.pendingMutations.map((mutation) => mutation.id));
            const conflictIds = new Set(rebased.conflicts.map((mutation) => mutation.id));
            updatePendingOperationalMutations((previous) => [
              ...previous.filter((mutation) => !savedIds.has(mutation.id) && !conflictIds.has(mutation.id)),
              ...rebased.conflicts
            ]);
            savedIds.forEach((mutationId) => {
              settleOperationalMutationAcknowledgement(
                rebased.pendingMutations.find((mutation) => mutation.id === mutationId),
                { status: "synced" }
              );
            });
            rebased.conflicts.forEach((mutation) => {
              settleOperationalMutationAcknowledgement(mutation, {
                status: "conflict",
                failureReason: mutation.failureReason ?? "This operation conflicts with the latest server data."
              });
            });
            setLastOperationalSyncAt(new Date().toISOString());
          } else {
            const conflictIds = new Set(rebased.conflicts.map((mutation) => mutation.id));
            updatePendingOperationalMutations((previous) => [
              ...previous.filter((mutation) => !conflictIds.has(mutation.id) && (!syncIds.has(mutation.id) || mutation.status === "conflict")),
              ...rebased.conflicts
            ]);
            rebased.conflicts.forEach((mutation) => {
              settleOperationalMutationAcknowledgement(mutation, {
                status: "conflict",
                failureReason: mutation.failureReason ?? "This operation conflicts with the latest server data."
              });
            });
          }
          setRemoteError(
            rebased.conflicts.length > 0
              ? getOperationalConflictMessages(rebased.conflicts).join(" ")
              : ""
          );
        } catch (rebaseError) {
          updatePendingOperationalMutations((previous) =>
            previous.map((mutation) =>
              syncIds.has(mutation.id)
                ? {
                    ...mutation,
                    status: "failed",
                    failureReason:
                      rebaseError instanceof Error
                        ? rebaseError.message
                        : "Unable to sync this pending operation."
                  }
                : mutation
            )
          );
          setRemoteError(
            rebaseError instanceof Error
              ? rebaseError.message
              : "Unable to sync pending operational changes."
          );
          syncIds.forEach((mutationId) => {
            settleOperationalMutationAcknowledgement(
              syncableMutations.find((mutation) => mutation.id === mutationId),
              {
              status: "failed",
              failureReason:
                rebaseError instanceof Error
                  ? rebaseError.message
                  : "Unable to sync pending operational changes."
              }
            );
          });
        }
      } else {
        updatePendingOperationalMutations((previous) =>
          previous.map((mutation) =>
            syncIds.has(mutation.id)
              ? {
                  ...mutation,
                  status: "failed",
                  failureReason:
                    error instanceof Error
                      ? error.message
                      : "Unable to sync this pending operation."
                }
              : mutation
          )
        );
        setRemoteError(
          error instanceof Error
            ? error.message
            : "Unable to sync pending operational changes."
        );
        syncIds.forEach((mutationId) => {
          settleOperationalMutationAcknowledgement(
            syncableMutations.find((mutation) => mutation.id === mutationId),
            {
              status: "failed",
              failureReason:
                error instanceof Error
                  ? error.message
                  : "Unable to sync pending operational changes."
            }
          );
        });
      }
    } finally {
      activeWrites.current.delete(key);
      if (!activeWrites.current.size) setRemoteSaving(false);
      const remaining = pendingOperationalMutationsRef.current.filter(entry => canViewPendingMutation(entry, operationalViewer()));
      const next = hostedOrders ? nextWrites(remaining, activeWrites.current) : remaining.filter(isOperationalMutationSyncable);
      if (next.length && activeUserIdRef.current === activeUserId) {
        scheduleOperationalSync(next.some(entry => entry.status === "pending") ? 0 : 1200);
      }
    }
  }

  async function commitOperationalChange(
    mutation: OperationalMutation | null,
    onSuccess?: (nextAppData: AppData) => void,
    options?: { optimistic?: boolean }
  ) {
    if (!mutation) {
      return false;
    }
    if (backendConfigured && !guardRemoteWrite()) {
      return false;
    }
    if (backendConfigured && (mutation.entityType === "session" || mutation.entityType === "customer_tab") &&
        rejectionFor(pendingOperationalMutationsRef.current, mutation.entityType, mutation.entityId)) {
      setRemoteError("Wait for confirmation before changing this order.");
      return false;
    }
    if (hostedOrders && (mutation.entityType === "session" || mutation.entityType === "customer_tab") &&
        (!mutation.organizationId || mutation.organizationId !== displayedVenue)) {
      setRemoteError("Refresh to verify your venue.");
      return false;
    }
    if ((!backendConfigured || hostedOrders) && (mutation.entityType === "session" || mutation.entityType === "customer_tab")) {
      const creating = mutation.kind === "startSession" || mutation.kind === "openCustomerTab";
      const payload = mutation.payload;
      const sources = "continuedFromSessionIds" in payload ? payload.continuedFromSessionIds
        : "session" in payload ? payload.session.continuedFromSessionIds
        : "tab" in payload ? payload.tab.continuedFromSessionIds : undefined;
      if (mutation.userId !== activeUser?.id || (!creating && !canOperate(mutation.entityType, mutation.entityId)) ||
          !ownsSources(sources)) {
        window.alert("Only the cashier who opened this order can change it.");
        return false;
      }
    }
    try {
      const shouldApplyOptimistically = options?.optimistic ?? mutation.optimistic !== false;
      const base = appDataRef.current;
      const nextAppData = shouldApplyOptimistically ? applyOperationalMutation(base, mutation) : base;
      const itemWrite = isOrderItemWrite(mutation.kind);
      // Persist the retry identity before exposing an optimistic quantity to the cashier.
      if (backendConfigured && itemWrite) {
        updatePendingOperationalMutations(previous => appendPendingOperationalMutation(previous, mutation), true);
      }
      if (shouldApplyOptimistically) {
        skipRemotePersistRef.current = true;
        if (localStore) await localStore.commit(nextAppData, () => appDataRef.current === base);
        else saveAppData(nextAppData);
        appDataRef.current = nextAppData;
        setAppData(nextAppData);
      }
      if (backendConfigured) {
        if (!itemWrite) updatePendingOperationalMutations((previous) => appendPendingOperationalMutation(previous, mutation), isScopedRejection(mutation) || mutation.kind === "applySessionConsumablesCombo" || mutation.kind === "frameSession" || isExpenseTemplateCommand(mutation.kind));
        scheduleOperationalSync();
      }
      onSuccess?.(nextAppData);
      return true;
    } catch (error) {
      setRemoteError(error instanceof Error ? error.message : "Unable to apply this action.");
      return false;
    }
  }

  async function commitCriticalOperationalChange(
    mutation: OperationalMutation | null,
    actionKey: string,
    options?: { existingMutation?: boolean }
  ) {
    if (!mutation) {
      return {
        status: "failed" as const,
        failureReason: "Unable to prepare this action."
      };
    }
    if (hostedOrders && !canViewPendingMutation(mutation, operationalViewer())) {
      return {status: "failed" as const, failureReason: "This action belongs to another operator or venue."};
    }
    if (mutation.requiresReview) {
      return {status: "failed" as const, failureReason: mutation.failureReason ?? "Review the original action first."};
    }
    if (criticalOperationalActionsRef.current.has(actionKey)) {
      return {
        status: "failed" as const,
        failureReason: "This action is already being confirmed."
      };
    }
    criticalOperationalActionsRef.current.add(actionKey);
    try {
      if (!backendConfigured) {
        return await commitOperationalChange(mutation, undefined, { optimistic: true })
          ? { status: "synced" as const }
          : {
              status: "failed" as const,
              failureReason: remoteError || "Unable to complete this action."
            };
      }

      if (options?.existingMutation) {
        operationalMutationAcknowledgementsRef.current?.discard(mutation.id);
      }
      const acknowledgement = operationalMutationAcknowledgementsRef.current!.waitFor(
        mutation.id,
        isScopedRejection(mutation) ? 2 * CRITICAL_OPERATION_ACK_TIMEOUT_MS : CRITICAL_OPERATION_ACK_TIMEOUT_MS
      );
      const committed = options?.existingMutation
        ? (() => {
            updatePendingOperationalMutations((previous) =>
              previous.map((entry) =>
                entry.id === mutation.id
                  ? { ...entry, status: "pending", failureReason: undefined }
                  : entry
              )
            );
            return true;
          })()
        : await commitOperationalChange(mutation, undefined, { optimistic: false });
      if (!committed) {
        operationalMutationAcknowledgementsRef.current?.discard(mutation.id);
        if (isScopedRejection(mutation)) {
          return { status: "failed" as const, failureReason: "Rejection was not submitted. Check connectivity and browser storage." };
        }
        return {
          status: "failed" as const,
          failureReason: isExpenseTemplateCommand(mutation.kind) ? "Unable to queue this template. Check site storage and your connection." : remoteError || "Unable to queue this action."
        };
      }

      scheduleOperationalSync(0);
      const outcome = await acknowledgement;
      if (outcome.status !== "synced") {
        updatePendingOperationalMutations((previous) =>
          previous.map((entry) =>
            entry.id === mutation.id && entry.retryPolicy === "manual" && entry.status !== "conflict"
              ? { ...entry, status: "failed", failureReason: outcome.failureReason }
              : entry
          )
        );
        return outcome;
      }

      if (hasPinnedOperationalCommand(mutation)) return outcome;
      const confirmedData = applyOperationalMutation(appDataRef.current, mutation, { skipValidation: true });
      skipRemotePersistRef.current = true;
      appDataRef.current = confirmedData;
      setAppData(confirmedData);
      saveAppData(confirmedData);
      return outcome;
    } finally {
      criticalOperationalActionsRef.current.delete(actionKey);
    }
  }

  function discardOperationalMutation(mutationId: string) {
    operationalMutationAcknowledgementsRef.current?.discard(mutationId);
    alertedOperationalMutationIdsRef.current.delete(mutationId);
    updatePendingOperationalMutations((previous) =>
      previous.filter((mutation) => mutation.id !== mutationId)
    );
  }

  function discardFailedContinuationStart(sourceSessionId: string) {
    const failedMutation = pendingOperationalMutationsRef.current.find((mutation) => {
      const payload = mutation.payload as { session?: Session };
      return (
        mutation.kind === "startSession" &&
        mutation.retryPolicy === "manual" &&
        mutation.status === "failed" &&
        payload.session?.continuedFromSessionIds?.includes(sourceSessionId)
      );
    });
    if (failedMutation) {
      discardOperationalMutation(failedMutation.id);
    }
  }

  function retryOperationalSyncNow() {
    pendingOperationalMutationsRef.current
      .filter(mutation => canRetryFromSyncPanel(mutation) && canViewPendingMutation(mutation, operationalViewer()))
      .forEach((mutation) => alertedOperationalMutationIdsRef.current.delete(mutation.id));
    updatePendingOperationalMutations((previous) =>
      previous.map((mutation) =>
        canRetryFromSyncPanel(mutation) && canViewPendingMutation(mutation, operationalViewer())
          ? { ...mutation, status: "pending", failureReason: undefined }
          : mutation
      )
    );
    scheduleOperationalSync(0);
  }

  function clearOperationalConflicts() {
    pendingOperationalMutationsRef.current
      .filter((mutation) => mutation.status === "conflict")
      .forEach((mutation) => alertedOperationalMutationIdsRef.current.delete(mutation.id));
    updatePendingOperationalMutations((previous) => previous.filter((mutation) => mutation.status !== "conflict" || !canViewPendingMutation(mutation, operationalViewer())));
    setRemoteError("");
  }

  function getSessionById(sessionId: string) {
    return appData.sessions.find((session) => session.id === sessionId);
  }

  function getActiveSessionForStation(stationId: string) {
    return appData.sessions.find(
      (session) => session.stationId === stationId && session.status !== "closed"
    );
  }

  function getSessionChargeSummary(session: Session, effectiveEndAt = now) {
    // A new start can fall between ticks of the live clock. Never alter a frozen checkout or frame timestamp.
    const liveEnd = effectiveEndAt === now && !session.endedAt && Date.parse(now) < Date.parse(session.startedAt)
      ? session.startedAt : effectiveEndAt;
    return calculateSessionCharge(session, appData.sessionPauseLogs, frameTap[session.id] ?? liveEnd);
  }

  function getSessionItemsSubtotal(session: Session) {
    return sumBy(session.items, (item) => item.quantity * item.unitPrice);
  }

  function getSessionLiveTotal(session: Session, effectiveEndAt = now) {
    const charge = getSessionChargeSummary(session, effectiveEndAt);
    const comboApplications = session.comboApplications ?? [];
    if (!comboApplications.some(combo => combo.applicationKind !== "consumables")) {
      return getSessionItemsSubtotal(session) + charge.subtotal + getComboApplicationsTotal(session);
    }
    if (session.mode !== "timed") {
      return getSessionItemsSubtotal(session) + charge.subtotal;
    }
    const extraMinutes = Math.max(0, charge.billedMinutes - getComboIncludedMinutes(session));
    const hourlyRate = charge.segments[0]?.hourlyRate ?? 0;
    const extraCharge = (extraMinutes / 60) * hourlyRate;
    return getSessionItemsSubtotal(session) + getComboApplicationsTotal(session) + extraCharge;
  }

  function createStartSessionDraft(station?: Station | null): StartSessionDraft {
    return {
      ...createBlankStartSessionDraft(),
      stationId: station?.id ?? "",
      arcadeItemId: station?.mode === "unit_sale" ? defaultArcadeInventoryItem?.id ?? "" : "",
    };
  }

  function getAvailableCombosForStation(stationId?: string) {
    return getCombosForStation(appData.combos, stationId);
  }

  function getComboSessionItems(application: SessionComboApplication): SessionItem[] {
    return getComboInventorySelections(application).map((selection) => ({
      id: createId("session-item"),
      inventoryItemId: selection.inventoryItemId,
      name: selection.name,
      quantity: selection.quantity,
      unitPrice: 0,
      saleVariantId: selection.saleVariantId,
      stockUnitsPerSale: selection.stockUnitsPerSale,
      comboApplicationId: application.id,
      comboId: application.comboId,
      addedAt: application.appliedAt
    }));
  }

  function getComboCustomerTabItems(application: SessionComboApplication): CustomerTabItem[] {
    return getComboInventorySelections(application).map((selection) => ({
      id: createId("customer-tab-item"),
      inventoryItemId: selection.inventoryItemId,
      name: selection.name,
      quantity: selection.quantity,
      unitPrice: 0,
      saleVariantId: selection.saleVariantId,
      stockUnitsPerSale: selection.stockUnitsPerSale,
      comboApplicationId: application.id,
      comboId: application.comboId,
      addedAt: application.appliedAt
    }));
  }

  function findUnavailableComboSelection(
    selections: ReturnType<typeof getComboInventorySelections>,
    ignoreSessionId?: string,
    ignoreCustomerTabId?: string
  ) {
    const requiredByItemId = selections.reduce<Record<string, number>>((totals, selection) => {
      totals[selection.inventoryItemId] = (totals[selection.inventoryItemId] ?? 0) + selection.quantity * selection.stockUnitsPerSale;
      return totals;
    }, {});
    return Object.entries(requiredByItemId).find(([itemId, required]) => {
      const item = appData.inventoryItems.find((entry) => entry.id === itemId);
      return !item || getAvailableStock(item, ignoreSessionId, ignoreCustomerTabId) < required;
    });
  }

  function getFrozenEndAtForSession(sessionId: string) {
    return checkoutState?.mode === "session" && checkoutState.sessionId === sessionId
      ? checkoutState.sessionEndedAt ?? checkoutState.closedAt ?? now
      : now;
  }

  function getCheckoutSessionPreview(session: Session, state: CheckoutState) {
    return {
      ...session,
      startedAt: state.sessionStartedAt ?? session.startedAt,
      endedAt: state.sessionEndedAt ?? state.closedAt ?? session.endedAt
    };
  }

  function holdsReservedStock(session: Session) {
    return session.status !== "closed" ||
      (!backendConfigured && session.closeDisposition === "hopped" && !session.closedBillId);
  }

  function getSessionReservedQuantity(itemId: string, ignoreSessionId?: string, data = appData) {
    return sumBy(
      data.sessions.filter((session) => holdsReservedStock(session) && session.id !== ignoreSessionId),
      (session) => sumBy(
        session.items.filter((item) => item.inventoryItemId === itemId),
        (item) => getLineStockQuantity(item)
      )
    );
  }

  function getCustomerTabReservedQuantity(itemId: string, ignoreCustomerTabId?: string, data = appData) {
    return sumBy(
      data.customerTabs.filter((tab) => tab.status === "open" && tab.id !== ignoreCustomerTabId),
      (tab) => sumBy(
        tab.items.filter((item) => item.inventoryItemId === itemId),
        (item) => getLineStockQuantity(item)
      )
    );
  }

  function getCustomerTabReservedQuantityExceptLine(itemId: string, customerTabId: string, lineId: string) {
    return sumBy(
      appDataRef.current.customerTabs.filter((tab) => tab.status === "open"),
      (tab) => sumBy(
        tab.items.filter(
          (item) => item.inventoryItemId === itemId && !(tab.id === customerTabId && item.id === lineId)
        ),
        (item) => getLineStockQuantity(item)
      )
    );
  }

  function getReservedQuantity(
    item: InventoryItem,
    options?: { ignoreSessionId?: string; ignoreCustomerTabId?: string }
  ) {
    const sessionReserved = getSessionReservedQuantity(item.id, options?.ignoreSessionId);
    return sessionReserved + getCustomerTabReservedQuantity(item.id, options?.ignoreCustomerTabId);
  }

  function getOccupiedQuantity(
    item: InventoryItem,
    options?: { ignoreSessionId?: string; ignoreCustomerTabId?: string }
  ) {
    if (!item.isReusable) {
      return 0;
    }
    return getReservedQuantity(item, options);
  }

  function getAvailableStock(
    item: InventoryItem,
    ignoreSessionId?: string,
    ignoreCustomerTabId?: string
  ) {
    return Math.max(
      0,
      item.stockQty - getReservedQuantity(item, { ignoreSessionId, ignoreCustomerTabId })
    );
  }

  // A tap can run after an earlier local save but before React has rendered it.
  function availableForItemWrite(item: InventoryItem) {
    const data = appDataRef.current;
    const stock = data.inventoryItems.find(entry => entry.id === item.id && entry.active)?.stockQty ?? 0;
    return Math.max(0, stock - getSessionReservedQuantity(item.id, undefined, data)
      - getCustomerTabReservedQuantity(item.id, undefined, data));
  }

  function getAvailableStockForCustomerTabLineUpdate(item: InventoryItem, customerTabId: string, lineId: string) {
    return Math.max(
      0,
      item.stockQty -
        getSessionReservedQuantity(item.id, undefined, appDataRef.current) -
        getCustomerTabReservedQuantityExceptLine(item.id, customerTabId, lineId)
    );
  }

  function getCustomerTabById(customerTabId: string) {
    return appData.customerTabs.find((tab) => tab.id === customerTabId);
  }

  function getCustomerById(customerId?: string) {
    return customerId ? appData.customers.find((customer) => customer.id === customerId) : undefined;
  }

  function getExactCustomerFromSearchState(customerName: string, customerPhone: string) {
    const query = (customerPhone.trim() || customerName.trim()).trim();
    if (!query || normalizedCustomerSearchState.query.trim() !== query) {
      return undefined;
    }
    return findExactCustomerProfileMatch(normalizedCustomerSearchState.customers, customerName, customerPhone);
  }

  async function resolveExactCustomerDraft<T extends CustomerIdentityDraft>(draftValue: T): Promise<T> {
    if (draftValue.customerId) {
      return draftValue;
    }

    const customerName = draftValue.customerName.trim();
    const customerPhone = draftValue.customerPhone.trim();
    if (!customerName && !customerPhone) {
      return draftValue;
    }

    const localMatch = findExactCustomerProfileMatch(appData.customers, customerName, customerPhone);
    const searchStateMatch = localMatch ?? getExactCustomerFromSearchState(customerName, customerPhone);
    if (searchStateMatch) {
      return {
        ...draftValue,
        customerId: searchStateMatch.id,
        customerName: searchStateMatch.name,
        customerPhone: searchStateMatch.phone ?? customerPhone
      };
    }

    if (!normalizedCustomerSearchReadsEnabled) {
      return draftValue;
    }

    try {
      const customers = await loadNormalizedCustomerSearch({
        search: customerPhone || customerName,
        limit: 25
      });
      const remoteMatch = findExactCustomerProfileMatch(customers, customerName, customerPhone);
      if (!remoteMatch) {
        return draftValue;
      }
      return {
        ...draftValue,
        customerId: remoteMatch.id,
        customerName: remoteMatch.name,
        customerPhone: remoteMatch.phone ?? customerPhone
      };
    } catch {
      return draftValue;
    }
  }

  function getBillById(billId: string) {
    return appData.bills.find((bill) => bill.id === billId) ??
      normalizedBillRegisterState.bills.find((bill) => bill.id === billId);
  }

  function getCustomerTabTotal(tab: CustomerTab) {
    return sumBy(tab.items, (item) => item.quantity * item.unitPrice) + sumBy(tab.comboApplications ?? [], (combo) => combo.price);
  }

  function getUnbilledHoppedSessionsForTab(tab: CustomerTab) {
    return getDirectlyLinkedHoppedSessions(appData.sessions, tab.continuedFromSessionIds);
  }

  function getUnbilledHoppedSessionsForSession(session: Session) {
    return getDirectlyLinkedHoppedSessions(appData.sessions, session.continuedFromSessionIds, session.id);
  }

  function getPossibleUnbilledHoppedSessionsForCustomer(name: string, phone: string, excludedIds: string[] = []) {
    const excluded = new Set(excludedIds);
    return getUnbilledHoppedSessionsForCustomer(appData.sessions, name, phone)
      .filter((session) => !excluded.has(session.id) && canEditOrder(session) &&
        (backendConfigured || !consumedHoppedSessionIds.has(session.id)));
  }

  function getContinuationSessionIds(hoppedSession: Session | undefined) {
    if (!hoppedSession) {
      return [];
    }
    return Array.from(new Set([...(hoppedSession.continuedFromSessionIds ?? []), hoppedSession.id]));
  }

  function resetItemForm() {
    setItemForm({
      id: "",
      name: "",
      category: "",
      price: 0,
      stockQty: 0,
      lowStockThreshold: 5,
      unit: "piece",
      isReusable: false,
      barcode: "",
      active: true,
      sellBaseItem: true,
      saleVariants: []
    });
    setUseCustomItemCategory(false);
    setCustomItemCategory("");
  }

  function sanitizeSaleVariants(item: InventoryItem, resolvedCategory: string): SaleVariant[] | undefined {
    if (item.isReusable || resolvedCategory === "Cigarettes") {
      return undefined;
    }
    const variants = (item.saleVariants ?? [])
      .map((variant) => ({
        id: variant.id || createId("variant"),
        name: variant.name.trim(),
        price: Math.max(0, variant.price),
        stockUnitsPerSale: Math.max(1, Math.trunc(variant.stockUnitsPerSale)),
        barcode: variant.barcode?.trim() || undefined,
        active: variant.active
      }))
      .filter((variant) => variant.name);
    return variants.length > 0 ? variants : undefined;
  }

  function closeEditInventoryModal() {
    editItemOpeningRef.current = null;
    setEditItemError("");
    setEditItemSaving(false);
    setEditItemForm(null);
    setUseCustomEditItemCategory(false);
    setCustomEditItemCategory("");
  }

  function beginEditInventoryItem(item: InventoryItem) {
    if (!item.active) {
      window.alert("Restore archived inventory items before editing them.");
      return;
    }
    inventoryTaxRevision.current = taxConfig.revision;
    editItemOpeningRef.current = { ...item };
    setEditItemError("");
    setEditItemSaving(false);
    setEditItemForm({
      ...item,
      barcode: item.barcode ?? ""
    });
    const isKnownCategory = inventoryCategoryOptions.includes(item.category);
    setUseCustomEditItemCategory(!isKnownCategory);
    setCustomEditItemCategory(isKnownCategory ? "" : item.category);
  }

  function formatInventoryOpenUsageMessage(item: InventoryItem, data: AppData) {
    const usage = getInventoryItemOpenUsage(item.id, data.sessions, data.customerTabs, true);
    if (usage.totalQuantity <= 0) {
      return "";
    }
    const contexts = [
      ...usage.sessionMatches.map((entry) => `${entry.label} session (${entry.quantity})`),
      ...usage.tabMatches.map((entry) => `${entry.label} tab (${entry.quantity})`)
    ];
    const preview = contexts.slice(0, 4).join(", ");
    const remaining = contexts.length > 4 ? `, and ${contexts.length - 4} more` : "";
    return `${item.name} is currently used in open work: ${preview}${remaining}. Remove or bill those lines before archiving.`;
  }

  function clearArchivedStockSelection(itemId: string) {
    setInventoryAction((selection) => selection.itemId === itemId
      ? { itemId: "", quantity: 1, reason: "" }
      : selection);
  }

  function availabilityIsPending(itemId: string) {
    const pending = pendingOperationalMutationsRef.current.find((entry) =>
      entry.kind === "setInventoryItemAvailability" && entry.entityId === itemId
    );
    if (!pending && !availabilityInFlightRef.current.has(itemId)) return false;
    setAvailabilityError({ itemId, message: pending?.status === "conflict"
      ? "Review and clear the availability conflict in Live actions, then reopen the latest item."
      : "An availability change for this item is awaiting confirmation. Check Live actions to recover it." });
    return true;
  }

  function beginArchiveInventoryItem(item: InventoryItem) {
    if (!activeUser || !canEditInventory || availabilityIsPending(item.id)) return;
    const usageMessage = formatInventoryOpenUsageMessage(item, appDataRef.current);
    if (!item.active || usageMessage) {
      setAvailabilityError({ itemId: item.id, message: usageMessage || "This item is already archived." });
      return;
    }
    setAvailabilityError(null);
    setInventoryArchiveDraft({ itemId: item.id, catalogRevision: item.catalogRevision, reason: "", remainingStock: item.stockQty });
  }

  async function saveInventoryAvailability(
    action: "archive" | "restore", itemId: string, revision: number | undefined, reason?: string
  ) {
    if (!activeUser || !canEditInventory || availabilityIsPending(itemId)) return;
    setAvailabilityError(null);
    availabilityInFlightRef.current.add(itemId);
    setAvailabilitySavingIds([...availabilityInFlightRef.current]);
    try {
      if (backendConfigured && BACKEND_FEATURE_FLAGS.normalizedInventoryAvailability) {
        if (revision === undefined) {
          setAvailabilityError({ itemId, message: "Refresh inventory and reopen the item before changing its availability." });
          return;
        }
        const mutation = createOperationalMutation("setInventoryItemAvailability",
          action === "archive" ? "Archiving inventory item" : "Restoring inventory item", "inventory_item", itemId,
          { action, expected_catalog_revision: revision, ...(reason ? { reason } : {}), audit_log_id: createId("audit") },
          { retryPolicy: "manual", optimistic: false, acknowledgementRequired: true });
        const outcome = await commitCriticalOperationalChange(mutation, `inventory-availability:${itemId}`);
        if (outcome.status !== "synced") {
          setAvailabilityError({ itemId, message: outcome.status === "conflict"
            ? `${outcome.failureReason} Review the conflict in Live actions before changing availability again.`
            : `${outcome.failureReason} Check Live actions to recover this change.` });
        }
        return;
      }

      const archiving = action === "archive";
      await commitAppDataChange(archiving ? "Archiving inventory item..." : "Restoring inventory item...", (draft) => {
        const item = draft.inventoryItems.find((entry) => entry.id === itemId);
        if (!item || item.active !== archiving || item.catalogRevision !== revision) {
          setAvailabilityError({ itemId, message: "Inventory changed. Reopen the latest item before changing availability." });
          return false;
        }
        const usageMessage = archiving ? formatInventoryOpenUsageMessage(item, draft) : "";
        if (usageMessage) {
          setAvailabilityError({ itemId, message: usageMessage });
          return false;
        }
        item.active = !archiving;
        item.archivedAt = archiving ? new Date().toISOString() : undefined;
        item.archivedByUserId = archiving ? activeUser.id : undefined;
        item.archiveReason = archiving ? reason : undefined;
        addAuditLog(draft, activeUser.id, archiving ? "inventory_archived" : "inventory_restored", "inventory_item", item.id,
          archiving ? `Archived ${item.name}${reason ? `. Reason: ${reason}` : ""}.` : `Restored ${item.name}.`);
      }, () => {
        if (archiving) {
          setInventoryArchiveDraft((draft) => draft?.itemId === itemId ? null : draft);
          clearArchivedStockSelection(itemId);
        }
      });
    } finally {
      availabilityInFlightRef.current.delete(itemId);
      setAvailabilitySavingIds([...availabilityInFlightRef.current]);
    }
  }

  function archiveInventoryItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!inventoryArchiveDraft) return;
    void saveInventoryAvailability("archive", inventoryArchiveDraft.itemId, inventoryArchiveDraft.catalogRevision,
      inventoryArchiveDraft.reason.trim() || undefined);
  }

  function restoreInventoryItem(item: InventoryItem) {
    void saveInventoryAvailability("restore", item.id, item.catalogRevision);
  }

  function getInventoryState(item: InventoryItem): InventoryState {
    if (item.isReusable) {
      return getOccupiedQuantity(item) > 0 ? "occupied" : "available";
    }
    if (item.stockQty <= 0) {
      return "out";
    }
    if (item.stockQty <= item.lowStockThreshold) {
      return "low";
    }
    return "healthy";
  }

  function getInventoryStateLabel(state: InventoryState) {
    if (state === "occupied") {
      return "Occupied";
    }
    if (state === "available") {
      return "Available";
    }
    if (state === "out") {
      return "Out";
    }
    if (state === "low") {
      return "Low";
    }
    return "Healthy";
  }

  function getInventoryStatusDetail(item: InventoryItem) {
    if (item.isReusable) {
      const occupied = getOccupiedQuantity(item);
      const available = getAvailableStock(item);
      return `${occupied} in use - ${available} available`;
    }
    return `${item.stockQty} left - threshold ${item.lowStockThreshold}`;
  }

  function getInventoryPickerDetail(
    item: InventoryItem,
    ignoreSessionId?: string,
    ignoreCustomerTabId?: string
  ) {
    const available = getAvailableStock(item, ignoreSessionId, ignoreCustomerTabId);
    if (item.isReusable) {
      const occupied = getOccupiedQuantity(item, { ignoreSessionId, ignoreCustomerTabId });
      return `${available} available - ${occupied} in use`;
    }
    if (item.cigarettePack) {
      const packs = Math.floor(available / item.cigarettePack.size);
      const loose = available % item.cigarettePack.size;
      return `${available} left (~${packs} pack${packs !== 1 ? "s" : ""}${loose > 0 ? ` + ${loose}` : ""})`;
    }
    return `Available ${available}`;
  }

  function getSellableOptionPickerDetail(
    option: SellableInventoryOption,
    ignoreSessionId?: string,
    ignoreCustomerTabId?: string
  ) {
    const sourceAvailable = getAvailableStock(option.item, ignoreSessionId, ignoreCustomerTabId);
    if (option.isBaseItem) {
      return getInventoryPickerDetail(option.item, ignoreSessionId, ignoreCustomerTabId);
    }
    const sellableQuantity = Math.floor(sourceAvailable / option.stockUnitsPerSale);
    const leftover = sourceAvailable % option.stockUnitsPerSale;
    return `${sellableQuantity} available (${sourceAvailable} ${option.sourceName} in stock, ${option.stockUnitsPerSale} per sale${leftover > 0 ? `, ${leftover} leftover` : ""})`;
  }

  function isSellableOptionUnavailable(
    option: SellableInventoryOption,
    ignoreSessionId?: string,
    ignoreCustomerTabId?: string
  ) {
    return getAvailableStock(option.item, ignoreSessionId, ignoreCustomerTabId) < option.stockUnitsPerSale;
  }

  function handleLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedUsername = loginUsername.trim();
    if (!trimmedUsername) { setLoginError("Username is required."); return; }
    if (!loginPassword.trim()) { setLoginError("Password is required."); return; }
    if (trimmedUsername.length > 64) { setLoginError("Username is too long."); return; }
    if (backendConfigured) {
      void runBlockingAction("Signing in...", async () => {
        const profile = await signInWithUsername(loginUsername, loginPassword);
        const snapshot = await defaultRemoteDataGateway.loadAppDataSnapshot();
        applyRemoteSnapshotWithPending(snapshot, profile.id);
        setActiveUserId(profile.id);
        setLoginError("");
        setRemoteError("");
        setRemoteRestoreState("ready");
        setPosId(null);
        setActiveTab("dashboard");
      }).catch((error: unknown) => {
        setLoginError(error instanceof Error ? error.message : "Invalid username or password.");
      });
      return;
    }
    const candidate = appData.users.find(
      (user) => user.active && user.username.toLowerCase() === loginUsername.trim().toLowerCase()
    );
    void (async () => {
      const matched = candidate && (await verifyPassword(loginPassword, candidate.password ?? "")) ? candidate : null;
      if (!matched) {
        setLoginError("Invalid username or password.");
        return;
      }
      setLoginError("");
      setActiveUserId(matched.id);
      setPosId(null);
      setActiveTab("pos");
    })();
  }

  function handleChangeOwnPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ownPasswordDraft) return;
    if (ownPasswordDraft.password.length < 8) {
      setOwnPasswordError("Password must be at least 8 characters.");
      return;
    }
    if (ownPasswordDraft.password !== ownPasswordDraft.confirm) {
      setOwnPasswordError("Passwords do not match.");
      return;
    }
    setOwnPasswordError("");
    if (backendConfigured) {
      if (!guardRemoteWrite()) {
        setOwnPasswordError(remoteReadOnlyMessage);
        return;
      }
      void runBlockingAction("Updating password...", async () => {
        await changeOwnPasswordRemote(ownPasswordDraft.password);
        setOwnPasswordDraft(null);
      }).catch((error: unknown) => {
        setOwnPasswordError(error instanceof Error ? error.message : "Unable to update password.");
      });
    } else {
      void (async () => {
        if (!activeUser) return;
        const hashed = await hashPassword(ownPasswordDraft.password);
        void commitAppDataChange("Updating password...", (data) => {
          const user = data.users.find((u) => u.id === activeUser.id);
          if (user) user.password = hashed;
        }, () => setOwnPasswordDraft(null));
      })();
    }
  }

  function handleLogout() {
    setLoginUsername("");
    setLoginPassword("");
    setLoginError("");
    setOwnPasswordDraft(null);
    setPosId(null);
    setManageSessionId(null);
    setSettlementDraft(null);
    setSelectedReceiptBillId(null);
    setCheckoutState(null);
    setIsHopMode(false);
    setLastHoppedSessionId(null);
    setPendingWarningDraft(null);
    setPostHopTabLinkDraft(null);
    setShowStartSessionModal(false);
    setStartSessionDraft(createBlankStartSessionDraft());
    setPosNewTab(false);
    setEditCustomerTabDraft(null);
    setEditSessionDraft(null);
    setSelectedCustomerTabId(null);
    setCustomerTabDraft({customerName: "", customerPhone: ""});
    setDashboardCustomerTabDraft({ customerName: "", customerPhone: "" });
    if (backendConfigured) {
      void runBlockingAction("Signing out...", async () => {
        await signOutRemote();
        clearCachedNormalizedOrganizationId();
        setActiveUserId(null);
        setRemoteError("");
        setRemoteRestoreState("ready");
      });
      return;
    }
    clearCachedNormalizedOrganizationId();
    setActiveUserId(null);
  }

  function getPendingBillsForCustomerDetails(customerId?: string, name?: string, phone?: string): Bill[] {
    return findPendingBillsForCustomer(appData.bills, customerId, name, phone);
  }

  function replacePendingBillsForCustomer(
    bills: Bill[],
    pendingBills: Bill[],
    customerId?: string,
    name?: string,
    phone?: string
  ): Bill[] {
    const localPendingIds = new Set(
      findPendingBillsForCustomer(bills, customerId, name, phone).map((bill) => bill.id)
    );
    const freshPendingIds = new Set(pendingBills.map((bill) => bill.id));
    const retainedBills = bills.filter((bill) => !localPendingIds.has(bill.id) || freshPendingIds.has(bill.id));
    return mergeBillsById(pendingBills, retainedBills);
  }

  async function loadFreshPendingBillsForCustomerDetails(
    customerId?: string,
    name?: string,
    phone?: string
  ): Promise<Bill[]> {
    const localPendingBills = getPendingBillsForCustomerDetails(customerId, name, phone);
    if (!backendConfigured || !BACKEND_FEATURE_FLAGS.normalizedBootstrap) {
      return localPendingBills;
    }
    if (!customerId && !normalizeCustomerName(name) && !normalizeCustomerPhone(phone)) {
      return [];
    }
    try {
      const freshPendingBills = await loadNormalizedPendingBills({
        customerId,
        customerName: name,
        customerPhone: phone
      });
      skipRemotePersistRef.current = true;
      setAppData((previous) => ({
        ...previous,
        bills: replacePendingBillsForCustomer(previous.bills, freshPendingBills, customerId, name, phone)
      }));
      return freshPendingBills;
    } catch (error) {
      throw new Error(
        error instanceof Error
          ? `Unable to verify pending bills: ${error.message}`
          : "Unable to verify pending bills from the backend.",
        { cause: error }
      );
    }
  }

  function changePendingDueSelection(action: PendingDueSelectionAction) {
    setCheckoutState((previous) => {
      if (!previous?.pendingSettlement) return previous;
      const pendingSettlement = updatePendingDueSelection(previous.pendingSettlement, checkoutAvailablePendingSettlementBills, action);
      return pendingSettlement === previous.pendingSettlement ? previous : { ...previous, pendingSettlement };
    });
  }

  function createPendingSettlementDraftForCustomer(customerId?: string, name?: string, phone?: string) {
    const pendingBillsForCustomer = getPendingBillsForCustomerDetails(customerId, name, phone).filter(bill => {
      if (customerId && bill.customerId) return customerId === bill.customerId;
      return !phone || !bill.customerPhone || normalizeCustomerPhone(phone) === normalizeCustomerPhone(bill.customerPhone);
    });
    if (pendingBillsForCustomer.length === 0) return undefined;
    const billIds = pendingBillsForCustomer.map((bill) => bill.id);
    const draft: PendingSettlementDraft = {
      availableBillIds: billIds,
      billIds: [],
      paymentMode: "",
      cashAmount: 0,
      upiAmount: 0
    };
    return draft;
  }

  function getPendingBillFocusSearch(pendingBillsForCustomer: Bill[], fallbackLabel: string): string {
    const first = pendingBillsForCustomer[0];
    return first?.customerPhone?.trim() || first?.customerName?.trim() || fallbackLabel.trim() || first?.billNumber || "";
  }

  function viewPendingBillsForWarning() {
    if (!pendingWarningDraft) return;
    const search = getPendingBillFocusSearch(pendingWarningDraft.pendingBills, pendingWarningDraft.customerLabel);
    setPendingWarningDraft(null);
    setPosNewTab(false);
    setShowStartSessionModal(false);
    setSelectedReceiptBillId(null);
    setBillRegisterFocus({ token: Date.now(), search });
    setActiveTab("bills");
  }

  async function doStartSessionDirect(draftValue: StartSessionDraft = startSessionDraft) {
    if (!activeUser || !draftValue.stationId) {
      return;
    }
    const station = appData.stations.find((entry) => entry.id === draftValue.stationId);
    if (!station || getActiveSessionForStation(station.id)) {
      return;
    }
    const pricingSnapshot = snapshotSessionRates(appData.pricingRules, { stationId: station.id, mode: station.mode });
    const sessionPlayMode = station.ltpEnabled ? draftValue.playMode : "group";
    const initialItems: SessionItem[] = [];
    const combo = draftValue.comboId
      ? appData.combos.find((entry) => entry.id === draftValue.comboId && (entry.type ?? "game") === "game" && entry.active && entry.stationIds.includes(station.id))
      : undefined;
    if (draftValue.comboId && !combo) {
      showLiveSyncAlert("The selected combo is no longer available on this station. Review the session before starting.");
      return;
    }
    const comboApplication = combo ? buildComboApplication(combo, sellableInventoryOptions, draftValue.comboChoices) : null;
    if (combo && !comboApplication) {
      window.alert("Select all required combo choices before starting this session.");
      return;
    }
    if (comboApplication) {
      const unavailable = findUnavailableComboSelection(getComboInventorySelections(comboApplication));
      if (unavailable) {
        const item = appData.inventoryItems.find((entry) => entry.id === unavailable[0]);
        window.alert(`Not enough stock available for ${item?.name ?? "one combo item"}.`);
        return;
      }
      initialItems.push(...getComboSessionItems(comboApplication));
    }
    if (station.mode === "unit_sale") {
      const arcadeItem = appData.inventoryItems.find(
        (entry) => entry.id === draftValue.arcadeItemId && entry.active
      );
      if (!arcadeItem) {
        window.alert("Select an arcade coin pack before starting this session.");
        return;
      }
      const upfrontQuantity = clampNumber(draftValue.arcadeQuantity, 1);
      if (getAvailableStock(arcadeItem) < upfrontQuantity) {
        window.alert("Not enough arcade coin packs available.");
        return;
      }
      initialItems.push({
        id: createId("session-item"),
        inventoryItemId: arcadeItem.id,
        name: arcadeItem.name,
        quantity: upfrontQuantity,
        unitPrice: arcadeItem.price,
        addedAt: new Date().toISOString()
      });
    }
    const customerName = draftValue.customerName;
    const customerPhone = draftValue.customerPhone;
    const continuedFromSession = lastHoppedSessionId && postHopContinuationMode === "gaming"
      ? appData.sessions.find((session) => session.id === lastHoppedSessionId)
      : undefined;
    const continuedFromSessionIds = continuedFromSession
      ? getContinuationSessionIds(continuedFromSession)
      : undefined;
    const sessionId = createId("session");
    const startedAt = new Date().toISOString();
    const session: Session = {
      id: sessionId,
      stationId: station.id,
      stationNameSnapshot: station.name,
      mode: station.mode,
      startedAt,
      status: "active",
      customerName: customerName.trim() || undefined,
      customerPhone: customerPhone.trim() || undefined,
      playMode: sessionPlayMode,
      ltpEligible: station.ltpEnabled,
      pricingSnapshot,
      items: initialItems,
      comboApplications: comboApplication ? [comboApplication] : [],
      pauseLogIds: [],
      continuedFromSessionIds,
      customerId: draftValue.customerId
    };
    if (station.mode === "timed" && !getLockedSessionRate(session)) {
      showLiveSyncAlert("No hourly rate covers this start time. Check station pricing before starting.");
      return;
    }
    const comboReservationMovements = comboApplication
      ? initialItems
          .filter((item) => item.comboApplicationId === comboApplication.id)
          .flatMap((sessionItem) => {
            const inventoryEntry = appData.inventoryItems.find((entry) => entry.id === sessionItem.inventoryItemId);
            if (!inventoryEntry || inventoryEntry.isReusable) {
              return [];
            }
            const stockNeeded = getLineStockQuantity(sessionItem);
            return [{
              id: createId("stock"),
              itemId: sessionItem.inventoryItemId,
              type: "session_reservation" as StockMovementType,
              quantity: -stockNeeded,
              reason: `Reserved ${sessionItem.name} for combo ${comboApplication.comboName} on ${station.name}`,
              createdAt: startedAt,
              userId: activeUser.id
            }];
          })
      : [];
    const auditMessage = continuedFromSession
      ? `Started ${sessionPlayMode} session on ${station.name}, continuing hopped session from ${continuedFromSession.stationNameSnapshot}.`
      : comboApplication
        ? `Started ${sessionPlayMode} session on ${station.name} with combo ${comboApplication.comboName}.`
        : `Started ${sessionPlayMode} session on ${station.name}${station.mode === "unit_sale" ? ` with ${initialItems[0]?.quantity ?? 0} ${initialItems[0]?.name ?? "coin pack(s)"}.` : station.ltpEnabled ? " with LTP enabled." : "."}`;
    let retryMutation = continuedFromSession
      ? pendingOperationalMutationsRef.current.find((mutation) => {
          const payload = mutation.payload as { session?: Session };
          return (
            mutation.kind === "startSession" && canViewPendingMutation(mutation, operationalViewer()) &&
            mutation.retryPolicy === "manual" &&
            mutation.status === "failed" &&
            payload.session?.continuedFromSessionIds?.includes(continuedFromSession.id)
          );
        })
      : undefined;
    if (retryMutation) {
      const retryPayload = retryMutation.payload as { session?: Session };
      const getStartRequestSignature = (value: Session | undefined) =>
        JSON.stringify(
          value
            ? {
                stationId: value.stationId,
                mode: value.mode,
                customerId: value.customerId,
                customerName: value.customerName,
                customerPhone: value.customerPhone,
                playMode: value.playMode,
                ltpEligible: value.ltpEligible,
                pricingSnapshot: value.pricingSnapshot,
                items: value.items.map(({ id: _id, addedAt: _addedAt, comboApplicationId: _comboApplicationId, ...item }) => item),
                comboApplications: (value.comboApplications ?? []).map(
                  ({ id: _id, appliedAt: _appliedAt, ...application }) => application
                ),
                continuedFromSessionIds: value.continuedFromSessionIds
              }
            : null
        );
      if (getStartRequestSignature(retryPayload.session) !== getStartRequestSignature(session)) {
        discardOperationalMutation(retryMutation.id);
        retryMutation = undefined;
      }
    }
    const mutation = retryMutation ?? createOperationalMutation(
      "startSession",
      "Starting session",
      "session",
      sessionId,
      {
        session,
        customer: customerName.trim() || customerPhone.trim()
          ? { id: draftValue.customerId ?? createId("customer"), name: customerName, phone: customerPhone, visitAt: startedAt }
          : undefined,
        stockMovements: comboReservationMovements,
        auditLogs: [{
          id: createId("audit"),
          action: "session_started",
          entityType: "session",
          entityId: sessionId,
          message: auditMessage,
          createdAt: startedAt,
          userId: activeUser.id
        }]
      },
      continuedFromSession
        ? {
            retryPolicy: "manual",
            optimistic: false,
            acknowledgementRequired: true
          }
        : undefined
    );
    const finishStart = () => {
      if (activeTab === "pos") setPosId(sessionId);
      setStartSessionDraft(createStartSessionDraft());
      setLastHoppedSessionId(null);
      setPostHopContinuationMode("gaming");
      setPostHopCustomerLocked(true);
      setShowStartSessionModal(false);
    };
    if (continuedFromSession) {
      const outcome = await commitCriticalOperationalChange(
        mutation,
        `hop-continuation:${continuedFromSession.id}`,
        { existingMutation: Boolean(retryMutation) }
      );
      if (outcome.status !== "synced") {
        if (mutation) {
          alertedOperationalMutationIdsRef.current.add(mutation.id);
        }
        window.alert(
          outcome.status === "conflict"
            ? "The next game was not started because the latest server state changed. Review the continuation and try again."
            : `The next game was not started. ${outcome.failureReason}`
        );
        return;
      }
      finishStart();
      return;
    }
    commitOperationalChange(mutation, finishStart);
  }

  async function startSession(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeUser || !startSessionDraft.stationId) {
      return;
    }
    const station = appData.stations.find((entry) => entry.id === startSessionDraft.stationId);
    if (!station || getActiveSessionForStation(station.id)) {
      return;
    }
    let resolvedDraft: StartSessionDraft;
    let pendingForCustomer: Bill[];
    try {
      const result = await runBlockingAction("Checking customer details...", async () => {
        const nextDraft = await resolveExactCustomerDraft(startSessionDraft);
        const pendingBills = await loadFreshPendingBillsForCustomerDetails(
          nextDraft.customerId,
          nextDraft.customerName,
          nextDraft.customerPhone
        );
        return { nextDraft, pendingBills };
      });
      resolvedDraft = result.nextDraft;
      pendingForCustomer = result.pendingBills;
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Unable to verify pending bills.");
      return;
    }
    if (pendingForCustomer.length > 0) {
      const label = resolvedDraft.customerPhone.trim() || resolvedDraft.customerName.trim();
      setPendingWarningDraft({ pendingBills: pendingForCustomer, customerLabel: label, intent: { type: "session", draftValue: resolvedDraft } });
      return;
    }
    await doStartSessionDirect(resolvedDraft);
  }

  async function submitFrame(session: Session, command: Omit<FrameCommand, "sessionId" | "expectedRevision">) {
    if (command.action === "discard" && backendConfigured) return "Frame discard is available in local review.";
    if (!activeUser) return "Sign in again.";
    if (hasPendingOperationalMutationForEntity(pendingOperationalMutationsRef.current, "session", session.id, operationalViewer())) return "Recover the previous action in Live actions first.";
    const organizationId = getCachedNormalizedOrganizationId();
    if (backendConfigured && (!organizationId || organizationId !== displayedOrganizationRef.current || !session.remoteRevision || !defaultRemoteDataGateway.commitOperationalMutation)) return "Refresh this session before recording a frame.";
    const mutation = createOperationalMutation("frameSession", "Recording frame", "session", session.id,
      { ...command, sessionId: session.id, expectedRevision: session.remoteRevision },
      { optimistic: false, retryPolicy: "manual", acknowledgementRequired: true });
    if (!mutation) return "Unable to prepare frame.";
    mutation.organizationId = organizationId;
    if (command.action === "begin") setFrameTap(old => ({ ...old, [session.id]: command.at }));
    const outcome = await commitCriticalOperationalChange(mutation, "frame/" + session.id);
    setFrameTap(old => { const next = { ...old }; delete next[session.id]; return next; });
    return outcome.status === "synced" ? undefined : outcome.failureReason || "Recover the original action in Live actions.";
  }

  function toggleSessionPause(sessionId: string, shouldPause: boolean) {
    if (!activeUser) {
      return;
    }
    const session = appData.sessions.find((entry) => entry.id === sessionId);
    if (!session) {
      return;
    }
    if (!shouldPause && session.frameState?.pending) { window.alert("Save the pending frame before resuming."); return; }
    if (hasPendingOperationalMutationForEntity(pendingOperationalMutationsRef.current, "session", session.id, operationalViewer())) { window.alert("Recover the previous action in Live actions first."); return; }
    const changedAt = new Date().toISOString();
    const auditLog = {
      id: createId("audit"),
      action: shouldPause ? "session_paused" : "session_resumed",
      entityType: "session",
      entityId: sessionId,
      message: `${shouldPause ? "Paused" : "Resumed"} ${session.stationNameSnapshot}.`,
      createdAt: changedAt,
      userId: activeUser.id
    };
    if (shouldPause) {
      const pauseLog = {
        id: createId("pause"),
        sessionId,
        pausedAt: changedAt
      };
      commitOperationalChange(createOperationalMutation(
        "pauseSession",
        "Pausing session",
        "session",
        sessionId,
        { sessionId, pauseLog, auditLog }
      ));
      return;
    }
    const openPause = appData.sessionPauseLogs.find((entry) => entry.sessionId === sessionId && !entry.resumedAt);
    commitOperationalChange(createOperationalMutation(
      "resumeSession",
      "Resuming session",
      "session",
      sessionId,
      { sessionId, pauseLogId: openPause?.id, resumedAt: changedAt, auditLog }
    ));
  }

  function editPauseLogEntry(logId: string, patch: Partial<Pick<SessionPauseLog, "pausedAt" | "resumedAt">>) {
    if (!activeUser) return;
    if (logId.startsWith("frame-pause-")) { window.alert("Frame pauses are fixed. Edit the frame duration instead."); return; }
    const log = appData.sessionPauseLogs.find((entry) => entry.id === logId);
    if (!log) return;
    const session = appData.sessions.find((entry) => entry.id === log.sessionId);
    if (!session) return;
    const newPausedAt = patch.pausedAt ?? log.pausedAt;
    const newResumedAt = patch.resumedAt ?? log.resumedAt;
    if (new Date(newPausedAt).getTime() < new Date(session.startedAt).getTime()) {
      window.alert("Pause time cannot be before the session start time.");
      return;
    }
    if (newResumedAt && new Date(newResumedAt).getTime() <= new Date(newPausedAt).getTime()) {
      window.alert("Resume time must be after pause time.");
      return;
    }
    const otherLogs = appData.sessionPauseLogs.filter((entry) => entry.sessionId === log.sessionId && entry.id !== logId);
    const overlap = otherLogs.some((other) => {
      const otherEnd = other.resumedAt ? new Date(other.resumedAt).getTime() : Infinity;
      const newEnd = newResumedAt ? new Date(newResumedAt).getTime() : Infinity;
      return new Date(newPausedAt).getTime() < otherEnd && new Date(other.pausedAt).getTime() < newEnd;
    });
    if (overlap) {
      window.alert("Pause intervals cannot overlap.");
      return;
    }
    const pauseLog = {
      ...log,
      pausedAt: patch.pausedAt ? new Date(patch.pausedAt).toISOString() : log.pausedAt,
      resumedAt: patch.resumedAt !== undefined
        ? patch.resumedAt ? new Date(patch.resumedAt).toISOString() : undefined
        : log.resumedAt
    };
    const auditLog = {
      id: createId("audit"),
      action: "pause_log_edited",
      entityType: "session",
      entityId: log.sessionId,
      message: `Edited pause log entry for ${session.stationNameSnapshot}.`,
      createdAt: new Date().toISOString(),
      userId: activeUser.id
    };
    commitOperationalChange(createOperationalMutation(
      "editPauseLog",
      "Saving pause log",
      "session",
      log.sessionId,
      { sessionId: log.sessionId, pauseLog, auditLog }
    ), () => setEditingPauseLogId(null));
  }

  function deletePauseLogEntry(logId: string) {
    if (!activeUser) return;
    if (logId.startsWith("frame-pause-")) { window.alert("Frame pauses are fixed. Edit the frame duration instead."); return; }
    const log = appData.sessionPauseLogs.find((entry) => entry.id === logId);
    if (!log) return;
    const session = appData.sessions.find((entry) => entry.id === log.sessionId);
    if (!session) return;
    const auditLog = {
      id: createId("audit"),
      action: "pause_log_deleted",
      entityType: "session",
      entityId: log.sessionId,
      message: `Deleted pause log entry for ${session.stationNameSnapshot}.`,
      createdAt: new Date().toISOString(),
      userId: activeUser.id
    };
    commitOperationalChange(createOperationalMutation(
      "deletePauseLog",
      "Deleting pause log",
      "session",
      log.sessionId,
      { sessionId: log.sessionId, pauseLogId: logId, auditLog }
    ), () => setPauseLogDeleteConfirmId(null));
  }

  function addItemToSession(sessionId: string, form = sessionItemForm[sessionId]) {
    if (!activeUser || !form?.sellableOptionId) {
      return;
    }
    const option = sellableOptionById.get(form.sellableOptionId);
    const item = option?.item;
    const packOf = form.sellAsPackOf;
    const stockUnitsPerSale = packOf ?? option?.stockUnitsPerSale ?? 1;
    const stockNeeded = form.quantity * stockUnitsPerSale;
    const available = item ? availableForItemWrite(item) : 0;
    if (!option || !item || available < stockNeeded) {
      if (packOf && item && available < stockNeeded) {
        window.alert(`Cannot sell as pack - only ${available} cigarettes in stock (need ${stockNeeded} for ${form.quantity} pack${form.quantity !== 1 ? "s" : ""}). Please restock first or sell as singles.`);
      } else {
        window.alert(item?.isReusable ? `${item.name} is currently occupied.` : `Not enough stock available for ${option?.name ?? "that item"}.`);
      }
      return;
    }
    const session = appDataRef.current.sessions.find((entry) => entry.id === sessionId);
    if (!session) {
      return;
    }
    const addedAt = new Date().toISOString();
    const sessionItem: SessionItem = {
      id: createId("session-item"),
      inventoryItemId: item.id,
      name: option.name,
      quantity: clampNumber(form.quantity, 1),
      unitPrice: packOf ? item.cigarettePack!.packPrice : option.price,
      soldAsPackOf: packOf,
      saleVariantId: option.saleVariantId,
      stockUnitsPerSale: option.saleVariantId ? option.stockUnitsPerSale : undefined,
      addedAt
    };
    const stockMovement = !item.isReusable
      ? {
          id: createId("stock"),
          itemId: item.id,
          type: "session_reservation" as StockMovementType,
          quantity: -stockNeeded,
          reason: `Reserved ${option.name} for ${session.stationNameSnapshot}${option.saleVariantId ? ` (${stockNeeded} ${item.name} unit${stockNeeded !== 1 ? "s" : ""})` : ""}`,
          createdAt: addedAt,
          userId: activeUser.id
        }
      : undefined;
    return commitOperationalChange(createOperationalMutation(
      "addSessionItem",
      "Adding session item",
      "session",
      sessionId,
      {
        sessionId,
        item: sessionItem,
        stockMovement,
        auditLog: {
          id: createId("audit"),
          action: "session_item_added",
          entityType: "session",
          entityId: sessionId,
          message: `Added ${option.name}${packOf ? " (pack)" : ""} to ${session.stationNameSnapshot}.`,
          createdAt: addedAt,
          userId: activeUser.id
        }
      }
    ), () => {
      setSessionItemForm((previous) => ({
        ...previous,
        [sessionId]: { sellableOptionId: "", quantity: 1, sellAsPackOf: undefined }
      }));
    });
  }

  function sessionComboReservations(items: SessionItem[], application: SessionComboApplication, session: Session, userId: string) {
    return items.flatMap((sessionItem) => {
      const inventoryEntry = appData.inventoryItems.find((entry) => entry.id === sessionItem.inventoryItemId);
      if (!inventoryEntry || inventoryEntry.isReusable) {
        return [];
      }
      const stockNeeded = getLineStockQuantity(sessionItem);
      return [{
        id: createId("stock"),
        itemId: sessionItem.inventoryItemId,
        type: "session_reservation" as StockMovementType,
        quantity: -stockNeeded,
        reason: `Reserved ${sessionItem.name} for combo ${application.comboName} on ${session.stationNameSnapshot}`,
        createdAt: application.appliedAt,
        userId
      }];
    });
  }

  async function applySessionFoodCombo(session: Session, combo: ComboPackage, choices: Record<string, string[]>) {
    if (!activeUser || session.status === "closed" || session.mode !== "timed" ||
        !appData.combos.includes(combo) || !combo.active || combo.type !== "consumables") return "Refresh this session and choose the combo again.";
    if (hasPendingOperationalMutationForEntity(pendingOperationalMutationsRef.current, "session", session.id, operationalViewer())) {
      return "Confirm the previous action in Live actions before adding a combo.";
    }
    const application = buildComboApplication(combo, sellableInventoryOptions, choices);
    if (!application) return "Review the required combo choices.";
    if (findUnavailableComboSelection(getComboInventorySelections(application))) return "Insufficient stock for these selections.";
    const organizationId = getCachedNormalizedOrganizationId();
    if (backendConfigured && (!organizationId || organizationId !== displayedOrganizationRef.current || !session.remoteRevision ||
        !BACKEND_FEATURE_FLAGS.financialRpcV2 || !defaultRemoteDataGateway.commitOperationalMutation)) {
      return "Refresh the session on a till with financial v2 before applying a combo.";
    }
    const items = getComboSessionItems(application);
    const mutation = createOperationalMutation("applySessionConsumablesCombo", "Applying food/drink combo", "session", session.id, {
      sessionId: session.id, expectedRevision: session.remoteRevision, comboApplication: application, items,
      stockMovements: sessionComboReservations(items, application, session, activeUser.id),
      auditLog: { id: createId("audit"), action: "session_consumables_combo_applied", entityType: "session", entityId: session.id,
        message: `Applied ${combo.name} to ${session.stationNameSnapshot}.`, createdAt: application.appliedAt, userId: activeUser.id }
    }, { retryPolicy: "manual", acknowledgementRequired: true, optimistic: false });
    if (!mutation) return "Unable to prepare combo.";
    mutation.organizationId = organizationId;
    const outcome = await commitCriticalOperationalChange(mutation, "session-food-combo/" + session.id);
    return outcome.status === "synced" ? undefined : outcome.failureReason || "Review the pending action in Live actions.";
  }

  function repeatSessionCombo(sessionId: string, choices: Record<string, string[]>) {
    if (!activeUser) {
      return;
    }
    const session = appData.sessions.find((entry) => entry.id === sessionId && entry.status !== "closed");
    const previousApplication = session?.comboApplications?.filter(application => application.applicationKind !== "consumables").at(-1);
    if (!session || !previousApplication) {
      return;
    }
    const combo = getAvailableCombosForStation(session.stationId).find(entry => entry.id === previousApplication.comboId);
    const repeatedApplication = combo && buildComboApplication(combo, sellableInventoryOptions, choices);
    if (!repeatedApplication) {
      showLiveSyncAlert("This combo is no longer available with the previous choices. Review the current definition.");
      return;
    }
    const selections = getComboInventorySelections(repeatedApplication);
    const unavailable = findUnavailableComboSelection(selections);
    if (unavailable) {
      const item = appData.inventoryItems.find((entry) => entry.id === unavailable[0]);
      window.alert(`Not enough stock available to repeat combo item ${item?.name ?? ""}.`);
      return;
    }
    const repeatedItems = getComboSessionItems(repeatedApplication);
    const stockMovements = sessionComboReservations(repeatedItems, repeatedApplication, session, activeUser.id);
    return commitOperationalChange(createOperationalMutation(
      "repeatSessionCombo",
      "Repeating combo",
      "session",
      sessionId,
      {
        sessionId,
        comboApplication: repeatedApplication,
        items: repeatedItems,
        stockMovements,
        auditLog: {
          id: createId("audit"),
          action: "combo_repeated",
          entityType: "session",
          entityId: sessionId,
          message: `Repeated combo ${repeatedApplication.comboName} on ${session.stationNameSnapshot}.`,
          createdAt: repeatedApplication.appliedAt,
          userId: activeUser.id
        }
      }
    ));
  }

  // The local store acquires a browser lock asynchronously. Serialize tap intents
  // before reading the snapshot, without changing the hosted per-order dispatcher.
  const itemWrites = useRef<Promise<boolean | void> | null>(null);
  const [savingItems, setSavingItems] = useState(false);
  function writePosItem(write: () => Promise<boolean> | void) {
    if (!localStore) return void write();
    const next = (itemWrites.current ?? Promise.resolve(true)).then<boolean | void>(ok =>
      ok === false || activeUserIdRef.current !== activeUserId ? false : write()
    ).catch(error => {
      setRemoteError(getOperationalErrorMessage(error));
      return false;
    });
    itemWrites.current = next;
    setSavingItems(true);
    void next.finally(() => {
      if (itemWrites.current === next) {
        itemWrites.current = null;
        setSavingItems(false);
      }
    });
  }

  function changePosQuantity(source: PosOrder, rowId: string, delta: 1 | -1) {
    const order = "stationId" in source
      ? appDataRef.current.sessions.find(s => s.id === source.id && s.status !== "closed")
      : appDataRef.current.customerTabs.find(t => t.id === source.id && t.status === "open");
    if (!order || !canEditOrder(order)) return;
    const row = orderRows(order.items).find(entry => entry.id === rowId);
    if (!row || row.item.comboApplicationId || row.item.comboId) return;
    const line = row.item;
    const pack = line.soldAsPackOf;
    if (delta < 0) {
      if (row.quantity === 1 && !window.confirm(`Remove ${line.name}${pack ? " (pack of " + pack + ")" : ""} from this order?`)) return;
      if ("stationId" in order) return removeItemFromSession(order.id, line.id, true);
      return line.quantity === 1 ? removeItemFromCustomerTab(order.id, line.id)
        : updateCustomerTabItemQuantity(order.id, line.id, line.quantity - 1, true);
    }
    const option = sellableInventoryOptions.find(o =>
      o.inventoryItemId === line.inventoryItemId && (o.saleVariantId ?? null) === (line.saleVariantId ?? null));
    if (!option || option.name !== line.name ||
        (pack ? !option.isBaseItem || option.item.cigarettePack?.size !== pack ||
          option.item.cigarettePack.packPrice !== line.unitPrice :
          option.price !== line.unitPrice || option.stockUnitsPerSale !== getStockUnitsPerSale(line))) {
      window.alert("This item has changed. Use the menu to add it at its current price and size.");
      return;
    }
    if ("stationId" in order) {
      return addItemToSession(order.id, {sellableOptionId: option.id, quantity: 1, sellAsPackOf: pack});
    } else {
      return updateCustomerTabItemQuantity(order.id, line.id, line.quantity + 1, true);
    }
  }

  function removeItemFromSession(sessionId: string, sessionItemId: string, single = false) {
    if (!activeUser) return;
    const session = appDataRef.current.sessions.find((entry) => entry.id === sessionId);
    const item = session?.items.find((entry) => entry.id === sessionItemId);
    if (!session || !item || item.comboApplicationId || item.comboId) return;
    const partial = single && item.quantity > 1;
    const removedAt = new Date().toISOString();
    const inventoryEntry = appData.inventoryItems.find((entry) => entry.id === item.inventoryItemId);
    const stockMovement = inventoryEntry && !inventoryEntry.isReusable
      ? {
          id: createId("stock"),
          itemId: item.inventoryItemId,
          type: "session_reservation_void" as StockMovementType,
          quantity: partial ? getStockUnitsPerSale(item) : getLineStockQuantity(item),
          reason: `Released from ${session.stationNameSnapshot}`,
          createdAt: removedAt,
          userId: activeUser.id
        }
      : undefined;
    return commitOperationalChange(createOperationalMutation(
      "removeSessionItem",
      "Removing session item",
      "session",
      sessionId,
      {
        sessionId,
        // A legacy server must reject a partial release, never delete the entire line.
        ...(partial ? { decrementItemId: sessionItemId } : { sessionItemId }),
        expectedQuantity: item.quantity,
        stockMovement,
        auditLog: {
          id: createId("audit"),
          action: "session_item_removed",
          entityType: "session",
          entityId: sessionId,
          message: `Removed ${partial ? 1 : item.quantity} × ${item.name} from ${session.stationNameSnapshot}.`,
          createdAt: removedAt,
          userId: activeUser.id
        }
      }
    ));
  }

  function dismissManageSession() {
    setManageSessionId(null);
    setEditSessionDraft((previous) => (previous?.sessionId === manageSessionId ? null : previous));
  }

  function beginEditSessionDetails(session: Session) {
    if (!canEditSessionCustomerDetails) {
      return;
    }
    setEditSessionDraft({
      sessionId: session.id,
      customerId: session.customerId,
      customerName: session.customerName ?? "",
      customerPhone: session.customerPhone ?? "",
      startedAt: formatDateTimeInputValue(session.startedAt)
    });
  }

  function saveSessionDetails(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeUser || !canEditSessionCustomerDetails || !editSessionDraft) {
      return;
    }
    const sourceSession = getSessionById(editSessionDraft.sessionId);
    if (!sourceSession || sourceSession.status === "closed") {
      return;
    }
    if (canEditSessionTiming) {
      const nextStartedAt = parseDateTimeInputValue(editSessionDraft.startedAt);
      if (sourceSession.mode === "timed" && !nextStartedAt) {
        window.alert("Start time is required.");
        return;
      }
      if (sourceSession.mode === "timed" && new Date(nextStartedAt).getTime() > new Date(now).getTime()) {
        window.alert("Start time cannot be in the future.");
        return;
      }
    }
    const nextCustomerName = editSessionDraft.customerName.trim() || undefined;
    const nextCustomerPhone = editSessionDraft.customerPhone.trim() || undefined;
    const changes: string[] = [];
    if ((sourceSession.customerName ?? "") !== (nextCustomerName ?? "")) {
      changes.push(`customer name: ${formatAuditValue(sourceSession.customerName)} -> ${formatAuditValue(nextCustomerName)}`);
    }
    if ((sourceSession.customerPhone ?? "") !== (nextCustomerPhone ?? "")) {
      changes.push(`customer phone: ${formatAuditValue(sourceSession.customerPhone)} -> ${formatAuditValue(nextCustomerPhone)}`);
    }
    let nextStartedAt: string | undefined;
    if (canEditSessionTiming) {
      const parsedStartedAt = parseDateTimeInputValue(editSessionDraft.startedAt);
      const nextStartedAtNorm = new Date(parsedStartedAt).toISOString().substring(0, 19);
      const sessionStartNorm = new Date(sourceSession.startedAt).toISOString().substring(0, 19);
      if (sourceSession.mode === "timed" && parsedStartedAt && nextStartedAtNorm !== sessionStartNorm) {
        changes.push(`start time: ${formatDateTime(sourceSession.startedAt)} -> ${formatDateTime(parsedStartedAt)}`);
        nextStartedAt = parsedStartedAt;
      }
    }
    const changedAt = new Date().toISOString();
    commitOperationalChange(createOperationalMutation(
      "saveLiveSessionDetails",
      "Saving session details",
      "session",
      editSessionDraft.sessionId,
      {
        sessionId: editSessionDraft.sessionId,
        customer: nextCustomerName || nextCustomerPhone
          ? { id: createId("customer"), name: nextCustomerName, phone: nextCustomerPhone, visitAt: sourceSession.startedAt }
          : undefined,
        customerName: nextCustomerName,
        customerPhone: nextCustomerPhone,
        startedAt: nextStartedAt,
        auditLog: changes.length > 0
          ? {
              id: createId("audit"),
              action: "session_details_updated",
              entityType: "session",
              entityId: sourceSession.id,
              message: `Updated ${sourceSession.stationNameSnapshot}: ${changes.join("; ")}`,
              createdAt: changedAt,
              userId: activeUser.id
            }
          : undefined
      }
    ), () => setEditSessionDraft(null));
  }

  function openSessionCheckout(sessionId: string, hop = false) {
    if (!canOperate("session", sessionId)) return;
    if (getSessionById(sessionId)?.frameState?.pending) { window.alert("Save the pending frame before checkout."); return; }
    const session = getSessionById(sessionId);
    if (!session) {
      return;
    }
    if (hasPendingOperationalForSession(sessionId)) {
      window.alert("This session has pending sync changes. Please wait for sync to finish before checkout.");
      scheduleOperationalSync(0);
      return;
    }
    const closedAt = new Date().toISOString();
    // For hopped sessions, use the stored endedAt so the charge is billed at the hop time, not "now"
    const effectiveEndAt = session.closeDisposition === "hopped" && session.endedAt
      ? session.endedAt
      : closedAt;
    const directlyLinkedHops = getUnbilledHoppedSessionsForSession(session);
    setIsHopMode(hop);
    setCheckoutSubmissionError("");
    setCheckoutAttempted(false);
    setCheckoutState({
      mode: "session",
      mutationId: createId("financial"),
      sessionId,
      closedAt,
      hopRevision: session.remoteRevision,
      sessionStartedAt: session.startedAt,
      sessionEndedAt: effectiveEndAt,
      customerId: session.customerId,
      customerName: session.customerName || "",
      customerPhone: checkoutCustomerPhone(appData.customers, session.customerId, session.customerPhone),
      ...blankPayment,
      roundOffEnabled: true,
      lineDiscounts: {},
      hoppedSessionIds: directlyLinkedHops.map((s) => s.id),
      pendingSettlement: createPendingSettlementDraftForCustomer(session.customerId, session.customerName, session.customerPhone),
      ltpOutcome:
        session.ltpEligible && session.playMode === "solo"
          ? session.ltpOutcome
          : undefined
    });
  }

  function createOrSelectCustomerTab(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void openOrCreateCustomerTab(customerTabDraft, {
      updateSaleDraft: true,
      clearDraft: true,
      switchToSale: false
    });
  }

  function completePostHopConsumablesTabSelection(tab: CustomerTab) {
    setSelectedCustomerTabId(tab.id);
    setCustomerTabDraft({
      customerId: tab.customerId,
      customerName: tab.customerName,
      customerPhone: tab.customerPhone ?? ""
    });
    if (activeTab === "pos") setPosId(tab.id); else setActiveTab("sale");
    setShowStartSessionModal(false);
    setPostHopTabLinkDraft(null);
    setLastHoppedSessionId(null);
    setPostHopContinuationMode("gaming");
    setPostHopCustomerLocked(true);
    setStartSessionDraft(createStartSessionDraft());
  }

  async function linkCustomerTabContinuation(
    customerTabId: string,
    continuedFromSessionIds: string[],
    onSuccess?: (tab: CustomerTab) => void
  ) {
    if (!activeUser) {
      return false;
    }
    const targetTab = getCustomerTabById(customerTabId);
    if (!targetTab || targetTab.status !== "open") {
      window.alert("The selected customer tab is no longer open.");
      return false;
    }
    if (!canEditOrder(targetTab) || !ownsSources(continuedFromSessionIds)) {
      window.alert("Only the opening cashier can link these orders. Choose another destination or review the bill.");
      return false;
    }
    const continuationIds = Array.from(new Set(continuedFromSessionIds.filter(Boolean)));
    const linkedAt = new Date().toISOString();
    const auditLogs = continuationIds.map((sessionId) => {
      const hoppedSession = getSessionById(sessionId);
      return {
        id: createId("audit"),
        action: "customer_tab_continuation_linked",
        entityType: "customer_tab" as const,
        entityId: targetTab.id,
        message: `Linked ${targetTab.customerName}'s tab to hopped session from ${hoppedSession?.stationNameSnapshot ?? "previous session"}.`,
        createdAt: linkedAt,
        userId: activeUser.id
      };
    });
    const committed = await commitOperationalChange(createOperationalMutation(
      "linkCustomerTabContinuation",
      "Linking customer tab...",
      "customer_tab",
      targetTab.id,
      {
        customerTabId: targetTab.id,
        continuedFromSessionIds: continuationIds,
        auditLogs
      }
    ), (nextAppData) => {
      const updatedTab = nextAppData.customerTabs.find((tab) => tab.id === targetTab.id) ?? targetTab;
      onSuccess?.(updatedTab);
    });
    if (!committed) {
      window.alert(remoteError || "Unable to link the hopped session to this customer tab.");
    }
    return committed;
  }

  async function openOrCreateCustomerTab(
    draftValue: CustomerTabDraft,
    options?: { updateSaleDraft?: boolean; clearDraft?: boolean; switchToSale?: boolean; continuedFromSessionIds?: string[]; onSuccess?: () => void }
  ) {
    if (!activeUser) {
      return;
    }
    const resolvedDraft = await runBlockingAction("Checking customer details...", () => resolveExactCustomerDraft(draftValue));
    const customerName = resolvedDraft.customerName.trim();
    const customerPhone = resolvedDraft.customerPhone.trim();
    if (!customerName) {
      window.alert("Customer name is required to open a tab.");
      return;
    }
    const matchingCustomer = resolvedDraft.customerId
      ? getCustomerById(resolvedDraft.customerId)
      : findCustomerProfileMatch(appData, customerName, customerPhone);
    const matchingCustomerId = resolvedDraft.customerId ?? matchingCustomer?.id;
    const isContinuation = Boolean(options?.continuedFromSessionIds?.length);
    const existing = appData.customerTabs.find(
      (tab) =>
        tab.status === "open" &&
        (isContinuation
          ? ((matchingCustomerId && tab.customerId === matchingCustomerId) ||
            (customerPhone && tab.customerPhone?.trim() === customerPhone))
          : ((matchingCustomerId && tab.customerId === matchingCustomerId) ||
            tab.customerName.trim().toLowerCase() === customerName.toLowerCase() ||
            (customerPhone && tab.customerPhone?.trim() === customerPhone)))
    );
    if (existing) {
      if (options?.continuedFromSessionIds?.length) {
        linkCustomerTabContinuation(existing.id, options.continuedFromSessionIds, () => {
          setSelectedCustomerTabId(existing.id);
      if (activeTab === "pos") { setPosId(existing.id); setPosNewTab(false); }
          if (options?.updateSaleDraft) {
            setCustomerTabDraft({
              customerId: existing.customerId,
              customerName: existing.customerName,
              customerPhone: existing.customerPhone ?? ""
            });
          }
          if (options?.clearDraft) {
            setDashboardCustomerTabDraft({ customerId: undefined, customerName: "", customerPhone: "" });
          }
          if (options?.switchToSale && activeTab !== "pos") {
            setActiveTab("sale");
          }
          options?.onSuccess?.();
        });
        return;
      }
      setSelectedCustomerTabId(existing.id);
      if (activeTab === "pos") { setPosId(existing.id); setPosNewTab(false); }
      if (options?.updateSaleDraft) {
        setCustomerTabDraft({
          customerId: existing.customerId,
          customerName: existing.customerName,
          customerPhone: existing.customerPhone ?? ""
        });
      }
      if (options?.clearDraft) {
        setDashboardCustomerTabDraft({ customerId: undefined, customerName: "", customerPhone: "" });
      }
      if (options?.switchToSale && activeTab !== "pos") {
        setActiveTab("sale");
      }
      options?.onSuccess?.();
      return;
    }

    let pendingForCustomer: Bill[];
    try {
      pendingForCustomer = await runBlockingAction("Checking pending bills...", () =>
        loadFreshPendingBillsForCustomerDetails(resolvedDraft.customerId, customerName, customerPhone)
      );
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Unable to verify pending bills.");
      return;
    }
    if (pendingForCustomer.length > 0) {
      const label = customerPhone || customerName;
      setPendingWarningDraft({ pendingBills: pendingForCustomer, customerLabel: label, intent: { type: "tab", draftValue: resolvedDraft, options } });
      return;
    }
    doCommitTabDirect(resolvedDraft, options);
  }

  function doCommitTabDirect(
    draftValue: CustomerTabDraft,
    options?: { updateSaleDraft?: boolean; clearDraft?: boolean; switchToSale?: boolean; continuedFromSessionIds?: string[]; onSuccess?: () => void }
  ) {
    if (!activeUser) {
      return;
    }
    const customerName = draftValue.customerName.trim();
    const customerPhone = draftValue.customerPhone.trim();
    const tabId = createId("customer-tab");
    let resolvedCustomerId = draftValue.customerId;
    const createdAt = new Date().toISOString();
    const continuedFromSession = options?.continuedFromSessionIds?.[0]
      ? appData.sessions.find((session) => session.id === options.continuedFromSessionIds![0])
      : undefined;
    commitOperationalChange(createOperationalMutation(
      "openCustomerTab",
      "Opening customer tab",
      "customer_tab",
      tabId,
      {
        tab: {
          id: tabId,
          customerName,
          customerPhone: customerPhone || undefined,
          status: "open",
          createdAt,
          items: [],
          continuedFromSessionIds: options?.continuedFromSessionIds?.length
            ? Array.from(new Set(options.continuedFromSessionIds))
            : undefined
        },
        customer: customerName || customerPhone
          ? { id: resolvedCustomerId ?? createId("customer"), name: customerName, phone: customerPhone, visitAt: createdAt }
          : undefined,
        auditLog: {
          id: createId("audit"),
          action: "customer_tab_opened",
          entityType: "customer_tab",
          entityId: tabId,
          message: continuedFromSession
            ? `Opened customer tab for ${customerName}, continuing hopped session from ${continuedFromSession.stationNameSnapshot}.`
            : `Opened customer tab for ${customerName}.`,
          createdAt,
          userId: activeUser.id
        }
      }
    ), (nextAppData) => {
      resolvedCustomerId = nextAppData.customerTabs.find((tab) => tab.id === tabId)?.customerId;
      setSelectedCustomerTabId(tabId);
      if (activeTab === "pos") { setPosId(tabId); setPosNewTab(false); }
      if (options?.updateSaleDraft) {
        setCustomerTabDraft({ customerId: resolvedCustomerId, customerName, customerPhone });
      }
      if (options?.clearDraft) {
        setDashboardCustomerTabDraft({ customerId: undefined, customerName: "", customerPhone: "" });
      }
      if (options?.switchToSale && activeTab !== "pos") {
        setActiveTab("sale");
      }
      options?.onSuccess?.();
    });
  }

  function createDashboardCustomerTab(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void openOrCreateCustomerTab(dashboardCustomerTabDraft, {
      updateSaleDraft: true,
      clearDraft: true,
      switchToSale: false
    });
  }

  function beginEditCustomerTabDetails(tab: CustomerTab) {
    if (!canEditSessionCustomerDetails || tab.status !== "open") {
      return;
    }
    setEditCustomerTabDraft({
      customerTabId: tab.id,
      customerId: tab.customerId,
      customerName: tab.customerName,
      customerPhone: tab.customerPhone ?? ""
    });
  }

  function saveCustomerTabDetails(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeUser || !canEditSessionCustomerDetails || !editCustomerTabDraft) {
      return;
    }
    const nextCustomerName = editCustomerTabDraft.customerName.trim();
    if (!nextCustomerName) {
      window.alert("Customer name is required.");
      return;
    }
    const nextCustomerPhone = editCustomerTabDraft.customerPhone.trim() || undefined;
    let resolvedCustomerId = editCustomerTabDraft.customerId;
    const sourceTab = appData.customerTabs.find((entry) => entry.id === editCustomerTabDraft.customerTabId && entry.status === "open");
    if (!sourceTab) {
      return;
    }
    const changes: string[] = [];
    if (sourceTab.customerName !== nextCustomerName) {
      changes.push(`customer name: ${formatAuditValue(sourceTab.customerName)} -> ${formatAuditValue(nextCustomerName)}`);
    }
    if ((sourceTab.customerPhone ?? "") !== (nextCustomerPhone ?? "")) {
      changes.push(`customer phone: ${formatAuditValue(sourceTab.customerPhone)} -> ${formatAuditValue(nextCustomerPhone)}`);
    }
    const changedAt = new Date().toISOString();
    commitOperationalChange(createOperationalMutation(
      "saveLiveCustomerTabDetails",
      "Saving customer details",
      "customer_tab",
      editCustomerTabDraft.customerTabId,
      {
        customerTabId: editCustomerTabDraft.customerTabId,
        customer: { id: resolvedCustomerId ?? createId("customer"), name: nextCustomerName, phone: nextCustomerPhone, visitAt: sourceTab.createdAt },
        customerName: nextCustomerName,
        customerPhone: nextCustomerPhone,
        auditLog: changes.length > 0
          ? {
              id: createId("audit"),
              action: "customer_tab_details_updated",
              entityType: "customer_tab",
              entityId: sourceTab.id,
              message: `Updated customer tab: ${changes.join("; ")}`,
              createdAt: changedAt,
              userId: activeUser.id
            }
          : undefined
      }
    ), (nextAppData) => {
      resolvedCustomerId = nextAppData.customerTabs.find((tab) => tab.id === sourceTab.id)?.customerId;
      setCustomerTabDraft({
        customerId: resolvedCustomerId,
        customerName: nextCustomerName,
        customerPhone: nextCustomerPhone ?? ""
      });
      setEditCustomerTabDraft(null);
    });
  }

  function beginEditCustomerProfile(customer: Customer) {
    if (!canManageUsers) {
      return;
    }
    setEditCustomerProfileDraft({
      originalName: customer.name,
      originalPhone: customer.phone ?? "",
      customerId: customer.id,
      name: customer.name,
      phone: customer.phone ?? ""
    });
  }

  function saveCustomerProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeUser || !canManageUsers || !editCustomerProfileDraft) {
      return;
    }
    const nextName = editCustomerProfileDraft.name.trim();
    const nextPhone = editCustomerProfileDraft.phone.trim();
    if (!nextName) {
      window.alert("Customer name is required.");
      return;
    }
    const duplicate = appData.customers.find((customer) => {
      if (customer.id === editCustomerProfileDraft.customerId) {
        return false;
      }
      const samePhone = nextPhone && normalizeCustomerPhone(customer.phone) === normalizeCustomerPhone(nextPhone);
      const sameNameOnly =
        !nextPhone &&
        !normalizeCustomerPhone(customer.phone) &&
        normalizeCustomerName(customer.name) === normalizeCustomerName(nextName);
      return samePhone || sameNameOnly;
    });
    if (duplicate) {
      window.alert("Another customer profile already uses the same phone or name.");
      return;
    }
    if (hostedOrders) {
      if (!guardRemoteWrite() || !displayedVenue) return;
      const edit = editCustomerProfileDraft;
      const mutation_id = createId("profile");
      void runBlockingAction("Saving customer profile...", async () => {
        const {data,error} = await getSupabaseClient().rpc("update_customer_profile", {payload:{
          organization_id: displayedVenue, mutation_id, customer_id: edit.customerId, name: nextName, phone: nextPhone,
          previous_name: edit.originalName, previous_phone: edit.originalPhone
        }});
        if (error || data?.organization_id !== displayedVenue || data?.mutation_id !== mutation_id || data?.customer_id !== edit.customerId) {
          throw new Error(error?.message ?? "Check the customer profile before resubmitting.");
        }
        const snapshot = await defaultRemoteDataGateway.loadAppDataSnapshot();
        if (activeUserIdRef.current === activeUser.id && displayedOrganizationRef.current === displayedVenue &&
            snapshot.organizationId === displayedVenue) {
          applyRemoteSnapshotWithPending(snapshot);
          setEditCustomerProfileDraft(null);
          setNormalizedCustomerHistoryRefreshSignal(value => value + 1);
        }
      }).catch(error => setRemoteError(getOperationalErrorMessage(error)));
      return;
    }
    void commitAppDataChange("Saving customer profile...", (draft) => {
      const customer = draft.customers.find((entry) => entry.id === editCustomerProfileDraft.customerId);
      if (!customer) {
        return false;
      }
      const previousName = customer.name;
      const previousPhone = customer.phone;
      customer.name = nextName;
      customer.phone = nextPhone || undefined;
      for (const session of draft.sessions) {
        if (session.customerId === customer.id) {
          session.customerName = nextName;
          session.customerPhone = nextPhone || undefined;
        }
      }
      for (const tab of draft.customerTabs) {
        if (tab.customerId === customer.id) {
          tab.customerName = nextName;
          tab.customerPhone = nextPhone || undefined;
        }
      }
      for (const bill of draft.bills) {
        if (bill.customerId === customer.id) {
          bill.customerName = nextName;
          bill.customerPhone = nextPhone || undefined;
        }
      }
      addAuditLog(
        draft,
        activeUser.id,
        "customer_profile_updated",
        "customer",
        customer.id,
        `Updated customer profile: name ${formatAuditValue(previousName)} -> ${formatAuditValue(nextName)}; phone ${formatAuditValue(previousPhone)} -> ${formatAuditValue(nextPhone)}`
      );
    }, () => setEditCustomerProfileDraft(null));
  }

  function addItemToCustomerTab(customerTabId: string, option: SellableInventoryOption, sellAsPackOf?: number) {
    const targetTab = appDataRef.current.customerTabs.find((tab) => tab.id === customerTabId && tab.status === "open");
    const item = option.item;
    if (!activeUser || !targetTab) {
      window.alert("Open or select a customer tab first.");
      return;
    }
    const stockNeeded = sellAsPackOf ?? option.stockUnitsPerSale;
    const available = item ? availableForItemWrite(item) : 0;
    if (available < stockNeeded) {
      if (sellAsPackOf) {
        window.alert(`Cannot sell as pack - only ${available} cigarettes in stock (need ${sellAsPackOf} for 1 pack). Please restock first or sell as singles.`);
      } else {
        window.alert(item.isReusable ? `${item.name} is currently occupied.` : `${option.name} is out of stock.`);
      }
      return;
    }
    const addedAt = new Date().toISOString();
    const line = {
      id: createId("customer-tab-item"),
      inventoryItemId: item.id,
      name: option.name,
      quantity: 1,
      unitPrice: sellAsPackOf ? item.cigarettePack!.packPrice : option.price,
      soldAsPackOf: sellAsPackOf,
      saleVariantId: option.saleVariantId,
      stockUnitsPerSale: option.saleVariantId ? option.stockUnitsPerSale : undefined,
      addedAt
    };
    const existing = matchingItem(targetTab.items, line);
    return commitOperationalChange(createOperationalMutation(
      "addCustomerTabItem",
      "Adding customer tab item",
      "customer_tab",
      targetTab.id,
      {
        customerTabId: targetTab.id,
        line,
        expectedQuantity: existing?.quantity ?? 0,
        expectedLineId: existing?.id,
        quantityDelta: 1,
        auditLog: {
          id: createId("audit"),
          action: "customer_tab_item_added",
          entityType: "customer_tab",
          entityId: targetTab.id,
          message: `Added ${option.name}${sellAsPackOf ? " (pack)" : ""} to ${targetTab.customerName}'s tab.`,
          createdAt: addedAt,
          userId: activeUser.id
        }
      }
    ));
  }

  function applyComboToCustomerTab(customerTabId: string, comboId: string, choices: Record<string, string[]> = {}) {
    const targetTab = appData.customerTabs.find((tab) => tab.id === customerTabId && tab.status === "open");
    const combo = appData.combos.find((entry) => entry.id === comboId && entry.active && entry.type === "consumables");
    if (!activeUser || !targetTab || !combo) {
      window.alert("Open a customer tab and choose an active consumables combo first.");
      return;
    }
    if (pendingOperationalMutationsRef.current.some(entry => entry.kind === "applyCustomerTabCombo" &&
        entry.confirmTabCombo && canViewPendingMutation(entry, operationalViewer()) && entry.entityId === customerTabId && entry.status === "failed")) {
      showLiveSyncAlert("Recover the unconfirmed combo application in Live actions before applying another combo.");
      return;
    }
    const comboApplication = buildComboApplication(combo, sellableInventoryOptions, choices);
    if (!comboApplication) {
      window.alert("Select all required combo choices before applying this combo.");
      return;
    }
    const selections = getComboInventorySelections(comboApplication);
    const unavailable = findUnavailableComboSelection(selections);
    if (unavailable) {
      const [itemId] = unavailable;
      const item = appData.inventoryItems.find((entry) => entry.id === itemId);
      window.alert(`${item?.name ?? "One combo item"} is not available in the required quantity.`);
      return;
    }
    const appliedAt = comboApplication.appliedAt;
    const mutation = createOperationalMutation(
      "applyCustomerTabCombo",
      "Applying customer tab combo",
      "customer_tab",
      targetTab.id,
      {
        customerTabId: targetTab.id,
        comboApplication,
        items: getComboCustomerTabItems(comboApplication),
        auditLog: {
          id: createId("audit"),
          action: "customer_tab_combo_applied",
          entityType: "customer_tab",
          entityId: targetTab.id,
          message: `Applied combo ${combo.name} to ${targetTab.customerName}'s tab.`,
          createdAt: appliedAt,
          userId: activeUser.id
        }
      }
    );
    if (!mutation) return;
    if (backendConfigured && BACKEND_FEATURE_FLAGS.normalizedTabRejection) {
      const venue = getCachedNormalizedOrganizationId();
      if (!venue || venue !== displayedOrganizationRef.current) {
        showLiveSyncAlert("Refresh this venue before applying the combo.");
        return;
      }
      mutation.organizationId = venue;
      mutation.confirmTabCombo = true;
      mutation.tabComboBaseRevision = targetTab.remoteRevision;
      mutation.retryPolicy = "manual";
    }
    commitOperationalChange(mutation);
  }

  function updateCustomerTabItemQuantity(customerTabId: string, lineId: string, quantity: number, pos = false) {
    const targetTab = appDataRef.current.customerTabs.find((tab) => tab.id === customerTabId && tab.status === "open");
    if (!activeUser || !targetTab) {
      return;
    }
    const nextQuantity = clampNumber(quantity, 1);
    const currentLine = targetTab.items.find((entry) => entry.id === lineId);
    if (!currentLine) {
      return;
    }
    if (currentLine.comboApplicationId) {
      window.alert("Included combo items cannot be edited directly. Apply the combo again if the customer wants another set.");
      return;
    }
    if (currentLine.quantity === nextQuantity) {
      return;
    }
    const currentItem = currentLine
      ? appDataRef.current.inventoryItems.find((entry) => entry.id === currentLine.inventoryItemId && entry.active)
      : undefined;
    const availableForLineUpdate = currentItem
      ? getAvailableStockForCustomerTabLineUpdate(currentItem, targetTab.id, lineId)
      : 0;
    if (
      nextQuantity > currentLine.quantity &&
      currentItem &&
      getLineStockQuantity({ ...currentLine, quantity: nextQuantity }) > availableForLineUpdate
    ) {
      const availableSaleUnits = Math.floor(availableForLineUpdate / getStockUnitsPerSale(currentLine));
      window.alert(`Only ${availableSaleUnits} available for ${currentLine.name}.`);
      return;
    }
    return commitOperationalChange(createOperationalMutation(
      "updateCustomerTabItemQuantity",
      "Updating customer tab item quantity",
      "customer_tab",
      targetTab.id,
      { customerTabId: targetTab.id, lineId, quantity: nextQuantity, ...(pos ? { expectedQuantity: currentLine.quantity } : {}) }
    ));
  }

  function removeItemFromCustomerTab(customerTabId: string, lineId: string) {
    const targetTab = appDataRef.current.customerTabs.find((tab) => tab.id === customerTabId && tab.status === "open");
    if (!activeUser || !targetTab) {
      return;
    }
    const line = targetTab.items.find((entry) => entry.id === lineId);
    if (line?.comboApplicationId) {
      window.alert("Included combo items cannot be removed directly. Remove or void the whole tab during checkout if needed.");
      return;
    }
    const removedAt = new Date().toISOString();
    return commitOperationalChange(createOperationalMutation(
      "removeCustomerTabItem",
      "Removing customer tab item",
      "customer_tab",
      targetTab.id,
      {
        customerTabId: targetTab.id,
        lineId,
        expectedQuantity: line?.quantity,
        auditLog: line
          ? {
              id: createId("audit"),
              action: "customer_tab_item_removed",
              entityType: "customer_tab",
              entityId: targetTab.id,
              message: `Removed ${line.name} from ${targetTab.customerName}'s tab.`,
              createdAt: removedAt,
              userId: activeUser.id
            }
          : undefined
      }
    ));
  }

  function beginCustomerTabCheckout() {
    if (hostedOrders && selectedCustomerTab) {
      void beginCustomerTabCheckoutById(selectedCustomerTab.id);
      return;
    }
    if (selectedCustomerTab && !canEditOrder(selectedCustomerTab)) return;
    const previousHops = selectedCustomerTab ? getUnbilledHoppedSessionsForTab(selectedCustomerTab) : [];
    if (!selectedCustomerTab || (selectedCustomerTab.items.length === 0 && previousHops.length === 0)) {
      window.alert("Open a customer tab and add items first.");
      return;
    }
    if (hasPendingOperationalForCustomerTab(selectedCustomerTab.id)) {
      window.alert("This customer tab has pending sync changes. Please wait for sync to finish before checkout.");
      scheduleOperationalSync(0);
      return;
    }
    setCheckoutSubmissionError("");
    setCheckoutAttempted(false);
    setCheckoutState({
      mode: "customer_tab",
      mutationId: createId("financial"),
      customerTabId: selectedCustomerTab.id,
      customerId: selectedCustomerTab.customerId,
      customerName: selectedCustomerTab.customerName,
      customerPhone: checkoutCustomerPhone(appData.customers, selectedCustomerTab.customerId, selectedCustomerTab.customerPhone),
      ...blankPayment,
      roundOffEnabled: true,
      lineDiscounts: {},
      hoppedSessionIds: previousHops.map((session) => session.id),
      pendingSettlement: createPendingSettlementDraftForCustomer(
        selectedCustomerTab.customerId,
        selectedCustomerTab.customerName,
        selectedCustomerTab.customerPhone
      )
    });
  }

  function openCustomerTabWorkspace(customerTabId: string) {
    const tab = getCustomerTabById(customerTabId);
    if (!tab || tab.status !== "open") {
      return;
    }
    setSelectedCustomerTabId(tab.id);
    setCustomerTabDraft({
      customerId: tab.customerId,
      customerName: tab.customerName,
      customerPhone: tab.customerPhone ?? ""
    });
    setActiveTab("sale");
  }

  async function beginCustomerTabCheckoutById(customerTabId: string) {
    if (!canOperate("customer_tab", customerTabId) || verifyingTabRef.current) return;
    let tab = getCustomerTabById(customerTabId);
    if (hostedOrders) {
      if (!guardRemoteWrite() || !activeUser || !displayedVenue) return;
      const pending = () => hasPendingOperationalMutationForEntity(
        pendingOperationalMutationsRef.current, "customer_tab", customerTabId, operationalViewer());
      if (pending()) {
        scheduleOperationalSync(0);
        window.alert("Wait for the last item to save before closing this bill.");
        return;
      }
      // A write receipt can arrive ahead of the corresponding item rows.
      // Read just this tab in event order before presenting its bill.
      verifyingTabRef.current = true;
      try {
        const snapshot = await runBlockingAction("Checking order…", () =>
          defaultRemoteDataGateway.refreshOrders!(displayedVenue, {sessionIds: [], customerTabIds: [customerTabId]}));
        if (activeUserIdRef.current !== activeUser.id || displayedOrganizationRef.current !== displayedVenue ||
            snapshot.organizationId !== displayedVenue || pending()) return;
        applyRemoteSnapshotWithPending(snapshot);
        tab = appDataRef.current.customerTabs.find(row => row.id === customerTabId);
        if (!tab || tab.status !== "open" || (activeUser.role === "receptionist" && tab.orderOwnerId !== activeUser.id)) {
          window.alert("The tab has closed or changed hands. Check the floor before billing.");
          return;
        }
      } catch {
        window.alert("Unable to verify the order. Reconnect and check the tab before billing.");
        return;
      } finally {
        verifyingTabRef.current = false;
      }
    }
    const previousHops = tab ? getUnbilledHoppedSessionsForTab(tab) : [];
    if (!tab || tab.status !== "open" || (tab.items.length === 0 && previousHops.length === 0)) {
      window.alert("Open a customer tab and add items first.");
      return;
    }
    if (hasPendingOperationalForCustomerTab(tab.id)) {
      window.alert("This customer tab has pending sync changes. Please wait for sync to finish before checkout.");
      scheduleOperationalSync(0);
      return;
    }
    setSelectedCustomerTabId(tab.id);
    setCustomerTabDraft({
      customerId: tab.customerId,
      customerName: tab.customerName,
      customerPhone: tab.customerPhone ?? ""
    });
    setCheckoutSubmissionError("");
    setCheckoutAttempted(false);
    setCheckoutState({
      mode: "customer_tab",
      mutationId: createId("financial"),
      customerTabId: tab.id,
      customerId: tab.customerId,
      customerName: tab.customerName,
      customerPhone: checkoutCustomerPhone(appData.customers, tab.customerId, tab.customerPhone),
      ...blankPayment,
      roundOffEnabled: true,
      lineDiscounts: {},
      hoppedSessionIds: previousHops.map((session) => session.id),
      pendingSettlement: createPendingSettlementDraftForCustomer(tab.customerId, tab.customerName, tab.customerPhone)
    });
  }

  async function rejectSession(sessionId: string) {
    if (getSessionById(sessionId)?.frameState?.pending) { window.alert("Save the pending frame before closing."); return; }
    if (!activeUser) {
      return;
    }
    const session = getSessionById(sessionId);
    if (!session || session.status === "closed") {
      return;
    }
    const finishReject = () => {
      setCheckoutState((previous) =>
        previous?.mode === "session" && previous.sessionId === sessionId ? null : previous
      );
      setManageSessionId((previous) => (previous === sessionId ? null : previous));
    };
    const retryMutation = pendingOperationalMutationsRef.current.find(
      (mutation) =>
        mutation.kind === "rejectSession" && canViewPendingMutation(mutation, operationalViewer()) &&
        mutation.entityId === sessionId &&
        mutation.retryPolicy === "manual" &&
        mutation.status === "failed"
    );
    if (hasPendingOperationalForSession(sessionId) && !retryMutation) {
      window.alert("This session has pending sync changes. Please wait for sync to finish before rejecting it.");
      scheduleOperationalSync(0);
      return;
    }
    if (retryMutation) {
      const outcome = await commitCriticalOperationalChange(
        retryMutation,
        `reject-session:${sessionId}`,
        { existingMutation: true }
      );
      if (outcome.status !== "synced") {
        window.alert(`The previous rejection is still unconfirmed. Check Live actions for its status. ${outcome.failureReason}`);
        return;
      }
      finishReject();
      return;
    }
    const reason = window.prompt("Enter reason for rejecting this session:");
    if (!reason?.trim()) {
      return;
    }
    const rejectedAt = new Date().toISOString();
    const rejectedSession = cloneValue(session);
    const releasedContinuationIds = [...(rejectedSession.continuedFromSessionIds ?? [])];
    const openPause =
      rejectedSession.status === "paused"
        ? appData.sessionPauseLogs.find((entry) => entry.sessionId === sessionId && !entry.resumedAt)
        : undefined;
    const rejectedPause = openPause ? cloneValue(openPause) : undefined;
    if (rejectedPause) {
      rejectedPause.resumedAt = rejectedAt;
    }
    rejectedSession.status = "closed";
    rejectedSession.endedAt = rejectedAt;
    rejectedSession.closeDisposition = "rejected";
    rejectedSession.closeReason = reason.trim();
    rejectedSession.continuedFromSessionIds = [];
    const mutation = createOperationalMutation(
      "rejectSession",
      "Rejecting session",
      "session",
      sessionId,
      {
        session: rejectedSession,
        pauseLog: rejectedPause,
        auditLog: {
          id: createId("audit"),
          action: "session_rejected",
          entityType: "session",
          entityId: sessionId,
          message: `Rejected ${rejectedSession.stationNameSnapshot}. Reason: ${reason.trim()}${releasedContinuationIds.length > 0 ? ` Released ${releasedContinuationIds.length} prior game continuation${releasedContinuationIds.length === 1 ? "" : "s"}.` : ""}`,
          createdAt: rejectedAt,
          userId: activeUser.id
        }
      },
      { retryPolicy: "manual", optimistic: false, acknowledgementRequired: true }
    );
    if (mutation && backendConfigured && BACKEND_FEATURE_FLAGS.normalizedSessionRejection) {
      if (!session.remoteRevision) {
        window.alert("Refresh the floor before rejecting this session.");
        return;
      }
      if (!displayedVenue) return window.alert("Refresh to verify the venue before rejecting.");
      mutation.organizationId = displayedVenue;
      mutation.rejectionRevision = session.remoteRevision;
    }
    const outcome = await commitCriticalOperationalChange(mutation, `reject-session:${sessionId}`);
    if (mutation && isScopedRejection(mutation)) {
      if (!canViewPendingMutation(mutation, operationalViewer())) return;
      if (outcome.status === "failed" && pendingOperationalMutationsRef.current.some(entry => entry.id === mutation.id)) return;
    }
    if (outcome.status !== "synced") {
      window.alert(
        outcome.status === "conflict"
          ? "The server reported a conflict. Refresh and review the session before trying again."
          : `The rejection is unconfirmed. Check Live actions and recover the same action. ${outcome.failureReason}`
      );
      return;
    }
    finishReject();
  }

  async function hopSession() {
    if (!activeUser || !checkoutState || checkoutState.mode !== "session" || !checkoutState.sessionId) {
      return;
    }
    const sessionId = checkoutState.sessionId;
    setCheckoutSubmissionError("");
    if (backendConfigured && !guardRemoteWrite()) {
      setCheckoutSubmissionError(remoteReadOnlyMessage);
      return;
    }
    if (backendConfigured && !online) {
      setCheckoutSubmissionError("An internet connection is required to confirm a game hop safely.");
      return;
    }
    const retryMutation = pendingOperationalMutationsRef.current.find(
      (mutation) =>
        mutation.kind === "hopSession" && canViewPendingMutation(mutation, operationalViewer()) &&
        mutation.entityId === sessionId &&
        mutation.retryPolicy === "manual" &&
        mutation.status === "failed"
    );
    if (hasPendingOperationalForSession(sessionId) && !retryMutation) {
      setCheckoutSubmissionError("This session has pending sync changes. Please wait for sync to finish before hopping.");
      scheduleOperationalSync(0);
      return;
    }
    const effectiveEndAt = checkoutState.sessionEndedAt ?? checkoutState.closedAt ?? new Date().toISOString();
    // Capture customer before clearing checkout state
    const hopCustomerName = checkoutState.customerName;
    const hopCustomerPhone = checkoutState.customerPhone;
    const hopCustomerId = checkoutState.customerId;
    if (new Date(effectiveEndAt).getTime() > Date.now()) {
      setCheckoutSubmissionError("Session end time cannot be in the future.");
      return;
    }
    const targetSession = getSessionById(sessionId);
    if (!targetSession || (targetSession.status === "closed" && !retryMutation?.hopRevision)) {
      return;
    }
    if (!retryMutation && requiresLtpResult(targetSession) && !isLtpOutcome(checkoutState.ltpOutcome)) {
      setCheckoutSubmissionError("Select the LTP result before saving it and hopping.");
      return;
    }
    const hoppedAt = new Date().toISOString();
    const hoppedSession = cloneValue(targetSession);
    const openPause =
      hoppedSession.status === "paused"
        ? appData.sessionPauseLogs.find((entry) => entry.sessionId === sessionId && !entry.resumedAt)
        : undefined;
    if (!retryMutation && (Date.parse(effectiveEndAt) < Date.parse(targetSession.startedAt) ||
        (openPause && Date.parse(effectiveEndAt) < Date.parse(openPause.pausedAt)))) {
      setCheckoutSubmissionError("Game hop cannot end before the saved start or the current pause.");
      return;
    }
    const hoppedPause = openPause ? cloneValue(openPause) : undefined;
    if (targetSession.status === "paused") {
      if (hoppedPause) {
        hoppedPause.resumedAt = effectiveEndAt;
      }
    }
    hoppedSession.status = "closed";
    hoppedSession.endedAt = effectiveEndAt;
    hoppedSession.closeDisposition = "hopped";
    if (!retryMutation && requiresLtpResult(targetSession)) {
      hoppedSession.ltpOutcome = checkoutState.ltpOutcome;
      hoppedSession.ltpDiscountApplied = false;
    }
    const mutation = retryMutation ?? createOperationalMutation(
        "hopSession",
        "Closing session for game hop",
        "session",
        sessionId,
        {
          session: hoppedSession,
          pauseLog: hoppedPause,
          auditLog: {
            id: createId("audit"),
            action: "session_hopped",
            entityType: "session",
            entityId: sessionId,
            message: `Game hop: closed ${hoppedSession.stationNameSnapshot} without billing. Station released for next customer.`,
            createdAt: hoppedAt,
            userId: activeUser.id
          }
        },
        {
          retryPolicy: "manual",
          optimistic: false,
          acknowledgementRequired: true
        }
      );
    if (!retryMutation && mutation && backendConfigured && BACKEND_FEATURE_FLAGS.normalizedGameHop) {
      if (!checkoutState.hopRevision) {
        setCheckoutSubmissionError("Refresh the floor and reopen checkout to confirm the current session.");
        return;
      }
      mutation.hopRevision = checkoutState.hopRevision;
      if (requiresLtpResult(targetSession)) mutation.hopLtpOutcome = checkoutState.ltpOutcome;
    }
    const outcome = await commitCriticalOperationalChange(
      mutation,
      `hop:${sessionId}`,
      { existingMutation: Boolean(retryMutation) }
    );
    if (mutation && hostedOrders && !canViewPendingMutation(mutation, operationalViewer())) return;
    if (outcome.status !== "synced") {
      if (mutation) {
        alertedOperationalMutationIdsRef.current.add(mutation.id);
      }
      setCheckoutSubmissionError(
        outcome.status === "conflict"
          ? "The game hop was not completed. Latest data has been refreshed; review the session and try again."
          : `The game hop could not be confirmed. ${outcome.failureReason}`
      );
      return;
    }
    // Canonical reconciliation also handles a hop consumed on another device.
    if (mutation?.hopRevision) return;
    setCheckoutState(null);
    setIsHopMode(false);
    setLastHoppedSessionId(sessionId);
    setPostHopContinuationMode("gaming");
    setPostHopCustomerLocked(true);
    setManageSessionId((previous) => (previous === sessionId ? null : previous));
    setStartSessionDraft((prev) => ({
      ...prev,
      customerId: hopCustomerId,
      customerName: hopCustomerName,
      customerPhone: hopCustomerPhone
    }));
    window.setTimeout(() => setShowStartSessionModal(true), 0);
  }

  function handleSetShowStartSessionModal(show: boolean) {
    if (!show) {
      setLastHoppedSessionId(null);
      setPostHopContinuationMode("gaming");
      setPostHopCustomerLocked(true);
      setPostHopTabLinkDraft(null);
    }
    if (show && lastHoppedSessionId) {
      const hoppedSession = appData.sessions.find((s) => s.id === lastHoppedSessionId);
      if (hoppedSession) {
        setStartSessionDraft((prev) => ({
          ...prev,
          customerId: hoppedSession.customerId,
          customerName: hoppedSession.customerName ?? "",
          customerPhone: hoppedSession.customerPhone ?? ""
        }));
      }
      setPostHopCustomerLocked(true);
    }
    setShowStartSessionModal(show);
  }

  function recoverHoppedSessionContinuation(session: Session) {
    setLastHoppedSessionId(session.id);
    setPostHopContinuationMode("gaming");
    setPostHopCustomerLocked(true);
    setPostHopTabLinkDraft(null);
    setStartSessionDraft({
      ...createStartSessionDraft(),
      customerId: session.customerId,
      customerName: session.customerName ?? "",
      customerPhone: session.customerPhone ?? ""
    });
    setShowStartSessionModal(true);
  }

  function billHoppedSession() {
    if (!lastHoppedSessionId) return;
    const sessionId = lastHoppedSessionId;
    discardFailedContinuationStart(sessionId);
    // Keep lastHoppedSessionId alive - needed to loop back to "Start Next Game" if billing is cancelled
    setShowStartSessionModal(false);  // bypass handleSetShowStartSessionModal so the ID stays set
    setPostHopContinuationMode("gaming");
    setPostHopTabLinkDraft(null);
    setStartSessionDraft(createStartSessionDraft());
    openSessionCheckout(sessionId);
  }

  function detachPostHopContinuation() {
    if (!lastHoppedSessionId || !activeUser) {
      return;
    }
    const detachedSessionId = lastHoppedSessionId;
    discardFailedContinuationStart(detachedSessionId);
    const hoppedSession = getSessionById(detachedSessionId);
    const auditLog = {
      id: createId("audit"),
      action: "hop_continuation_detached",
      entityType: "session",
      entityId: detachedSessionId,
      message: `Detached post-hop continuation${hoppedSession ? ` from ${hoppedSession.stationNameSnapshot}` : ""}.`,
      createdAt: new Date().toISOString(),
      userId: activeUser.id
    };
    commitOperationalChange(createOperationalMutation(
      "recordSessionAudit",
      "Detaching continuation",
      "session",
      detachedSessionId,
      { auditLog }
    ), () => {
      setLastHoppedSessionId(null);
      setPostHopContinuationMode("gaming");
      setPostHopCustomerLocked(false);
      setPostHopTabLinkDraft(null);
      setStartSessionDraft((previous) => ({
        ...previous,
        customerId: undefined,
        customerName: "",
        customerPhone: ""
      }));
    });
  }

  function startPostHopConsumablesTab(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!lastHoppedSessionId) return;
    const hoppedSession = getSessionById(lastHoppedSessionId);
    const draftValue: CustomerTabDraft = {
      customerId: startSessionDraft.customerId ?? hoppedSession?.customerId,
      customerName: startSessionDraft.customerName || hoppedSession?.customerName || "",
      customerPhone: startSessionDraft.customerPhone || hoppedSession?.customerPhone || ""
    };
    if (!draftValue.customerName.trim()) {
      window.alert("Customer name is required to start a consumables tab.");
      return;
    }
    const continuedFromSessionIds = getContinuationSessionIds(hoppedSession);
    const matchingCustomer = draftValue.customerId
      ? getCustomerById(draftValue.customerId)
      : findCustomerProfileMatch(appData, draftValue.customerName, draftValue.customerPhone);
    const candidateTabs = getCustomerTabContinuationCandidates(openCustomerTabs, {
      customerId: matchingCustomer?.id ?? draftValue.customerId,
      customerName: draftValue.customerName,
      customerPhone: draftValue.customerPhone
    });
    if (candidateTabs.length > 0) {
      setPostHopTabLinkDraft({
        continuedFromSessionIds,
        candidateTabIds: candidateTabs.map((tab) => tab.id),
        selectedTabId: candidateTabs[0].id
      });
      return;
    }
    void openOrCreateCustomerTab(draftValue, {
      updateSaleDraft: true,
      clearDraft: false,
      switchToSale: true,
      continuedFromSessionIds,
      onSuccess: () => {
        setShowStartSessionModal(false);
        setPostHopTabLinkDraft(null);
        setLastHoppedSessionId(null);
        setPostHopContinuationMode("gaming");
        setPostHopCustomerLocked(true);
        setStartSessionDraft(createStartSessionDraft());
      }
    });
  }

  function confirmPostHopCustomerTabLink() {
    if (!postHopTabLinkDraft) {
      return;
    }
    const selectedTab = getCustomerTabById(postHopTabLinkDraft.selectedTabId);
    if (!selectedTab || selectedTab.status !== "open") {
      window.alert("The selected customer tab is no longer open. Choose another tab or start a new consumables tab.");
      setPostHopTabLinkDraft((previous) => {
        if (!previous) return previous;
        const remainingIds = previous.candidateTabIds.filter((tabId) => {
          const tab = getCustomerTabById(tabId);
          return tab?.status === "open";
        });
        return remainingIds.length > 0
          ? { ...previous, candidateTabIds: remainingIds, selectedTabId: remainingIds[0] }
          : null;
      });
      return;
    }
    linkCustomerTabContinuation(
      selectedTab.id,
      postHopTabLinkDraft.continuedFromSessionIds,
      completePostHopConsumablesTabSelection
    );
  }

  function returnToStartNextGame() {
    const hoppedSession = checkoutState?.sessionId ? getSessionById(checkoutState.sessionId) : null;
    setCheckoutState(null);
    setIsHopMode(false);
    setReplacementItemForm({ sellableOptionId: "", quantity: 1 });
    if (hoppedSession?.closeDisposition === "hopped") {
      setLastHoppedSessionId(hoppedSession.id);
      setPostHopContinuationMode("gaming");
      setPostHopCustomerLocked(true);
      setStartSessionDraft((prev) => ({
        ...prev,
        customerId: hoppedSession.customerId,
        customerName: hoppedSession.customerName ?? "",
        customerPhone: hoppedSession.customerPhone ?? ""
      }));
      setShowStartSessionModal(true);
    }
  }

  async function rejectCustomerTab(customerTabId: string) {
    if (!activeUser) {
      return;
    }
    const tab = getCustomerTabById(customerTabId);
    if (!tab || tab.status !== "open") {
      return;
    }
    const finishReject = () => {
      setCheckoutState((previous) =>
        previous?.mode === "customer_tab" && previous.customerTabId === customerTabId ? null : previous
      );
      setSelectedCustomerTabId((previous) => (previous === customerTabId ? null : previous));
    };
    const retryMutation = pendingOperationalMutationsRef.current.find(
      (mutation) =>
        mutation.kind === "rejectCustomerTab" && canViewPendingMutation(mutation, operationalViewer()) &&
        mutation.entityId === customerTabId &&
        mutation.retryPolicy === "manual" &&
        mutation.status === "failed"
    );
    if (hasPendingOperationalMutationForEntity(pendingOperationalMutationsRef.current.filter(entry => entry.id !== retryMutation?.id), "customer_tab", customerTabId, operationalViewer())) {
      showLiveSyncAlert("This customer tab has pending sync changes. Please wait for sync to finish before rejecting it.");
      scheduleOperationalSync(0);
      return;
    }
    if (retryMutation) {
      const outcome = await commitCriticalOperationalChange(
        retryMutation,
        `reject-customer-tab:${customerTabId}`,
        { existingMutation: true }
      );
      if (outcome.status !== "synced") {
        window.alert(`The previous tab rejection is still unconfirmed. Check Live actions for its status. ${outcome.failureReason}`);
        return;
      }
      finishReject();
      return;
    }
    const latestTab = appDataRef.current.customerTabs.find(entry => entry.id === customerTabId);
    if (BACKEND_FEATURE_FLAGS.normalizedTabRejection && (!latestTab || latestTab.status !== "open" || !tabRevisionToken(tab.remoteRevision) ||
        tabRevisionToken(latestTab.remoteRevision) !== tabRevisionToken(tab.remoteRevision))) {
      showLiveSyncAlert("The tab changed. Review the updated tab before rejecting it.");
      return;
    }
    const reason = window.prompt("Enter reason for rejecting this consumables tab:");
    if (!reason?.trim()) {
      return;
    }
    const rejectedAt = new Date().toISOString();
    const rejectedTab = cloneValue(tab);
    const releasedContinuationIds = [...(rejectedTab.continuedFromSessionIds ?? [])];
    rejectedTab.status = "closed";
    rejectedTab.closedAt = rejectedAt;
    rejectedTab.closeDisposition = "rejected";
    rejectedTab.closeReason = reason.trim();
    rejectedTab.continuedFromSessionIds = [];
    const mutation = createOperationalMutation(
      "rejectCustomerTab",
      "Rejecting customer tab",
      "customer_tab",
      customerTabId,
      {
        tab: rejectedTab,
        auditLog: {
          id: createId("audit"),
          action: "customer_tab_rejected",
          entityType: "customer_tab",
          entityId: customerTabId,
          message: `Rejected ${rejectedTab.customerName}'s tab. Reason: ${reason.trim()}${releasedContinuationIds.length > 0 ? ` Released ${releasedContinuationIds.length} prior game continuation${releasedContinuationIds.length === 1 ? "" : "s"}.` : ""}`,
          createdAt: rejectedAt,
          userId: activeUser.id
        }
      },
      { retryPolicy: "manual", optimistic: false, acknowledgementRequired: true }
    );
    if (mutation && backendConfigured && BACKEND_FEATURE_FLAGS.normalizedTabRejection) {
      if (!tab.remoteRevision) {
        window.alert("Refresh the floor before rejecting this tab.");
        return;
      }
      if (!displayedVenue) return window.alert("Refresh to verify the venue before rejecting.");
      mutation.organizationId = displayedVenue;
      mutation.rejectionRevision = tab.remoteRevision;
    }
    const outcome = await commitCriticalOperationalChange(mutation, `reject-customer-tab:${customerTabId}`);
    if (mutation && isScopedRejection(mutation)) {
      if (!canViewPendingMutation(mutation, operationalViewer())) return;
      if (outcome.status === "failed" && pendingOperationalMutationsRef.current.some(entry => entry.id === mutation.id)) return;
    }
    if (outcome.status !== "synced") {
      window.alert(
        outcome.status === "conflict"
          ? "The server reported a conflict. Refresh and review the tab before trying again."
          : `The tab rejection is unconfirmed. Check Live actions and recover the same action. ${outcome.failureReason}`
      );
      return;
    }
    finishReject();
  }

  function openBillReplacement(billId: string) {
    if (!activeUser || !canReplaceIssuedBills) {
      return;
    }
    setRemoteError("");
    setCheckoutSubmissionError("");
    const bill = getBillById(billId);
    if (!bill || bill.status !== "issued") {
      return;
    }
    const replacementLines = cloneBillLinesForReplacement(bill);
    const replacementLineDiscounts: DraftLineDiscountMap = {};
    for (const originalLine of bill.lines) {
      const originalDiscount = bill.lineDiscounts.find((discount) => discount.targetId === originalLine.id);
      if (originalDiscount) {
        replacementLineDiscounts[originalLine.id] = {
          type: originalDiscount.type,
          value: originalDiscount.value,
          reason: originalDiscount.reason
        };
      }
    }
    setReplacementItemForm({ sellableOptionId: "", quantity: 1 });
    setCheckoutAttempted(false);
    setCheckoutState({
      mode: "bill_replacement",
      mutationId: createId("financial"),
      replacementBillId: billId,
      customerId: bill.customerId,
      customerName: bill.customerName ?? "",
      customerPhone: bill.customerPhone ?? "",
      ...blankPayment,
      roundOffEnabled: bill.roundOffEnabled,
      lineDiscounts: replacementLineDiscounts,
      sectionDiscounts: bill.sectionPricing?.sectionDiscounts,
      billDiscount: bill.sectionPricing ? bill.sectionPricing.wholeBillDiscount : bill.billDiscount
        ? {
            type: bill.billDiscount.type,
            value: bill.billDiscount.value,
            reason: bill.billDiscount.reason
          }
        : undefined,
      replacementLines,
      replaceReason: bill.replaceReason ?? ""
    });
  }

  function addItemToReplacementBill() {
    if (!checkoutState || checkoutState.mode !== "bill_replacement" || !replacementItemForm.sellableOptionId) {
      return;
    }
    const option = sellableOptionById.get(replacementItemForm.sellableOptionId);
    const item = option?.item;
    if (!option || !item) {
      return;
    }
    const originalBill = checkoutState.replacementBillId ? getBillById(checkoutState.replacementBillId) : undefined;
    const originalQuantities = getInventoryQuantityMap(originalBill?.lines ?? []);
    const currentQuantities = getInventoryQuantityMap(checkoutState.replacementLines ?? []);
    const nextStockQuantity = (currentQuantities[item.id] ?? 0) + clampNumber(replacementItemForm.quantity, 1) * option.stockUnitsPerSale;
    const requiredDelta = nextStockQuantity - (originalQuantities[item.id] ?? 0);
    if (!item.isReusable && requiredDelta > item.stockQty) {
      window.alert(`Only ${item.stockQty} additional ${item.name} available for replacement.`);
      return;
    }
    if (item.isReusable && requiredDelta > getAvailableStock(item)) {
      window.alert(`${item.name} is currently occupied.`);
      return;
    }
    setCheckoutState((previous) =>
      previous && previous.mode === "bill_replacement"
        ? {
            ...previous,
            replacementLines: [
              ...(previous.replacementLines ?? []),
              {
                id: createId("replacement-line"),
                type: "inventory_item",
                description: option.name,
                quantity: clampNumber(replacementItemForm.quantity, 1),
                unitPrice: option.price,
                inventoryItemId: item.id,
                saleVariantId: option.saleVariantId,
                stockUnitsPerSale: option.saleVariantId ? option.stockUnitsPerSale : undefined
              }
            ]
          }
        : previous
    );
    setReplacementItemForm({ sellableOptionId: replacementItemForm.sellableOptionId, quantity: 1 });
  }

  function updateReplacementLineQuantity(lineId: string, quantity: number) {
    if (!checkoutState || checkoutState.mode !== "bill_replacement") {
      return;
    }
    const nextQuantity = clampNumber(quantity, 1);
    const replacementLines = checkoutState.replacementLines ?? [];
    const targetLine = replacementLines.find((line) => line.id === lineId);
    if (!targetLine || targetLine.type !== "inventory_item" || !targetLine.inventoryItemId) {
      return;
    }
    const item = appData.inventoryItems.find((entry) => entry.id === targetLine.inventoryItemId && entry.active);
    if (!item) {
      return;
    }
    const originalBill = checkoutState.replacementBillId ? getBillById(checkoutState.replacementBillId) : undefined;
    const originalQuantities = getInventoryQuantityMap(originalBill?.lines ?? []);
    const otherReplacementLines = replacementLines.filter((line) => line.id !== lineId);
    const currentQuantities = getInventoryQuantityMap(otherReplacementLines);
    const totalAfterChange = (currentQuantities[item.id] ?? 0) + nextQuantity * getStockUnitsPerSale(targetLine);
    const requiredDelta = totalAfterChange - (originalQuantities[item.id] ?? 0);
    if (!item.isReusable && requiredDelta > item.stockQty) {
      window.alert(`Only ${item.stockQty} additional ${item.name} available for replacement.`);
      return;
    }
    if (item.isReusable && requiredDelta > getAvailableStock(item)) {
      window.alert(`${item.name} is currently occupied.`);
      return;
    }
    setCheckoutState((previous) =>
      previous && previous.mode === "bill_replacement"
        ? {
            ...previous,
            replacementLines: (previous.replacementLines ?? []).map((line) =>
              line.id === lineId ? { ...line, quantity: nextQuantity } : line
            )
          }
        : previous
    );
  }

  function removeReplacementLine(lineId: string) {
    setCheckoutState((previous) =>
      previous && previous.mode === "bill_replacement"
        ? {
            ...previous,
            replacementLines: (previous.replacementLines ?? []).filter((line) => line.id !== lineId),
            lineDiscounts: Object.fromEntries(
              Object.entries(previous.lineDiscounts).filter(([key]) => key !== lineId)
            )
          }
        : previous
    );
  }

  function ownsCheckout(checkout: CheckoutState) {
    return (checkout.mode !== "session" || canOperate("session", checkout.sessionId)) &&
      (checkout.mode !== "customer_tab" || canOperate("customer_tab", checkout.customerTabId)) &&
      ownsSources(checkout.hoppedSessionIds);
  }

  const checkoutOwnerWarning = "Only the opening cashier can bill this order and its selected games.";

  async function finalizeCheckout() {
    if (!activeUser || !checkoutState) {
      return;
    }
    if (!ownsCheckout(checkoutState)) {
      setCheckoutSubmissionError(checkoutOwnerWarning);
      return;
    }
    if (backendConfigured && !guardRemoteWrite()) {
      window.alert(remoteReadOnlyMessage);
      return;
    }
    if (checkoutState.mode === "session" && hasPendingOperationalForSession(checkoutState.sessionId)) {
      window.alert("This session still has pending sync changes. Please wait for sync to finish before issuing the bill.");
      scheduleOperationalSync(0);
      return;
    }
    if (checkoutState.mode === "customer_tab" && hasPendingOperationalForCustomerTab(checkoutState.customerTabId)) {
      window.alert("This customer tab still has pending sync changes. Please wait for sync to finish before issuing the bill.");
      scheduleOperationalSync(0);
      return;
    }
    const checkoutStartedAt = Date.now();
    const checkoutTelemetryMode = checkoutState.mode;
    const checkoutTelemetryEntityId =
      checkoutState.sessionId ?? checkoutState.customerTabId ?? checkoutState.replacementBillId;
    const canSkipFullSnapshotPrecheck =
      backendConfigured &&
      Boolean(defaultRemoteDataGateway.commitFinancialCheckout) &&
      (checkoutState.mode === "session" ||
        checkoutState.mode === "customer_tab" ||
        checkoutState.mode === "bill_replacement");
    let baseAppData = appData;
    let baseVersion = remoteVersionRef.current;
    if (backendConfigured && !canSkipFullSnapshotPrecheck) {
      const precheckStartedAt = Date.now();
      let snapshot;
      try {
        snapshot = await defaultRemoteDataGateway.loadAppDataSnapshot();
        recordCheckoutTelemetrySample({
          stage: "precheck_snapshot",
          mode: checkoutTelemetryMode,
          entityId: checkoutTelemetryEntityId,
          durationMs: Date.now() - precheckStartedAt,
          status: "success",
          appStateVersion: snapshot.version
        });
      } catch (error) {
        recordCheckoutTelemetrySample({
          stage: "precheck_snapshot",
          mode: checkoutTelemetryMode,
          entityId: checkoutTelemetryEntityId,
          durationMs: Date.now() - precheckStartedAt,
          status: "error",
          errorMessage: error instanceof Error ? error.message : "Could not load latest checkout data."
        });
        throw error;
      }
      baseAppData = snapshot.appData;
      baseVersion = snapshot.version;
      setRemoteVersion(baseVersion);
      if (checkoutState.mode === "session" && checkoutState.sessionId) {
        const remoteSession = baseAppData.sessions.find((entry) => entry.id === checkoutState.sessionId);
        if (!remoteSession) {
          skipRemotePersistRef.current = true;
          setAppData(normalizeAppDataCustomers(baseAppData));
          setCheckoutState(null);
          setManageSessionId(null);
          window.alert("This session no longer exists. Latest data has been loaded.");
          return;
        }
        // Allow billing a hopped session (status "closed" but not yet billed)
        const isHoppedSession = remoteSession.closeDisposition === "hopped" && !remoteSession.closedBillId;
        if (!isHoppedSession && remoteSession.status === "closed") {
          skipRemotePersistRef.current = true;
          setAppData(normalizeAppDataCustomers(baseAppData));
          setCheckoutState(null);
          setManageSessionId(null);
          window.alert("This session was already closed from another browser. Latest data has been loaded.");
          return;
        }
        if (isHoppedSession && remoteSession.closedBillId) {
          skipRemotePersistRef.current = true;
          setAppData(normalizeAppDataCustomers(baseAppData));
          setCheckoutState(null);
          window.alert("This session was already billed from another browser. Latest data has been loaded.");
          return;
        }
      }
      if (checkoutState.mode === "customer_tab" && checkoutState.customerTabId) {
        const remoteTab = baseAppData.customerTabs.find((entry) => entry.id === checkoutState.customerTabId);
        if (!remoteTab || remoteTab.status === "closed") {
          skipRemotePersistRef.current = true;
          setAppData(normalizeAppDataCustomers(baseAppData));
          setCheckoutState(null);
          window.alert("This consumables tab was already closed from another browser. Latest data has been loaded.");
          return;
        }
      }
      if (checkoutState.mode === "bill_replacement" && checkoutState.replacementBillId) {
        const remoteBill = baseAppData.bills.find((entry) => entry.id === checkoutState.replacementBillId);
        if (!remoteBill || remoteBill.status !== "issued") {
          skipRemotePersistRef.current = true;
          setAppData(normalizeAppDataCustomers(baseAppData));
          setCheckoutState(null);
          window.alert("This bill was already changed from another browser. Latest data has been loaded.");
          return;
        }
      }
      for (const hId of (checkoutState.hoppedSessionIds ?? [])) {
        const remoteHopped = baseAppData.sessions.find((s) => s.id === hId);
        if (!remoteHopped || remoteHopped.closeDisposition !== "hopped" || remoteHopped.closedBillId) {
          skipRemotePersistRef.current = true;
          setAppData(normalizeAppDataCustomers(baseAppData));
          setCheckoutState((prev) => prev ? { ...prev, hoppedSessionIds: (prev.hoppedSessionIds ?? []).filter((id) => id !== hId) } : prev);
          window.alert(`A previous session${remoteHopped ? ` (${remoteHopped.stationNameSnapshot})` : ""} was already billed or is no longer available. It has been removed from this bill. Please review the updated selection and try again.`);
          return;
        }
      }
      skipRemotePersistRef.current = true;
      setAppData(normalizeAppDataCustomers(baseAppData));
    } else if (backendConfigured && canSkipFullSnapshotPrecheck) {
      recordCheckoutTelemetrySample({
        stage: "precheck_snapshot",
        mode: checkoutTelemetryMode,
        entityId: checkoutTelemetryEntityId,
        durationMs: 0,
        status: "success",
        appStateVersion: baseVersion,
        skippedFullSnapshot: true
      });
    }
    if (checkoutState.mode === "bill_replacement" && checkoutState.replacementBillId) {
      const normalizedReplacementBill = normalizedBillRegisterState.bills.find(
        (entry) => entry.id === checkoutState.replacementBillId
      );
      if (normalizedReplacementBill && !baseAppData.bills.some((entry) => entry.id === normalizedReplacementBill.id)) {
        baseAppData = {
          ...baseAppData,
          bills: mergeBillsById([normalizedReplacementBill], baseAppData.bills)
        };
      }
    }
    function getAvailableStockFromData(
      data: AppData,
      item: InventoryItem,
      ignoreSessionId?: string,
      ignoreCustomerTabId?: string,
      includedHops: string[] = []
    ) {
      const sessionReserved = sumBy(
        data.sessions.filter((entry) => holdsReservedStock(entry) && entry.id !== ignoreSessionId && !includedHops.includes(entry.id)),
        (entry) => sumBy(entry.items.filter((line) => line.inventoryItemId === item.id), (line) => getLineStockQuantity(line))
      );
      const tabReserved = sumBy(
        data.customerTabs.filter((entry) => entry.status === "open" && entry.id !== ignoreCustomerTabId),
        (entry) => sumBy(entry.items.filter((line) => line.inventoryItemId === item.id), (line) => getLineStockQuantity(line))
      );
      return Math.max(0, item.stockQty - sessionReserved - tabReserved);
    }
    const issuedAt = new Date().toISOString();
    const effectiveClosedAt =
      checkoutState.mode === "session" ? checkoutState.sessionEndedAt ?? checkoutState.closedAt ?? issuedAt : issuedAt;
    const session =
      checkoutState.mode === "session" && checkoutState.sessionId
        ? baseAppData.sessions.find((entry) => entry.id === checkoutState.sessionId)
        : undefined;
    if (session?.frameState?.pending) { window.alert("Save the pending frame before checkout."); return; }
    const previewSession =
      checkoutState.mode === "session" && session
        ? getCheckoutSessionPreview(session, checkoutState)
        : session;
    const customerTab =
      checkoutState.mode === "customer_tab" && checkoutState.customerTabId
        ? baseAppData.customerTabs.find((entry) => entry.id === checkoutState.customerTabId)
        : undefined;
    const replacementBill =
      checkoutState.mode === "bill_replacement" && checkoutState.replacementBillId
        ? baseAppData.bills.find((entry) => entry.id === checkoutState.replacementBillId)
        : undefined;
    if (checkoutState.mode === "bill_replacement" && !replacementBill) {
      window.alert("The original bill is not loaded for replacement. Refresh the Bill Register and try again.");
      return;
    }
    const hoppedSourceLines = (checkoutState.hoppedSessionIds ?? []).flatMap((hId) => {
      const hSession = baseAppData.sessions.find((s) => s.id === hId);
      if (!hSession || !hSession.endedAt) return [];
      return getSessionCheckoutLines(hSession, calculateSessionCharge(hSession, baseAppData.sessionPauseLogs, hSession.endedAt));
    });
    const sourceLines =
      checkoutState.mode === "session" && previewSession
        ? [...hoppedSourceLines, ...getSessionCheckoutLines(previewSession, calculateSessionCharge(previewSession, baseAppData.sessionPauseLogs, effectiveClosedAt))]
        : checkoutState.mode === "customer_tab"
          ? [...hoppedSourceLines, ...getCustomerTabCheckoutLines(customerTab?.items ?? [], customerTab?.comboApplications ?? [])]
          : checkoutState.replacementLines ?? [];
    if (previewSession) {
      const startedAt = new Date(previewSession.startedAt);
      const endedAt = new Date(effectiveClosedAt);
      // The interval-driven display clock can lag this newly frozen close time
      // by milliseconds. Compare with the fresh transaction timestamp instead.
      const nowDate = new Date(issuedAt);
      if (startedAt.getTime() > endedAt.getTime()) {
        window.alert("Session start time cannot be later than end time.");
        return;
      }
      if (endedAt.getTime() > nowDate.getTime()) {
        window.alert("Session end time cannot be in the future.");
        return;
      }
    }
    if (localStore && !replacementBill) {
      // A single inventory item may appear in multiple carried games, packs
      // and combo components. Reserve other orders, then validate the sum.
      for (const [id, quantity] of Object.entries(getInventoryQuantityMap(sourceLines))) {
        const item = baseAppData.inventoryItems.find(entry => entry.id === id);
        if (!item || quantity > getAvailableStockFromData(baseAppData, item, session?.id, customerTab?.id, checkoutState.hoppedSessionIds)) {
          setCheckoutSubmissionError("Not enough stock for " + (item?.name ?? "an unavailable item") + ". Review the order before billing.");
          return;
        }
      }
    } else if (customerTab) {
      const customerTabLines = getCustomerTabCheckoutLines(customerTab.items, customerTab.comboApplications ?? []);
      const unavailableLine = customerTabLines.find((line) => {
        if (!line.inventoryItemId) {
          return false;
        }
        const inventoryItem = baseAppData.inventoryItems.find((item) => item.id === line.inventoryItemId);
        return !inventoryItem || getAvailableStockFromData(baseAppData, inventoryItem, undefined, customerTab.id) < getLineStockQuantity(line);
      });
      if (unavailableLine) {
        window.alert(`Not enough stock available for ${unavailableLine.description}. Update the tab before billing.`);
        return;
      }
    }
    if (replacementBill) {
      if (!checkoutState.replaceReason?.trim()) {
        window.alert("Replacement reason is required.");
        return;
      }
      const originalQuantities = getInventoryQuantityMap(replacementBill.lines);
      const replacementQuantities = getInventoryQuantityMap(sourceLines);
      for (const [itemId, nextQuantity] of Object.entries(replacementQuantities)) {
        const item = baseAppData.inventoryItems.find((entry) => entry.id === itemId);
        if (!item) {
          window.alert("One of the replacement bill items no longer exists.");
          return;
        }
        const requiredDelta = nextQuantity - (originalQuantities[itemId] ?? 0);
        if (item.isReusable) {
          if (requiredDelta > getAvailableStockFromData(baseAppData, item)) {
            window.alert(`${item.name} is currently occupied.`);
            return;
          }
          continue;
        }
        if (requiredDelta > item.stockQty) {
          window.alert(`Only ${item.stockQty} additional ${item.name} available for replacement.`);
          return;
        }
      }
    }
    const billingSessions = checkoutLtpSources(checkoutState, baseAppData.sessions);
    if (billingSessions.some(source => !isLtpOutcome(source.ltpOutcome))) {
      setCheckoutSubmissionError("Select the LTP result before issuing the bill.");
      return;
    }
    const ltpWinningSession = Boolean(session && checkoutLtpOutcome(session, checkoutState) === "won");
    const effectiveLineDiscounts = applyLtpWinDiscounts(sourceLines, checkoutState.lineDiscounts, billingSessions);
    // Audit query for zero-price bills: SELECT data->'bills' FROM app_data WHERE (data->'bills') @> '[{"total":0}]'::jsonb;
    const currentTaxCatalog = await refreshTaxCatalog();
    if (!taxCatalogReady || currentTaxCatalog.revision !== taxConfig.revision) {
      setCheckoutSubmissionError("The tax categories have refreshed. Review the category discounts and issue the bill again.");
      return;
    }
    const preview = sectionCheckout(
      sourceLines,
      effectiveLineDiscounts,
      checkoutState.billDiscount,
      checkoutState.roundOffEnabled, baseAppData.inventoryItems, checkoutState.sectionDiscounts, checkoutState.receiptSectionOverrides,
      replacementBill ? replacementTaxCatalog(replacementBill, currentTaxCatalog) : currentTaxCatalog
    );
    if (checkoutState.mode !== "bill_replacement") {
      const selected = checkoutState.pendingSettlement?.billIds ?? [];
      const balances = selected.flatMap(id => baseAppData.bills.filter(b => b.id === id && b.status === "pending" && b.amountDue > 0));
      const currentDues = checkDues(balances, checkoutState, billBusinessDates);
      if (!check?.confirmed || check.revision !== checkRevision(baseAppData, checkoutState, preview, currentDues, activeUser.id, currentTaxCatalog.revision)) {
        setCheckoutSubmissionError("Order or dues changed. Reopen checkout and show the updated customer copy.");
        return;
      }
    }
    if (preview.isZeroTotal) {
      window.alert("Bill total is Rs 0 - add items or remove any full discounts before issuing.");
      return;
    }
    const invalid = checkInputError(checkoutState, preview, sourceLines, effectiveLineDiscounts);
    if (invalid) {
      window.alert(invalid);
      return;
    }
    const paymentValidationError = validateCheckoutPayment(
      checkoutState.paymentMode, checkoutState.splitCashAmount, checkoutState.splitUpiAmount,
      checkoutState.collectAmount, preview.total, checkoutState.collectMode
    );
    const paymentMode = checkoutState.paymentMode;
    if (!paymentMode || paymentValidationError) {
      setCheckoutSubmissionError(paymentValidationError || "Choose a payment method");
      focusPaymentField(paymentField);
      return;
    }
    const pendingSettlementDraft = checkoutState.pendingSettlement;

    const pendingSettlementResult =
      pendingSettlementDraft?.billIds.length
        ? computeReceivableSettlement(
            pendingSettlementDraft.billIds
              .map((billId) => baseAppData.bills.find((bill) => bill.id === billId))
              .filter((bill): bill is Bill => Boolean(bill && bill.status === "pending" && bill.amountDue > 0)),
            pendingSettlementDraft,
            billBusinessDates
          )
        : null;
    if (pendingSettlementResult && (pendingSettlementResult.error ||
        pendingSettlementResult.allocations.length === 0 ||
        pendingSettlementDraft?.billIds.some(id => !baseAppData.bills.some(b => b.id === id && b.status === "pending" && b.amountDue > 0)))) {
      setCheckoutSubmissionError(pendingSettlementResult.error || "Previous dues changed. Reopen checkout.");
      return;
    }
    const { amountPaid: billAmountPaid, amountDue: billAmountDue, status: billStatus, paymentRecords: checkoutPaymentRecords } =
      buildCheckoutPaymentResult(
        paymentMode,
        checkoutState.splitCashAmount,
        checkoutState.splitUpiAmount,
        checkoutState.collectAmount,
        checkoutState.collectMode,
        preview.total
      );

    const billId = createId("bill");
    const lineDiscounts: AppliedDiscount[] = [];
    for (const [lineId, discount] of Object.entries(effectiveLineDiscounts)) {
      if (!discount || discount.value <= 0) {
        continue;
      }
      const matchingLine = preview.processedLines.find((line) => line.id === lineId);
      if (!matchingLine) {
        continue;
      }
      lineDiscounts.push({
        id: createId("discount"),
        scope: "line",
        targetId: lineId,
        type: discount.type,
        value: discount.value,
        amount: matchingLine.discountAmount,
        reason: discount.reason,
        appliedByUserId: activeUser.id,
        appliedAt: issuedAt
      });
    }
    const billDiscount =
      preview.effectiveBillDiscount && preview.billDiscountAmount > 0
        ? {
            id: createId("discount"),
            scope: "bill" as const,
            targetId: billId,
            type: preview.effectiveBillDiscount.type,
            value: preview.effectiveBillDiscount.value,
            amount: preview.billDiscountAmount,
            reason: preview.effectiveBillDiscount.reason,
            appliedByUserId: activeUser.id,
            appliedAt: issuedAt
          }
        : undefined;
    const preferredCustomerId = checkoutState.mode === "bill_replacement"
      ? undefined : checkoutCustomerId(previewSession ?? customerTab, checkoutState);
    const billingPhone = checkoutCustomerPhone(baseAppData.customers, preferredCustomerId, checkoutState.customerPhone);
    const nextAppData = createCheckoutDraft(baseAppData, {
      sessionIds: [session?.id, ...(checkoutState.hoppedSessionIds ?? [])],
      customerTabId: customerTab?.id,
      billIds: [replacementBill?.id, ...(pendingSettlementResult?.allocations.map((allocation) => allocation.billId) ?? [])],
      inventoryItemIds: [
        ...preview.processedLines.map((line) => line.inventoryItemId),
        ...(replacementBill?.lines.map((line) => line.inventoryItemId) ?? [])
      ],
      preferredCustomerId,
      customerName: checkoutState.customerName,
      customerPhone: billingPhone
    });
    const draft = nextAppData;
      const billCustomerId = resolveCustomerProfile(
        draft,
        checkoutState.customerName,
        billingPhone,
        previewSession?.startedAt ?? customerTab?.createdAt ?? issuedAt,
        preferredCustomerId
      );
      const billNumber = formatBillNumber(draft, issuedAt);
      const issuedBill = {
        id: billId,
        billNumber,
        status: billStatus,
        createdAt: issuedAt,
        issuedAt,
        issuedByUserId: activeUser.id,
        customerId: billCustomerId,
        customerName: checkoutState.customerName.trim() || undefined,
        customerPhone: billingPhone || undefined,
        paymentMode,
        stationId: previewSession?.stationId ?? replacementBill?.stationId,
        sessionId: previewSession?.id ?? replacementBill?.sessionId,
        amountPaid: billAmountPaid,
        amountDue: billAmountDue,
        subtotal: preview.subtotal,
        totalDiscountAmount: preview.lineDiscountAmount + preview.billDiscountAmount,
        billDiscountAmount: preview.billDiscountAmount,
        roundOffEnabled: checkoutState.roundOffEnabled,
        roundOffAmount: preview.roundOffAmount,
        total: preview.total,
        lineDiscounts,
        billDiscount,
        sectionPricing: preview.sectionPricing,
        lines: preview.processedLines,
        receiptType: "digital" as const,
        receiptPricingDisclosureVersion: 1 as const,
        replacementOfBillId: replacementBill?.id,
        replaceReason: replacementBill ? checkoutState.replaceReason?.trim() : undefined
      };
      draft.bills.unshift(issuedBill);
      for (const record of checkoutPaymentRecords) {
        draft.payments.unshift({
          id: createId("payment"),
          billId,
          mode: record.mode,
          amount: record.amount,
          createdAt: issuedAt,
          receivedByUserId: activeUser.id
        });
      }
      if (pendingSettlementResult && pendingSettlementResult.allocations.length > 0) {
        const settlementGroupId = createId("settlement-group");
        for (const allocation of pendingSettlementResult.allocations) {
          const target = draft.bills.find((entry) => entry.id === allocation.billId);
          if (!target || target.status !== "pending") continue;
          target.amountPaid = allocation.newAmountPaid;
          target.amountDue = allocation.newAmountDue;
          target.status = allocation.newStatus;
          if (allocation.newStatus === "issued") {
            target.settledAt = issuedAt;
            target.settledByUserId = activeUser.id;
          }
          for (const record of allocation.paymentRecords) {
            draft.payments.unshift({
              id: createId("payment"),
              billId: allocation.billId,
              mode: record.mode,
              amount: record.amount,
              createdAt: issuedAt,
              receivedByUserId: activeUser.id,
              settlementGroupId,
              relatedCheckoutBillId: billId
            });
          }
          addAuditLog(
            draft,
            activeUser.id,
            "bill_settled",
            "bill",
            allocation.billId,
            `Settled Rs ${allocation.amount.toFixed(2)} on ${target.billNumber} during checkout ${billNumber}. Remaining due: Rs ${allocation.newAmountDue.toFixed(2)}.`
          );
        }
      }
      if (replacementBill) {
        const originalBill = draft.bills.find((entry) => entry.id === replacementBill.id);
        if (originalBill && originalBill.status === "issued") {
          originalBill.status = "replaced";
          originalBill.replacedByBillId = billId;
          originalBill.replacedAt = issuedAt;
          originalBill.replacedByUserId = activeUser.id;
          originalBill.replaceReason = checkoutState.replaceReason?.trim();
        }
        const originalQuantities = getInventoryQuantityMap(replacementBill.lines);
        const replacementQuantities = getInventoryQuantityMap(preview.processedLines);
        const itemIds = Array.from(new Set([...Object.keys(originalQuantities), ...Object.keys(replacementQuantities)]));
        for (const itemId of itemIds) {
          const item = draft.inventoryItems.find((entry) => entry.id === itemId);
          if (!item || item.isReusable) {
            continue;
          }
          const delta = (replacementQuantities[itemId] ?? 0) - (originalQuantities[itemId] ?? 0);
          if (delta === 0) {
            continue;
          }
          item.stockQty -= delta;
          draft.stockMovements.unshift({
            id: createId("stock"),
            itemId: item.id,
            type: delta > 0 ? "sale" : "void_refund_reversal",
            quantity: -delta,
            reason: `Replacement adjustment from ${replacementBill.billNumber} to ${billNumber}`,
            createdAt: issuedAt,
            userId: activeUser.id,
            relatedBillId: billId
          });
        }
      } else {
        for (const line of preview.processedLines) {
          if (!line.inventoryItemId) {
            continue;
          }
          const item = draft.inventoryItems.find((entry) => entry.id === line.inventoryItemId);
          if (!item || item.isReusable) {
            continue;
          }
          const stockDelta = getLineStockQuantity(line);
          item.stockQty -= stockDelta;
          draft.stockMovements.unshift({
            id: createId("stock"),
            itemId: item.id,
            type: "sale",
            quantity: -stockDelta,
            reason: `Sold ${line.description} in ${billNumber}${line.soldAsPackOf ? ` (${line.quantity} pack${line.quantity !== 1 ? "s" : ""} of ${line.soldAsPackOf})` : line.saleVariantId ? ` (${stockDelta} ${item.name} unit${stockDelta !== 1 ? "s" : ""})` : ""}`,
            createdAt: issuedAt,
            userId: activeUser.id,
            relatedBillId: billId
          });
        }
      }
      if (session) {
        const targetSession = draft.sessions.find((entry) => entry.id === session.id);
        if (targetSession) {
          targetSession.startedAt = checkoutState.sessionStartedAt ?? targetSession.startedAt;
          targetSession.customerId = billCustomerId;
          targetSession.customerName = checkoutState.customerName.trim() || undefined;
          targetSession.customerPhone = billingPhone || undefined;
          targetSession.status = "closed";
          targetSession.endedAt = effectiveClosedAt;
          targetSession.closedBillId = billId;
          targetSession.closeDisposition = "billed";
          targetSession.closeReason = undefined;
          targetSession.ltpOutcome = checkoutLtpOutcome(targetSession, checkoutState);
          targetSession.ltpDiscountApplied = ltpWinningSession;
        }
      }
      if (customerTab) {
        const targetTab = draft.customerTabs.find((entry) => entry.id === customerTab.id);
        if (targetTab) {
          targetTab.customerId = billCustomerId;
          targetTab.customerName = checkoutState.customerName.trim() || targetTab.customerName;
          targetTab.customerPhone = billingPhone || undefined;
          targetTab.status = "closed";
          targetTab.closedAt = issuedAt;
          targetTab.closedBillId = billId;
          targetTab.closeDisposition = "billed";
          targetTab.closeReason = undefined;
        }
      }
      for (const hoppedSessionId of (checkoutState.hoppedSessionIds ?? [])) {
        const hoppedSession = draft.sessions.find((s) => s.id === hoppedSessionId);
        if (hoppedSession && hoppedSession.closeDisposition === "hopped" && !hoppedSession.closedBillId) {
          hoppedSession.closedBillId = billId;
          hoppedSession.closeDisposition = "billed";
          hoppedSession.ltpOutcome = checkoutLtpOutcome(hoppedSession, checkoutState);
          hoppedSession.ltpDiscountApplied = requiresLtpResult(hoppedSession) && hoppedSession.ltpOutcome === "won";
          addAuditLog(draft, activeUser.id, "session_hop_billed", "session", hoppedSessionId, `Included in combined bill ${billNumber} (${hoppedSession.stationNameSnapshot}).`);
        }
      }
      if (session) {
        const detailChanges: string[] = [];
        if ((session.customerName ?? "") !== checkoutState.customerName.trim()) {
          detailChanges.push(`customer name: ${formatAuditValue(session.customerName)} -> ${formatAuditValue(checkoutState.customerName)}`);
        }
        if ((session.customerPhone ?? "") !== billingPhone) {
          detailChanges.push(`customer phone: ${formatAuditValue(session.customerPhone)} -> ${formatAuditValue(billingPhone)}`);
        }
        if ((checkoutState.sessionStartedAt ?? session.startedAt) !== session.startedAt) {
          detailChanges.push(`start time: ${formatDateTime(session.startedAt)} -> ${formatDateTime(checkoutState.sessionStartedAt ?? session.startedAt)}`);
        }
        if (effectiveClosedAt !== session.endedAt) {
          detailChanges.push(`end time: ${session.endedAt ? formatDateTime(session.endedAt) : "not set"} -> ${formatDateTime(effectiveClosedAt)}`);
        }
        if (detailChanges.length > 0) {
          addAuditLog(draft, activeUser.id, "session_checkout_details_updated", "session", session.id, `Updated during checkout: ${detailChanges.join("; ")}`);
        }
      }
      if (customerTab) {
        const detailChanges: string[] = [];
        if (customerTab.customerName !== checkoutState.customerName.trim()) {
          detailChanges.push(`customer name: ${formatAuditValue(customerTab.customerName)} -> ${formatAuditValue(checkoutState.customerName)}`);
        }
        if ((customerTab.customerPhone ?? "") !== billingPhone) {
          detailChanges.push(`customer phone: ${formatAuditValue(customerTab.customerPhone)} -> ${formatAuditValue(billingPhone)}`);
        }
        if (detailChanges.length > 0) {
          addAuditLog(draft, activeUser.id, "customer_tab_checkout_details_updated", "customer_tab", customerTab.id, `Updated during checkout: ${detailChanges.join("; ")}`);
        }
      }
      addAuditLog(
        draft,
        activeUser.id,
        replacementBill ? "bill_replaced" : "bill_issued",
        "bill",
        billId,
        replacementBill
          ? `Issued replacement ${billNumber} for ${replacementBill.billNumber}.`
          : `Issued ${billNumber}. Customer check ${check?.copy.billNumber} confirmed by ${check?.confirmed}.`
      );
      if (!replacementBill && check?.confirmed) {
        // V2 canonicalizes the audit message. Preserve the cashier's report separately.
        draft.auditLogs[0].customerCheck = { id: check.copy.billNumber, confirmedVia: check.confirmed };
      }
      if (ltpWinningSession && session) {
        addAuditLog(draft, activeUser.id, "ltp_discount_applied", "session", session.id, `Applied LTP win discount to ${session.stationNameSnapshot}.`);
      }
      if (billStatus === "pending") {
        addAuditLog(draft, activeUser.id, "bill_pending", "bill", billId, `${billNumber} issued as pending (due Rs ${billAmountDue.toFixed(2)}).`);
      }
    let confirmedReceiptBill: Bill = issuedBill;
    let confirmedReceiptBills = nextAppData.bills;
    let confirmedReceiptPayments = nextAppData.payments;
    if (backendConfigured) {
      const financialRpcMode =
        defaultRemoteDataGateway.commitFinancialCheckout &&
        (checkoutState.mode === "session" ||
          checkoutState.mode === "customer_tab" ||
          (checkoutState.mode === "bill_replacement" && replacementBill))
          ? checkoutState.mode
          : null;
      const financialRpcEntityId =
        financialRpcMode === "session"
          ? checkoutState.sessionId
          : financialRpcMode === "customer_tab"
            ? checkoutState.customerTabId
            : financialRpcMode === "bill_replacement"
              ? checkoutState.replacementBillId
              : "";
      if (financialRpcMode && financialRpcEntityId) {
        const financialPatch = buildFinancialCheckoutPatch({
          baseAppData,
          nextAppData,
          mode: financialRpcMode,
          entityId: financialRpcEntityId,
          bill: issuedBill,
          baseVersion,
          createdAt: issuedAt,
          userId: activeUser?.id ?? activeUserId ?? "",
          mutationId: checkoutState.mutationId ?? createId("financial")
        });
        const financialRpcStartedAt = Date.now();
        try {
          const financialResult = await commitFinancialCheckoutPatch(financialPatch);
          if (BACKEND_FEATURE_FLAGS.financialRpcV2 && !financialResult?.canonicalBill) {
            throw new Error("The server confirmed checkout without returning the canonical bill. Receipt generation was stopped.");
          }
          if (BACKEND_FEATURE_FLAGS.financialRpcV2 && financialResult?.canonicalBill) {
            confirmedReceiptBill = financialResult.canonicalBill;
            confirmedReceiptBills = mergeBillsById(
              [financialResult.canonicalBill, ...(financialResult.confirmedBills ?? []).filter(b => b.id !== issuedBill.id)],
              nextAppData.bills.filter((bill) => !financialPatch.bills.some(updated => updated.id === bill.id))
            );
            confirmedReceiptPayments = mergePaymentsById(
              mergePaymentsById(financialResult.confirmedPayments ?? [], financialResult.canonicalPayments ?? []),
              nextAppData.payments.filter(payment => !financialPatch.bills.some(updated => updated.id === payment.billId))
            );
          }
          recordCheckoutTelemetrySample({
            stage: "financial_rpc",
            mode: financialRpcMode,
            entityId: financialRpcEntityId,
            billNumber: confirmedReceiptBill.billNumber,
            durationMs: Date.now() - financialRpcStartedAt,
            status: "success",
            payloadBytes: estimateCheckoutPayloadBytes(financialPatch),
            appStateVersion: financialResult?.appStateVersion,
            serverDurationMs: financialResult?.serverDurationMs
          });
        } catch (error) {
          recordCheckoutTelemetrySample({
            stage: "financial_rpc",
            mode: financialRpcMode,
            entityId: financialRpcEntityId,
            billNumber,
            durationMs: Date.now() - financialRpcStartedAt,
            status: "error",
            payloadBytes: estimateCheckoutPayloadBytes(financialPatch),
            errorMessage: error instanceof Error ? error.message : "Could not issue the bill."
          });
          throw error;
        }
      } else {
        await saveRemoteSnapshot(nextAppData, baseVersion, false, "Issuing bill");
      }
      skipRemotePersistRef.current = true;
      if (!BACKEND_FEATURE_FLAGS.financialRpcV2) {
        setAppData(normalizeAppDataCustomers(nextAppData));
      }
    } else {
      const committed = normalizeAppDataCustomers(nextAppData);
      await localStore!.commit(committed, () => appDataRef.current === baseAppData);
      appDataRef.current = committed;
      setAppData(committed);
    }

    setSelectedReceiptBillId(confirmedReceiptBill.id);
    setCheckoutState(null);
    setManageSessionId(null);
    setSelectedCustomerTabId(null);
    setCustomerTabDraft({ customerId: undefined, customerName: "", customerPhone: "" });
    setReplacementItemForm({ sellableOptionId: "", quantity: 1 });
    setLastHoppedSessionId(null);
    const previousBillIds = new Set(confirmedReceiptPayments
      .filter(p => p.relatedCheckoutBillId === confirmedReceiptBill.id && p.billId !== confirmedReceiptBill.id)
      .map(p => p.billId));
    printer.submit([
      ...receiptCopies(nextAppData.businessProfile, confirmedReceiptBill, confirmedReceiptBills, confirmedReceiptPayments, !replacementBill),
      ...confirmedReceiptBills.filter(b => previousBillIds.has(b.id)).flatMap(b =>
        receiptCopies(nextAppData.businessProfile, b, confirmedReceiptBills, confirmedReceiptPayments, true))
    ]);
    recordCheckoutTelemetrySample({
      stage: "checkout_total",
      mode: checkoutTelemetryMode,
      entityId: checkoutTelemetryEntityId,
      billNumber: confirmedReceiptBill.billNumber,
      durationMs: Date.now() - checkoutStartedAt,
      status: "success",
      skippedFullSnapshot: canSkipFullSnapshotPrecheck
    });
  }

  async function submitCheckout() {
    if (collecting.current || (needsCheck && !check?.confirmed)) return;
    setCheckoutSubmissionError("");
    if (checkoutOwnerBlocked) {
      focusPaymentField("checkout-owner-warning");
      return;
    }
    setCheckoutAttempted(true);
    if (missingLtp || paymentError || duesError) {
      const firstError = missingLtp ? missingLtp.id
        : paymentError ? paymentField
        : staleDues ? "previous-stale"
        : settlementField("previous-method", checkoutState?.pendingSettlement);
      focusPaymentField(firstError);
      return;
    }
    collecting.current = true;
    try {
      await runBlockingAction(
        checkoutState?.mode === "bill_replacement" ? "Issuing replacement bill..." : "Issuing bill...",
        finalizeCheckout
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "The server rejected this bill.";
      setCheckoutSubmissionError(
        checkoutState?.mode === "bill_replacement"
          ? `Replacement unconfirmed. Check the register before retrying. ${message}`
          : `Bill unconfirmed. Check the register before retrying. ${message}`
      );
    } finally {
      collecting.current = false;
    }
  }

  async function settlePayment(draft: SettlementDraft): Promise<boolean> {
    if (!activeUser || !canSettlePendingBills) {
      return false;
    }
    const billIds = draft.billIds?.length ? draft.billIds : draft.billId ? [draft.billId] : [];
    const selectedBills = billIds
      .map((billId) => appData.bills.find((b) => b.id === billId))
      .filter((bill): bill is Bill => Boolean(bill && bill.status === "pending" && bill.amountDue > 0));
    if (!await checkBalances(billIds)) return false;
    if (!selectedBills.length || selectedBills.length !== billIds.length) {
      window.alert("Pending bills changed. Review the selection.");
      return false;
    }
    const result = computeReceivableSettlement(selectedBills, draft, billBusinessDates, backendConfigured && BACKEND_FEATURE_FLAGS.financialRpcV2);
    if (result.error) {
      window.alert(result.error);
      return false;
    }
    const settledAt = new Date().toISOString();
    const settlementEntityType = selectedBills.length > 1 ? "bill_group" : "bill";
    const settlementEntityId = selectedBills.map((bill) => bill.id).join(",");
    return commitFinancialAdjustmentChange("Settling pending bill...", "settlePendingBills", settlementEntityType, settlementEntityId, (data) => {
      const settlementGroupId = result.allocations.length > 1 ? createId("settlement-group") : undefined;
      for (const allocation of result.allocations) {
        const target = data.bills.find((b) => b.id === allocation.billId);
        if (!target || target.status !== "pending") continue;
        target.amountPaid = allocation.newAmountPaid;
        target.amountDue = allocation.newAmountDue;
        target.status = allocation.newStatus;
        if (allocation.newStatus === "issued") {
          target.settledAt = settledAt;
          target.settledByUserId = activeUser.id;
        }
        for (const record of allocation.paymentRecords) {
          data.payments.unshift({
            id: createId("payment"),
            billId: allocation.billId,
            mode: record.mode,
            amount: record.amount,
            createdAt: settledAt,
            receivedByUserId: activeUser.id,
            settlementGroupId
          });
        }
        addAuditLog(
          data,
          activeUser.id,
          "bill_settled",
          "bill",
          allocation.billId,
          `Settled Rs ${allocation.amount.toFixed(2)} on ${target.billNumber}. Remaining due: Rs ${allocation.newAmountDue.toFixed(2)}.`
        );
      }
    }, committed => {
      const newlySettled = new Set(result.allocations.filter(a => a.newStatus === "issued").map(a => a.billId));
      printer.submit(committed.bills.filter(b => newlySettled.has(b.id)).flatMap(b =>
        receiptCopies(committed.businessProfile, b, committed.bills, committed.payments, true)));
    });
  }

  async function voidPendingBills(draft: VoidPendingGroupDraft): Promise<boolean> {
    if (!activeUser || activeUser.role !== "admin") {
      return false;
    }
    if (!draft.reason.trim()) {
      window.alert("Void reason is required.");
      return false;
    }
    const billIds = Array.from(new Set(draft.billIds));
    if (!await checkBalances(billIds)) return false;
    const pendingBillsToVoid = billIds
      .map((billId) => appData.bills.find((b) => b.id === billId))
      .filter((bill): bill is Bill => Boolean(bill && bill.status === "pending"));
    if (pendingBillsToVoid.length === 0) {
      window.alert("No selected bills are pending.");
      return false;
    }
    const voidedAt = new Date().toISOString();
    const voidEntityType = pendingBillsToVoid.length > 1 ? "bill_group" : "bill";
    const voidEntityId = pendingBillsToVoid.map((bill) => bill.id).join(",");
    return commitFinancialAdjustmentChange("Writing off pending bills...", "writeOffPendingBills", voidEntityType, voidEntityId, (data) => {
      for (const bill of pendingBillsToVoid) {
        const target = data.bills.find((b) => b.id === bill.id);
        if (!target || target.status !== "pending") continue;
        target.status = "voided";
        target.voidedAt = voidedAt;
        target.voidedByUserId = activeUser.id;
        target.voidReason = draft.reason.trim();
        addAuditLog(
          data,
          activeUser.id,
          "bill_voided_bad_debt",
          "bill",
          target.id,
          `Voided pending bill ${target.billNumber} as bad debt. Reason: ${draft.reason.trim()}.`
        );
      }
    });
  }

  async function voidPendingBill(draft: VoidPendingDraft): Promise<boolean> {
    return voidPendingBills({
      billIds: [draft.billId],
      reason: draft.reason,
      customerLabel: "Selected bill"
    });
  }

  function markItemCreationDraftChanged() {
    itemCreationDraftIdRef.current = null;
    setItemCreationError("");
  }

  async function upsertInventoryItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeUser || !canEditInventory || itemCreationInFlightRef.current) return;
    if (itemForm.id) {
      const current = appDataRef.current.inventoryItems.find((item) => item.id === itemForm.id);
      if (current) beginEditInventoryItem(current);
      return;
    }
    const category = (useCustomItemCategory ? customItemCategory : itemForm.category).trim();
    const name = itemForm.name.trim();
    if (!name || !category) {
      setItemCreationError("Item name and category are required.");
      return;
    }
    const item: InventoryItemCreationPayload["item"] = {
      name, category, price: itemForm.price, stockQty: itemForm.stockQty, lowStockThreshold: itemForm.lowStockThreshold,
      unit: "piece", isReusable: itemForm.isReusable, barcode: itemForm.barcode?.trim() || undefined,
      cigarettePack: category === "Cigarettes" ? itemForm.cigarettePack : undefined,
      sellBaseItem: itemForm.isReusable || category === "Cigarettes" ? true : itemForm.sellBaseItem ?? true,
      saleVariants: sanitizeSaleVariants(itemForm, category) ?? []
    };
    const id = createId("inventory");
    if (itemForm.taxCategoryId && !taxCatalogReady) {
      setItemCreationError("Reload the venue tax settings before saving the selected tax category.");
      return;
    }
    const taxAssignment = itemForm.taxCategoryId && taxCatalogReady
      ? { itemId: id, categoryId: itemForm.taxCategoryId, revision: taxConfig.revision } : undefined;
    itemCreationInFlightRef.current = true;
    setItemCreationSaving(true);
    setItemCreationError("");
    try {
      let organizationId: string | undefined;
      if (backendConfigured && (BACKEND_FEATURE_FLAGS.normalizedInventoryCreation ||
          pendingOperationalMutationsRef.current.some((entry) => entry.kind === "createInventoryItem" && entry.userId === activeUser.id))) {
        try {
          organizationId = await resolveNormalizedOrganizationId();
        } catch {
          setItemCreationError("The current venue could not be verified. Refresh and try again.");
          return;
        }
        const pending = findPendingInventoryCreation(pendingOperationalMutationsRef.current, activeUser.id, organizationId,
          name, itemCreationDraftIdRef.current);
        if (pending) {
          setItemCreationError(pending.status === "conflict"
            ? "Review the previous creation conflict in Live actions and clear it before submitting again."
            : "A creation for this name is awaiting confirmation. Recover the original action in Live actions.");
          return;
        }
      }
      if (backendConfigured && BACKEND_FEATURE_FLAGS.normalizedInventoryCreation) {
        const mutation = createOperationalMutation("createInventoryItem", "Creating inventory item", "inventory_item", id,
          { item, audit_log_id: createId("audit") }, { retryPolicy: "manual", optimistic: false, acknowledgementRequired: true });
        if (!mutation || !organizationId) return;
        mutation.organizationId = organizationId;
        mutation.taxAssignment = taxAssignment;
        itemCreationDraftIdRef.current = mutation.id;
        const outcome = await commitCriticalOperationalChange(mutation, "create-inventory-item");
        if (outcome.status !== "synced" && itemCreationDraftIdRef.current === mutation.id) {
          setItemCreationError(outcome.status === "conflict"
            ? `${outcome.failureReason} Review the conflict in Live actions before submitting again.`
            : `${outcome.failureReason} Check Live actions to recover the same item.`);
        }
        return;
      }
      await commitAppDataChange("Saving inventory item...", (draft) => {
        draft.inventoryItems.unshift({ ...item, id, active: true, saleVariants: item.saleVariants?.length ? item.saleVariants : undefined });
        addAuditLog(draft, activeUser.id, "inventory_created", "inventory_item", id, `Created ${name}.`);
        if (!draft.inventoryCategories.includes(category)) draft.inventoryCategories.push(category);
      }, () => resetItemForm(), taxAssignment);
    } finally {
      itemCreationInFlightRef.current = false;
      setItemCreationSaving(false);
    }
  }

  async function saveEditedInventoryItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeUser || !canEditInventory || !editItemForm) {
      return;
    }
    if (editItemForm.taxCategoryId && !taxCatalogReady) {
      setEditItemError("Reload the venue tax settings before saving the selected tax category.");
      return;
    }
    const taxAssignment = editItemForm.taxCategoryId && taxCatalogReady
      ? { itemId: editItemForm.id, categoryId: editItemForm.taxCategoryId, revision: inventoryTaxRevision.current } : undefined;
    const resolvedCategory = (useCustomEditItemCategory ? customEditItemCategory : editItemForm.category).trim();
    if (!resolvedCategory) {
      setEditItemError("Category is required.");
      return;
    }
    const fields = {
      name: editItemForm.name.trim(),
      category: resolvedCategory,
      price: editItemForm.price,
      lowStockThreshold: editItemForm.lowStockThreshold,
      barcode: editItemForm.barcode?.trim() || undefined,
      isReusable: editItemForm.isReusable,
      cigarettePack: resolvedCategory === "Cigarettes" ? editItemForm.cigarettePack : undefined,
      sellBaseItem: editItemForm.isReusable || resolvedCategory === "Cigarettes" ? true : editItemForm.sellBaseItem ?? true,
      saleVariants: sanitizeSaleVariants(editItemForm, resolvedCategory)
    };
    const pending = pendingOperationalMutationsRef.current.find((mutation) =>
      mutation.kind === "editInventoryItem" && mutation.entityId === editItemForm.id
    );
    if (pending) {
      setEditItemError(pending.status === "conflict"
        ? "Review the conflict in Live actions, clear it, then reopen the item to edit the latest version."
        : "An edit for this item is awaiting confirmation. Check Live actions to recover the original edit.");
      return;
    }
    if (backendConfigured && BACKEND_FEATURE_FLAGS.normalizedCatalogEdit) {
      const opening = editItemOpeningRef.current;
      if (!opening || opening.id !== editItemForm.id || opening.catalogRevision === undefined) {
        setEditItemError("Refresh the inventory and reopen the item before editing it.");
        return;
      }
      const mutation = createOperationalMutation("editInventoryItem", "Updating inventory item", "inventory_item",
        opening.id, {
          expected_revision: opening.catalogRevision,
          audit_log_id: createId("audit"),
          item: { ...fields, saleVariants: fields.saleVariants ?? [] },
          ...(editItemForm.stockQty === opening.stockQty ? {} : {
            stock: { expected: opening.stockQty, quantity: editItemForm.stockQty }
          })
        }, { retryPolicy: "manual", optimistic: false, acknowledgementRequired: true });
      if (!mutation) return;
      mutation.taxAssignment = taxAssignment;
      setEditItemError("");
      setEditItemSaving(true);
      try {
        const outcome = await commitCriticalOperationalChange(mutation, `edit-inventory:${opening.id}`);
        if (editItemOpeningRef.current !== opening) return;
        if (outcome.status === "synced") {
          if (taxAssignment) void refreshTaxCatalog().catch(() => {});
          closeEditInventoryModal();
        } else {
          setEditItemError(outcome.status === "conflict"
            ? `${outcome.failureReason} Review the conflict in Live actions, clear it, then reopen this item.`
            : `${outcome.failureReason} Check Live actions before submitting another edit.`);
        }
      } finally {
        if (editItemOpeningRef.current === opening) setEditItemSaving(false);
      }
      return;
    }
    void commitAppDataChange("Updating inventory item...", (draft) => {
      const existing = draft.inventoryItems.find((item) => item.id === editItemForm.id);
      if (!existing) {
        return false;
      }
      const opening = editItemOpeningRef.current;
      const changingStock = editItemForm.stockQty !== opening?.stockQty;
      if (!opening || !existing.active || existing.catalogRevision !== opening.catalogRevision ||
          (changingStock && existing.stockQty !== opening.stockQty)) {
        setEditItemError("Inventory changed. Reopen the item to edit the latest version.");
        return false;
      }
      Object.assign(existing, fields, { unit: "piece", stockQty: changingStock ? editItemForm.stockQty : existing.stockQty });
      if (!draft.inventoryCategories.includes(resolvedCategory)) {
        draft.inventoryCategories.push(resolvedCategory);
      }
      addAuditLog(draft, activeUser.id, "inventory_updated", "inventory_item", existing.id, `Updated ${existing.name}.`);
    }, () => closeEditInventoryModal(), taxAssignment);
  }

  function changeInventoryAction(next: typeof inventoryAction) {
    if (next.itemId !== inventoryAction.itemId) {
      stockMovementSelectionRevisionRef.current = appData.inventoryItems.find((item) => item.id === next.itemId)?.catalogRevision;
    }
    stockMovementDraftIdRef.current = null;
    setStockMovementError("");
    setInventoryAction(next);
  }

  async function recordStockMovement(type: "restock" | "adjustment", quantityOverride?: number) {
    if (!activeUser || !canEditInventory) return;
    const effectiveQty = quantityOverride ?? inventoryAction.quantity;
    const reason = inventoryAction.reason.trim();
    if (!inventoryAction.itemId || !Number.isSafeInteger(effectiveQty) || effectiveQty <= 0 || !reason) {
      setStockMovementError("Select an item, enter a positive whole quantity, and give a reason.");
      return;
    }
    const itemId = inventoryAction.itemId;
    const pending = pendingOperationalMutationsRef.current.find((entry) =>
      entry.kind === "recordInventoryStockMovement" && entry.entityId === itemId
    );
    if (pending) {
      setStockMovementError(pending.status === "conflict"
        ? "Review and clear the stock movement conflict in Live actions, then select the item again."
        : "A stock movement for this item is awaiting confirmation. Use Live actions to recover the original movement.");
      return;
    }
    setStockMovementError("");
    if (backendConfigured && BACKEND_FEATURE_FLAGS.normalizedStockMovement) {
      const revision = stockMovementSelectionRevisionRef.current;
      const item = appData.inventoryItems.find((entry) => entry.id === itemId);
      if (revision === undefined || !item?.active || item.catalogRevision !== revision) {
        setStockMovementError("The inventory item changed. Select it again to review the current units.");
        return;
      }
      const mutation = createOperationalMutation("recordInventoryStockMovement", "Recording stock movement",
        "inventory_item", itemId, {
          movement_type: type,
          quantity: effectiveQty,
          reason,
          stock_movement_id: createId("stock"),
          audit_log_id: createId("audit"),
          expected_catalog_revision: revision
        }, { retryPolicy: "manual", optimistic: false, acknowledgementRequired: true });
      if (!mutation) return;
      stockMovementDraftIdRef.current = mutation.id;
      setStockMovementSaving(true);
      try {
        const outcome = await commitCriticalOperationalChange(mutation, `record-stock:${itemId}`);
        if (stockMovementDraftIdRef.current === mutation.id && outcome.status !== "synced") {
          setStockMovementError(outcome.status === "conflict"
            ? `${outcome.failureReason} Review the conflict in Live actions before recording another movement.`
            : `${outcome.failureReason} Check Live actions to recover this movement.`);
        }
      } finally {
        setStockMovementSaving(false);
      }
      return;
    }
    void commitAppDataChange("Recording stock movement...", (draft) => {
      const item = draft.inventoryItems.find((entry) => entry.id === inventoryAction.itemId);
      if (!item) {
        return false;
      }
      if (!item.active) {
        window.alert("Restore archived inventory items before recording stock movements.");
        return false;
      }
      const signedQuantity = type === "restock" ? effectiveQty : -effectiveQty;
      if (item.stockQty + signedQuantity < 0) {
        setStockMovementError("There is not enough stock for this deduction.");
        return false;
      }
      item.stockQty += signedQuantity;
      draft.stockMovements.unshift({
        id: createId("stock"),
        itemId: item.id,
        type,
        quantity: signedQuantity,
        reason: inventoryAction.reason.trim(),
        createdAt: new Date().toISOString(),
        userId: activeUser.id
      });
      addAuditLog(draft, activeUser.id, "stock_movement", "inventory_item", item.id, `${type} for ${item.name}.`);
    }, () => setInventoryAction({ itemId: "", quantity: 1, reason: "" }));
  }

  function changeComboDraft(next: ComboPackage) {
    comboDraftMutationIdRef.current = null;
    setComboSaveError("");
    setComboDraft(next);
  }

  async function saveComboDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeUser || !canEditInventory || comboSaveInFlightRef.current) {
      return;
    }
    const name = comboDraft.name.trim();
    const comboType = comboDraft.type ?? "game";
    const fixedItems = comboDraft.fixedItems
      .filter((item) => item.sellableOptionId && item.quantity > 0)
      .map((item) => ({ ...item, quantity: Math.max(1, Math.trunc(item.quantity)) }));
    const choiceGroups = comboDraft.choiceGroups
      .filter((group) => group.label.trim() && group.optionIds.length > 0)
      .map((group) => ({
        ...group,
        label: group.label.trim(),
        requiredQuantity: Math.max(1, Math.trunc(group.requiredQuantity)),
        optionIds: Array.from(new Set(group.optionIds))
      }));
    if (!name || comboDraft.price < 0) {
      setComboSaveError("Combo name and price are required.");
      return;
    }
    if (comboType === "game" && (comboDraft.stationIds.length === 0 || comboDraft.includedMinutes <= 0)) {
      setComboSaveError("Game combos require at least one station and included minutes.");
      return;
    }
    if (comboType === "consumables" && fixedItems.length === 0 && choiceGroups.length === 0) {
      setComboSaveError("Consumables combos require at least one fixed item or choice group.");
      return;
    }
    const sanitizedCombo: ComboPackage = {
      ...comboDraft,
      id: comboDraft.id || createId("combo"),
      name,
      type: comboType,
      price: Math.max(0, comboDraft.price),
      stationIds: comboType === "game" ? comboDraft.stationIds : [],
      includedMinutes: comboType === "game" ? Math.max(1, Math.trunc(comboDraft.includedMinutes)) : 0,
      fixedItems,
      choiceGroups,
      createdAt: comboDraft.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    if (comboAvailabilityInFlightRef.current.has(comboDraft.id)) {
      setComboSaveError("Wait for the availability change to finish, then reopen the combo.");
      return;
    }
    const action = comboDraft.id ? "edit" : "create";
    comboSaveInFlightRef.current = true;
    setComboSaving(true);
    setComboSaveError("");
    try {
      let organizationId: string | undefined;
      if (backendConfigured && (BACKEND_FEATURE_FLAGS.normalizedComboDefinition ||
          pendingOperationalMutationsRef.current.some(entry => entry.entityType === "combo" && entry.userId === activeUser.id))) {
        organizationId = await resolveNormalizedOrganizationId();
        const previous = pendingOperationalMutationsRef.current.find(entry => {
          if (entry.userId !== activeUser.id || entry.organizationId !== organizationId) return false;
          if (entry.kind === "setComboAvailability") return action === "edit" && entry.entityId === comboDraft.id;
          if (entry.kind !== "saveComboDefinition") return false;
          const command = entry.payload as ComboDefinitionPayload;
          return entry.id === comboDraftMutationIdRef.current || (action === "edit" ? entry.entityId === comboDraft.id :
            command.action === "create" && command.combo.name.toLowerCase() === name.toLowerCase());
        });
        if (previous) {
          setComboSaveError(previous.status === "conflict" ? "Clear the conflict in Live actions and reopen the latest combo."
            : "The previous save is unconfirmed. Recover that save in Live actions.");
          return;
        }
      }
      if (backendConfigured && BACKEND_FEATURE_FLAGS.normalizedComboDefinition) {
        if (!organizationId || (action === "edit" && comboDraft.definitionRevision === undefined)) {
          setComboSaveError("Refresh the venue and reopen the combo before saving.");
          return;
        }
        const command: ComboDefinitionPayload = { action, audit_log_id: createId("audit"),
          ...(action === "edit" ? { expected_revision: comboDraft.definitionRevision } : {}),
          combo: { name, type: comboType, price: sanitizedCombo.price, includedMinutes: sanitizedCombo.includedMinutes,
            active: sanitizedCombo.active, stationIds: sanitizedCombo.stationIds, fixedItems, choiceGroups } };
        const mutation = createOperationalMutation("saveComboDefinition", "Saving combo", "combo", sanitizedCombo.id, command,
          { optimistic: false, acknowledgementRequired: true, retryPolicy: "manual" });
        if (!mutation) return;
        mutation.organizationId = organizationId;
        comboDraftMutationIdRef.current = mutation.id;
        const outcome = await commitCriticalOperationalChange(mutation, "save-combo-definition");
        if (outcome.status !== "synced" && comboDraftMutationIdRef.current === mutation.id) {
          setComboSaveError(outcome.status === "conflict" ? `${outcome.failureReason} Review the conflict and reopen the combo.`
            : `${outcome.failureReason} Recover the same save in Live actions.`);
        }
        return;
      }
      await commitAppDataChange(action === "edit" ? "Updating combo..." : "Creating combo...", (draft) => {
        const existing = draft.combos.find((entry) => entry.id === sanitizedCombo.id);
        if (action === "edit") {
          if (!existing || existing.definitionRevision !== comboDraft.definitionRevision) {
            setComboSaveError("The combo changed. Reopen it before editing.");
            return false;
          }
          Object.assign(existing, sanitizedCombo);
        } else {
          draft.combos.unshift(sanitizedCombo);
        }
        addAuditLog(draft, activeUser.id, action === "edit" ? "combo_updated" : "combo_created", "combo", sanitizedCombo.id,
          `${action === "edit" ? "Updated" : "Created"} combo ${name}.`);
      }, () => changeComboDraft(createComboDraft()));
    } catch (error) {
      setComboSaveError(getOperationalErrorMessage(error));
    } finally {
      comboSaveInFlightRef.current = false;
      setComboSaving(false);
    }
  }

  function editCombo(combo: ComboPackage) {
    if (!canEditInventory) {
      return;
    }
    changeComboDraft(cloneValue(combo));
    setActiveTab("inventory");
  }

  async function setComboAvailability(displayed: ComboPackage, action: "archive" | "restore") {
    if (!activeUser || !canEditInventory || comboAvailabilityInFlightRef.current.has(displayed.id)) return;
    const report = (message: string) => setComboAvailabilityErrors(errors => ({ ...errors, [displayed.id]: message }));
    if (comboSaveInFlightRef.current && comboDraft.id === displayed.id) {
      report("Wait for the combo edit to finish, then review its availability.");
      return;
    }
    const active = action === "restore";
    comboAvailabilityInFlightRef.current.add(displayed.id);
    setComboAvailabilitySaving([...comboAvailabilityInFlightRef.current]);
    report("");
    try {
      const queue = pendingOperationalMutationsRef.current;
      let organizationId: string | undefined;
      if (backendConfigured && (BACKEND_FEATURE_FLAGS.normalizedComboAvailability ||
          queue.some(entry => entry.entityType === "combo" && entry.entityId === displayed.id && entry.userId === activeUser.id))) {
        organizationId = await resolveNormalizedOrganizationId();
        const pending = pendingOperationalMutationsRef.current.find(entry => entry.entityType === "combo" &&
          entry.entityId === displayed.id && entry.userId === activeUser.id && (!entry.organizationId || entry.organizationId === organizationId));
        if (pending) {
          report(pending.status === "conflict" ? "Review and clear the combo conflict in Live actions before trying again."
            : "A change to this combo is unconfirmed. Recover the original change in Live actions.");
          return;
        }
      }
      const current = appDataRef.current.combos.find(combo => combo.id === displayed.id);
      if (!current || current.active === active || current.definitionRevision !== displayed.definitionRevision) {
        report("The combo changed. Review its current state before trying again.");
        return;
      }
      if (backendConfigured && BACKEND_FEATURE_FLAGS.normalizedComboAvailability) {
        if (!organizationId || displayed.definitionRevision === undefined) {
          report("Refresh the venue before changing combo availability.");
          return;
        }
        const command = createOperationalMutation("setComboAvailability", active ? "Restoring combo" : "Archiving combo",
          "combo", displayed.id, { action, expected_revision: displayed.definitionRevision, audit_log_id: createId("audit") },
          { optimistic: false, retryPolicy: "manual", acknowledgementRequired: true });
        if (!command) return;
        command.organizationId = organizationId;
        const outcome = await commitCriticalOperationalChange(command, `combo-availability:${displayed.id}`);
        if (outcome.status !== "synced") report(`${outcome.failureReason} Check Live actions before submitting another change.`);
        return;
      }
      await commitAppDataChange("Updating combo status...", (draft) => {
        const combo = draft.combos.find(entry => entry.id === displayed.id);
        if (!combo || combo.active === active || combo.definitionRevision !== displayed.definitionRevision) {
          report("The combo changed. Review its current state before trying again.");
          return false;
        }
        combo.active = active;
        combo.updatedAt = new Date().toISOString();
        addAuditLog(draft, activeUser.id, active ? "combo_restored" : "combo_archived", "combo", combo.id,
          `${active ? "Restored" : "Archived"} combo ${combo.name}.`);
      });
    } catch (error) {
      report(getOperationalErrorMessage(error));
    } finally {
      comboAvailabilityInFlightRef.current.delete(displayed.id);
      setComboAvailabilitySaving([...comboAvailabilityInFlightRef.current]);
    }
  }

  function upsertStation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeUser || !canEditSettings) {
      return;
    }
    void commitAppDataChange("Saving station...", (draft) => {
      draft.stations.unshift({
        ...stationForm,
        id: createId("station"),
        name: stationForm.name.trim()
      });
    }, () => setStationForm({ id: "", name: "", mode: "timed", active: true, ltpEnabled: false }));
  }

  function beginEditStation(station: Station) {
    if (!canEditSettings) {
      return;
    }
    setEditStationDraft({
      id: station.id,
      name: station.name,
      mode: station.mode,
      active: station.active,
      frameBreakEnabled: station.frameBreakEnabled,
      ltpEnabled: station.ltpEnabled
    });
  }

  function saveEditedStation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeUser || !canEditSettings || !editStationDraft) {
      return;
    }
    void commitAppDataChange("Updating station...", (draft) => {
      const existing = draft.stations.find((station) => station.id === editStationDraft.id);
      if (!existing) {
        return false;
      }
      Object.assign(existing, {
        ...editStationDraft,
        name: editStationDraft.name.trim()
      });
    }, () => setEditStationDraft(null));
  }

  function deleteStation(stationId: string) {
    if (!activeUser || !canEditSettings) {
      return;
    }
    if (appData.sessions.some((session) => session.stationId === stationId && session.status !== "closed")) {
      window.alert("Close the active session first.");
      return;
    }
    void commitAppDataChange("Deleting station...", (draft) => {
      draft.stations = draft.stations.filter((station) => station.id !== stationId);
      draft.pricingRules = draft.pricingRules.filter((rule) => rule.stationId !== stationId);
    });
  }

  function addPricingRule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeUser || !canEditSettings || !pricingDraft.stationId) {
      return;
    }
    void commitAppDataChange("Saving pricing rule...", (draft) => {
      draft.pricingRules.push({
        id: createId("pricing"),
        stationId: pricingDraft.stationId,
        label: pricingDraft.label.trim(),
        startMinute: toMinuteOfDay(pricingDraft.startTime),
        endMinute: toMinuteOfDay(pricingDraft.endTime),
        hourlyRate: clampNumber(pricingDraft.hourlyRate)
      });
    }, () => {
      setPricingDraft({
        stationId: pricingDraft.stationId,
        label: "",
        startTime: "10:00",
        endTime: "21:00",
        hourlyRate: 0
      });
    });
  }

  function deletePricingRule(ruleId: string) {
    if (!canEditSettings) {
      return;
    }
    void commitAppDataChange("Deleting pricing rule...", (draft) => {
      draft.pricingRules = draft.pricingRules.filter((rule) => rule.id !== ruleId);
    });
  }

  function saveBusinessProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeUser || !canEditSettings) {
      return;
    }
    void commitAppDataChange("Saving business profile...", (draft) => {
      draft.businessProfile = {
        ...businessDraft,
        name: businessDraft.name.trim(),
        logoText: businessDraft.logoText.trim(),
        address: businessDraft.address.trim(),
        primaryPhone: businessDraft.primaryPhone.trim(),
        secondaryPhone: businessDraft.secondaryPhone?.trim() || undefined,
        receiptFooter: businessDraft.receiptFooter.trim()
      };
    });
  }

  function createUser(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeUser || !canManageUsers) {
      return;
    }
    const nextName = userForm.name.trim();
    const nextUsername = userForm.username.trim();
    if (!nextName || !nextUsername || !userForm.password) {
      return;
    }
    if (appData.users.some((user) => user.username.toLowerCase() === nextUsername.toLowerCase())) {
      window.alert("Username already exists.");
      return;
    }
    if (backendConfigured) {
      if (!guardRemoteWrite()) {
        window.alert(remoteReadOnlyMessage);
        return;
      }
      void runBlockingAction("Creating user...", async () => {
        await adminCreateUserRemote({
          name: nextName,
          username: nextUsername,
          password: userForm.password,
          role: userForm.role
        });
        setUserForm({ name: "", username: "", password: "", role: "receptionist" });
        await refreshRemoteState({ keepUser: true });
      }).catch((error: unknown) => {
        window.alert(error instanceof Error ? error.message : "Unable to create user.");
      });
      return;
    }
    void (async () => {
      const hashedPassword = await hashPassword(userForm.password);
      void commitAppDataChange("Creating user...", (draft) => {
        const userId = createId("user");
        draft.users.push({
          id: userId,
          name: nextName,
          username: nextUsername,
          password: hashedPassword,
          role: userForm.role,
          active: true
        });
        addAuditLog(draft, activeUser.id, "user_created", "user", userId, `Created ${userForm.role} user ${nextUsername}.`);
      }, () => setUserForm({ name: "", username: "", password: "", role: "receptionist" }));
    })();
  }

  function getActiveAdminCount(users = appData.users) {
    return users.filter((user) => user.active && user.role === "admin").length;
  }

  function beginEditUser(user: User) {
    if (!canManageUsers) {
      return;
    }
    setEditUserDraft({
      id: user.id,
      name: user.name,
      username: user.username,
      role: user.role,
      tabPermissions: user.tabPermissions
    });
  }

  function saveUserEdits(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeUser || !canManageUsers || !editUserDraft) {
      return;
    }
    const nextName = editUserDraft.name.trim();
    const nextUsername = editUserDraft.username.trim();
    if (!nextName || !nextUsername) {
      return;
    }
    const existingUser = appData.users.find((user) => user.id === editUserDraft.id);
    if (!existingUser) {
      return;
    }
    if (
      appData.users.some(
        (user) => user.id !== editUserDraft.id && user.username.toLowerCase() === nextUsername.toLowerCase()
      )
    ) {
      window.alert("Username already exists.");
      return;
    }
    if (
      existingUser.active &&
      existingUser.role === "admin" &&
      editUserDraft.role !== "admin" &&
      getActiveAdminCount() === 1
    ) {
      window.alert("At least one active admin account must remain in the system.");
      return;
    }
    const roleDefaultIds = new Set(tabsByRole[editUserDraft.role].map((t) => t.id));
    const cleanedTabPermissions = editUserDraft.tabPermissions?.filter((id) => !roleDefaultIds.has(id));
    const nextTabPermissions = cleanedTabPermissions?.length ? cleanedTabPermissions : undefined;
    if (backendConfigured) {
      if (!guardRemoteWrite()) {
        window.alert(remoteReadOnlyMessage);
        return;
      }
      void runBlockingAction("Updating user...", async () => {
        await adminUpdateUserRemote({
          id: editUserDraft.id,
          name: nextName,
          username: nextUsername,
          role: editUserDraft.role,
          tabPermissions: nextTabPermissions
        });
        const nextAppData = cloneValue(appDataRef.current);
        const user = nextAppData.users.find((entry) => entry.id === editUserDraft.id);
        if (!user) throw new Error("Updated user could not be reconciled locally.");
        user.name = nextName;
        user.username = nextUsername;
        user.role = editUserDraft.role;
        user.tabPermissions = nextTabPermissions;
        skipRemotePersistRef.current = true;
        appDataRef.current = nextAppData;
        setAppData(nextAppData);
        setEditUserDraft(null);
      }).catch((error: unknown) => {
        window.alert(error instanceof Error ? error.message : "Unable to update user.");
      });
      return;
    }
    void commitAppDataChange("Updating user...", (draft) => {
      const user = draft.users.find((entry) => entry.id === editUserDraft.id);
      if (!user) {
        return false;
      }
      user.name = nextName;
      user.username = nextUsername;
      user.role = editUserDraft.role;
      user.tabPermissions = nextTabPermissions;
      addAuditLog(draft, activeUser.id, "user_updated", "user", user.id, `Updated user ${user.username}.`);
    }, () => setEditUserDraft(null));
  }

  function openChangePassword(user: User) {
    if (!canManageUsers) {
      return;
    }
    setPasswordError("");
    setPasswordDraft({
      userId: user.id,
      password: "",
      confirmPassword: ""
    });
  }

  function saveUserPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeUser || !canManageUsers || !passwordDraft) {
      return;
    }
    const nextPassword = passwordDraft.password;
    if (nextPassword.length < 8) {
      setPasswordError("Password must be at least 8 characters.");
      return;
    }
    if (nextPassword !== passwordDraft.confirmPassword) {
      setPasswordError("Passwords do not match.");
      return;
    }
    setPasswordError("");
    const targetUser = appData.users.find((user) => user.id === passwordDraft.userId);
    if (!targetUser) {
      return;
    }
    if (backendConfigured) {
      if (!guardRemoteWrite()) {
        setPasswordError(remoteReadOnlyMessage);
        return;
      }
      void runBlockingAction("Updating password...", async () => {
        await adminChangePasswordRemote(passwordDraft.userId, nextPassword);
        setPasswordDraft(null);
        setPasswordError("");
      }).catch((error: unknown) => {
        setPasswordError(error instanceof Error ? error.message : "Unable to update password.");
      });
      return;
    }
    void (async () => {
      const hashedPassword = await hashPassword(nextPassword);
      void commitAppDataChange("Updating password...", (draft) => {
        const user = draft.users.find((entry) => entry.id === passwordDraft.userId);
        if (!user) return false;
        user.password = hashedPassword;
        addAuditLog(draft, activeUser.id, "user_password_changed", "user", user.id, `Changed password for ${user.username}.`);
      }, () => setPasswordDraft(null));
    })();
  }

  function blankExpenseForm(): typeof expenseForm {
    return { title: "", category: "Utilities", amount: 0, paymentMode: "cash", cashAmount: 0,
      upiAmount: 0, spentAt: toBusinessDayKey(new Date()), notes: "" };
  }

  function hasPendingExpense(kind: "createExpense" | "deleteExpense", matches: (entry: OperationalMutation) => boolean) {
    return pendingOperationalMutationsRef.current.some(entry => entry.kind === kind &&
      canViewPendingMutation(entry, operationalViewer()) && matches(entry));
  }

  async function submitExpenseCommand(kind: "createExpense" | "deleteExpense", id: string, payload: ExpenseCreatePayload | ExpenseDeletePayload) {
    const org = getCachedNormalizedOrganizationId();
    if (!org || org !== displayedOrganizationRef.current) {
      showLiveSyncAlert("Refresh this venue before changing an expense.");
      return;
    }
    const mutation = createOperationalMutation(kind, kind === "createExpense" ? "Saving expense" : "Deleting expense",
      "expense", id, payload, { retryPolicy: "manual", optimistic: false, acknowledgementRequired: true });
    if (!mutation) return;
    mutation.organizationId = org;
    if (kind === "createExpense") expenseDraftRef.current = { id: mutation.id, form: expenseForm };
    const outcome = await commitCriticalOperationalChange(mutation, `${kind}:${id}`);
    if (outcome.status !== "synced" && canViewPendingMutation(mutation, operationalViewer())) {
      showLiveSyncAlert(`${outcome.failureReason} Review the original expense action in Live actions.`);
    }
  }

  function createExpense(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cashAmount = expenseForm.paymentMode === "cash" ? expenseForm.amount : expenseForm.paymentMode === "split" ? expenseForm.cashAmount : 0;
    const upiAmount = expenseForm.paymentMode === "upi" ? expenseForm.amount : expenseForm.paymentMode === "split" ? expenseForm.upiAmount : 0;
    const amount = (Math.round(cashAmount * 100) + Math.round(upiAmount * 100)) / 100;
    if (!activeUser || !canCreateExpenses || amount <= 0 || !expenseForm.title.trim() ||
        (expenseForm.paymentMode === "split" && (cashAmount <= 0 || upiAmount <= 0))) return;
    const expense: ExpenseCreatePayload["expense"] = {
      title: expenseForm.title.trim(), category: expenseForm.category.trim(), amount, paymentMode: expenseForm.paymentMode,
      cashAmount, upiAmount, spentAt: new Date(`${expenseForm.spentAt}T12:00:00`).toISOString(),
      notes: expenseForm.notes.trim() || undefined
    };
    if (backendConfigured && hasPendingExpense("createExpense", entry =>
      JSON.stringify((entry.payload as ExpenseCreatePayload).expense) === JSON.stringify(expense))) {
      showLiveSyncAlert("This expense is awaiting confirmation. Review the original action in Live actions.");
      return;
    }
    const id = createId("expense");
    if (backendConfigured && BACKEND_FEATURE_FLAGS.normalizedOneOffExpenses) {
      void submitExpenseCommand("createExpense", id, { expense, audit_log_id: createId("audit") });
      return;
    }
    void commitAppDataChange("Saving expense...", (draft) => {
      draft.expenses.unshift({ ...expense, id, createdByUserId: activeUser.id });
      addAuditLog(draft, activeUser.id, "expense_created", "expense", id,
        expense.paymentMode === "split"
          ? `Logged SPLIT expense ${expense.title} for ${currency(amount)} (Cash ${currency(cashAmount)}, UPI ${currency(upiAmount)}).`
          : `Logged ${expense.paymentMode.toUpperCase()} expense ${expense.title} for ${currency(amount)}.`);
    }, () => setExpenseForm(blankExpenseForm()));
  }

  function blankTemplateForm(): ExpenseTemplate {
    return { id: "", title: "", category: "Rent", amount: 0, frequency: "monthly", startMonth: reportToDate.slice(0, 7),
      active: true, notes: "", createdByUserId: "" };
  }

  async function submitTemplateCommand(kind: TemplateKind, id: string, payload: TemplatePayload) {
    const venue = getCachedNormalizedOrganizationId();
    if (!venue || venue !== displayedOrganizationRef.current) {
      showLiveSyncAlert("Refresh this venue before changing a recurring template.");
      return;
    }
    const labels = { createExpenseTemplate: "Creating recurring template", editExpenseTemplate: "Editing recurring template",
      backfillExpenseTemplate: "Applying template from January" };
    const mutation = createOperationalMutation(kind, labels[kind], "expense_template", id, payload,
      { retryPolicy: "manual", optimistic: false, acknowledgementRequired: true });
    if (!mutation) return;
    mutation.organizationId = venue;
    if (kind === "createExpenseTemplate") mutation.templateOfferMonth = toBusinessDayKey(new Date()).slice(0, 7);
    if (kind !== "backfillExpenseTemplate") templateDraftRef.current = { id: mutation.id, form: expenseTemplateForm };
    const outcome = await commitCriticalOperationalChange(mutation, kind + ":" + id);
    if (outcome.status !== "synced" && canViewPendingMutation(mutation, operationalViewer())) {
      showLiveSyncAlert(outcome.failureReason + " Review the original template action in Live actions.");
    }
  }

  function saveExpenseTemplate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeUser || !canManageExpenseTemplates || expenseTemplateForm.amount <= 0 || !expenseTemplateForm.title.trim()) {
      return;
    }
    const fields: TemplateFields = { title: expenseTemplateForm.title.trim(), category: expenseTemplateForm.category.trim(),
      amount: expenseTemplateForm.amount, frequency: "monthly", active: expenseTemplateForm.active,
      startMonth: expenseTemplateForm.startMonth, notes: expenseTemplateForm.notes?.trim() || undefined };
    const editing = Boolean(expenseTemplateForm.id);
    if (backendConfigured && pendingOperationalMutationsRef.current.some(entry => isExpenseTemplateCommand(entry.kind) &&
        canViewPendingMutation(entry, operationalViewer()) && (editing ? entry.entityId === expenseTemplateForm.id :
          entry.kind === "createExpenseTemplate" && JSON.stringify((entry.payload as { template: TemplateFields }).template) === JSON.stringify(fields)))) {
      showLiveSyncAlert("This template is awaiting confirmation. Review the original action in Live actions.");
      return;
    }
    if (backendConfigured && BACKEND_FEATURE_FLAGS.normalizedExpenseTemplates) {
      if (editing && (!tabRevisionToken(expenseTemplateForm.remoteRevision) ||
          expenseTemplateForm.remoteOrganizationId !== displayedOrganizationRef.current)) {
        showLiveSyncAlert("Refresh the recurring templates and reopen this edit.");
        return;
      }
      void submitTemplateCommand(editing ? "editExpenseTemplate" : "createExpenseTemplate", expenseTemplateForm.id || createId("expense-template"),
        { template: fields, ...(editing ? { expected_revision: expenseTemplateForm.remoteRevision } : {}), audit_log_id: createId("audit") });
      return;
    }
    const submissionMonth = toBusinessDayKey(new Date()).slice(0, 7);
    let newTemplateId: string | null = null;
    void commitAppDataChange(expenseTemplateForm.id ? "Updating expense template..." : "Saving expense template...", (draft) => {
      if (expenseTemplateForm.id) {
        const existing = draft.expenseTemplates.find((entry) => entry.id === expenseTemplateForm.id);
        if (!existing) {
          return false;
        }
        Object.assign(existing, {
          ...expenseTemplateForm,
          title: expenseTemplateForm.title.trim(),
          category: expenseTemplateForm.category.trim(),
          notes: expenseTemplateForm.notes?.trim() || undefined
        });
        addAuditLog(draft, activeUser.id, "expense_template_updated", "expense_template", existing.id, `Updated monthly template ${existing.title}.`);
      } else {
        const templateId = createId("expense-template");
        newTemplateId = templateId;
        draft.expenseTemplates.unshift({
          ...expenseTemplateForm,
          id: templateId,
          title: expenseTemplateForm.title.trim(),
          category: expenseTemplateForm.category.trim(),
          notes: expenseTemplateForm.notes?.trim() || undefined,
          createdByUserId: activeUser.id
        });
        addAuditLog(draft, activeUser.id, "expense_template_created", "expense_template", templateId, `Created monthly template ${expenseTemplateForm.title.trim()}.`);
      }
    }, () => {
      setExpenseTemplateForm({
        id: "",
        title: "",
        category: "Rent",
        amount: 0,
        frequency: "monthly",
        startMonth: reportToDate.slice(0, 7),
        active: true,
        notes: "",
        createdByUserId: ""
      });
      if (newTemplateId) {
        const january = offeredJanuary(submissionMonth, expenseTemplateForm.startMonth);
        if (january) {
          setPendingBackfillTemplate({ templateId: newTemplateId, january, userId: activeUser.id, venue: displayedVenue, startMonth: expenseTemplateForm.startMonth });
        }
      }
    });
  }

  function resolveBackfillPrompt(templateId: string, backfill: boolean) {
    if (!activeUser || !canManageExpenseTemplates) return;
    if (backfillOffer?.templateId === templateId) {
      if (backfill) {
        void submitTemplateCommand("backfillExpenseTemplate", templateId, { expected_revision: backfillOffer.revision,
          january_month: backfillOffer.january, audit_log_id: createId("audit") });
      } else {
        dismissBackfillOffer(window.localStorage, backfillOffer);
        setOfferVersion(n => n + 1);
      }
      return;
    }
    if (!legacyOffer || legacyOffer.templateId !== templateId) return;
    if (backfill) {
      void commitAppDataChange("Updating expense template...", (draft) => {
        const template = draft.expenseTemplates.find((t) => t.id === templateId);
        if (!template || !canBackfillReviewedStart(template.startMonth, legacyOffer.startMonth, legacyOffer.january)) {
          setPendingBackfillTemplate(null);
          return false;
        }
        template.startMonth = legacyOffer.january;
      }, () => setPendingBackfillTemplate(null));
      return;
    }
    setPendingBackfillTemplate(null);
  }

  function deleteExpense(expenseId: string) {
    if (!activeUser || !canDeleteExpenses) {
      return;
    }
    if (backendConfigured && hasPendingExpense("deleteExpense", entry => entry.entityId === expenseId)) {
      showLiveSyncAlert("This deletion is awaiting confirmation. Review the original action in Live actions.");
      return;
    }
    if (backendConfigured && BACKEND_FEATURE_FLAGS.normalizedOneOffExpenses) {
      // The date-range report can include records older than the bootstrap cache.
      const displayed = filteredExpenses.find(entry => entry.id === expenseId);
      if (!displayed?.remoteRevision || !tabRevisionToken(displayed.remoteRevision) ||
          displayed.remoteOrganizationId !== displayedOrganizationRef.current) {
        showLiveSyncAlert("Refresh the report and review the expense before deleting it.");
        return;
      }
      void submitExpenseCommand("deleteExpense", expenseId, { expected_revision: displayed.remoteRevision, audit_log_id: createId("audit") });
      return;
    }
    void commitAppDataChange("Deleting expense...", (draft) => {
      const expense = draft.expenses.find((entry) => entry.id === expenseId);
      draft.expenses = draft.expenses.filter((entry) => entry.id !== expenseId);
      if (expense) {
        addAuditLog(
          draft,
          activeUser.id,
          "expense_deleted",
          "expense",
          expenseId,
          `Removed expense ${expense.title}.`
        );
      }
    });
  }

  function beginEditExpenseTemplate(template: ExpenseTemplate) {
    if (!canManageExpenseTemplates) {
      return;
    }
    setExpenseTemplateForm({
      ...template,
      notes: template.notes ?? ""
    });
  }

  function toggleExpenseTemplateActive(templateId: string) {
    if (!activeUser || !canManageExpenseTemplates) {
      return;
    }
    const reviewed = appData.expenseTemplates.find(row => row.id === templateId);
    void commitAppDataChange("Updating expense template...", (draft) => {
      const template = draft.expenseTemplates.find((entry) => entry.id === templateId);
      if (template?.remoteRevision !== reviewed?.remoteRevision) return false;
      if (!template) {
        return false;
      }
      template.active = !template.active;
      addAuditLog(draft, activeUser.id, template.active ? "expense_template_activated" : "expense_template_deactivated", "expense_template", templateId, `${template.active ? "Activated" : "Deactivated"} monthly template ${template.title}.`);
    });
  }

  function deleteExpenseTemplate(templateId: string) {
    if (!activeUser || !canManageExpenseTemplates) {
      return;
    }
    const reviewed = appData.expenseTemplates.find(row => row.id === templateId);
    void commitAppDataChange("Deleting expense template...", (draft) => {
      const template = draft.expenseTemplates.find((entry) => entry.id === templateId);
      if (template?.remoteRevision !== reviewed?.remoteRevision) return false;
      draft.expenseTemplates = draft.expenseTemplates.filter((entry) => entry.id !== templateId);
      draft.expenseTemplateOverrides = draft.expenseTemplateOverrides.filter((o) => o.templateId !== templateId);
      if (template) {
        addAuditLog(draft, activeUser.id, "expense_template_deleted", "expense_template", templateId, `Deleted monthly template ${template.title}.`);
        if (reviewed?.remoteRevision) draft.auditLogs[0].expectedRevision = reviewed.remoteRevision;
      }
    }, () => {
      if (expenseTemplateForm.id === templateId) {
        setExpenseTemplateForm({
          id: "",
          title: "",
          category: "Rent",
          amount: 0,
          frequency: "monthly",
          startMonth: reportToDate.slice(0, 7),
          active: true,
          notes: "",
          createdByUserId: ""
        });
      }
    });
  }

  function createOrUpdateOverride(
    templateId: string,
    monthKey: string,
    amount: number | null,
    skipReason?: string,
    notes?: string
  ) {
    if (!activeUser || !canManageExpenseTemplates) return;
    void commitAppDataChange("Saving expense override...", (draft) => {
      const existing = draft.expenseTemplateOverrides.find(
        (o) => o.templateId === templateId && o.monthKey === monthKey
      );
      const now = new Date().toISOString();
      if (existing) {
        existing.amount = amount;
        existing.skipReason = skipReason;
        existing.notes = notes;
        existing.updatedAt = now;
      } else {
        draft.expenseTemplateOverrides.push({
          id: createId("expense-override"),
          templateId,
          monthKey,
          amount,
          skipReason,
          notes,
          createdByUserId: activeUser.id,
          updatedAt: now
        });
      }
      const label = amount === null ? "Skipped" : `Set to ${currency(amount)}`;
      addAuditLog(draft, activeUser.id, "expense_override_set", "expense_template", templateId, `${label} for ${monthKey}.`);
    });
  }

  function createOrUpdateOverrideForFutureMonths(
    templateId: string,
    fromMonthKey: string,
    amount: number | null,
    skipReason?: string,
    notes?: string
  ) {
    if (!activeUser || !canManageExpenseTemplates) return;
    const [year] = fromMonthKey.split("-").map(Number);
    const endMonthKey = `${year}-12`;
    void commitAppDataChange("Saving future expense overrides...", (draft) => {
      const now = new Date().toISOString();
      let cursor = fromMonthKey;
      while (cursor <= endMonthKey) {
        const existing = draft.expenseTemplateOverrides.find(
          (o) => o.templateId === templateId && o.monthKey === cursor
        );
        if (existing) {
          existing.amount = amount;
          existing.skipReason = skipReason;
          existing.notes = notes;
          existing.updatedAt = now;
        } else {
          draft.expenseTemplateOverrides.push({
            id: createId("expense-override"),
            templateId,
            monthKey: cursor,
            amount,
            skipReason,
            notes,
            createdByUserId: activeUser.id,
            updatedAt: now
          });
        }
        const [y, m] = cursor.split("-").map(Number);
        const next = new Date(y, m, 1);
        cursor = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}`;
      }
      const label = amount === null ? "Skipped" : `Set to ${currency(amount)}`;
      addAuditLog(draft, activeUser.id, "expense_override_set", "expense_template", templateId, `${label} for ${fromMonthKey} through ${endMonthKey}.`);
    });
  }

  function deleteOverride(templateId: string, monthKey: string) {
    if (!activeUser || !canManageExpenseTemplates) return;
    void commitAppDataChange("Restoring expense default...", (draft) => {
      draft.expenseTemplateOverrides = draft.expenseTemplateOverrides.filter(
        (o) => !(o.templateId === templateId && o.monthKey === monthKey)
      );
      addAuditLog(draft, activeUser.id, "expense_override_removed", "expense_template", templateId, `Restored default amount for ${monthKey}.`);
    });
  }

  function toggleUserActive(userId: string) {
    if (!activeUser || !canManageUsers) {
      return;
    }
    const targetUser = appData.users.find((user) => user.id === userId);
    if (!targetUser) {
      return;
    }
    if (targetUser.active && targetUser.role === "admin" && getActiveAdminCount() === 1) {
      window.alert("At least one active admin account must remain in the system.");
      return;
    }
    if (backendConfigured) {
      if (!guardRemoteWrite()) {
        window.alert(remoteReadOnlyMessage);
        return;
      }
      void runBlockingAction(targetUser.active ? "Disabling user..." : "Enabling user...", async () => {
        await adminToggleUserActiveRemote(userId);
        await refreshRemoteState({ keepUser: true });
      }).catch((error: unknown) => {
        window.alert(error instanceof Error ? error.message : "Unable to update user access.");
      });
      return;
    }
    void commitAppDataChange(targetUser.active ? "Disabling user..." : "Enabling user...", (draft) => {
      const user = draft.users.find((entry) => entry.id === userId);
      if (!user) {
        return false;
      }
      user.active = !user.active;
      addAuditLog(
        draft,
        activeUser.id,
        user.active ? "user_enabled" : "user_disabled",
        "user",
        user.id,
        `${user.active ? "Enabled" : "Disabled"} user ${user.username}.`
      );
    });
  }

  function voidOrRefundBill(billId: string) {
    if (!activeUser || !canVoidRefundBills) {
      return;
    }
    const bill = appData.bills.find((entry) => entry.id === billId);
    if (!bill || bill.status !== "issued") {
      return;
    }
    setVoidRefundDraft({ billId, reason: "", action: "void" });
  }

  function submitVoidOrRefundBill(): Promise<boolean> {
    if (!activeUser || !canVoidRefundBills || !voidRefundDraft?.reason.trim()) {
      return Promise.resolve(false);
    }
    const refund = voidRefundDraft.action === "refund";
    const voidedAt = new Date().toISOString();
    const cleanReason = voidRefundDraft.reason.trim();
    const billId = voidRefundDraft.billId;
    return commitFinancialAdjustmentChange(refund ? "Refunding bill..." : "Voiding bill...", refund ? "refundBill" : "voidBill", "bill", billId, (draft) => {
      const bill = draft.bills.find((entry) => entry.id === billId);
      if (!bill || bill.status !== "issued") {
        return false;
      }
      bill.status = refund ? "refunded" : "voided";
      bill.voidReason = cleanReason;
      bill.voidedAt = voidedAt;
      bill.voidedByUserId = activeUser.id;
      for (const line of bill.lines) {
        if (!line.inventoryItemId) {
          continue;
        }
        const item = draft.inventoryItems.find((entry) => entry.id === line.inventoryItemId);
        if (!item || item.isReusable) {
          continue;
        }
        const reverseDelta = getLineStockQuantity(line);
        item.stockQty += reverseDelta;
        draft.stockMovements.unshift({
          id: createId("stock"),
          itemId: item.id,
          type: "void_refund_reversal",
          quantity: reverseDelta,
          reason: cleanReason,
          createdAt: voidedAt,
          userId: activeUser.id,
          relatedBillId: bill.id
        });
      }
      addAuditLog(
        draft,
        activeUser.id,
        refund ? "bill_refunded" : "bill_voided",
        "bill",
        bill.id,
        `${refund ? "Refunded" : "Voided"} ${bill.billNumber}. Reason: ${cleanReason}.`
      );
    });
  }

  const normalizedBillRegisterDisplayEnabled =
    normalizedBillHistoryReadsEnabled &&
    activeTab === "bills" &&
    normalizedBillRegisterState.loaded &&
    !normalizedBillRegisterState.loading &&
    !normalizedBillRegisterState.error &&
    normalizedBillRegisterState.queryKey === normalizedBillRegisterQueryKey;
  const billRegisterBills = normalizedBillHistoryReadsEnabled ? normalizedBillRegisterState.bills : appData.bills;
  const billRegisterPayments = normalizedBillHistoryReadsEnabled ? normalizedBillRegisterState.payments : appData.payments;
  const billRegisterBusinessDates = normalizedBillRegisterDisplayEnabled
    ? billRegisterBills.reduce<Record<string, string>>((dates, bill) => {
        dates[bill.id] = getBillBusinessDate(bill);
        return dates;
      }, {})
    : billBusinessDates;
  const billRegisterPaymentBusinessDates = normalizedBillRegisterDisplayEnabled
    ? billRegisterPayments.reduce<Record<string, string[]>>((datesByBill, payment) => {
        const dates = datesByBill[payment.billId] ?? [];
        dates.push(toBusinessDayKey(payment.createdAt));
        datesByBill[payment.billId] = dates;
        return datesByBill;
      }, {})
    : billPaymentBusinessDates;
  const billRegisterReceiptBills = normalizedBillHistoryReadsEnabled
    ? mergeBillsById(normalizedBillRegisterState.relatedBills, billRegisterBills)
    : appData.bills;
  const billRegisterReceiptPayments = normalizedBillHistoryReadsEnabled ? billRegisterPayments : appData.payments;
  const selectedReceiptBill = normalizedBillHistoryReadsEnabled
    ? billRegisterBills.find((bill) => bill.id === selectedReceiptBillId) ?? billRegisterBills[0] ?? null
    : appData.bills.find((bill) => bill.id === selectedReceiptBillId) ?? appData.bills[0] ?? null;
  const receiptPreviewModel = selectedReceiptBill
    ? buildReceiptPreviewModel(appData.businessProfile, selectedReceiptBill, billRegisterReceiptBills, billRegisterReceiptPayments)
    : null;
  const managedSession = manageSessionId && canOperate("session", manageSessionId) && !rejectionStatus("session", manageSessionId) ? getSessionById(manageSessionId) ?? null : null;
  const posPendingFrame = activeTab === "pos" && Boolean(managedSession?.frameState?.pending);
  const managedFramesRef = useRef<HTMLDivElement>(null);
  const posDetailsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (activeTab === "pos" && editSessionDraft?.sessionId === manageSessionId) {
      posDetailsRef.current?.scrollIntoView({ block: "center" });
    }
  }, [activeTab, editSessionDraft?.sessionId, manageSessionId]);
  const previousManagedCombo = managedSession?.comboApplications?.filter(application => application.applicationKind !== "consumables").at(-1);
  const repeatableCombo = managedSession && previousManagedCombo
    ? getAvailableCombosForStation(managedSession.stationId).find(combo => combo.id === previousManagedCombo.comboId)
    : undefined;
  const posCharge = posGame ? getSessionChargeSummary(posGame, getFrozenEndAtForSession(posGame.id)) : undefined;
  const managedSessionCharge = managedSession ? getSessionChargeSummary(managedSession, getFrozenEndAtForSession(managedSession.id)) : null;
  const managedSessionPreviousHops = managedSession
    ? getUnbilledHoppedSessionsForSession(managedSession)
    : [];
  const managedSessionPreviousHopTotal = sumBy(managedSessionPreviousHops, (s) => posSessionEstimate(s));
  const managedSessionPendingBills = managedSession
    ? getPendingBillsForCustomerDetails(managedSession.customerId, managedSession.customerName, managedSession.customerPhone)
    : [];
  const managedSessionPendingDue = sumBy(managedSessionPendingBills, (bill) => bill.amountDue);
  const managedSessionLiveTotal =
    managedSession && managedSessionCharge
      ? getSessionLiveTotal(managedSession, getFrozenEndAtForSession(managedSession.id)) + managedSessionPreviousHopTotal + managedSessionPendingDue
      : 0;
  const selectedCustomerTabPreviousHops = selectedCustomerTab
    ? getUnbilledHoppedSessionsForTab(selectedCustomerTab)
    : [];
  const selectedStartStation =
    startSessionDraft.stationId ? appData.stations.find((station) => station.id === startSessionDraft.stationId) ?? null : null;
  const selectedArcadeStartItem =
    startSessionDraft.arcadeItemId
      ? arcadeInventoryItems.find((item) => item.id === startSessionDraft.arcadeItemId) ?? null
      : defaultArcadeInventoryItem;
  const selectedStationCombos = selectedStartStation ? getAvailableCombosForStation(selectedStartStation.id) : [];
  const selectedStartCombo = startSessionDraft.comboId
    ? selectedStationCombos.find((combo) => combo.id === startSessionDraft.comboId) ?? null
    : null;
  const postHopSession = lastHoppedSessionId ? getSessionById(lastHoppedSessionId) ?? null : null;
  const postHopSessionCharge = postHopSession ? getSessionChargeSummary(postHopSession, postHopSession.endedAt) : null;
  const postHopTabLinkCandidates = postHopTabLinkDraft
    ? postHopTabLinkDraft.candidateTabIds
        .map((tabId) => getCustomerTabById(tabId))
        .filter((tab): tab is CustomerTab => Boolean(tab && tab.status === "open"))
    : [];
  const selectedPostHopTabLinkCandidate = postHopTabLinkCandidates.find((tab) => tab.id === postHopTabLinkDraft?.selectedTabId)
    ?? postHopTabLinkCandidates[0]
    ?? null;

  useEffect(() => {
    if (activeTab !== "reports") {
      return;
    }

    const node = receiptPreviewBlockRef.current;
    if (!node) {
      return;
    }

    const updateHeight = () => {
      const nextHeight = Math.ceil(node.getBoundingClientRect().height);
      setReceiptPreviewBlockHeight(nextHeight > 0 ? nextHeight : null);
    };

    updateHeight();
    window.addEventListener("resize", updateHeight);

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(updateHeight)
        : null;
    resizeObserver?.observe(node);

    return () => {
      window.removeEventListener("resize", updateHeight);
      resizeObserver?.disconnect();
    };
  }, [activeTab, selectedReceiptBillId, receiptPreviewModel]);

  useEffect(() => {
    if (!selectedStartStation || selectedStartStation.mode !== "unit_sale") {
      return;
    }
    const hasSelectedArcadeItem = arcadeInventoryItems.some((item) => item.id === startSessionDraft.arcadeItemId);
    if (!hasSelectedArcadeItem && defaultArcadeInventoryItem) {
      setStartSessionDraft((previous) => ({
        ...previous,
        arcadeItemId: defaultArcadeInventoryItem.id
      }));
    }
  }, [
    arcadeInventoryItems,
    defaultArcadeInventoryItem,
    selectedStartStation,
    startSessionDraft.arcadeItemId
  ]);

  const checkoutLines =
    checkoutState?.mode === "session" && checkoutState.sessionId
      ? (() => {
          const session = getSessionById(checkoutState.sessionId);
          const previewSession = session ? getCheckoutSessionPreview(session, checkoutState) : null;
          const currentLines = session
            ? getSessionCheckoutLines(
                previewSession ?? session,
                getSessionChargeSummary(previewSession ?? session, checkoutState.sessionEndedAt ?? checkoutState.closedAt ?? now)
              )
            : [];
          const hoppedLines = (checkoutState.hoppedSessionIds ?? []).flatMap((hId) => {
            const hSession = getSessionById(hId);
            if (!hSession || !hSession.endedAt) return [];
            return getSessionCheckoutLines(hSession, getSessionChargeSummary(hSession, hSession.endedAt));
          });
          return [...hoppedLines, ...currentLines];
        })()
      : checkoutState?.mode === "customer_tab" && checkoutState.customerTabId
        ? (() => {
            const tab = getCustomerTabById(checkoutState.customerTabId);
            const tabLines = getCustomerTabCheckoutLines(tab?.items ?? [], tab?.comboApplications ?? []);
            const hoppedLines = (checkoutState.hoppedSessionIds ?? []).flatMap((hId) => {
              const hSession = getSessionById(hId);
              if (!hSession || !hSession.endedAt) return [];
              return getSessionCheckoutLines(hSession, getSessionChargeSummary(hSession, hSession.endedAt));
            });
            return [...hoppedLines, ...tabLines];
          })()
        : checkoutState?.mode === "bill_replacement"
          ? checkoutState.replacementLines ?? []
          : [];
  const checkoutSession =
    checkoutState?.mode === "session" && checkoutState.sessionId
      ? getSessionById(checkoutState.sessionId) ?? null
      : null;
  const checkoutReplacementBill =
    checkoutState?.mode === "bill_replacement" && checkoutState.replacementBillId
      ? getBillById(checkoutState.replacementBillId) ?? null
      : null;
  const checkoutDirectHoppedSessionIds = checkoutState?.mode === "session" && checkoutSession
    ? getUnbilledHoppedSessionsForSession(checkoutSession).map((session) => session.id)
    : checkoutState?.mode === "customer_tab" && checkoutState.customerTabId
      ? getDirectlyLinkedHoppedSessions(
          appData.sessions,
          getCustomerTabById(checkoutState.customerTabId)?.continuedFromSessionIds
        ).map((session) => session.id)
      : [];
  const checkoutSelectedHoppedSessionIds = checkoutState?.hoppedSessionIds ?? [];
  const checkoutCandidateExclusions = Array.from(new Set([
    ...checkoutDirectHoppedSessionIds,
    ...checkoutSelectedHoppedSessionIds,
    checkoutState?.sessionId ?? ""
  ].filter(Boolean)));
  const checkoutPossibleHoppedSessions = checkoutState && (checkoutState.mode === "session" || checkoutState.mode === "customer_tab")
    ? getPossibleUnbilledHoppedSessionsForCustomer(
        checkoutState.customerName,
        checkoutState.customerPhone,
        checkoutCandidateExclusions
      )
    : [];
  const checkoutHoppedSessionCandidates: Session[] = checkoutState && (checkoutState.mode === "session" || checkoutState.mode === "customer_tab")
    ? [
        ...Array.from(new Set([...checkoutDirectHoppedSessionIds, ...checkoutSelectedHoppedSessionIds]))
          .map((sessionId) => getSessionById(sessionId))
          .filter((session): session is Session => Boolean(session)),
        ...checkoutPossibleHoppedSessions
      ]
    : [];
  const checkoutSources = checkoutState ? checkoutLtpSources(checkoutState, appData.sessions) : [];
  const checkoutLineDiscounts = checkoutState ? applyLtpWinDiscounts(checkoutLines, checkoutState.lineDiscounts, checkoutSources) : {};
  const checkoutPreview = checkoutState
    ? sectionCheckout(
        checkoutLines,
        checkoutLineDiscounts,
        checkoutState.billDiscount,
        checkoutState.roundOffEnabled, appData.inventoryItems, checkoutState.sectionDiscounts, checkoutState.receiptSectionOverrides,
        checkoutReplacementBill ? replacementTaxCatalog(checkoutReplacementBill, taxConfig) : taxConfig
      )
    : null;
  const checkoutPendingSettlementBills = checkoutState?.pendingSettlement
    ? checkoutState.pendingSettlement.billIds
        .map((billId) => appData.bills.find((bill) => bill.id === billId))
        .filter((bill): bill is Bill => Boolean(bill && bill.status === "pending" && bill.amountDue > 0))
    : [];
  const checkoutAvailablePendingSettlementBills = checkoutState?.pendingSettlement
    ? (checkoutState.pendingSettlement.availableBillIds ?? checkoutState.pendingSettlement.billIds)
        .map((billId) => appData.bills.find((bill) => bill.id === billId))
        .filter((bill): bill is Bill => Boolean(bill && bill.status === "pending" && bill.amountDue > 0))
    : [];
  const checkoutPendingSettlementDue = getSettlementDue(checkoutPendingSettlementBills);
  const duesForCheck = checkoutState && checkDues(checkoutPendingSettlementBills, checkoutState, billBusinessDates);
  const checkoutPendingSettlementAmount = duesForCheck?.total ?? 0;
  const checkoutOwnerBlocked = checkoutState && !isHopMode && !ownsCheckout(checkoutState);
  const ltpFields = checkoutSources.flatMap(source => {
    if (!canOperate("session", source.id)) return [];
    const primary = source.id === checkoutSession?.id;
    const saved = source.saved;
    if (!primary && (saved || isHopMode)) return [];
    return [{ source, primary, saved, id: primary ? "checkout-ltp" : `checkout-ltp-${source.id}` }];
  });
  const missingLtp = ltpFields.find(field => !isLtpOutcome(field.source.ltpOutcome));
  const upfront = checkoutState?.paymentMode === "deferred" && checkoutState.collectAmount > 0;
  const methodId = upfront ? "upfront-method" : "checkout-method";
  const paymentField = checkoutState?.paymentMode === "deferred" &&
    (!Number.isFinite(checkoutState.collectAmount) || Math.round(checkoutState.collectAmount * 100) > Math.round((checkoutPreview?.total ?? 0) * 100))
    ? "upfront-amount"
    : checkoutState?.paymentMode === "split" || (upfront && checkoutState.collectMode === "split")
      ? checkoutState.splitCashAmount > 0 && !(checkoutState.splitUpiAmount > 0) ? "split-upi" : "split-cash"
      : methodId;
  const paymentError = checkoutState && checkoutPreview && validateCheckoutPayment(
    checkoutState.paymentMode, checkoutState.splitCashAmount, checkoutState.splitUpiAmount,
    checkoutState.collectAmount, checkoutPreview.total, checkoutState.collectMode
  );
  const staleDues = checkoutPendingSettlementBills.length !== (checkoutState?.pendingSettlement?.billIds.length ?? 0);
  const duesError = checkoutState?.pendingSettlement?.billIds.length
    ? staleDues
      ? "Previous dues changed. Reopen checkout."
      : computeReceivableSettlement(checkoutPendingSettlementBills, checkoutState.pendingSettlement, billBusinessDates).error
    : null;
  const checkoutSummaryCurrency = (value: number) =>
    !Number.isFinite(value) ? "—" : checkoutState?.roundOffEnabled
      ? new Intl.NumberFormat("en-IN", {
          style: "currency",
          currency: "INR",
          minimumFractionDigits: 0,
          maximumFractionDigits: 0
        }).format(Math.round(value))
      : currency(value);

  const billById = new Map(reportSourceBills.map((bill) => [bill.id, bill]));
  const paidBillIds = new Set(filteredRevenuePayments.map((payment) => payment.billId));
  const paidBillsInRange = reportSourceBills.filter((bill) => paidBillIds.has(bill.id));
  const analyticsSummary = analyticsSummaryData?.summary;
  const clientGrossRevenue = sumBy(filteredRevenuePayments, (payment) => payment.amount);
  const grossRevenue = analyticsSummary?.grossRevenue ?? clientGrossRevenue;
  const clientDeferredOutstanding = sumBy(
    filteredBills.filter((b) => b.status === "pending" && b.amountDue > 0),
    (b) => b.amountDue
  );
  const deferredOutstanding = analyticsSummary?.deferredOutstanding ?? clientDeferredOutstanding;
  const paymentAllocations = paymentRevenueInRange(billById, reportRevenueCountedPayments, reportFromDate, reportToDate);
  const clientSessionRevenue = sumBy(paymentAllocations, (allocation) => allocation.sessionRevenue);
  const clientItemRevenue = sumBy(paymentAllocations, (allocation) => allocation.itemRevenue);
  const clientTotalDiscounts = sumBy(paymentAllocations, (allocation) => allocation.totalDiscounts);
  const useSectionBreakdown = paidBillsInRange.some(bill => bill.sectionPricing !== undefined);
  const sessionRevenue = useSectionBreakdown ? clientSessionRevenue : analyticsSummary?.sessionRevenue ?? clientSessionRevenue;
  const itemRevenue = useSectionBreakdown ? clientItemRevenue : analyticsSummary?.itemRevenue ?? clientItemRevenue;
  const totalDiscounts = analyticsSummary?.totalDiscounts ?? clientTotalDiscounts;
  const clientOneTimeExpenses = sumBy(filteredExpenses, (expense) => expense.amount);
  const oneTimeExpenses = analyticsSummary?.oneTimeExpenses ?? clientOneTimeExpenses;
  const expensePaymentModeTotals =
    analyticsSummary?.expensePaymentModeTotals ?? computeExpensePaymentModeTotals(filteredExpenses);
  const reportMonthKeys = getMonthKeysInRange(reportFromDate, reportToDate);
  const normalizedExpenseEntries = appData.expenseTemplates
    .filter((template) => template.active)
    .flatMap((template) =>
      reportMonthKeys
        .flatMap((monthKey) => {
          const effectiveAmount = resolveEffectiveAmount(template, monthKey, appData.expenseTemplateOverrides);
          if (effectiveAmount === null) return [];
          const { factor, daysInRange, daysInMonth } = prorateFactor(monthKey, reportFromDate, reportToDate);
          return [{
            templateId: template.id,
            title: template.title,
            category: template.category,
            fullAmount: effectiveAmount,
            proratedAmount: effectiveAmount * factor,
            daysInRange,
            daysInMonth,
            monthKey,
            notes: template.notes
          }];
        })
    );
  const normalizedExpenses = sumBy(normalizedExpenseEntries, (entry) => entry.proratedAmount);
  const netCashEarnings = grossRevenue - oneTimeExpenses;
  const normalizedNetProfit = grossRevenue - normalizedExpenses;
  const clientPreviousRangeRevenue = sumBy(
    filterPaymentsByBusinessDate(reportRevenueCountedPayments, previousRange.from, previousRange.to),
    (payment) => payment.amount
  );
  const previousRangeRevenue = analyticsSummary?.previousRangeRevenue ?? clientPreviousRangeRevenue;
  const revenueGrowthPct =
    previousRangeRevenue > 0 ? ((grossRevenue - previousRangeRevenue) / previousRangeRevenue) * 100 : null;
  const paidBillsInRangeCount = analyticsSummary?.paidBillCount ?? paidBillsInRange.length;
  const averageBillValue = paidBillsInRangeCount > 0 ? grossRevenue / paidBillsInRangeCount : 0;
  const clientTopStation =
    Object.entries(
      filteredRevenuePayments.reduce<Record<string, number>>((totals, payment) => {
        const bill = billById.get(payment.billId);
        if (!bill) {
          return totals;
        }
        const stationName = bill.stationId
          ? appData.stations.find((station) => station.id === bill.stationId)?.name ?? "Unknown station"
          : "Customer tab";
        totals[stationName] = (totals[stationName] ?? 0) + payment.amount;
        return totals;
      }, {})
    ).sort((left, right) => right[1] - left[1])[0] ?? null;
  const topStation = analyticsSummaryData?.topStation ?? clientTopStation;
  const paymentModeTotals = analyticsSummary?.paymentModeTotals ?? computePaymentModeTotals(reportSourceBills, filteredRevenuePayments);
  const cashExpenseByCategory = Object.entries(
    filteredExpenses.reduce<Record<string, number>>((totals, expense) => {
      totals[expense.category] = (totals[expense.category] ?? 0) + expense.amount;
      return totals;
    }, {})
  ).sort((left, right) => right[1] - left[1]);
  const normalizedExpenseByCategory = Object.entries(
    normalizedExpenseEntries.reduce<Record<string, number>>((totals, expense) => {
      totals[expense.category] = (totals[expense.category] ?? 0) + expense.proratedAmount;
      return totals;
    }, {})
  ).sort((left, right) => right[1] - left[1]);
  const expenseByCategory = analyticsSummaryData?.expenseByCategory ?? cashExpenseByCategory;
  const outOfStockItems = appData.inventoryItems.filter((item) => item.active && getInventoryState(item) === "out");
  const lowStockItems = appData.inventoryItems.filter((item) => item.active && getInventoryState(item) === "low");
  const occupiedItems = appData.inventoryItems.filter((item) => item.active && getInventoryState(item) === "occupied");
  const pendingBills = appData.bills.filter((b) => b.status === "pending");
  const totalAmountDue = pendingBills.reduce((sum, b) => sum + b.amountDue, 0);
  const pendingReceivableGroups = getPendingReceivableGroups(pendingBills, billBusinessDates, currentBusinessDay);
  const clientPendingRevenue = sumBy(
    filteredBills.filter((b) => b.status === "pending"),
    (b) => b.amountDue
  );
  const pendingRevenue = analyticsSummary?.pendingRevenue ?? clientPendingRevenue;
  const todayMs = new Date(`${currentBusinessDay}T12:00:00`).getTime();
  const clientAllPendingReceivables = pendingBills
    .map((b) => {
      const businessDate = billBusinessDates[b.id];
      const daysOverdue = Math.floor((todayMs - new Date(`${businessDate}T12:00:00`).getTime()) / 86400000);
      return { bill: b, businessDate, daysOverdue };
    })
    .sort((a, b) => b.daysOverdue - a.daysOverdue);
  const allPendingReceivables = analyticsSummaryData?.pendingReceivables ?? clientAllPendingReceivables;
  const visibleOperationalMutations = pendingOperationalMutations.filter(mutation => canViewPendingMutation(mutation, operationalViewer()));
  const pendingOperationalCount = visibleOperationalMutations.filter(
    (mutation) => mutation.status === "pending" || mutation.status === "syncing" || mutation.status === "failed"
  ).length;
  const failedOperationalCount = visibleOperationalMutations.filter((mutation) => mutation.status === "failed").length;
  const retryableFailedOperationalCount = visibleOperationalMutations.filter(
    canRetryFromSyncPanel
  ).length;
  const conflictOperationalCount = visibleOperationalMutations.filter((mutation) => mutation.status === "conflict").length;
  const operationalStatusLabel =
    conflictOperationalCount > 0
      ? `${conflictOperationalCount} conflict${conflictOperationalCount !== 1 ? "s" : ""}`
      : pendingOperationalCount > 0
        ? `${pendingOperationalCount} pending`
        : lastOperationalSyncAt
          ? `Synced ${formatTime(lastOperationalSyncAt)}`
          : "Synced";
  const checkoutRetryableHopMutation =
    checkoutState?.mode === "session" && isHopMode
      ? pendingOperationalMutations.find(
          (mutation) =>
            mutation.kind === "hopSession" && canViewPendingMutation(mutation, operationalViewer()) &&
            mutation.entityId === checkoutState.sessionId &&
            mutation.retryPolicy === "manual" &&
            mutation.status === "failed"
        )
      : undefined;
  const retryableContinuationMutation = lastHoppedSessionId
    ? visibleOperationalMutations.find((mutation) => {
        const payload = mutation.payload as { session?: Session };
        return (
          mutation.kind === "startSession" &&
          mutation.retryPolicy === "manual" &&
          mutation.status === "failed" &&
          payload.session?.continuedFromSessionIds?.includes(lastHoppedSessionId)
        );
      })
    : undefined;
  const recoverableHoppedSessions = appData.sessions
    .filter(
      (session) =>
        session.status === "closed" &&
        session.closeDisposition === "hopped" &&
        !session.closedBillId &&
        canEditOrder(session) && !consumedHoppedSessionIds.has(session.id)
    )
    .sort(
      (left, right) =>
        new Date(right.endedAt ?? right.startedAt).getTime() -
        new Date(left.endedAt ?? left.startedAt).getTime()
    );
  const checkoutHasPendingOperational =
    checkoutState?.mode === "session"
      ? hasPendingOperationalForSession(checkoutState.sessionId) && !checkoutRetryableHopMutation
      : checkoutState?.mode === "customer_tab"
        ? hasPendingOperationalForCustomerTab(checkoutState.customerTabId)
        : false;
  const needsCheck = !!checkoutState && !isHopMode && checkoutState.mode !== "bill_replacement";
  const revision = needsCheck && checkoutPreview && duesForCheck && activeUser && !checkoutOwnerBlocked &&
    !checkoutHasPendingOperational && !missingLtp && !staleDues && !duesForCheck.error
    ? checkRevision(appData, checkoutState, checkoutPreview, duesForCheck, activeUser.id, taxConfig.revision) : "";
  const { check, present, confirm: confirmCheck } = useCustomerCheck(revision);

  function printCustomerCheck() {
    if (!checkoutState || !checkoutPreview || !duesForCheck || collecting.current) return;
    if (!revision) {
      setCheckoutAttempted(true);
      focusPaymentField(checkoutOwnerBlocked ? "checkout-owner-warning" : missingLtp?.id ??
        (staleDues ? "previous-stale" : settlementField("previous-method", checkoutState.pendingSettlement)));
      return;
    }
    const invalid = checkInputError(checkoutState, checkoutPreview, checkoutLines, checkoutLineDiscounts);
    if (invalid) {
      window.alert(invalid);
      return;
    }
    setCheckoutAttempted(false);
    void present(appData.businessProfile, checkoutState, checkoutPreview, duesForCheck);
  }
  const posCheckout = activeTab === "pos" && checkoutState?.mode !== "bill_replacement";
  const showRestoreRecovery =
    backendConfigured &&
    !activeUser &&
    (remoteRestoreState === "blocked" ||
      remoteRestoreState === "stale-cache" ||
      remoteRestoreState === "retrying");
  const restoreRecoveryTitle =
    remoteRestoreState === "retrying" ? "Restoring your session" : "Remote restore blocked";
  const restoreStatusLabel = backendConfigured && !online ? "Internet connection lost" :
    remoteRestoreState === "retrying"
      ? "Reconnecting"
      : remoteReadOnly
        ? "Cached read-only"
        : remoteSaving && !hostedOrders
          ? "Syncing"
          : online
            ? "Online"
            : "Offline fallback";

  if (backendConfigured && remoteLoading && remoteRestoreState === "checking") {
    return <AppLoadingScreen />;
  }

  if (showRestoreRecovery) {
    return (
      <>
        <div className="login-page">
          <div className="login-card restore-card">
            <div className="restore-card-logo">
              <img src={brandLogo} alt={brand.name} />
            </div>
            <div>
              <div className="eyebrow">{brand.name}</div>
              <h1>{restoreRecoveryTitle}</h1>
              <p>{getRestoreRecoveryMessage()}</p>
            </div>
            <div className="button-row">
              <button className="primary-button" type="button" onClick={retryRemoteRestore} disabled={remoteLoading}>
                {remoteLoading ? "Retrying..." : "Retry"}
              </button>
              <button className="secondary-button" type="button" onClick={handleLogout}>
                Sign Out
              </button>
            </div>
          </div>
        </div>
        {blockingActionLabel && <LoadingOverlay label={blockingActionLabel} />}
      </>
    );
  }

  if (!activeUser) {
    return (
      <>
        <LoginScreen
          loginUsername={loginUsername}
          loginPassword={loginPassword}
          loginError={remoteError || loginError}
          onUsernameChange={setLoginUsername}
          onPasswordChange={setLoginPassword}
          onSubmit={handleLogin}
        />
        {blockingActionLabel && <LoadingOverlay label={blockingActionLabel} />}
      </>
    );
  }

  return (
    <div className="app-shell">
      {printer.fallback && (
        <Modal title={`Saved bill ${printer.fallback.document.billNumber}`} onClose={printer.dismiss}>
          <p role="status">{printer.fallback.message}</p>
          <iframe sandbox="" title={`${printer.fallback.document.copy} copy`} srcDoc={printer.fallback.document.html}
            style={{ width: "100%", height: "min(58vh, 600px)", border: 0, background: "white" }} />
          <button type="button" className="ghost-button" onClick={printer.acknowledge}>Clear this print notice</button>
          {printer.fallback.retryable && <button type="button" className="secondary-button" disabled={printer.retrying} onClick={printer.retry}>Check printer and print this copy</button>}
        </Modal>
      )}
      <aside className="sidebar">
        <div className="brand app-brand">
          <div className="brand-mark image-mark">
            <img src={brandLogo} alt={brand.name} />
          </div>
        </div>
        <nav className="nav-list" aria-label="Main navigation">
          {visibleTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`nav-button ${activeTab === tab.id ? "is-active" : ""}`}
              aria-current={activeTab === tab.id ? "page" : undefined}
              onClick={() => setActiveTab(tab.id)}
            >
              <NavigationIcon tab={tab.id} />{tab.label}
            </button>
          ))}
        </nav>
        {!canAccessTab("settings") && <SidebarAppearance {...appearance} />}
        <div className="sidebar-footer">
          <div className={`status-pill ${remoteReadOnly || remoteRestoreState === "retrying" ? "is-warning" : online ? "is-online" : "is-offline"}`}>
            {restoreStatusLabel}
          </div>
          <div className={`sync-detail-card ${conflictOperationalCount > 0 ? "has-conflict" : failedOperationalCount > 0 ? "has-error" : pendingOperationalCount > 0 ? "has-pending" : ""}`}>
            <div>
              <strong>Live actions</strong>
              <span>{operationalStatusLabel}</span>
            </div>
            {hostedOrders && paymentNotice && <div role="status" style={{overflowWrap:"anywhere"}}>
              {paymentNotice}
              <button type="button" onClick={() => requestPaymentCheck(n => n + 1)}>Check payment</button>
            </div>}
            {hostedOrders && visibleOperationalMutations.filter(entry => entry.status === "failed" || entry.status === "conflict").map(entry => (
              <details key={entry.id} style={{overflowWrap:"anywhere"}}>
                <summary>{entry.label} · {entry.requiresReview ? "Review required" : "Check result"}</summary>
                <p>{entry.failureReason || "Confirm the result with a manager before repeating this action."}</p>
                <small>Order or item {entry.entityId}<br/>Reference {entry.id}</small>
              </details>
            ))}
            {(failedOperationalCount > 0 || conflictOperationalCount > 0) && (
              <div className="button-row" style={{ gap: "0.4rem", marginTop: "0.4rem" }}>
                {retryableFailedOperationalCount > 0 && (
                  <button type="button" className="secondary-button" onClick={retryOperationalSyncNow} disabled={remoteSaving}>
                    Retry
                  </button>
                )}
                {conflictOperationalCount > 0 && (
                  <button type="button" className="ghost-button" onClick={clearOperationalConflicts}>
                    Clear
                  </button>
                )}
              </div>
            )}
          </div>
          {remoteError && (
            <div className="remote-error-banner" role="alert">
              <span>{remoteError}</span>
              <div className="button-row" style={{ gap: "0.4rem", marginTop: "0.4rem" }}>
                {pendingRetryData && (
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={remoteSaving}
                    onClick={() => {
                      const dataToRetry = pendingRetryData;
                      setPendingRetryData(null);
                      setRemoteError("");
                      void saveRemoteSnapshot(dataToRetry, remoteVersion, true, "Retry pending save");
                    }}
                  >
                    Retry
                  </button>
                )}
                <button type="button" className="ghost-button" onClick={() => { setRemoteError(""); setPendingRetryData(null); }}>
                  Dismiss
                </button>
              </div>
            </div>
          )}
          <div className="helper-text">
            {backendConfigured
              ? "Live data is synced through the production backend."
              : "Bills, sessions, and settings are persisted on this device for fallback use."}
          </div>
          <div className="helper-text" role="status">{printer.status}</div>
          {printer.count > 0 && <button type="button" className="ghost-button" onClick={printer.show}>Review unconfirmed copies ({printer.count})</button>}
          <div className="sidebar-user-card" tabIndex={0}>
            <div className="sidebar-user-summary">
              <div>
                <strong>{activeUser.name}</strong>
                <div className="muted">{activeUser.role.toUpperCase()}</div>
              </div>
            </div>
            <div className="sidebar-user-actions">
              {backendConfigured && (
                <button
                  className="ghost-button sidebar-user-action"
                  type="button"
                  disabled={remoteReadOnly}
                  onClick={() => { setOwnPasswordDraft({ password: "", confirm: "" }); setOwnPasswordError(""); }}
                >
                  Change Password
                </button>
              )}
              <button className="secondary-button sidebar-user-action" type="button" onClick={handleLogout}>
                Log Out
              </button>
            </div>
          </div>
        </div>
      </aside>

      <main className={`main-content ${activeTab === "dashboard" ? "is-dashboard-tab" : activeTab === "bills" ? "is-bills-tab" : activeTab === "sale" ? "is-sale-tab" : ""}`}>
        <header className="topbar">
          <div>
            <h1>{pageTitle}</h1>
            <div className="muted">{activeUser.name}</div>
          </div>
          <div className="topbar-actions">
            <TodayMetricCard
              value={currency(
                sumBy(filterPaymentsByBusinessDate(dashboardRevenueCountedPayments, currentBusinessDay, currentBusinessDay), (payment) => payment.amount)
              )}
              timeLabel={formatTime(now)}
              dateLabel={currentDateLabel}
            />
            <MetricCard label="Open Sessions" value={`${activeSessions.length + openCustomerTabs.length}`} />
          </div>
        </header>

        {backendConfigured && !online && (
          <div className="remote-restore-banner" role="alert">{remoteReadOnlyMessage}</div>
        )}
        {remoteReadOnly && online && (
          <div className="remote-restore-banner" role="alert">
            <div>
              <strong>{remoteRestoreState === "retrying" ? "Reconnecting to latest data" : "Cached read-only mode"}</strong>
              <span>{remoteError || "Latest remote data could not be loaded. Cached data is read-only until retry succeeds."}</span>
            </div>
            <button className="secondary-button" type="button" onClick={retryRemoteRestore} disabled={remoteLoading}>
              {remoteLoading ? "Retrying..." : "Retry"}
            </button>
          </div>
        )}

        {recoverableHoppedSessions.length > 0 && (
          <div className="remote-restore-banner" role="alert">
            <div>
              <strong>Game hop needs continuation</strong>
              <span>
                {recoverableHoppedSessions[0].stationNameSnapshot} was closed for a game hop but has not been linked to a next game, consumables tab, or bill.
                {recoverableHoppedSessions.length > 1
                  ? ` ${recoverableHoppedSessions.length - 1} more hopped session${recoverableHoppedSessions.length > 2 ? "s" : ""} also need review.`
                  : ""}
              </span>
            </div>
            <button
              className="secondary-button"
              type="button"
              onClick={() => recoverHoppedSessionContinuation(recoverableHoppedSessions[0])}
            >
              Continue
            </button>
          </div>
        )}

        {hostedOrders && displayedVenue && activeUser.role !== "receptionist" &&
          (activeTab === "dashboard" || activeTab === "pos") &&
          <ShiftTransfer key={displayedVenue + activeUser.id} organization={displayedVenue}
            users={appData.users} orders={[...activeSessions, ...openCustomerTabs,
              ...appData.sessions.filter(s => s.status === "closed" && s.closeDisposition === "hopped" &&
                !s.closedBillId && !consumedHoppedSessionIds.has(s.id))]}
            blocked={order => remoteReadOnly || ("stationId" in order
              ? hasPendingOperationalForSession(order.id) : hasPendingOperationalForCustomerTab(order.id))}
            refresh={async ids => {
              const snapshot = ids && defaultRemoteDataGateway.refreshOrders
                ? await defaultRemoteDataGateway.refreshOrders(displayedVenue, ids)
                : await defaultRemoteDataGateway.loadAppDataSnapshot();
              if (activeUserIdRef.current === activeUser.id && displayedOrganizationRef.current === displayedVenue &&
                  snapshot.organizationId === displayedVenue) applyRemoteSnapshotWithPending(snapshot);
            }} />}
        {activeTab === "pos" && <>
          <PosPanel key={posOrder?.id ?? "overview"} stations={stations} sessions={activeSessions} tabs={openCustomerTabs}
            order={posOrder} userId={activeUser.id} owner={posOwner} ownerName={record=>appData.users.find(u=>u.id===posOwner(record))?.name ?? "Unknown cashier"} options={sellableInventoryOptions}
            total={posTotal} carried={posOrder ? carriedOrders(posOrder) : []} carriedTotal={s => posSessionEstimate(s)}
            pauseLogs={appData.sessionPauseLogs} carriedFor={carriedOrders}
            dueFor={posDue} due={posOrder ? posDue(posOrder) : 0}
            canEditDetails={canEditSessionCustomerDetails}
            available={o => !isSellableOptionUnavailable(o)} select={setPosId}
            start={station=>{setStartSessionDraft(createStartSessionDraft(station)); setShowStartSessionModal(true);}}
            newTab={()=>setPosNewTab(true)} details={()=>{if(posGame)setManageSessionId(posGame.id);else if(posFood)beginEditCustomerTabDetails(posFood);}}
            checkout={hop=>{if(posGame)openSessionCheckout(posGame.id,hop);else if(posFood)beginCustomerTabCheckoutById(posFood.id);}}
            canEdit={canEditOrder}
            rejection={order => rejectionStatus("stationId" in order ? "session" : "customer_tab", order.id)}
            pending={remoteReadOnly || (posGame ? hasPendingOperationalForSession(posGame.id) : posFood ? hasPendingOperationalForCustomerTab(posFood.id) : false)}
            playedMinutes={posCharge?.activeMinutes}
            minutes={posCharge?.billedMinutes}
            gameCharge={posGame ? getSessionLiveTotal(posGame, getFrozenEndAtForSession(posGame.id))
              - getSessionItemsSubtotal(posGame) - getComboApplicationsTotal(posGame) : undefined}
            previousBills={posOrder ? getPendingBillsForCustomerDetails(posOrder.customerId, posOrder.customerName, posOrder.customerPhone) : []}
            frameTools={posGame && (frameEligible(posGame, stations.find(s=>s.id===posGame.stationId)) || posGame.frameState) ?
              <FramePanel allowDiscard={!backendConfigured} key={posGame.id} printScope={(displayedOrganizationRef.current ?? "local")+"/"+activeUser.id}
               session={posGame} enabled={frameEligible(posGame, stations.find(s=>s.id===posGame.stationId))}
               onResume={() => toggleSessionPause(posGame.id, false)}
               resumeDisabled={remoteReadOnly || !canEditOrder(posGame) || hasPendingOperationalForSession(posGame.id)}
               submit={command=>submitFrame(posGame,command)}/> : null}
            savingItems={savingItems}
            changeQuantity={(id,delta)=>{if(posOrder)writePosItem(() => changePosQuantity(posOrder,id,delta));}}
            rejectTab={() => {
              if (posGame) void rejectSession(posGame.id);
              else if (posFood) void rejectCustomerTab(posFood.id);
            }}
            paused={()=>{if(posGame)toggleSessionPause(posGame.id,posGame.status==="active");}}
            add={(option,pack)=>writePosItem(() => {
              if (posGame) return addItemToSession(posGame.id,{sellableOptionId:option.id,quantity:1,sellAsPackOf:pack});
              if (posFood) return addItemToCustomerTab(posFood.id,option,pack);
            })}
            combos={posFood || (posGame?.mode === "timed" && (!backendConfigured || BACKEND_FEATURE_FLAGS.financialRpcV2))
              ? getConsumablesCombos(appData.combos) : []}
            renderCombo={(combo, dismiss) =>
              <SessionFoodComboPicker initialCombo={combo} onDismiss={dismiss} combos={getConsumablesCombos(appData.combos)} options={sellableInventoryOptions} disabled={false}
                available={id=>{const item=appData.inventoryItems.find(i=>i.id===id);return item?getAvailableStock(item):0;}}
                apply={async (combo,choices)=>{if(posGame)return applySessionFoodCombo(posGame,combo,choices);if(posFood)applyComboToCustomerTab(posFood.id,combo.id,choices);}}/>}
          />
          {posFood && editCustomerTabDraft?.customerTabId === posFood.id && canEditOrder(posFood) &&
            <Modal className="pos-dialog" title="Edit tab details" onClose={()=>setEditCustomerTabDraft(null)}>
              <form className="form-grid" onSubmit={saveCustomerTabDetails}><CustomerAutocompleteFields
                {...customerAutocompleteSuggestions} customers={appData.customers} required
                customerId={editCustomerTabDraft.customerId} customerName={editCustomerTabDraft.customerName}
                customerPhone={editCustomerTabDraft.customerPhone}
                onChange={next=>setEditCustomerTabDraft({...editCustomerTabDraft,...next})}/>
                <button className="primary-button" type="submit">Save tab details</button>
              </form></Modal>}
          {posNewTab && <Modal className="pos-dialog" title="New food tab" onClose={()=>setPosNewTab(false)}>
            <form className="form-grid" onSubmit={createDashboardCustomerTab}>
              <CustomerAutocompleteFields required customers={appData.customers} {...customerAutocompleteSuggestions}
                customerId={dashboardCustomerTabDraft.customerId} customerName={dashboardCustomerTabDraft.customerName}
                customerPhone={dashboardCustomerTabDraft.customerPhone} onChange={next=>setDashboardCustomerTabDraft(previous=>({...previous,...next}))}/>
              <button className="primary-button" type="submit">Open food tab</button>
            </form></Modal>}
        </>}
        {activeTab === "dashboard" && (
          <DashboardPanel
            canEditOrder={canEditOrder}
            stations={stations}
            openCustomerTabs={openCustomerTabs}
            sessionPauseLogs={appData.sessionPauseLogs}
            recentActivity={dashboardActivity.items}
            activityLoading={dashboardActivity.loading}
            activityError={dashboardActivity.error}
            onShowAllActivity={canAccessTab("activity") ? () => setActiveTab("activity") : undefined}
            onRefreshActivity={() => void dashboardActivity.reload()}
            customers={appData.customers}
            customerAutocompleteSuggestions={customerAutocompleteSuggestions}
            inventoryItems={appData.inventoryItems}
            combos={appData.combos}
            sellableOptions={sellableInventoryOptions}
            checkoutState={checkoutState}
            startSessionDraft={startSessionDraft}
            selectedStartStation={selectedStartStation}
            arcadeInventoryItems={arcadeInventoryItems}
            selectedArcadeStartItem={selectedArcadeStartItem}
            dashboardCustomerTabDraft={dashboardCustomerTabDraft}
            pendingBillsCount={pendingBills.length}
            totalAmountDue={totalAmountDue}
            lowStockItems={lowStockItems}
            outOfStockItems={outOfStockItems}
            occupiedItems={occupiedItems}
            getActiveSessionForStation={getActiveSessionForStation}
            getSessionLiveTotal={getSessionLiveTotal}
            getPreviousHopTotalForSession={(session) => {
              return sumBy(getUnbilledHoppedSessionsForSession(session), (s) => posSessionEstimate(s));
            }}
            getPendingDueForSession={(session) =>
              sumBy(
                getPendingBillsForCustomerDetails(session.customerId, session.customerName, session.customerPhone),
                (bill) => bill.amountDue
              )
            }
            getPreviousHopTotalForCustomerTab={(tab) =>
              sumBy(getUnbilledHoppedSessionsForTab(tab), (session) => posSessionEstimate(session))
            }
            getPendingDueForCustomerTab={(tab) =>
              sumBy(getPendingBillsForCustomerDetails(tab.customerId, tab.customerName, tab.customerPhone), (bill) => bill.amountDue)
            }
            getPreviousHopItemCountForCustomerTab={(tab) =>
              sumBy(getUnbilledHoppedSessionsForTab(tab), (session) => session.items.length)
            }
            getFrozenEndAtForSession={getFrozenEndAtForSession}
            getCustomerTabTotal={getCustomerTabTotal}
            getInventoryState={getInventoryState}
            getInventoryStateLabel={getInventoryStateLabel}
            getInventoryStatusDetail={getInventoryStatusDetail}
            getAvailableStock={getAvailableStock}
            getInventoryPickerDetail={getInventoryPickerDetail}
            createStartSessionDraft={createStartSessionDraft}
            onStartSessionDraftChange={setStartSessionDraft}
            onDashboardCustomerTabDraftChange={setDashboardCustomerTabDraft}
            onSetManageSessionId={setManageSessionId}
            onSetShowStartSessionModal={handleSetShowStartSessionModal}
            onToggleSessionPause={toggleSessionPause}
            rejectionStatus={rejectionStatus}
            onRejectSession={rejectSession}
            onOpenSessionCheckout={openSessionCheckout}
            onOpenCustomerTabWorkspace={openCustomerTabWorkspace}
            onBeginCustomerTabCheckoutById={beginCustomerTabCheckoutById}
            onRejectCustomerTab={rejectCustomerTab}
            onStartSession={startSession}
            onCreateDashboardCustomerTab={createDashboardCustomerTab}
          />
        )}

        {activeTab === "sale" && (
          <SalePanel
            readOnly={Boolean(selectedCustomerTab && !canEditOrder(selectedCustomerTab))}
            inventoryItems={appData.inventoryItems}
            sellableOptions={sellableInventoryOptions}
            consumablesCombos={getConsumablesCombos(appData.combos)}
            customers={appData.customers}
            customerAutocompleteSuggestions={customerAutocompleteSuggestions}
            customerTabSearch={customerTabSearch}
            customerTabDraft={customerTabDraft}
            openCustomerTabs={openCustomerTabs}
            rejectionStatus={id => rejectionStatus("customer_tab", id)}
            selectedCustomerTab={selectedCustomerTab}
            selectedCustomerTabPreviousHops={selectedCustomerTabPreviousHops}
            selectedCustomerTabPendingBills={
              selectedCustomerTab
                ? getPendingBillsForCustomerDetails(selectedCustomerTab.customerId, selectedCustomerTab.customerName, selectedCustomerTab.customerPhone)
                : []
            }
            editCustomerTabDraft={editCustomerTabDraft}
            canEditCustomerTabDetails={canEditSessionCustomerDetails}
            getSellableOptionPickerDetail={getSellableOptionPickerDetail}
            getCustomerTabTotal={getCustomerTabTotal}
            getPendingDueForCustomerTab={(tab) =>
              sumBy(getPendingBillsForCustomerDetails(tab.customerId, tab.customerName, tab.customerPhone), (bill) => bill.amountDue)
            }
            getSessionLiveTotal={posSessionEstimate}
            getSessionBilledMinutes={(session) => getSessionChargeSummary(session, session.endedAt).billedMinutes}
            onCustomerTabSearchChange={setCustomerTabSearch}
            onCustomerTabDraftChange={setCustomerTabDraft}
            onSelectCustomerTab={setSelectedCustomerTabId}
            onEditCustomerTabDraftChange={setEditCustomerTabDraft}
            onAddItemToCustomerTab={(customerTabId, option, sellAsPackOf) => addItemToCustomerTab(customerTabId, option, sellAsPackOf)}
            onApplyComboToCustomerTab={applyComboToCustomerTab}
            onCreateOrSelectCustomerTab={createOrSelectCustomerTab}
            onUpdateCustomerTabItemQuantity={updateCustomerTabItemQuantity}
            onRemoveItemFromCustomerTab={removeItemFromCustomerTab}
            onBeginEditCustomerTabDetails={beginEditCustomerTabDetails}
            onRejectCustomerTab={rejectCustomerTab}
            onBeginCustomerTabCheckout={beginCustomerTabCheckout}
            onSaveCustomerTabDetails={saveCustomerTabDetails}
          />
        )}

        {activeTab === "inventory" && canAccessTab("inventory") && (
          <InventoryPanel
            taxConfig={taxCatalogReady ? taxConfig : undefined}
            inventoryItems={appData.inventoryItems}
            stockMovements={appData.stockMovements}
            itemForm={itemForm}
            itemCreationSaving={itemCreationSaving}
            itemCreationError={itemCreationError}
            editItemForm={editItemForm}
            editItemError={editItemError}
            editItemSaving={editItemSaving}
            useCustomItemCategory={useCustomItemCategory}
            customItemCategory={customItemCategory}
            useCustomEditItemCategory={useCustomEditItemCategory}
            customEditItemCategory={customEditItemCategory}
            inventoryAction={inventoryAction}
            stockMovementSaving={stockMovementSaving}
            stockMovementError={stockMovementError}
            inventoryItemSearch={inventoryItemSearch}
            inventoryArchiveView={inventoryArchiveView}
            activeInventoryCount={activeInventoryItems.length}
            archivedInventoryCount={archivedInventoryItems.length}
            inventoryArchiveDraft={inventoryArchiveDraft}
            availabilityError={availabilityError}
            availabilitySavingIds={availabilitySavingIds}
            inventoryReport={getInventoryReportModel()}
            inventoryReportFilter={inventoryReportFilter}
            inventoryReportFromDate={inventoryReportFromDate}
            inventoryReportToDate={inventoryReportToDate}
            inventoryReportRangeLabel={resolvedInventoryReportRange.label}
            inventoryReportSearch={inventoryReportSearch}
            inventoryReportBackend={
              inventoryReportReadsEnabled
                ? {
                    enabled: true,
                    ready: inventoryReportDataReady,
                    loading: inventoryReportSummaryState.loading,
                    error: inventoryReportSummaryState.error,
                    onRefresh: refreshInventoryReport
                  }
                : undefined
            }
            combos={appData.combos}
            comboDraft={comboDraft}
            comboSaving={comboSaving}
            comboSaveError={comboSaveError}
            stations={appData.stations}
            sellableOptions={sellableInventoryOptions}
            filteredInventoryItems={filteredInventoryItems}
            inventoryCategoryOptions={inventoryCategoryOptions}
            canEditInventory={canEditInventory}
            isManagerReadOnly={isManagerReadOnly && !canEditInventory}
            getInventoryState={getInventoryState}
            getInventoryStateLabel={getInventoryStateLabel}
            getAvailableStock={getAvailableStock}
            onItemFormChange={(item) => { markItemCreationDraftChanged(); setItemForm(item); }}
            onEditItemFormChange={setEditItemForm}
            onUseCustomItemCategoryChange={(value) => { markItemCreationDraftChanged(); setUseCustomItemCategory(value); }}
            onCustomItemCategoryChange={(value) => { markItemCreationDraftChanged(); setCustomItemCategory(value); }}
            onUseCustomEditItemCategoryChange={setUseCustomEditItemCategory}
            onCustomEditItemCategoryChange={setCustomEditItemCategory}
            onInventoryActionChange={changeInventoryAction}
            onInventoryItemSearchChange={setInventoryItemSearch}
            onInventoryArchiveViewChange={setInventoryArchiveView}
            onInventoryReportFilterChange={setInventoryReportFilter}
            onInventoryReportSearchChange={setInventoryReportSearch}
            onInventoryPanelViewChange={setActiveInventoryPanelView}
            onComboDraftChange={changeComboDraft}
            onSaveCombo={saveComboDraft}
            onEditCombo={editCombo}
            comboAvailabilitySaving={comboAvailabilitySaving}
            comboAvailabilityErrors={comboAvailabilityErrors}
            onSetComboAvailability={setComboAvailability}
            onArchiveDraftReasonChange={(reason) => {
              setInventoryArchiveDraft((draft) => draft ? { ...draft, reason } : draft);
            }}
            onUpsertInventoryItem={upsertInventoryItem}
            onSaveEditedInventoryItem={saveEditedInventoryItem}
            onCloseEditInventoryModal={closeEditInventoryModal}
            onBeginEditInventoryItem={beginEditInventoryItem}
            onBeginArchiveInventoryItem={beginArchiveInventoryItem}
            onCloseArchiveInventoryModal={() => setInventoryArchiveDraft(null)}
            onArchiveInventoryItem={archiveInventoryItem}
            onRestoreInventoryItem={restoreInventoryItem}
            onRecordStockMovement={recordStockMovement}
          />
        )}

        {activeTab === "bills" && canAccessTab("bills") && (
          <BillRegisterPanel
            bills={billRegisterBills}
            billBusinessDates={billRegisterBusinessDates}
            billPaymentBusinessDates={billRegisterPaymentBusinessDates}
            stations={appData.stations}
            businessProfile={displayProfile(appData.businessProfile)}
            selectedReceiptBillId={selectedReceiptBillId}
            selectedReceiptBill={selectedReceiptBill}
            onVenueReprint={bill => {
              if (!window.confirm("Check the printer and queue first. Print a marked venue reprint for " + bill.billNumber + "?")) return;
              const copy = venueReprint(appData.businessProfile, bill, billRegisterReceiptBills, billRegisterReceiptPayments);
              if (copy) printer.submit([copy]);
            }}
            receiptPreviewModel={receiptPreviewModel}
            allBills={billRegisterReceiptBills}
            allPayments={billRegisterReceiptPayments}
            receivableGroups={pendingReceivableGroups}
            receivableFocusToken={billRegisterFocus?.token}
            receivableFocusSearch={billRegisterFocus?.search}
            canReplaceIssuedBills={canReplaceIssuedBills}
            canVoidRefundBills={canVoidRefundBills}
            canSettlePendingBills={canSettlePendingBills}
            normalizedHistory={
              normalizedBillHistoryReadsEnabled
                ? {
                    enabled: true,
                    initialized: normalizedBillRegisterState.loaded,
                    ready: normalizedBillRegisterDisplayEnabled,
                    loading: normalizedBillRegisterState.loading,
                    loadingMore: normalizedBillRegisterState.loadingMore,
                    error: normalizedBillRegisterState.error,
                    hasMore: normalizedBillRegisterState.hasMore,
                    onQueryChange: handleNormalizedBillRegisterQueryChange,
                    onLoadMore: loadMoreNormalizedBillRegister,
                    onRefresh: refreshNormalizedBillRegister
                  }
                : undefined
            }
            onSelectReceiptBill={setSelectedReceiptBillId}
            onSettlePendingBill={(billId) => openSettlement({ billId })}
            onSettlePendingBills={(billIds) => openSettlement({ billIds })}
            onVoidPendingBill={(billId) => setVoidPendingDraft({ billId, reason: "" })}
            onVoidPendingBills={(billIds, customerLabel) => setVoidPendingGroupDraft({ billIds, customerLabel, reason: "" })}
            onOpenBillReplacement={openBillReplacement}
            onVoidOrRefundBill={voidOrRefundBill}
          />
        )}

        {activeTab === "reports" && canAccessTab("reports") && (
          <ReportsPanel
            stations={appData.stations}
            businessProfile={displayProfile(appData.businessProfile)}
            reportFilter={reportFilter}
            reportFromDate={reportFromDate}
            reportToDate={reportToDate}
            resolvedReportRangeLabel={resolvedReportRange.label}
            filteredBills={filteredBills}
            filteredExpenses={filteredExpenses}
            expenseTemplates={appData.expenseTemplates}
            expenseTemplateOverrides={appData.expenseTemplateOverrides}
            pendingBackfillTemplateId={backfillOffer?.templateId ?? legacyOffer?.templateId ?? null}
            backfillJanuary={backfillOffer?.january ?? legacyOffer?.january}
            reportRows={reportRows}
            summary={{
              grossRevenue,
              netCashEarnings,
              normalizedNetProfit,
              issuedBillsCount: paidBillsInRangeCount,
              oneTimeExpenses,
              normalizedExpenses,
              sessionRevenue,
              itemRevenue,
              totalDiscounts,
              pendingRevenue,
              deferredOutstanding,
              previousRangeLabel: previousRange.label,
              previousRangeRevenue,
              revenueGrowthPct,
              averageBillValue,
              topStation,
              paymentModeTotals,
              expensePaymentModeTotals,
              expenseByCategory,
              normalizedExpenseByCategory,
              normalizedExpenseDetails: normalizedExpenseEntries
            }}
            allPendingReceivables={allPendingReceivables}
            expenseForm={expenseForm}
            expenseTemplateForm={expenseTemplateForm}
            expenseCategoryOptions={expenseCategoryOptions}
            canCreateExpenses={canCreateExpenses}
            canDeleteExpenses={canDeleteExpenses}
            canManageExpenseTemplates={canManageExpenseTemplates}
            isManagerReadOnly={isManagerReadOnly}
            normalizedReports={
              analyticsSummaryReadsEnabled
                ? {
                    enabled: true,
                    ready: financialReportDataReady,
                    loading: financialReportLoading,
                    error: financialReportError,
                    onRefresh: refreshNormalizedReport
                  }
                : normalizedReportReadsEnabled
                ? {
                    enabled: true,
                    ready: financialReportDataReady,
                    loading: financialReportLoading,
                    error: financialReportError,
                    onRefresh: refreshNormalizedReport
                  }
                : undefined
            }
            onReportFilterChange={setReportFilter}
            onExpenseFormChange={setExpenseForm}
            onExpenseTemplateFormChange={setExpenseTemplateForm}
            onCreateExpense={createExpense}
            onDeleteExpense={deleteExpense}
            onSaveExpenseTemplate={saveExpenseTemplate}
            onBeginEditExpenseTemplate={beginEditExpenseTemplate}
            onToggleExpenseTemplateActive={toggleExpenseTemplateActive}
            onDeleteExpenseTemplate={deleteExpenseTemplate}
            onCreateOrUpdateOverride={createOrUpdateOverride}
            onCreateOrUpdateOverrideForFutureMonths={createOrUpdateOverrideForFutureMonths}
            onDeleteOverride={deleteOverride}
            onResolveBackfillPrompt={resolveBackfillPrompt}
            onSettlePendingBill={(billId) => openSettlement({ billId })}
          />
        )}

        {activeTab === "customers" && canAccessTab("customers") && (
          <CustomersPanel
            stations={appData.stations}
            customerAnalytics={customerAnalytics}
            filteredCustomerProfiles={filteredCustomerProfiles}
            selectedCustomerProfile={selectedCustomerProfile}
            selectedCustomerProfileStats={selectedCustomerProfileStats}
            customerProfileSearch={customerProfileSearch}
            customerProfileSort={customerProfileSort}
            editCustomerProfileDraft={editCustomerProfileDraft}
            onCustomerProfileSearchChange={setCustomerProfileSearch}
            onCustomerProfileSortChange={setCustomerProfileSort}
            onSelectCustomerProfile={setSelectedCustomerProfileId}
            onEditCustomerProfileDraftChange={setEditCustomerProfileDraft}
            onBeginEditCustomerProfile={beginEditCustomerProfile}
            onSaveCustomerProfile={saveCustomerProfile}
            normalizedHistory={
              normalizedCustomerHistoryReadsEnabled
                ? {
                    enabled: true,
                    ready: normalizedCustomerHistoryReady,
                    loading: normalizedCustomerHistoryState.loading,
                    error: normalizedCustomerHistoryState.error,
                    onRefresh: () => setNormalizedCustomerHistoryRefreshSignal((value) => value + 1)
                  }
                : undefined
            }
          />
        )}

        {activeTab === "activity" && canAccessTab("activity") && (
          <ActivityPanel
            events={detailedActivity.items}
            actors={detailedActivity.actors}
            filters={activityFilters}
            loading={detailedActivity.loading}
            loadingMore={detailedActivity.loadingMore}
            error={detailedActivity.error}
            hasMore={detailedActivity.hasMore}
            remote={backendConfigured && BACKEND_FEATURE_FLAGS.activityFeed}
            onApplyFilters={setActivityFilters}
            onRefresh={() => void detailedActivity.reload()}
            onLoadMore={() => void detailedActivity.loadMore()}
          />
        )}

        {activeTab === "taxation" && activeUser?.role === "admin" && (
          <TaxationPanel key={JSON.stringify([activeUser.id, displayedOrganizationRef.current])} config={taxConfig} ready={taxCatalogReady} loadError={taxCatalogError}
            inventory={appData.inventoryItems} onSave={saveTaxCatalog} onReload={refreshTaxCatalog} />
        )}
        {activeTab === "settings" && canAccessTab("settings") && (
          <SettingsPanel
            appearance={appearance}
            stations={appData.stations}
            pricingRules={appData.pricingRules}
            businessProfile={displayProfile(appData.businessProfile)}
            stationForm={stationForm}
            editStationDraft={editStationDraft}
            pricingDraft={pricingDraft}
            businessDraft={businessDraft}
            canEditSettings={canEditSettings}
            isManagerReadOnly={isManagerReadOnly}
            onStationFormChange={setStationForm}
            onEditStationDraftChange={setEditStationDraft}
            onPricingDraftChange={setPricingDraft}
            onBusinessDraftChange={setBusinessDraft}
            onUpsertStation={upsertStation}
            onBeginEditStation={beginEditStation}
            onSaveEditedStation={saveEditedStation}
            onDeleteStation={deleteStation}
            onAddPricingRule={addPricingRule}
            onDeletePricingRule={deletePricingRule}
            onSaveBusinessProfile={saveBusinessProfile}
          />
        )}

        {activeTab === "users" && canAccessTab("users") && (
          <UsersPanel
            users={appData.users}
            userForm={userForm}
            editUserDraft={editUserDraft}
            passwordDraft={passwordDraft}
            passwordError={passwordError}
            onUserFormChange={setUserForm}
            onEditUserDraftChange={setEditUserDraft}
            onPasswordDraftChange={(next) => { setPasswordDraft(next); setPasswordError(""); }}
            onCreateUser={createUser}
            onBeginEditUser={beginEditUser}
            onSaveUserEdits={saveUserEdits}
            onOpenChangePassword={openChangePassword}
            onSaveUserPassword={saveUserPassword}
            onToggleUserActive={toggleUserActive}
          />
        )}
      </main>

      {showStartSessionModal && (
        <Modal
          className={activeTab === "pos" ? "pos-dialog pos-start" : undefined}
          closeLabel={activeTab === "pos" && lastHoppedSessionId ? "Review bill" : undefined}
          title={lastHoppedSessionId ? "Continue Customer" : "Start New Session"}
          onClose={() => {
            if (lastHoppedSessionId) {
              billHoppedSession();
            } else {
              handleSetShowStartSessionModal(false);
              setStartSessionDraft(createStartSessionDraft());
            }
          }}
        >
          <form
            className="form-grid"
            onSubmit={lastHoppedSessionId && postHopContinuationMode === "consumables" ? startPostHopConsumablesTab : startSession}
          >
            {lastHoppedSessionId && (
              <>
                <div className="field-span-full frozen-billing-banner">
                  <strong>Continuing from: {postHopSession?.customerName || "Customer"} - {postHopSession?.stationNameSnapshot ?? "Previous session"}</strong>
                  <span>
                    {postHopSession && postHopSessionCharge
                      ? "Carried estimate · " + currency(posSessionEstimate(postHopSession)) +
                        (postHopSession.mode === "timed" ? " · " + formatMinutes(postHopSessionCharge.billedMinutes) + " billed" : "")
                      : "Previous unbilled session will stay directly linked."}
                  </span>
                  {postHopCustomerLocked ? (
                    <button className="secondary-button" type="button" onClick={detachPostHopContinuation}>
                      Change Customer
                    </button>
                  ) : (
                    <span className="muted">Customer changed. Previous hopped session remains unbilled.</span>
                  )}
                </div>
                <label className="field-span-full">
                  <span>Continue As</span>
                  <select
                    value={postHopContinuationMode}
                    onChange={(event) => {
                      if (lastHoppedSessionId && event.target.value !== "gaming") {
                        discardFailedContinuationStart(lastHoppedSessionId);
                      }
                      setPostHopTabLinkDraft(null);
                      setPostHopContinuationMode(event.target.value as PostHopContinuationMode);
                    }}
                  >
                    <option value="gaming">Gaming Session</option>
                    <option value="consumables">Consumables Tab</option>
                  </select>
                </label>
              </>
            )}
            {(!lastHoppedSessionId || postHopContinuationMode === "gaming") && (
              <label>
                <span>Station</span>
                <select
                  value={startSessionDraft.stationId}
                  onChange={(event) =>
                    setStartSessionDraft((previous) => {
                      const nextStation = appData.stations.find((station) => station.id === event.target.value);
                      return {
                        ...previous,
                        stationId: event.target.value,
                        playMode: nextStation?.ltpEnabled ? previous.playMode : "group",
                        arcadeItemId: nextStation?.mode === "unit_sale" ? defaultArcadeInventoryItem?.id ?? "" : "",
                        arcadeQuantity: 1,
                        comboId: "",
                        comboChoices: {}
                      };
                    })
                  }
                >
                  <option value="">Select station</option>
                  {stations
                    .filter((station) => !getActiveSessionForStation(station.id))
                    .map((station) => (
                      <option key={station.id} value={station.id}>
                        {station.name}
                      </option>
                    ))}
                </select>
              </label>
            )}
            <CustomerAutocompleteFields
              customers={appData.customers}
              customerId={startSessionDraft.customerId}
              customerName={startSessionDraft.customerName}
              customerPhone={startSessionDraft.customerPhone}
              namePlaceholder="Optional"
              phonePlaceholder="Optional"
              phoneFieldClassName="field-span-full"
              disabled={Boolean(lastHoppedSessionId && postHopCustomerLocked)}
              {...customerAutocompleteSuggestions}
              onChange={(next) => {
                setPostHopTabLinkDraft(null);
                setStartSessionDraft((previous) => ({ ...previous, ...next }));
              }}
            />
            {lastHoppedSessionId && postHopContinuationMode === "consumables" && postHopTabLinkDraft && (
              <div className="field-span-full warning-banner">
                <strong>
                  {postHopTabLinkCandidates.length === 1
                    ? "Existing consumables tab found"
                    : `${postHopTabLinkCandidates.length} matching consumables tabs found`}
                </strong>
                <span>
                  Link the hopped game to an existing open tab so the previous game appears in the live bill and checkout.
                </span>
                {postHopTabLinkCandidates.length > 1 && (
                  <label>
                    <span>Select tab</span>
                    <select
                      value={selectedPostHopTabLinkCandidate?.id ?? ""}
                      onChange={(event) =>
                        setPostHopTabLinkDraft((previous) =>
                          previous ? { ...previous, selectedTabId: event.target.value } : previous
                        )
                      }
                    >
                      {postHopTabLinkCandidates.map((tab) => (
                        <option key={tab.id} value={tab.id}>
                          {tab.customerName} - {tab.customerPhone || "No phone"} - {currency(getCustomerTabTotal(tab))}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {selectedPostHopTabLinkCandidate && (
                  <div className="muted">
                    Selected: {selectedPostHopTabLinkCandidate.customerName}
                    {selectedPostHopTabLinkCandidate.customerPhone ? ` - ${selectedPostHopTabLinkCandidate.customerPhone}` : ""}
                    {" - "}
                    {selectedPostHopTabLinkCandidate.items.length + (selectedPostHopTabLinkCandidate.comboApplications?.length ?? 0)} current item
                    {selectedPostHopTabLinkCandidate.items.length + (selectedPostHopTabLinkCandidate.comboApplications?.length ?? 0) === 1 ? "" : "s"}
                    {" - "}
                    {currency(getCustomerTabTotal(selectedPostHopTabLinkCandidate))}
                  </div>
                )}
                <div className="button-row dense">
                  <button className="secondary-button" type="button" onClick={() => setPostHopTabLinkDraft(null)}>
                    Cancel Link
                  </button>
                </div>
              </div>
            )}
            {(!lastHoppedSessionId || postHopContinuationMode === "gaming") && selectedStartStation?.mode === "timed" && !startSessionDraft.comboId && (
              <div className="field-span-full muted">One-hour minimum per table. After that, only active play time is charged.</div>
            )}
            {(!lastHoppedSessionId || postHopContinuationMode === "gaming") && selectedStartStation?.mode === "timed" && selectedStationCombos.length > 0 && (
              <>
                <label className="field-span-full">
                  <span>Combo</span>
                  <select
                    value={startSessionDraft.comboId ?? ""}
                    onChange={(event) =>
                      setStartSessionDraft((previous) => ({
                        ...previous,
                        comboId: event.target.value,
                        comboChoices: {}
                      }))
                    }
                  >
                    <option value="">Normal Session</option>
                    {selectedStationCombos.map((combo) => (
                      <option key={combo.id} value={combo.id}>
                        {combo.name} - {currency(combo.price)} - {combo.includedMinutes} min
                      </option>
                    ))}
                  </select>
                </label>
                {selectedStartCombo?.choiceGroups.flatMap((group) =>
                  Array.from({ length: Math.max(1, Math.trunc(group.requiredQuantity)) }, (_, index) => (
                    <label key={`${group.id}-${index}`}>
                      <span>{group.requiredQuantity > 1 ? `${group.label} ${index + 1}` : group.label}</span>
                      <select
                        required
                        value={startSessionDraft.comboChoices?.[group.id]?.[index] ?? ""}
                        onChange={(event) =>
                          setStartSessionDraft((previous) => {
                            const nextChoices = [...(previous.comboChoices?.[group.id] ?? [])];
                            nextChoices[index] = event.target.value;
                            return {
                              ...previous,
                              comboChoices: {
                                ...(previous.comboChoices ?? {}),
                                [group.id]: nextChoices
                              }
                            };
                          })
                        }
                      >
                        <option value="">Select option</option>
                        {group.optionIds.map((optionId) => {
                          const option = sellableOptionById.get(optionId);
                          return option ? <option key={optionId} value={optionId}>{option.name}</option> : null;
                        })}
                      </select>
                    </label>
                  ))
                )}
              </>
            )}
            {(!lastHoppedSessionId || postHopContinuationMode === "gaming") && selectedStartStation?.ltpEnabled && (
              <label className="field-span-full">
                <span>Play Mode</span>
                <select
                  value={startSessionDraft.playMode}
                  onChange={(event) =>
                    setStartSessionDraft((previous) => ({
                      ...previous,
                      playMode: event.target.value as PlayMode
                    }))
                  }
                >
                  <option value="solo">Solo (LTP)</option>
                  <option value="group">Group</option>
                </select>
              </label>
            )}
            {(!lastHoppedSessionId || postHopContinuationMode === "gaming") && selectedStartStation?.mode === "unit_sale" && (
              <>
                {arcadeInventoryItems.length === 0 && (
                  <div className="field-span-full error-text">
                    Add an active `Arcade` inventory item first so this station can start with coin packs.
                  </div>
                )}
                <label>
                  <span>Coin Pack</span>
                  <select
                    value={startSessionDraft.arcadeItemId}
                    onChange={(event) =>
                      setStartSessionDraft((previous) => ({
                        ...previous,
                        arcadeItemId: event.target.value
                      }))
                    }
                  >
                    <option value="">Select coin pack</option>
                    {arcadeInventoryItems.map((item) => (
                      <option key={item.id} value={item.id}>
                            {item.name} - {currency(item.price)} - {getInventoryPickerDetail(item)}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>Upfront Packs</span>
                  <NumericInput
                    min={1}
                    defaultValue={1}
                    value={startSessionDraft.arcadeQuantity}
                    onValueChange={(value) =>
                      setStartSessionDraft((previous) => ({
                        ...previous,
                        arcadeQuantity: value
                      }))
                    }
                  />
                </label>
                {selectedArcadeStartItem && (
                  <div className="field-span-full helper-text">
                    Default arcade entry: {selectedArcadeStartItem.name} at {currency(selectedArcadeStartItem.price)} each.
                    Increase packs here if the customer wants more coins upfront.
                  </div>
                )}
              </>
            )}
            <div className="button-row field-span-full">
              {lastHoppedSessionId ? (
                <button className="secondary-button" type="button" onClick={billHoppedSession}>
                  Bill &amp; Done
                </button>
              ) : (
                <button className="secondary-button" type="button" onClick={() => {
                  handleSetShowStartSessionModal(false);
                  setStartSessionDraft(createStartSessionDraft());
                }}>
                  Cancel
                </button>
              )}
              <button
                className="primary-button"
                type={lastHoppedSessionId && postHopContinuationMode === "consumables" && postHopTabLinkDraft ? "button" : "submit"}
                disabled={
                  (remoteSaving && !hostedOrders) ||
                  Boolean(blockingActionLabel) ||
                  (postHopContinuationMode === "gaming" && selectedStartStation?.mode === "unit_sale" && arcadeInventoryItems.length === 0) ||
                  Boolean(lastHoppedSessionId && postHopContinuationMode === "consumables" && postHopTabLinkDraft && !selectedPostHopTabLinkCandidate)
                }
                onClick={lastHoppedSessionId && postHopContinuationMode === "consumables" && postHopTabLinkDraft ? confirmPostHopCustomerTabLink : undefined}
              >
                {lastHoppedSessionId && postHopContinuationMode === "consumables" && postHopTabLinkDraft
                  ? "Link Existing Tab"
                  : lastHoppedSessionId && postHopContinuationMode === "consumables"
                    ? "Start Consumables Tab"
                    : retryableContinuationMutation
                      ? "Retry Start Session"
                      : "Start Session"}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {managedSession && managedSessionCharge && (
        <Modal
          title={activeTab === "pos" ? `Manage · ${managedSession.stationNameSnapshot}` : managedSession.stationNameSnapshot}
          className={activeTab === "pos" ? "pos-dialog pos-manage" : undefined}
          closeLabel={activeTab === "pos" ? "Back to sessions" : undefined}
          wide={activeTab === "pos"}
          onClose={dismissManageSession}
        >
          <div className="metrics-row">
            <MetricCard
              label={managedSessionPendingDue > 0
                ? (managedSession.mode === "timed" ? "Live bill + dues" : "Current total + dues")
                : managedSessionPreviousHopTotal > 0
                ? (managedSession.mode === "timed" ? "Live total (all sessions)" : "Current total (all sessions)")
                : (managedSession.mode === "timed" ? "Live bill" : "Current total")}
              value={currency(managedSessionLiveTotal)}
            />
            {managedSessionPendingDue > 0 && (
              <MetricCard label="Previous pending" value={currency(managedSessionPendingDue)} />
            )}
            {managedSession.mode === "timed" ? (
              <>
                {managedSessionCharge.activeMinutes !== undefined && managedSessionCharge.activeMinutes < managedSessionCharge.billedMinutes &&
                  <MetricCard label="Time played" value={formatMinutes(managedSessionCharge.activeMinutes)} />}
                <MetricCard label="Billed time" value={formatMinutes(managedSessionCharge.billedMinutes)} />
                <MetricCard label="Paused" value={formatMinutes(managedSessionCharge.pauseMinutes)} />
              </>
            ) : (
              <>
                <MetricCard label="Coin / item lines" value={`${managedSession.items.length}`} />
                <MetricCard label="Started" value={formatTime(managedSession.startedAt)} />
              </>
            )}
          </div>
          {(frameEligible(managedSession, appData.stations.find(s => s.id === managedSession.stationId)) || managedSession.frameState) && (
            <div ref={managedFramesRef}>
            <FramePanel allowDiscard={!backendConfigured} key={JSON.stringify([displayedOrganizationRef.current, activeUser.id, managedSession.id])} printScope={(displayedOrganizationRef.current ?? "local") + "/" + activeUser.id} session={managedSession} enabled={frameEligible(managedSession, appData.stations.find(s => s.id === managedSession.stationId))}
              onResume={() => toggleSessionPause(managedSession.id, false)}
              resumeDisabled={remoteReadOnly || hasPendingOperationalForSession(managedSession.id)}
              submit={command => submitFrame(managedSession, command)} />
            </div>
          )}
          {managedSessionPreviousHops.length > 0 && (
            <>
              <div className="panel-header compact-header">
                <div>
                  <h2>Previous Game Sessions</h2>
                  <p>Game charges carried forward - will be included in the combined bill.</p>
                </div>
              </div>
              <div className="line-items">
                {managedSessionPreviousHops.map((hSession) => {
                  const hCharge = getSessionChargeSummary(hSession, hSession.endedAt);
                  return (
                    <div key={hSession.id} className="session-item-row">
                      <div>
                        <strong>{hSession.stationNameSnapshot}</strong>
                        {hSession.mode === "timed" && (
                          <div className="muted">{formatMinutes(hCharge.billedMinutes)}{hSession.ltpOutcome === "won" ? " · Game charge waived" : ""}</div>
                        )}
                      </div>
                      <div className="session-item-actions">
                        <span>{currency(posSessionEstimate(hSession))}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
          {managedSessionPendingBills.length > 0 && (
            <>
              <div className="panel-header compact-header">
                <div>
                  <h2>Previous Pending Bills</h2>
                  <p>{activeTab === "pos" ? "Choose which previous dues to collect at checkout." : "Outstanding dues for this customer - will be included during checkout."}</p>
                </div>
              </div>
              <div className="line-items previous-pending-lines">
                {managedSessionPendingBills.map((bill) => (
                  <div key={bill.id} className="session-item-row previous-due-session-row">
                    <div>
                      <strong>Previous due - {bill.billNumber}</strong>
                      <div className="muted">
                        {billBusinessDates[bill.id] ?? toBusinessDayKey(bill.issuedAt)}
                        {bill.customerName ? ` - ${bill.customerName}` : ""}
                      </div>
                    </div>
                    <div className="session-item-actions">
                      <span className="pending-amount">{currency(bill.amountDue)}</span>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
          <div className="frozen-billing-banner">
            Add consumables to the live session here. The running game time is not changed by this action.
          </div>
          {editSessionDraft?.sessionId === managedSession.id && (
            <div ref={posDetailsRef} className="section-block section-block-muted">
              <div className="section-block-header">
                <h3>Edit Session Details</h3>
                <p>All staff can update customer name and phone.{canEditSessionTiming ? " Admins can also correct the session start time." : ""}</p>
              </div>
              <form className="form-grid" onSubmit={saveSessionDetails}>
                <CustomerAutocompleteFields
                  customers={appData.customers}
                  customerId={editSessionDraft.customerId}
                  customerName={editSessionDraft.customerName}
                  customerPhone={editSessionDraft.customerPhone}
                  namePlaceholder="Optional"
                  phonePlaceholder="Optional"
                  {...customerAutocompleteSuggestions}
                  onChange={(next) =>
                    setEditSessionDraft((previous) => (previous ? { ...previous, ...next } : previous))
                  }
                />
                {managedSession.mode === "timed" && canEditSessionTiming && (
                  <label className="field-span-full">
                    <span>Session Start Time</span>
                    <input
                      type="datetime-local"
                      value={editSessionDraft.startedAt}
                      onChange={(event) =>
                        setEditSessionDraft((previous) =>
                          previous ? { ...previous, startedAt: event.target.value } : previous
                        )
                      }
                    />
                  </label>
                )}
                <div className="button-row field-span-full">
                  <button className="secondary-button" type="button" onClick={() => setEditSessionDraft(null)}>
                    Cancel
                  </button>
                  <button className="primary-button" type="submit">
                    Save Session Details
                  </button>
                </div>
              </form>
            </div>
          )}
          <div className="panel-header compact-header">
            <div>
              <h2>Session Consumables</h2>
              <p>Add or remove items linked to this live session.</p>
            </div>
          </div>
          {managedSession.mode === "timed" && managedSession.status !== "closed" && (!backendConfigured || BACKEND_FEATURE_FLAGS.financialRpcV2) && (
            <SessionFoodComboPicker key={managedSession.id} combos={getConsumablesCombos(appData.combos)} options={sellableInventoryOptions}
              disabled={hasPendingOperationalForSession(managedSession.id)}
              available={id => { const item = appData.inventoryItems.find(row => row.id === id); return item ? getAvailableStock(item) : 0; }}
              apply={(combo, choices) => applySessionFoodCombo(managedSession, combo, choices)} />
          )}
          {managedSession.comboApplications?.filter(entry => entry.applicationKind === "consumables").map(entry =>
            <div key={entry.id}>{entry.comboName} · {currency(entry.price)}</div>)}
          <div className="session-item-adder">
            <SellableInventoryPicker
              options={sellableInventoryOptions}
              value={sessionItemForm[managedSession.id]?.sellableOptionId ?? ""}
              onChange={(optionId) =>
                setSessionItemForm((previous) => ({
                  ...previous,
                  [managedSession.id]: {
                    sellableOptionId: optionId,
                    quantity: previous[managedSession.id]?.quantity ?? 1,
                    sellAsPackOf: undefined
                  }
                }))
              }
              getOptionDetail={(option) => getSellableOptionPickerDetail(option, managedSession.id)}
              isOptionDisabled={(option) => isSellableOptionUnavailable(option, managedSession.id)}
            />
            {(() => {
              const selectedOption = sellableOptionById.get(sessionItemForm[managedSession.id]?.sellableOptionId ?? "");
              const selectedItem = selectedOption?.item;
              if (!selectedOption?.isBaseItem || !selectedItem?.cigarettePack) return null;
              const packOf = selectedItem.cigarettePack;
              const selling = sessionItemForm[managedSession.id]?.sellAsPackOf;
              return (
                <select value={selling ? "pack" : "single"} onChange={(e) => setSessionItemForm((p) => ({ ...p, [managedSession.id]: { ...p[managedSession.id], sellableOptionId: p[managedSession.id]?.sellableOptionId ?? "", quantity: p[managedSession.id]?.quantity ?? 1, sellAsPackOf: e.target.value === "pack" ? packOf.size : undefined } }))}>
                  <option value="single">Single - {currency(selectedItem.price)}</option>
                  <option value="pack">Pack of {packOf.size} - {currency(packOf.packPrice)}</option>
                </select>
              );
            })()}
            <NumericInput min={1} defaultValue={1} value={sessionItemForm[managedSession.id]?.quantity ?? 1} onValueChange={(value) => setSessionItemForm((p) => ({ ...p, [managedSession.id]: { ...p[managedSession.id], sellableOptionId: p[managedSession.id]?.sellableOptionId ?? "", quantity: value } }))} />
            <button className="secondary-button" type="button" onClick={() => addItemToSession(managedSession.id)}>Add Item</button>
          </div>
          {(() => {
            const selectedOption = sellableOptionById.get(sessionItemForm[managedSession.id]?.sellableOptionId ?? "");
            if (!selectedOption || selectedOption.price > 0) return null;
            return <div className="warning-banner">Warning: This item has a Rs 0 price - confirm or update it in Inventory before adding.</div>;
          })()}
          <div className="line-items">
            {managedSessionPreviousHops.flatMap((hSession) =>
              hSession.items.map((item) => {
                const invCategory = appData.inventoryItems.find((i) => i.id === item.inventoryItemId)?.category ?? "";
                const catImage = getCategoryImage(invCategory);
                return (
                  <div key={`${hSession.id}-${item.id}`} className="session-item-row">
                    <div>
                      <strong>
                        {catImage
                          ? <img src={catImage} alt="" className="category-icon-img" />
                          : invCategory ? <span className="category-icon">{getCategoryIcon(invCategory)}</span> : null}
                        {item.name}{item.soldAsPackOf ? ` (Pack of ${item.soldAsPackOf})` : ""}
                      </strong>
                      <div className="muted">From: {hSession.stationNameSnapshot}</div>
                    </div>
                    <div className="session-item-actions">
                      <span>{item.quantity} x {currency(item.unitPrice)}</span>
                      {item.comboApplicationId ? <span className="muted">Combo included</span> : <button className="ghost-button danger" type="button" onClick={() => removeItemFromSession(hSession.id, item.id)}>Remove</button>}
                    </div>
                  </div>
                );
              })
            )}
            {managedSession.items.length === 0 && managedSessionPreviousHops.every(h => h.items.length === 0) && <div className="empty-state">No consumables added yet.</div>}
            {managedSession.items.map((item: SessionItem) => {
              const invCategory = appData.inventoryItems.find((i) => i.id === item.inventoryItemId)?.category ?? "";
              const catImage = getCategoryImage(invCategory);
              return (
              <div key={item.id} className="session-item-row">
                <div>
                  <strong>
                    {catImage
                      ? <img src={catImage} alt="" className="category-icon-img" />
                      : invCategory ? <span className="category-icon">{getCategoryIcon(invCategory)}</span> : null}
                    {item.name}{item.soldAsPackOf ? ` (Pack of ${item.soldAsPackOf})` : ""}
                  </strong>
                  <div className="muted">{formatTime(item.addedAt)}</div>
                </div>
                <div className="session-item-actions">
                  <span>{item.quantity} x {currency(item.unitPrice)}</span>
                  {item.comboApplicationId ? <span className="muted">Combo included</span> : <button className="ghost-button danger" type="button" onClick={() => removeItemFromSession(managedSession.id, item.id)}>Remove</button>}
                </div>
              </div>
            );
            })}
          </div>
          {managedSession.mode === "timed" && (
            <>
              <div className="divider" />
              <div className="panel-header compact-header">
                <div>
                  <h2>Game Charge Summary</h2>
                  <p>Frozen game-rate breakdown for the active session.</p>
                </div>
              </div>
              <div className="segments-list">
                {managedSessionCharge.segments.map((segment, index) => <div key={`${segment.label}-${index}`} className="activity-row"><strong>{segment.label === "One-hour minimum" ? segment.label : "Game Type"} - {currency(segment.hourlyRate)}/hr</strong><span className="muted">{formatMinutes(segment.minutes)} - {currency(segment.subtotal)}</span></div>)}
              </div>
            </>
          )}
          {managedSession.mode === "timed" && managedSession.pauseLogIds.length > 0 && canEditSessionTiming && (
            <>
              <div className="divider" />
              <div className="panel-header compact-header">
                <div>
                  <h2>Pause History</h2>
                  <p>Review and correct pause/resume timestamps for this session.</p>
                </div>
              </div>
              <div className="line-items">
                {managedSession.pauseLogIds.map((logId) => {
                  const log = appData.sessionPauseLogs.find((entry) => entry.id === logId);
                  if (!log) return null;
                  const isEditing = editingPauseLogId === logId;
                  const isDeleteConfirm = pauseLogDeleteConfirmId === logId;
                  return (
                    <div key={logId} className="session-item-row">
                      {isEditing ? (
                        <div className="form-grid" style={{ flex: 1 }}>
                          <label>
                            <span>Paused At</span>
                            <input
                              type="datetime-local"
                              value={pauseLogEditDraft.pausedAt}
                              onChange={(e) => setPauseLogEditDraft((p) => ({ ...p, pausedAt: e.target.value }))}
                            />
                          </label>
                          <label>
                            <span>Resumed At</span>
                            <input
                              type="datetime-local"
                              value={pauseLogEditDraft.resumedAt}
                              onChange={(e) => setPauseLogEditDraft((p) => ({ ...p, resumedAt: e.target.value }))}
                            />
                          </label>
                          <div className="button-row field-span-full">
                            <button className="secondary-button" type="button" onClick={() => setEditingPauseLogId(null)}>Cancel</button>
                            <button
                              className="primary-button"
                              type="button"
                              onClick={() => editPauseLogEntry(logId, {
                                pausedAt: pauseLogEditDraft.pausedAt,
                                resumedAt: pauseLogEditDraft.resumedAt || undefined
                              })}
                            >
                              Save
                            </button>
                          </div>
                        </div>
                      ) : isDeleteConfirm ? (
                        <div style={{ flex: 1 }}>
                          <span className="muted">Delete this pause entry?</span>
                          <div className="button-row" style={{ marginTop: "0.5rem" }}>
                            <button className="secondary-button" type="button" onClick={() => setPauseLogDeleteConfirmId(null)}>Cancel</button>
                            <button className="ghost-button danger" type="button" onClick={() => deletePauseLogEntry(logId)}>Delete</button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div>
                            <strong>{formatDateTime(log.pausedAt)}</strong>
                            <div className="muted">-&gt; {log.resumedAt ? formatDateTime(log.resumedAt) : "Active"}</div>
                          </div>
                          <div className="session-item-actions">
                            <button
                              className="ghost-button"
                              type="button"
                              disabled={logId.startsWith("frame-pause-")} onClick={() => {
                                setEditingPauseLogId(logId);
                                setPauseLogEditDraft({
                                  pausedAt: formatDateTimeInputValue(log.pausedAt),
                                  resumedAt: log.resumedAt ? formatDateTimeInputValue(log.resumedAt) : ""
                                });
                              }}
                            >
                              Edit
                            </button>
                            <button className="ghost-button danger" type="button" disabled={logId.startsWith("frame-pause-")} onClick={() => setPauseLogDeleteConfirmId(logId)}>Delete</button>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
          {hasPendingOperationalForSession(managedSession.id) && (
            <div className="inline-sync-warning">Pending sync. Checkout and close actions unlock after the latest live changes are saved.</div>
          )}
          <div className={activeTab === "pos" ? "button-row pos-dialog-actions" : "button-row"}>
            {canEditSessionCustomerDetails && (
              <button
                className="secondary-button"
                type="button"
                onClick={() =>
                  editSessionDraft?.sessionId === managedSession.id ? setEditSessionDraft(null) : beginEditSessionDetails(managedSession)
                }
              >
                {editSessionDraft?.sessionId === managedSession.id ? "Hide Details" : activeTab === "pos" && canEditSessionTiming && managedSession.mode === "timed" ? "Edit customer & timing" : "Edit Customer Details"}
              </button>
            )}
            {previousManagedCombo && managedSession.status !== "closed" && (
              <RepeatComboAction key={`${managedSession.id}/${previousManagedCombo.id}/${repeatableCombo?.definitionRevision ?? repeatableCombo?.updatedAt}`}
                combo={repeatableCombo} previous={previousManagedCombo} options={sellableInventoryOptions}
                onRepeat={choices => repeatSessionCombo(managedSession.id, choices)} />
            )}
            {posPendingFrame && (
              <button className="secondary-button" type="button" onClick={() => {
                managedFramesRef.current?.scrollIntoView({ block: "center" });
              }}>Finish or discard pending frame</button>
            )}
            {managedSession.mode === "timed" && (
              <button
                type="button"
                className={`secondary-button session-action-button ${managedSession.status === "active" ? "is-pause" : "is-resume"}`}
                disabled={posPendingFrame}
                onClick={() => toggleSessionPause(managedSession.id, managedSession.status === "active")}
              >
                {managedSession.status === "active" ? "|| Pause Session" : "> Resume Session"}
              </button>
            )}
            <button className="ghost-button danger" type="button" onClick={() => rejectSession(managedSession.id)}
              disabled={posPendingFrame || hasPendingOperationalForSession(managedSession.id)}>Reject Session</button>
            {activeTab === "pos" && (
              <button className="secondary-button" type="button" onClick={() => openSessionCheckout(managedSession.id, true)}
                disabled={posPendingFrame || hasPendingOperationalForSession(managedSession.id)}>Game hop</button>
            )}
            {activeTab === "pos" ? (
              <button className="secondary-button" type="button" onClick={dismissManageSession}>
                Back to sessions
              </button>
            ) : (
              <button className="primary-button" type="button" onClick={() => openSessionCheckout(managedSession.id)}
                disabled={hasPendingOperationalForSession(managedSession.id)}>
                Proceed to Checkout
              </button>
            )}
          </div>
        </Modal>
      )}

      {checkoutState && checkoutPreview && (
        <Modal
          className={posCheckout ? "pos-dialog pos-checkout" : undefined}
          closeLabel={posCheckout ? "Back" : undefined}
          headerActions={posCheckout && checkoutSession && checkoutSession.status !== "closed" && (
            <div className="pos-checkout-mode" role="group" aria-label="Session checkout">
              {[false, true].map(hop => (
                <button
                  key={String(hop)}
                  type="button"
                  aria-pressed={isHopMode === hop}
                  disabled={Boolean(checkoutRetryableHopMutation || blockingActionLabel || (remoteSaving && !hostedOrders))}
                  onClick={event => {
                    if (isHopMode === hop) return;
                    setCheckoutSubmissionError("");
                    setIsHopMode(hop);
                    event.currentTarget.closest(".modal-card")?.scrollTo(0, 0);
                  }}
                >{hop ? "Game hop" : "Close bill"}</button>
              ))}
            </div>
          )}
          title={
            posCheckout && checkoutSession && checkoutSession.status !== "closed"
              ? checkoutSession.stationNameSnapshot
              :
            checkoutState.mode === "session"
              ? checkoutSession?.closeDisposition === "hopped"
                ? "Bill Hopped Session"
                : "Close Session Bill"
              : checkoutState.mode === "customer_tab"
                ? "Finalize Customer Tab Bill"
                : "Replace Issued Bill"
          }
          onClose={() => {
            if (checkoutSession?.closeDisposition === "hopped") {
              returnToStartNextGame();
            } else {
              setCheckoutState(null);
              setIsHopMode(false);
              setReplacementItemForm({ sellableOptionId: "", quantity: 1 });
            }
          }}
          wide
        >
          <div className="form-grid three-columns">
            <CustomerAutocompleteFields
              customers={appData.customers}
              customerId={checkoutState.customerId}
              customerName={checkoutState.customerName}
              customerPhone={checkoutState.customerPhone}
              disabled={!canEditSessionCustomerDetails && checkoutState.mode !== "bill_replacement"}
              {...customerAutocompleteSuggestions}
              onChange={next => setCheckoutState(p => {
                if (!p) return p;
                const source = checkoutSession ?? (p.customerTabId ? getCustomerTabById(p.customerTabId) : undefined);
                const previousId = checkoutCustomerId(source, p);
                const nextId = checkoutCustomerId(source, next);
                const changed = previousId !== nextId || (!nextId && (
                  normalizeCustomerPhone(p.customerPhone) !== normalizeCustomerPhone(next.customerPhone) ||
                  normalizeCustomerName(p.customerName) !== normalizeCustomerName(next.customerName)
                ));
                if (!changed) return { ...p, ...next };
                return { ...p, ...next, ...blankPayment, pendingSettlement: p.mode === "bill_replacement" ? undefined :
                  createPendingSettlementDraftForCustomer(nextId, next.customerName, next.customerPhone) };
              })}
            />
          </div>
          {!posCheckout && checkoutState.mode === "session" && checkoutSession?.status !== "closed" && (
            <div className="form-grid">
              <label className="checkbox-field">
                <input
                  type="checkbox"
                  checked={isHopMode}
                  onChange={(event) => {
                    setCheckoutSubmissionError("");
                    setIsHopMode(event.target.checked);
                  }}
                />
                <span>Game hop - close station without billing (customer will pay with their next game)</span>
              </label>
            </div>
          )}
          {isHopMode && (
            <div className="frozen-billing-banner">
              {checkoutSession ? (
                <>
                  <strong>Current station estimate · {currency(posSessionEstimate({ ...checkoutSession, ltpOutcome: checkoutState.ltpOutcome }, checkoutState.sessionEndedAt))}</strong>
                  <p>Confirm to release this station and carry the game and items to the next game or food tab. Payment is collected at checkout.</p>
                  {checkoutAvailablePendingSettlementBills.length > 0 && (
                    <section>
                      <h3>Previous dues</h3>
                      {checkoutAvailablePendingSettlementBills.map(bill => (
                        <p key={bill.id}>{bill.billNumber} · {currency(bill.amountDue)}</p>
                      ))}
                      <p>Select and collect at Issue Bill.</p>
                    </section>
                  )}
                </>
              ) : "Game hop mode - the station will be released immediately. No bill will be issued. This session's charges will be included when the customer checks out their next game."}
            </div>
          )}
          {!isHopMode && (checkoutState.mode === "session" || checkoutState.mode === "customer_tab") && checkoutHoppedSessionCandidates.length > 0 && (
            <div>
              <div className="muted" style={{ marginBottom: "0.5rem", fontWeight: 600 }}>Previous unbilled sessions for this customer</div>
              {checkoutHoppedSessionCandidates.map((hSession) => {
                const hCharge = getSessionChargeSummary(hSession, hSession.endedAt);
                const carriedEstimate = posSessionEstimate({ ...hSession, ltpOutcome: checkoutLtpOutcome(hSession, checkoutState) });
                const isSelected = (checkoutState.hoppedSessionIds ?? []).includes(hSession.id);
                const isDirectlyLinked = checkoutDirectHoppedSessionIds.includes(hSession.id);
                return (
                  <label className="checkbox-field" key={hSession.id} style={{ marginBottom: "0.25rem" }}>
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={(event) => {
                        if (event.target.checked && !isDirectlyLinked && !window.confirm(
                          `Include possible match "${hSession.stationNameSnapshot}" (${currency(carriedEstimate)}) in this bill?\n\nThis session was matched by customer details, not by direct hop continuation.`
                        )) {
                          return;
                        }
                        if (!event.target.checked && !window.confirm(
                          `Remove "${hSession.stationNameSnapshot}" (${currency(carriedEstimate)}) from this bill?\n\nThat session will remain unlinked and must be billed separately later.`
                        )) {
                          return;
                        }
                        setCheckoutState((p) =>
                          p ? {
                            ...p,
                            hoppedSessionIds: event.target.checked
                              ? [...(p.hoppedSessionIds ?? []), hSession.id]
                              : (p.hoppedSessionIds ?? []).filter((id) => id !== hSession.id)
                          } : p
                        );
                      }}
                    />
                    <span>{hSession.stationNameSnapshot} - {formatMinutes(hCharge.billedMinutes)} - {currency(carriedEstimate)}{isDirectlyLinked ? " - linked continuation" : " - possible match"}</span>
                  </label>
                );
              })}
            </div>
          )}
          {!isHopMode && staleDues && <div id="previous-stale" tabIndex={-1} role="alert" className="error-text">
            Previous dues changed. Review the selection before issuing this bill.
            <button type="button" className="secondary-button" onClick={() => changePendingDueSelection("none")}>
              Clear previous dues selection
            </button>
          </div>}
          {!isHopMode && checkoutState.mode !== "bill_replacement" && checkoutState.pendingSettlement && checkoutAvailablePendingSettlementBills.length > 0 && (
            <div className="section-block previous-dues-panel">
              <div className="section-block-header">
                <h3>Previous Dues</h3>
                <p>
                  {checkoutPendingSettlementBills.length} of {checkoutAvailablePendingSettlementBills.length} selected.{" "}
                  Selected due: <strong className="pending-amount">{currency(checkoutPendingSettlementDue)}</strong>
                </p>
              </div>
              <div className="button-row">
                <button type="button" className="secondary-button" onClick={() => changePendingDueSelection("all")}>Select all</button>
                <button type="button" className="secondary-button" onClick={() => changePendingDueSelection("none")}>Deselect all</button>
              </div>
              <div className="activity-list compact-list">
                {checkoutAvailablePendingSettlementBills.map((bill) => {
                  const isSelected = checkoutState.pendingSettlement?.billIds.includes(bill.id) ?? false;
                  return (
                    <label key={bill.id} className="checkbox-field receivable-check-row">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={(event) => changePendingDueSelection({ billId: bill.id, checked: event.currentTarget.checked })}
                      />
                      <span>
                        <strong>{bill.billNumber}</strong> - {currency(bill.amountDue)} due
                      </span>
                    </label>
                  );
                })}
              </div>
              {!staleDues && checkoutPendingSettlementBills.length > 0 && <div className="form-grid">
                <SettlementFields previous id="previous-method" draft={checkoutState.pendingSettlement}
                  due={checkoutPendingSettlementDue} error={checkoutAttempted ? duesError : null}
                  onChange={pendingSettlement => setCheckoutState(p => p ? { ...p, pendingSettlement } : p)} />
              </div>}
            </div>
          )}
          {checkoutState && checkoutSession && checkoutSession.mode === "timed" && canEditSessionTiming && (
            <div className="form-grid">
              <label>
                <span>Session Start Time</span>
                <input
                  type="datetime-local"
                  readOnly={isHopMode}
                  value={formatDateTimeInputValue(isHopMode ? checkoutSession.startedAt : checkoutState.sessionStartedAt)}
                  onChange={(event) =>
                    setCheckoutState((previous) =>
                      previous ? { ...previous, sessionStartedAt: parseDateTimeInputValue(event.target.value) } : previous
                    )
                  }
                />
              </label>
              <label>
                <span>Session End Time</span>
                <input
                  type="datetime-local"
                  value={formatDateTimeInputValue(checkoutState.sessionEndedAt)}
                  onChange={(event) =>
                    setCheckoutState((previous) =>
                      previous ? { ...previous, sessionEndedAt: parseDateTimeInputValue(event.target.value) } : previous
                    )
                  }
                />
              </label>
            </div>
          )}
          {!isHopMode && (
            <div className="form-grid">
              <label className="checkbox-field">
                <input
                  type="checkbox"
                  checked={checkoutState.roundOffEnabled}
                  onChange={(event) =>
                    setCheckoutState((previous) =>
                      previous ? { ...previous, roundOffEnabled: event.target.checked } : previous
                    )
                  }
                />
                <span>Round off final bill to nearest rupee</span>
              </label>
            </div>
          )}
          {checkoutReplacementBill && (
            <>
              <div className="frozen-billing-banner">
                Replacing {checkoutReplacementBill.billNumber}. The original bill will be marked as incorrect and linked to the new replacement bill.
              </div>
              <div className="form-grid">
                <label className="field-span-full">
                  <span>Replacement Reason</span>
                  <input
                    value={checkoutState.replaceReason ?? ""}
                    placeholder="Explain what was wrong in the original bill"
                    onChange={(event) =>
                      setCheckoutState((previous) =>
                        previous ? { ...previous, replaceReason: event.target.value } : previous
                      )
                    }
                  />
                </label>
              </div>
              <div className="divider" />
              <div className="panel-header">
                <div>
                  <h2>Replacement Bill Items</h2>
                  <p>Session charge stays fixed. Inventory lines can be added, removed, or corrected here.</p>
                </div>
              </div>
              <div className="session-item-adder">
                <select
                  value={replacementItemForm.sellableOptionId}
                  onChange={(event) => setReplacementItemForm((previous) => ({ ...previous, sellableOptionId: event.target.value }))}
                >
                  <option value="">Select item</option>
                  {sellableInventoryOptions
                    .map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.name} - {currency(option.price)} - {getSellableOptionPickerDetail(option)}
                      </option>
                    ))}
                </select>
                <NumericInput
                  value={replacementItemForm.quantity}
                  min={1}
                  defaultValue={1}
                  onValueChange={(value) => setReplacementItemForm((previous) => ({ ...previous, quantity: value }))}
                />
                <button className="secondary-button" type="button" onClick={addItemToReplacementBill}>
                  Add Item
                </button>
              </div>
            </>
          )}
          {ltpFields.map(({ source, primary, saved, id }) => {
            const invalid = !isHopMode && checkoutAttempted && !isLtpOutcome(source.ltpOutcome);
            return (
              <div className="form-grid" key={id}>
                <div className="checkout-ltp">
                  <label htmlFor={id}>LTP Result{!primary && ` · ${source.stationNameSnapshot} · ${formatDateTime(source.startedAt)}`}</label>
                  <select
                    id={id}
                    disabled={saved}
                    aria-required="true"
                    aria-invalid={invalid}
                    aria-describedby={invalid ? `${id}-error` : undefined}
                    value={source.ltpOutcome ?? ""}
                    onChange={event => {
                      const value = event.target.value;
                      const outcome = isLtpOutcome(value) ? value : undefined;
                      setCheckoutState(previous => {
                        if (!previous) return previous;
                        if (primary) return { ...previous, ltpOutcome: outcome };
                        return { ...previous, hoppedLtpOutcomes: { ...previous.hoppedLtpOutcomes, [source.id]: outcome } };
                      });
                    }}
                  >
                    <option value="">Select LTP result</option>
                    <option value="lost">Customer lost - full bill payable</option>
                    <option value="won">Customer won - waive game charge</option>
                  </select>
                  {invalid && <span className="error-text" id={`${id}-error`} role="alert">Select the LTP result before issuing the bill.</span>}
                </div>
              </div>
            );
          })}
          {checkoutSession && (
            <>
              <div className="frozen-billing-banner">
                Billing frozen at {formatDateTime(checkoutState.sessionEndedAt ?? checkoutState.closedAt ?? now)}. Cancel to continue play. Reopening checkout recalculates time and requires a fresh customer copy.
              </div>
              <div className="divider" />
              <div className="panel-header">
                <div>
                  <h2>Add Session Consumables</h2>
                  <p>Anything added here becomes part of this session bill.</p>
                </div>
              </div>
              <div className="session-item-adder">
                <SellableInventoryPicker
                  options={sellableInventoryOptions}
                  value={sessionItemForm[checkoutSession.id]?.sellableOptionId ?? ""}
                  onChange={(optionId) =>
                    setSessionItemForm((previous) => ({
                      ...previous,
                      [checkoutSession.id]: {
                        ...previous[checkoutSession.id],
                        sellableOptionId: optionId,
                        quantity: previous[checkoutSession.id]?.quantity ?? 1,
                        sellAsPackOf: undefined
                      }
                    }))
                  }
                  getOptionDetail={(option) => getSellableOptionPickerDetail(option, checkoutSession.id)}
                  isOptionDisabled={(option) => isSellableOptionUnavailable(option, checkoutSession.id)}
                />
                {(() => {
                  const selectedOption = sellableOptionById.get(sessionItemForm[checkoutSession.id]?.sellableOptionId ?? "");
                  const selectedItem = selectedOption?.item;
                  if (!selectedOption?.isBaseItem || !selectedItem?.cigarettePack) return null;
                  const packOf = selectedItem.cigarettePack;
                  const selling = sessionItemForm[checkoutSession.id]?.sellAsPackOf;
                  return (
                    <select
                      value={selling ? "pack" : "single"}
                      onChange={(e) =>
                        setSessionItemForm((p) => ({
                          ...p,
                          [checkoutSession.id]: {
                            ...p[checkoutSession.id],
                            sellableOptionId: p[checkoutSession.id]?.sellableOptionId ?? "",
                            quantity: p[checkoutSession.id]?.quantity ?? 1,
                            sellAsPackOf: e.target.value === "pack" ? packOf.size : undefined
                          }
                        }))
                      }
                    >
                      <option value="single">Single - {currency(selectedItem.price)}</option>
                      <option value="pack">Pack of {packOf.size} - {currency(packOf.packPrice)}</option>
                    </select>
                  );
                })()}
                <NumericInput
                  value={sessionItemForm[checkoutSession.id]?.quantity ?? 1}
                  min={1}
                  defaultValue={1}
                  onValueChange={(value) =>
                    setSessionItemForm((p) => ({
                      ...p,
                      [checkoutSession.id]: {
                        ...p[checkoutSession.id],
                        sellableOptionId: p[checkoutSession.id]?.sellableOptionId ?? "",
                        quantity: value
                      }
                    }))
                  }
                />
                <button className="secondary-button" type="button" onClick={() => addItemToSession(checkoutSession.id)}>
                  Add Item
                </button>
              </div>
            </>
          )}
          {!isHopMode && <>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Description</th><th>Qty</th><th>Rate</th><th>Discount</th><th>Reason</th><th>Total</th>{checkoutState.mode === "bill_replacement" && <th>Action</th>}</tr></thead>
              <tbody>
                {checkoutLines.map((line) => {
                  const subtotal = line.quantity * line.unitPrice;
                  const discount = checkoutLineDiscounts[line.id];
                  const isLtpAutoDiscount = discount?.reason === LTP_WIN_REASON && line.type === "session_charge";
                  const lineDiscount = getDiscountAmount(subtotal, discount);
                  return (
                    <tr key={line.id}>
                      <td>{line.description}
                        {line.type === "inventory_item" && !line.comboApplicationId && (
                          <small className="muted" style={{display: "block"}}>
                            {checkoutPreview.sectionPricing.sections.find(group => group.section === checkoutPreview.sectionPricing.lines.find(saved => saved.lineId === line.id)?.section)?.label ??
                              checkoutPreview.sectionPricing.lines.find(saved => saved.lineId === line.id)?.section}
                          </small>
                        )}
                      </td>
                      <td>
                        {checkoutState.mode === "bill_replacement" && line.type === "inventory_item" && !line.comboApplicationId ? (
                          <NumericInput
                            value={line.quantity}
                            min={1}
                            defaultValue={1}
                            onValueChange={(value) => updateReplacementLineQuantity(line.id, value)}
                          />
                        ) : (
                          line.quantity
                        )}
                      </td>
                      <td>{currency(line.unitPrice)}</td>
                      <td>
                        {isLtpAutoDiscount ? (
                          <div className="muted">Auto LTP discount</div>
                        ) : (
                          <div className="discount-grid">
                            <select
                              value={discount?.type ?? "amount"}
                              onChange={(event) =>
                                setCheckoutState((p) =>
                                  p
                                    ? {
                                        ...p,
                                        lineDiscounts: {
                                          ...p.lineDiscounts,
                                          [line.id]: {
                                            type: event.target.value as DiscountType,
                                            value: p.lineDiscounts[line.id]?.value ?? 0,
                                            reason: p.lineDiscounts[line.id]?.reason ?? ""
                                          }
                                        }
                                      }
                                    : p
                                )
                              }
                            >
                              <option value="amount">Amount</option>
                              <option value="percentage">%</option>
                            </select>
                            <NumericInput
                              mode="decimal"
                              min={0}
                              value={discount?.value ?? 0}
                              onValueChange={(value) =>
                                setCheckoutState((p) =>
                                  p
                                    ? {
                                        ...p,
                                        lineDiscounts: {
                                          ...p.lineDiscounts,
                                          [line.id]: {
                                            type: p.lineDiscounts[line.id]?.type ?? "amount",
                                            value,
                                            reason: p.lineDiscounts[line.id]?.reason ?? ""
                                          }
                                        }
                                      }
                                    : p
                                )
                              }
                            />
                          </div>
                        )}
                      </td>
                      <td>
                        {isLtpAutoDiscount ? (
                          <input value="LTP win - game charge waived" disabled />
                        ) : (
                          <input
                            value={discount?.reason ?? ""}
                            placeholder="required if used"
                            onChange={(event) =>
                              setCheckoutState((p) =>
                                p
                                  ? {
                                      ...p,
                                      lineDiscounts: {
                                        ...p.lineDiscounts,
                                        [line.id]: {
                                          type: p.lineDiscounts[line.id]?.type ?? "amount",
                                          value: p.lineDiscounts[line.id]?.value ?? 0,
                                          reason: event.target.value
                                        }
                                      }
                                    }
                                  : p
                              )
                            }
                          />
                        )}
                      </td>
                      <td><strong>{currency(subtotal - lineDiscount)}</strong></td>
                      {checkoutState.mode === "bill_replacement" && (
                        <td>
                          {line.type === "inventory_item" && !line.comboApplicationId ? (
                            <button className="ghost-button danger" type="button" onClick={() => removeReplacementLine(line.id)}>
                              Remove
                            </button>
                          ) : (
                            <span className="muted">Fixed</span>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
                {checkoutPendingSettlementBills.map((bill) => (
                  <tr key={`previous-due-${bill.id}`} className="previous-due-line">
                    <td>
                      Previous due - {bill.billNumber}
                      {bill.customerName && <div className="muted">{bill.customerName}</div>}
                    </td>
                    <td>1</td>
                    <td>{currency(bill.amountDue)}</td>
                    <td><span className="muted">-</span></td>
                    <td><span className="muted">Old pending bill</span></td>
                    <td><strong className="pending-amount">{currency(bill.amountDue)}</strong></td>
                    {checkoutState.mode === "bill_replacement" && <td><span className="muted">Fixed</span></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {checkoutPreview.sectionPricing.version === 2 && checkoutLines.some(line => line.type === "combo_package" &&
            !checkoutPreview.sectionPricing.lines.find(saved => saved.lineId === line.id)?.allocations?.length) &&
            <p role="status">A combo has no reliable standalone price breakdown. Its charge is under Other for admin review.</p>}
          {!isHopMode && <FrameCheckoutReconciliation sessions={appData.sessions}
            sourceSessionIds={[...(checkoutState.sessionId ? [checkoutState.sessionId] : []), ...(checkoutState.hoppedSessionIds ?? [])]}
            lines={checkoutLines} priced={checkoutPreview} />}
          {!isHopMode && checkoutState.mode === "bill_replacement" && <DraftReceiptPreview business={appData.businessProfile} priced={checkoutPreview}
            customerName={checkoutState.customerName} roundOffEnabled={checkoutState.roundOffEnabled} />}
          {checkoutPreview.sectionPricing.sections.map(({section, label, subtotal, total}) => {
            const discount = checkoutState.sectionDiscounts?.[section] ?? {type: "amount" as const, value: 0, reason: ""};
            const changeDiscount = (patch: Partial<typeof discount>) => setCheckoutState(previous => previous && ({
              ...previous,
              sectionDiscounts: {...previous.sectionDiscounts, [section]: {...discount, ...patch}}
            }));
            return (
              <fieldset key={section}>
                <legend>{label ?? section} · {currency(subtotal)} subtotal · {currency(total)} net</legend>
                <div className="form-grid three-columns">
                  <label>{label ?? section} Discount Type
                    <select value={discount.type} onChange={event => changeDiscount({type: event.target.value as DiscountType})}>
                      <option value="amount">Amount</option>
                      <option value="percentage">%</option>
                    </select>
                  </label>
                  <label>{label ?? section} Discount Value
                    <NumericInput mode="decimal" min={0} value={discount.value}
                      onValueChange={value => changeDiscount({value})} />
                  </label>
                  <label>{label ?? section} Discount Reason
                    <input value={discount.reason} onChange={event => changeDiscount({reason: event.target.value})} />
                  </label>
                </div>
              </fieldset>
            );
          })}
          <div className="form-grid three-columns">
            <label><span>Bill Discount Type</span><select value={checkoutState.billDiscount?.type ?? "amount"} onChange={(event) => setCheckoutState((p) => p ? { ...p, billDiscount: { type: event.target.value as DiscountType, value: p.billDiscount?.value ?? 0, reason: p.billDiscount?.reason ?? "" } } : p)}><option value="amount">Amount</option><option value="percentage">%</option></select></label>
            <label><span>Bill Discount Value</span><NumericInput mode="decimal" min={0} value={checkoutState.billDiscount?.value ?? 0} onValueChange={(value) => setCheckoutState((p) => p ? { ...p, billDiscount: { type: p.billDiscount?.type ?? "amount", value, reason: p.billDiscount?.reason ?? "" } } : p)} /></label>
            <label><span>Bill Discount Reason</span><input value={checkoutState.billDiscount?.reason ?? ""} onChange={(event) => setCheckoutState((p) => p ? { ...p, billDiscount: { type: p.billDiscount?.type ?? "amount", value: p.billDiscount?.value ?? 0, reason: event.target.value } } : p)} /></label>
          </div>
          <div className="checkout-summary">
            <div><span className="muted">Subtotal</span><strong>{checkoutSummaryCurrency(checkoutPreview.subtotal)}</strong></div>
            <div><span className="muted">Line Discounts</span><strong>{checkoutSummaryCurrency(checkoutPreview.lineDiscountAmount)}</strong></div>
            <div><span className="muted">Section Discounts</span><strong>{checkoutSummaryCurrency(checkoutPreview.sectionAmount)}</strong></div>
            <div><span className="muted">Bill Discount</span><strong>{checkoutSummaryCurrency(checkoutPreview.wholeAmount)}</strong></div>
            <div><span className="muted">Before round-off</span><strong>{currency(billPriceDisclosure(checkoutPreview.total, checkoutPreview.roundOffAmount).beforeRoundPaise / 100)}</strong></div>
            <div><span className="muted">Round Off</span><strong>{currency(billPriceDisclosure(checkoutPreview.total, checkoutPreview.roundOffAmount).roundOffPaise / 100)}</strong></div>
            <div><span className="muted">Total</span><strong>{checkoutSummaryCurrency(checkoutPreview.total)}</strong></div>
            {checkoutState.paymentMode === "split" && (
              <>
                <div><span className="muted">Cash</span><strong>{checkoutSummaryCurrency(checkoutState.splitCashAmount)}</strong></div>
                <div><span className="muted">UPI</span><strong>{checkoutSummaryCurrency(checkoutState.splitUpiAmount)}</strong></div>
              </>
            )}
            {checkoutState.paymentMode === "deferred" && (
              <>
                <div><span className="muted">Collecting Now</span><strong>{checkoutSummaryCurrency(checkoutState.collectAmount)}</strong></div>
                <div><span className="muted pending-amount">Amount Due Later</span><strong className="pending-amount">{checkoutSummaryCurrency(Math.max(0, checkoutPreview.total - checkoutState.collectAmount))}</strong></div>
              </>
            )}
          {checkoutPendingSettlementAmount > 0 && (
              <div>
                <span className="muted">Selected previous dues</span>
                <strong className="pending-amount">{currency(checkoutPendingSettlementAmount)}</strong>
              </div>
            )}
            {checkoutPendingSettlementAmount > 0 && (
              <div>
                <span className="muted">Total Payable Today</span>
                <strong>{currency((checkoutState.paymentMode === "deferred" ? checkoutState.collectAmount : checkoutPreview.total) + checkoutPendingSettlementAmount)}</strong>
              </div>
            )}
          </div>
          </>}
          {check && <CustomerCheck key={check.copy.billId} check={check} confirm={confirmCheck} />}
          {!isHopMode && <div className="form-grid">
            <PaymentMethod id="checkout-method" label="Payment Mode" value={checkoutState.paymentMode}
              allowDeferred={checkoutState.mode !== "bill_replacement"}
              error={checkoutAttempted && paymentField === "checkout-method" ? paymentError : null}
              onChange={paymentMode => setCheckoutState(p => p ? { ...p, ...blankPayment, paymentMode } : p)} />
            <div>
              <span>Amount payable</span>
              <strong style={{display: "block"}}>{currency(checkoutPreview.total + checkoutPendingSettlementAmount)}</strong>
            </div>
          </div>}
          {!isHopMode && checkoutState.paymentMode === "deferred" && (
            <div className="form-grid">
              <label>
                <span>Collect Upfront (optional)</span>
                <PaymentAmount id="upfront-amount" error={checkoutAttempted && paymentField === "upfront-amount" ? paymentError : null}
                  value={checkoutState.collectAmount} onValueChange={(value) => setCheckoutState((p) => p ? { ...p, collectAmount: value } : p)} />
              </label>
              {upfront && <PaymentMethod id="upfront-method" label="Upfront Mode" value={checkoutState.collectMode}
                error={checkoutAttempted && paymentField === "upfront-method" ? paymentError : null}
                onChange={mode => setCheckoutState(p => p ? { ...p, collectMode: mode as CollectionMode,
                  splitCashAmount: 0, splitUpiAmount: 0 } : p)} />}
            </div>
          )}
          {!isHopMode && (checkoutState.paymentMode === "split" || (upfront && checkoutState.collectMode === "split")) && (
            <div className="form-grid">
              <label>
                <span>Cash Amount</span>
                <PaymentAmount id="split-cash" error={checkoutAttempted && paymentField === "split-cash" ? paymentError : null}
                  value={checkoutState.splitCashAmount} onValueChange={(value) => setCheckoutState((p) => p ? { ...p, splitCashAmount: value, splitUpiAmount: Number.isNaN(p.splitUpiAmount) ? NaN : splitRemainder(upfront ? p.collectAmount : checkoutPreview.total, value) } : p)} />
              </label>
              <label>
                <span>UPI Amount</span>
                <PaymentAmount id="split-upi" error={checkoutAttempted && paymentField === "split-upi" ? paymentError : null}
                  value={checkoutState.splitUpiAmount} onValueChange={(value) => setCheckoutState((p) => p ? { ...p, splitUpiAmount: value, splitCashAmount: Number.isNaN(p.splitCashAmount) ? NaN : splitRemainder(upfront ? p.collectAmount : checkoutPreview.total, value) } : p)} />
              </label>
            </div>
          )}
          {!posCheckout && checkoutSubmissionError && (
            <div className="form-error" role="alert">
              {checkoutSubmissionError}
            </div>
          )}
          {checkoutRetryableHopMutation && (
            <div className="inline-sync-warning">
              The previous hop attempt was not confirmed. No further retries will run automatically.
            </div>
          )}
          {checkoutHasPendingOperational && (
            <div className="inline-sync-warning" role="status">Pending live changes are still syncing. Billing will unlock after sync completes.</div>
          )}
          <div className={posCheckout ? "button-row pos-dialog-actions" : "button-row"}>
            {checkoutOwnerBlocked && (
              <div className="form-error" id="checkout-owner-warning" role="alert" tabIndex={-1}>{checkoutOwnerWarning}</div>
            )}
            {!isHopMode && !checkoutOwnerBlocked && checkoutAttempted && missingLtp && (
              <strong className="error-text">LTP result required</strong>
            )}
            {!isHopMode && ltpFields.length > 0 && checkoutPreview.isZeroTotal && !missingLtp && (
              <span className="error-text" role="status">No billable items. Add a charge before issuing the bill.</span>
            )}
            {posCheckout && checkoutSubmissionError && (
              <div className="form-error" role="alert">{checkoutSubmissionError}</div>
            )}
            {posCheckout && (
              <div className="pos-checkout-total" aria-live="polite">
                {isHopMode ? <strong>Carry forward · No payment</strong> : <>
                  <span>{checkoutState.paymentMode === "deferred" ? "Collect now" : "Payable"}</span>
                  <strong>{currency((checkoutState.paymentMode === "deferred" ? checkoutState.collectAmount : checkoutPreview.total) + checkoutPendingSettlementAmount)}</strong>
                </>}
              </div>
            )}
            <button className="secondary-button" type="button" onClick={() => {
              if (checkoutRetryableHopMutation?.hopRevision) {
                setCheckoutState(null);
                return;
              }
              if (checkoutRetryableHopMutation) {
                discardOperationalMutation(checkoutRetryableHopMutation.id);
                setCheckoutSubmissionError("");
                setIsHopMode(false);
                setRemoteError("");
                return;
              }
              if (checkoutSession?.closeDisposition === "hopped") {
                returnToStartNextGame();
              } else {
                setCheckoutState(null);
                setIsHopMode(false);
                setReplacementItemForm({ sellableOptionId: "", quantity: 1 });
              }
            }}>
              {checkoutRetryableHopMutation?.hopRevision ? "Close" : checkoutRetryableHopMutation
                ? "Cancel Hop & Bill"
                : checkoutSession?.closeDisposition === "hopped"
                  ? "Start New Game Instead"
                  : "Cancel"}
            </button>
            {needsCheck && <>
              {check?.confirmed && <span role="status">Customer copy confirmed</span>}
              <button type="button" className="secondary-button" onClick={printCustomerCheck}
                disabled={Boolean(blockingActionLabel) || checkoutHasPendingOperational || check?.delivery === "sending" ||
                  (checkoutPreview.isZeroTotal && !missingLtp)}>
                {check ? "Reprint Customer Copy" : "Print Customer Copy"}
              </button>
            </>}
            {isHopMode ? (
              <button
                className="primary-button"
                type="button"
                onClick={() => void runBlockingAction("Closing session for game hop...", hopSession)}
                disabled={(remoteSaving && !hostedOrders) || Boolean(blockingActionLabel) || checkoutHasPendingOperational}
              >
                {checkoutRetryableHopMutation ? "Retry Game Hop" : checkoutSession && requiresLtpResult(checkoutSession) ? "Save Result & Hop" : "Confirm Game Hop"}
              </button>
            ) : (
              <button
                className="primary-button"
                type="button"
                onClick={() => void submitCheckout()}
                disabled={(needsCheck && !check?.confirmed) || (remoteSaving && !hostedOrders) || Boolean(blockingActionLabel) || (checkoutPreview.isZeroTotal && !missingLtp) || checkoutHasPendingOperational}
                title={
                  checkoutHasPendingOperational
                    ? "Pending live changes are still syncing"
                    : checkoutPreview.isZeroTotal && !missingLtp
                      ? "Bill total is Rs 0 - add items or remove discounts"
                      : undefined
                }
              >
                {checkoutState.mode === "bill_replacement" ? "Issue Replacement Bill" : "Issue Final Bill"}
              </button>
            )}
          </div>
        </Modal>
      )}
      {ownPasswordDraft && (
        <Modal title="Change Your Password" onClose={() => { setOwnPasswordDraft(null); setOwnPasswordError(""); }}>
          <form className="form-grid" onSubmit={handleChangeOwnPassword}>
            <label className="field-span-full">
              <span>New Password</span>
              <input
                type="password"
                required
                value={ownPasswordDraft.password}
                onChange={(event) => setOwnPasswordDraft({ ...ownPasswordDraft, password: event.target.value })}
              />
            </label>
            <label className="field-span-full">
              <span>Confirm Password</span>
              <input
                type="password"
                required
                value={ownPasswordDraft.confirm}
                onChange={(event) => setOwnPasswordDraft({ ...ownPasswordDraft, confirm: event.target.value })}
              />
            </label>
            {ownPasswordError && <div className="error-text field-span-full">{ownPasswordError}</div>}
            <div className="button-row field-span-full">
              <button className="secondary-button" type="button" onClick={() => { setOwnPasswordDraft(null); setOwnPasswordError(""); }}>
                Cancel
              </button>
              <button className="primary-button" type="submit">
                Update Password
              </button>
            </div>
          </form>
        </Modal>
      )}
      {settlementDraft && (() => {
        const settlementBillIds = settlementDraft.billIds?.length ? settlementDraft.billIds : settlementDraft.billId ? [settlementDraft.billId] : [];
        const pendingBillsToSettle = settlementBillIds
          .map((billId) => appData.bills.find((b) => b.id === billId))
          .filter((bill): bill is Bill => Boolean(bill && bill.status === "pending" && bill.amountDue > 0));
        if (!pendingBillsToSettle.length || pendingBillsToSettle.length !== settlementBillIds.length) {
          return <Modal title="Pending bills changed" onClose={() => setSettlementDraft(null)}>
            <p role="alert" className="error-text">Review the outstanding bills and select them again.</p>
            <button type="button" className="secondary-button" onClick={() => setSettlementDraft(null)}>Close</button>
          </Modal>;
        }
        const settlementDue = getSettlementDue(pendingBillsToSettle);
        const settlementPaid = sumBy(pendingBillsToSettle, (bill) => bill.amountPaid);
        const settlementBillValue = sumBy(pendingBillsToSettle, (bill) => bill.total);
        const settlementTitle = pendingBillsToSettle.length === 1
          ? `Settle Bill - ${pendingBillsToSettle[0].billNumber}`
          : `Settle ${pendingBillsToSettle.length} Pending Bills`;
        const settlementPreview = computeReceivableSettlement(pendingBillsToSettle, settlementDraft, billBusinessDates, backendConfigured && BACKEND_FEATURE_FLAGS.financialRpcV2);
        return (
          <Modal title={settlementTitle} onClose={() => setSettlementDraft(null)}>
            <div className="form-grid">
              <div className="field-span-full checkout-summary">
                <div><span className="muted">Bill Value</span><strong>{currency(settlementBillValue)}</strong></div>
                <div><span className="muted">Already Paid</span><strong>{currency(settlementPaid)}</strong></div>
                <div><span className="muted pending-amount">Selected Due</span><strong className="pending-amount">{currency(settlementDue)}</strong></div>
              </div>
              {pendingBillsToSettle.length > 1 && (
                <div className="field-span-full activity-list compact-list">
                  {pendingBillsToSettle.map((bill) => (
                    <div key={bill.id} className="activity-row">
                      <strong>{bill.billNumber}</strong>
                      <span className="pending-amount">{currency(bill.amountDue)} due</span>
                    </div>
                  ))}
                </div>
              )}
              <SettlementFields id="settlement-method" draft={settlementDraft} due={settlementDue}
                error={settlementAttempted ? settlementPreview.error : null} onChange={setSettlementDraft} />
            </div>
            <div className="button-row">
              <button className="secondary-button" type="button" onClick={() => setSettlementDraft(null)}>Cancel</button>
              <button
                className="primary-button"
                type="button"
                onClick={async () => {
                  if (collecting.current) return;
                  setSettlementAttempted(true);
                  if (settlementPreview.error) {
                    focusPaymentField(settlementField("settlement-method", settlementDraft));
                    return;
                  }
                  collecting.current = true;
                  setSettling(true);
                  try {
                    if (await settlePayment(settlementDraft)) setSettlementDraft(null);
                  } finally {
                    collecting.current = false;
                    setSettling(false);
                  }
                }}
                disabled={settling}
              >
                Confirm Settlement
              </button>
            </div>
          </Modal>
        );
      })()}
      {voidPendingDraft && (() => {
        const pendingBill = appData.bills.find((b) => b.id === voidPendingDraft.billId);
        if (!pendingBill) return null;
        return (
          <Modal title={`Write Off Bad Debt - ${pendingBill.billNumber}`} onClose={() => setVoidPendingDraft(null)}>
            <div className="form-grid">
              <div className="field-span-full checkout-summary">
                <div><span className="muted pending-amount">Amount to Write Off</span><strong className="pending-amount">{currency(pendingBill.amountDue)}</strong></div>
              </div>
              <label className="field-span-full">
                <span>Reason</span>
                <input
                  value={voidPendingDraft.reason}
                  placeholder="Reason for writing off this debt"
                  onChange={(event) => setVoidPendingDraft((p) => p ? { ...p, reason: event.target.value } : p)}
                />
              </label>
            </div>
            <div className="button-row">
              <button className="secondary-button" type="button" onClick={() => setVoidPendingDraft(null)}>Cancel</button>
              <button
                className="danger-button"
                type="button"
                onClick={() => {
                  void voidPendingBill(voidPendingDraft).then((saved) => {
                    if (saved) setVoidPendingDraft(null);
                  });
                }}
                disabled={!voidPendingDraft.reason.trim()}
              >
                Write Off
              </button>
            </div>
          </Modal>
        );
      })()}
      {voidPendingGroupDraft && (() => {
        const pendingBillsToVoid = voidPendingGroupDraft.billIds
          .map((billId) => appData.bills.find((b) => b.id === billId))
          .filter((bill): bill is Bill => Boolean(bill && bill.status === "pending"));
        if (pendingBillsToVoid.length === 0) return null;
        const amountToWriteOff = sumBy(pendingBillsToVoid, (bill) => bill.amountDue);
        return (
          <Modal title={`Write Off ${pendingBillsToVoid.length} Pending Bill${pendingBillsToVoid.length !== 1 ? "s" : ""}`} onClose={() => setVoidPendingGroupDraft(null)}>
            <div className="form-grid">
              <div className="field-span-full checkout-summary">
                <div><span className="muted">Customer</span><strong>{voidPendingGroupDraft.customerLabel}</strong></div>
                <div><span className="muted pending-amount">Amount to Write Off</span><strong className="pending-amount">{currency(amountToWriteOff)}</strong></div>
              </div>
              <div className="field-span-full activity-list compact-list">
                {pendingBillsToVoid.map((bill) => (
                  <div key={bill.id} className="activity-row">
                    <strong>{bill.billNumber}</strong>
                    <span className="pending-amount">{currency(bill.amountDue)} due</span>
                  </div>
                ))}
              </div>
              <label className="field-span-full">
                <span>Reason</span>
                <input
                  value={voidPendingGroupDraft.reason}
                  placeholder="Reason for writing off this debt"
                  onChange={(event) => setVoidPendingGroupDraft((p) => p ? { ...p, reason: event.target.value } : p)}
                />
              </label>
            </div>
            <div className="button-row">
              <button className="secondary-button" type="button" onClick={() => setVoidPendingGroupDraft(null)}>Cancel</button>
              <button
                className="danger-button"
                type="button"
                onClick={() => {
                  void voidPendingBills(voidPendingGroupDraft).then((saved) => {
                    if (saved) setVoidPendingGroupDraft(null);
                  });
                }}
                disabled={!voidPendingGroupDraft.reason.trim()}
              >
                Write Off Selected
              </button>
            </div>
          </Modal>
        );
      })()}
      {voidRefundDraft && (() => {
        const targetBill = appData.bills.find((bill) => bill.id === voidRefundDraft.billId);
        if (!targetBill || targetBill.status !== "issued") return null;
        const isRefund = voidRefundDraft.action === "refund";
        return (
          <Modal title={`Void or Refund - ${targetBill.billNumber}`} onClose={() => setVoidRefundDraft(null)}>
            <div className="form-grid">
              <div className="field-span-full checkout-summary">
                <div><span className="muted">Bill Total</span><strong>{currency(targetBill.total)}</strong></div>
                <div><span className="muted">Paid</span><strong>{currency(targetBill.amountPaid)}</strong></div>
              </div>
              <label>
                <span>Action</span>
                <select
                  aria-label="Void or refund action"
                  value={voidRefundDraft.action}
                  onChange={(event) => setVoidRefundDraft((draft) => draft ? { ...draft, action: event.target.value as "void" | "refund" } : draft)}
                >
                  <option value="void">Void</option>
                  <option value="refund">Refund</option>
                </select>
              </label>
              <label className="field-span-full">
                <span>Reason</span>
                <input
                  value={voidRefundDraft.reason}
                  placeholder={`Reason for ${isRefund ? "refunding" : "voiding"} this bill`}
                  onChange={(event) => setVoidRefundDraft((draft) => draft ? { ...draft, reason: event.target.value } : draft)}
                />
              </label>
            </div>
            <div className="button-row">
              <button className="secondary-button" type="button" onClick={() => setVoidRefundDraft(null)}>Cancel</button>
              <button
                className="danger-button"
                type="button"
                onClick={() => {
                  void submitVoidOrRefundBill().then((saved) => {
                    if (saved) setVoidRefundDraft(null);
                  });
                }}
                disabled={!voidRefundDraft.reason.trim()}
              >
                Confirm {isRefund ? "Refund" : "Void"}
              </button>
            </div>
          </Modal>
        );
      })()}
      {pendingWarningDraft && (
        <Modal title="Outstanding Pending Bills" onClose={() => setPendingWarningDraft(null)}>
          <p>
            <strong>{pendingWarningDraft.customerLabel}</strong> has {pendingWarningDraft.pendingBills.length} pending bill{pendingWarningDraft.pendingBills.length !== 1 ? "s" : ""} with an outstanding balance of{" "}
            <strong className="pending-amount">{currency(sumBy(pendingWarningDraft.pendingBills, (bill) => bill.amountDue))}</strong>:
          </p>
          <div className="activity-list" style={{ marginBottom: "1rem" }}>
            {pendingWarningDraft.pendingBills.map((b) => (
              <div key={b.id} className="activity-row">
                <strong>{b.billNumber}</strong>
                <span className="pending-amount">{currency(b.amountDue)} due</span>
              </div>
            ))}
          </div>
          <div className="button-row">
            <button
              className="secondary-button"
              type="button"
              onClick={viewPendingBillsForWarning}
            >
              View Bills
            </button>
            <button
              className="primary-button"
              type="button"
              onClick={() => {
                const { intent } = pendingWarningDraft;
                setPendingWarningDraft(null);
                if (intent.type === "session") {
                  doStartSessionDirect(intent.draftValue);
                } else {
                  doCommitTabDirect(intent.draftValue, intent.options);
                }
              }}
            >
              Continue Anyway
            </button>
          </div>
        </Modal>
      )}
      {blockingActionLabel && <LoadingOverlay label={blockingActionLabel} />}
    </div>
  );
}
