export const transactionProfileEnabled = import.meta.env.VITE_BACKEND_TRANSACTION_PROFILE?.trim() === "f13.1";

export interface BackendFeatureFlags {
  normalizedBootstrap: boolean;
  normalizedConfigReads: boolean;
  normalizedCatalogReads: boolean;
  normalizedComboReads: boolean;
  normalizedLiveReads: boolean;
  normalizedCustomerSearchReads: boolean;
  normalizedReportReads: boolean;
  analyticsSummaryReads: boolean;
  inventoryReportReads: boolean;
  normalizedBillHistoryReads: boolean;
  normalizedRealtime: boolean;
  rpcOperationalWrites: boolean;
  rpcFinancialWrites: boolean;
  financialRpcV2: boolean;
  normalizedGameHop: boolean;
  normalizedSessionRejection: boolean;
  normalizedCatalogEdit: boolean;
  normalizedComboAvailability: boolean;
  normalizedComboDefinition: boolean;
  normalizedOneOffExpenses: boolean;
  normalizedExpenseTemplates: boolean;
  normalizedInventoryCreation: boolean;
  normalizedInventoryAvailability: boolean;
  normalizedStockMovement: boolean;
  normalizedTabRejection: boolean;
  activityFeed: boolean;
}

export const DEFAULT_BACKEND_FEATURE_FLAGS: BackendFeatureFlags = Object.freeze({
  normalizedBootstrap: false,
  normalizedConfigReads: false,
  normalizedCatalogReads: false,
  normalizedComboReads: false,
  normalizedLiveReads: false,
  normalizedCustomerSearchReads: false,
  normalizedReportReads: false,
  analyticsSummaryReads: false,
  inventoryReportReads: false,
  normalizedBillHistoryReads: false,
  normalizedRealtime: false,
  rpcOperationalWrites: false,
  rpcFinancialWrites: false,
  financialRpcV2: false,
  normalizedGameHop: false,
  normalizedSessionRejection: false,
  normalizedCatalogEdit: false,
  normalizedComboAvailability: false,
  normalizedComboDefinition: false,
  normalizedOneOffExpenses: false,
  normalizedExpenseTemplates: false,
  normalizedInventoryCreation: false,
  normalizedInventoryAvailability: false,
  normalizedStockMovement: false,
  normalizedTabRejection: false,
  activityFeed: false
});

type BackendFeatureFlagKey = keyof BackendFeatureFlags;

const ENV_FLAG_NAMES: Record<BackendFeatureFlagKey, keyof ImportMetaEnv> = {
  normalizedBootstrap: "VITE_BACKEND_NORMALIZED_BOOTSTRAP",
  normalizedConfigReads: "VITE_BACKEND_NORMALIZED_CONFIG_READS",
  normalizedCatalogReads: "VITE_BACKEND_NORMALIZED_CATALOG_READS",
  normalizedComboReads: "VITE_BACKEND_NORMALIZED_COMBO_READS",
  normalizedLiveReads: "VITE_BACKEND_NORMALIZED_LIVE_READS",
  normalizedCustomerSearchReads: "VITE_BACKEND_NORMALIZED_CUSTOMER_SEARCH_READS",
  normalizedReportReads: "VITE_BACKEND_NORMALIZED_REPORT_READS",
  analyticsSummaryReads: "VITE_BACKEND_ANALYTICS_SUMMARY_READS",
  inventoryReportReads: "VITE_BACKEND_INVENTORY_REPORT_READS",
  normalizedBillHistoryReads: "VITE_BACKEND_NORMALIZED_BILL_HISTORY_READS",
  normalizedRealtime: "VITE_BACKEND_NORMALIZED_REALTIME",
  rpcOperationalWrites: "VITE_BACKEND_RPC_OPERATIONAL_WRITES",
  rpcFinancialWrites: "VITE_BACKEND_RPC_FINANCIAL_WRITES",
  financialRpcV2: "VITE_BACKEND_FINANCIAL_RPC_V2",
  normalizedGameHop: "VITE_BACKEND_NORMALIZED_GAME_HOP",
  normalizedSessionRejection: "VITE_BACKEND_NORMALIZED_SESSION_REJECTION",
  normalizedCatalogEdit: "VITE_BACKEND_NORMALIZED_CATALOG_EDIT",
  normalizedComboAvailability: "VITE_BACKEND_NORMALIZED_COMBO_AVAILABILITY",
  normalizedComboDefinition: "VITE_BACKEND_NORMALIZED_COMBO_DEFINITION",
  normalizedOneOffExpenses: "VITE_BACKEND_NORMALIZED_ONE_OFF_EXPENSES",
  normalizedExpenseTemplates: "VITE_BACKEND_NORMALIZED_EXPENSE_TEMPLATES",
  normalizedInventoryCreation: "VITE_BACKEND_NORMALIZED_INVENTORY_CREATION",
  normalizedInventoryAvailability: "VITE_BACKEND_NORMALIZED_INVENTORY_AVAILABILITY",
  normalizedStockMovement: "VITE_BACKEND_NORMALIZED_STOCK_MOVEMENT",
  normalizedTabRejection: "VITE_BACKEND_NORMALIZED_TAB_REJECTION",
  activityFeed: "VITE_BACKEND_ACTIVITY_FEED"
};

