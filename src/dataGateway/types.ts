import type { SessionComboReceipt } from "./sessionComboReceipt";
import type { InventoryTaxAssignment } from "../taxCatalog";
import type { RemoteAppDataSnapshot, SaveRemoteTelemetryOptions } from "../backend";
import type { ApplyCustomerTabComboPayload, OperationalMutation } from "../operationalSync";
import type {
  AppData,
  AuditLog,
  Bill,
  BusinessProfile,
  ComboPackage,
  Customer,
  CustomerTab,
  Expense,
  ExpenseTemplate,
  ExpenseTemplateOverride,
  InventoryItem,
  Payment,
  PricingRule,
  Session,
  Station,
  StockMovement
} from "../types";

export interface OperationalRpcCommitResult {
  confirmedRejection?: import("./sessionRejectionReceipt").SessionRejectionReceipt;
  frameCommit?: import("./frameReceipt").FrameReceipt;
  startedSessionRevision?: string;
  sessionComboCommit?: SessionComboReceipt;
  confirmedTemplate?: ExpenseTemplate;
  currentTemplate?: ExpenseTemplate | null;
  tabComboCommit?: { before: string; after: string; requiresCoherentRead?: boolean; applied: ApplyCustomerTabComboPayload };
  savedCombo?: ComboPackage;
  editedCatalogItem?: InventoryItem;
  canonicalChange?: Partial<Pick<AppData, "sessions" | "sessionPauseLogs" | "customerTabs" | "auditLogs" | "stockMovements">>;
  mutationId: string;
  rpcName: string;
  organizationId: string;
  entityType: OperationalMutation["entityType"];
  entityId: string;
  eventId?: string;
  serverTime?: string;
  appStateVersion?: number;
  serverDurationMs?: number;
  changedRows?: Record<string, unknown>;
  raw?: unknown;
}

export type FinancialCheckoutMode = "session" | "customer_tab" | "bill_replacement";
export type FinancialCheckoutEntityType = "session" | "customer_tab" | "bill";

export interface FinancialCheckoutPatch {
  mutationId: string;
  mode: FinancialCheckoutMode;
  entityType: FinancialCheckoutEntityType;
  entityId: string;
  userId: string;
  createdAt: string;
  baseAppStateVersion: number;
  bill: Bill;
  bills: Bill[];
  payments: Payment[];
  stockMovements: StockMovement[];
  auditLogs: AuditLog[];
  customers: Customer[];
  sessions: Session[];
  customerTabs: CustomerTab[];
  inventoryItems: InventoryItem[];
  sourceSessionIds?: string[];
  sourceCustomerTabIds?: string[];
  settlementExpectations?: Array<{
    billId: string;
    expectedStatus: Bill["status"];
    expectedAmountDue: number;
    intendedAmountDue: number;
    settlementAmount: number;
  }>;
  inventoryExpectations?: Array<{
    itemId: string;
    expectedStockQty: number;
    intendedStockQty: number;
    delta: number;
  }>;
}

export interface FinancialCheckoutCommitResult {
  mutationId: string;
  rpcName: string;
  organizationId: string;
  entityType: FinancialCheckoutPatch["entityType"];
  entityId: string;
  billId: string;
  billNumber?: string;
  appStateVersion?: number;
  eventId?: string;
  serverTime?: string;
  serverDurationMs?: number;
  changedRows?: Record<string, unknown>;
  canonicalBill?: Bill;
  canonicalPayments?: Payment[];
  raw?: unknown;
}

export type FinancialAdjustmentKind = "settlePendingBills" | "writeOffPendingBills" | "voidBill" | "refundBill";

export interface FinancialAdjustmentPatch {
  mutationId: string;
  kind: FinancialAdjustmentKind;
  entityType: "bill" | "bill_group";
  entityId: string;
  userId: string;
  createdAt: string;
  baseAppStateVersion: number;
  bills: Bill[];
  payments: Payment[];
  stockMovements: StockMovement[];
  auditLogs: AuditLog[];
  inventoryItems: InventoryItem[];
  billExpectations?: Array<{
    billId: string;
    expectedStatus: Bill["status"];
    expectedAmountPaid: number;
    expectedAmountDue: number;
  }>;
  inventoryExpectations?: Array<{
    itemId: string;
    expectedStockQty: number;
    intendedStockQty: number;
    delta: number;
  }>;
}