function parseBooleanFlag(value: string | undefined): boolean {
  if (!value) {
    return false;
  }
  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

export function resolveBackendFeatureFlags(
  overrides: Partial<BackendFeatureFlags> = {},
  env: Partial<Record<keyof ImportMetaEnv, string | undefined>> = import.meta.env
): BackendFeatureFlags {
  const resolved = { ...DEFAULT_BACKEND_FEATURE_FLAGS };
  (Object.keys(ENV_FLAG_NAMES) as BackendFeatureFlagKey[]).forEach((key) => {
    resolved[key] = parseBooleanFlag(env[ENV_FLAG_NAMES[key]]);
  });
  const merged = {
    ...resolved,
    ...overrides
  };
  // One explicit build profile prevents partial activation of dependent routes.
  const profile = env.VITE_BACKEND_TRANSACTION_PROFILE?.trim();
  if (profile && profile !== "f13.1") throw new Error("Unknown backend transaction profile.");
  if (profile === "f13.1") {
    merged.normalizedGameHop = true;
    merged.normalizedSessionRejection = true;
    merged.normalizedTabRejection = true;
    merged.normalizedCatalogReads = true;
    merged.normalizedComboReads = true;
    merged.normalizedCatalogEdit = true;
    merged.normalizedInventoryCreation = true;
    merged.normalizedInventoryAvailability = true;
    merged.normalizedStockMovement = true;
    merged.normalizedComboDefinition = true;
    merged.normalizedComboAvailability = true;
  }
  if (merged.normalizedGameHop && !(merged.normalizedBootstrap && merged.normalizedLiveReads && merged.normalizedRealtime && merged.rpcOperationalWrites && merged.financialRpcV2)) {
    throw new Error("Normalized game hop requires normalized startup, live reads, realtime, operational writes and financial v2.");
  }
  if ((merged.normalizedSessionRejection || merged.normalizedTabRejection) && !merged.normalizedGameHop) {
    throw new Error("Normalized rejection requires the normalized game hop and its realtime recovery path.");
  }
  if (merged.normalizedComboAvailability && !merged.normalizedComboDefinition) {
    throw new Error("Normalized combo availability requires normalized combo definition recovery.");
  }
  if (merged.normalizedComboDefinition && !(merged.normalizedCatalogEdit && merged.normalizedComboReads)) {
    throw new Error("Normalized combo definitions require combo reads and catalog recovery.");
  }
  if (merged.normalizedExpenseTemplates && !merged.normalizedOneOffExpenses) throw new Error("Normalized recurring templates require normalized one-off expenses.");
  if (merged.normalizedOneOffExpenses && !(merged.normalizedGameHop && merged.normalizedReportReads)) {
    throw new Error("Normalized one-off expenses require normalized reports and realtime recovery.");
  }
  if (merged.normalizedInventoryCreation && !merged.normalizedCatalogEdit) {
    throw new Error("Normalized inventory creation requires catalog edit recovery.");
  }
  if (merged.normalizedInventoryAvailability && !merged.normalizedCatalogEdit) {
    throw new Error("Normalized inventory availability requires catalog edit recovery.");
  }
  if (merged.normalizedStockMovement && !merged.normalizedCatalogEdit) {
    throw new Error("Normalized stock movements require catalog edit recovery.");
  }
  if (merged.normalizedCatalogEdit && !merged.normalizedGameHop) {
    throw new Error("Normalized catalog edits require the normalized realtime recovery and operational write path.");
  }
  if (merged.financialRpcV2) {
    const requiredFlags: BackendFeatureFlagKey[] = [
      "normalizedBootstrap",
      "normalizedCustomerSearchReads",
      "normalizedReportReads",
      "inventoryReportReads",
      "normalizedBillHistoryReads",
      "normalizedRealtime",
      "rpcOperationalWrites",
      "rpcFinancialWrites"
    ];
    const missingFlags = requiredFlags.filter((key) => !merged[key]);
    if (missingFlags.length > 0) {
      throw new Error(
        `VITE_BACKEND_FINANCIAL_RPC_V2 requires the normalized source-of-truth rollout first. Missing flags: ${missingFlags.join(", ")}.`
      );
    }
  }
  return merged;
}

export function hasNormalizedGatewayFlag(flags: BackendFeatureFlags): boolean {
  return (
    flags.normalizedBootstrap ||
    flags.normalizedConfigReads ||
    flags.normalizedCatalogReads ||
    flags.normalizedComboReads ||
    flags.normalizedLiveReads ||
    flags.normalizedCustomerSearchReads ||
    flags.normalizedReportReads ||
    flags.analyticsSummaryReads ||
    flags.inventoryReportReads ||
    flags.normalizedBillHistoryReads ||
    flags.normalizedRealtime ||
    flags.activityFeed
  );
}

export function hasRpcGatewayFlag(flags: BackendFeatureFlags): boolean {
  return flags.rpcOperationalWrites || flags.rpcFinancialWrites || flags.financialRpcV2;
}