export interface FinancialAdjustmentCommitResult {
  mutationId: string;
  rpcName: string;
  organizationId: string;
  kind: FinancialAdjustmentKind;
  entityType: FinancialAdjustmentPatch["entityType"];
  entityId: string;
  appStateVersion?: number;
  eventId?: string;
  serverTime?: string;
  serverDurationMs?: number;
  changedRows?: Record<string, unknown>;
  raw?: unknown;
}

export interface AdminDataChangePatch {
  taxAssignment?: InventoryTaxAssignment;
  mutationId: string;
  entityType: "admin_data";
  entityId: string;
  userId: string;
  createdAt: string;
  baseAppStateVersion: number;
  inventoryCategories?: string[];
  inventoryItems: Array<InventoryItem & { expectedStockQty?: number }>;
  inventoryItemIdsToDelete: string[];
  combos: ComboPackage[];
  comboIdsToDelete: string[];
  stockMovements: StockMovement[];
  auditLogs: AuditLog[];
  expenses: Expense[];
  expenseIdsToDelete: string[];
  expenseTemplates: ExpenseTemplate[];
  expenseTemplateIdsToDelete: string[];
  expenseTemplateOverrides: ExpenseTemplateOverride[];
  expenseTemplateOverrideIdsToDelete: string[];
  stations: Station[];
  stationIdsToDelete: string[];
  pricingRules: PricingRule[];
  pricingRuleIdsToDelete: string[];
  customers: Customer[];
  customerIdsToDelete: string[];
  businessProfile?: BusinessProfile;
}

export interface AdminDataChangeCommitResult {
  mutationId: string;
  rpcName: string;
  organizationId: string;
  entityType: AdminDataChangePatch["entityType"];
  entityId: string;
  appStateVersion?: number;
  eventId?: string;
  serverTime?: string;
  serverDurationMs?: number;
  changedRows?: Record<string, unknown>;
  raw?: unknown;
}

export interface RemoteDataGateway {
  loadAppDataSnapshot(): Promise<RemoteAppDataSnapshot>;
  saveAppData(
    appData: AppData,
    activeUserId: string,
    expectedVersion: number,
    telemetryOptions?: SaveRemoteTelemetryOptions
  ): Promise<number>;
  retainConfirmedFinancialRows?(organizationId: string, rows: Pick<AppData, "bills" | "payments"> & Partial<Pick<AppData, "sessions" | "customerTabs" | "sessionPauseLogs">>): void;
  subscribeToRegisterWake?(org: string): () => void;
  reconcilePeerFloor?(org: string, digest: string | null, signal: AbortSignal): Promise<{digest: string; floor?: Pick<AppData, "sessions" | "sessionPauseLogs" | "customerTabs">} | undefined>;
  reconcileRecurringReport?(org: string, signal: AbortSignal): Promise<Pick<AppData, "expenseTemplates" | "expenseTemplateOverrides"> | undefined>;
  getRecurringExpenseData?(org: string | undefined): Pick<AppData, "expenseTemplates" | "expenseTemplateOverrides"> | undefined;
  refreshExpenseTemplate?(organizationId: string, id: string): Promise<ExpenseTemplate | null>;
  commitOperationalMutation?(mutation: OperationalMutation): Promise<OperationalRpcCommitResult>;
  commitFinancialCheckout?(patch: FinancialCheckoutPatch, origin?: { organizationId: string; userId: string }): Promise<FinancialCheckoutCommitResult>;
  commitFinancialAdjustment?(patch: FinancialAdjustmentPatch, origin?: { organizationId: string; userId: string }): Promise<FinancialAdjustmentCommitResult>;
  commitAdminDataChange?(patch: AdminDataChangePatch): Promise<AdminDataChangeCommitResult>;
  subscribeToAppData(onChange: (snapshot: RemoteAppDataSnapshot) => void, onError?: (error: Error) => void): () => void;
}
