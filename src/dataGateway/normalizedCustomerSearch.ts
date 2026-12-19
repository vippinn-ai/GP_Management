import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseClient } from "../backend";
import type { Bill, Customer, Payment } from "../types";
import { loadNormalizedActiveOrganization } from "./normalizedReads";
import { mapProfileBill, type ProfileBill, type ProfileBillRow, loadNormalizedBillRegisterPage, type NormalizedBillRegisterCursor } from "./normalizedBillRegister";

const CUSTOMER_SEARCH_READ_TIMEOUT_MS = 15_000;
const DEFAULT_CUSTOMER_SEARCH_LIMIT = 8;
const MAX_CUSTOMER_SEARCH_LIMIT = 25;
const CUSTOMER_DIRECTORY_PAGE_SIZE = 1_000;
const MAX_CUSTOMER_DIRECTORY_ROWS = 20_000;

const CUSTOMER_SELECT_COLUMNS = "id, name, phone, first_seen_at, last_visit_at, notes, raw_data, created_at, updated_at";

interface NormalizedQueryResult<T> {
  data: T | null;
  error: Error | { message: string } | null;
}

interface CustomerRow {
  id: string;
  name: string;
  phone: string | null;
  first_seen_at: string | null;
  last_visit_at: string | null;
  notes: string | null;
  raw_data: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
}

export interface CustomerHistorySessionActivityRow {
  id: string;
  started_at: string;
  closed_bill_id: string | null;
}

export interface CustomerHistoryTabActivityRow {
  opened_at: string;
  closed_bill_id: string | null;
}

export interface NormalizedCustomerSearchQuery {
  organizationId?: string;
  search: string;
  limit?: number;
}

function toRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function toOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function toStringValue(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value : fallback;
}

function normalizeCustomerPhoneQuery(value: string): string {
  const digits = value.match(/[\d+]+/g)?.join("") ?? "";
  return digits.replace(/(?!^)\+/g, "");
}

function sanitizePostgrestSearchValue(value: string): string {
  return value.trim().replace(/[%_,()]/g, "").replace(/\s+/g, "%");
}

function resolveCustomerSearchLimit(limit?: number): number {
  if (!Number.isFinite(limit) || !limit) {
    return DEFAULT_CUSTOMER_SEARCH_LIMIT;
  }
  return Math.min(MAX_CUSTOMER_SEARCH_LIMIT, Math.max(1, Math.trunc(limit)));
}

async function withCustomerSearchTimeout<T>(request: PromiseLike<T>, action: string): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error(`Unable to reach normalized data while ${action}.`));
    }, CUSTOMER_SEARCH_READ_TIMEOUT_MS);
  });

  try {
    return await Promise.race([Promise.resolve(request), timeout]);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
}

async function readMany<T>(request: PromiseLike<NormalizedQueryResult<T[]>>, action: string): Promise<T[]> {
  const result = await withCustomerSearchTimeout(request, action);
  if (result.error) {
    throw result.error;
  }
  return result.data ?? [];
}

export function buildCustomerSearchFilter(search: string): string {
  const textQuery = sanitizePostgrestSearchValue(search);
  const phoneQuery = sanitizePostgrestSearchValue(normalizeCustomerPhoneQuery(search));
  const clauses: string[] = [];

  if (textQuery) {
    clauses.push(`name.ilike.%${textQuery}%`);
  }
  if (phoneQuery) {
    clauses.push(`phone.ilike.%${phoneQuery}%`);
  }

  return clauses.join(",");
}

export function mapNormalizedCustomer(row: CustomerRow): Customer {
  const raw = toRecord(row.raw_data);
  const createdAt = toStringValue(raw.createdAt, row.first_seen_at ?? row.created_at);
  return {
    id: row.id,
    name: toStringValue(row.name, toStringValue(raw.name, "Walk-in customer")),
    phone: toOptionalString(row.phone) ?? toOptionalString(raw.phone),
    createdAt,
    lastVisitAt: toStringValue(raw.lastVisitAt, row.last_visit_at ?? row.updated_at ?? createdAt),
    notes: toOptionalString(row.notes) ?? toOptionalString(raw.notes)
  };
}

export async function loadNormalizedCustomerSearch(
  query: NormalizedCustomerSearchQuery,
  client: SupabaseClient = getSupabaseClient()
): Promise<Customer[]> {
  const searchFilter = buildCustomerSearchFilter(query.search);
  if (!searchFilter) {
    return [];
  }

  const organizationId = query.organizationId ?? (await loadNormalizedActiveOrganization(client)).id;
  const rows = await readMany<CustomerRow>(
    client
      .from("customers")
      .select(CUSTOMER_SELECT_COLUMNS)
      .eq("organization_id", organizationId)
      .or(searchFilter)
      .order("last_visit_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(resolveCustomerSearchLimit(query.limit)),
    "searching normalized customers"
  );

  return rows.map(mapNormalizedCustomer);
}

export async function loadNormalizedCustomersByIds(
  organizationId: string,
  customerIds: string[],
  client: SupabaseClient = getSupabaseClient()
): Promise<Customer[]> {
  const ids = Array.from(new Set(customerIds.filter(Boolean)));
  if (ids.length === 0) return [];
  const rows = await readMany<CustomerRow>(
    client
      .from("customers")
      .select(CUSTOMER_SELECT_COLUMNS)
      .eq("organization_id", organizationId)
      .in("id", ids),
    "loading changed customers"
  );
  return rows.map(mapNormalizedCustomer);
}

export async function loadNormalizedCustomerDirectory(
  organizationId: string,
  client: SupabaseClient = getSupabaseClient()
): Promise<Customer[]> {
  const customers: Customer[] = [];
  while (customers.length < MAX_CUSTOMER_DIRECTORY_ROWS) {
    const from = customers.length;
    const to = Math.min(from + CUSTOMER_DIRECTORY_PAGE_SIZE, MAX_CUSTOMER_DIRECTORY_ROWS) - 1;
    const { data, count, error } = await withCustomerSearchTimeout(
      client
        .from("customers")
        .select(CUSTOMER_SELECT_COLUMNS, { count: "exact" })
        .eq("organization_id", organizationId)
        .order("last_visit_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to)
        .returns<CustomerRow[]>(),
      "loading the normalized customer directory"
    );
    if (error) throw error;
    if (count === null || !data || (data.length === 0 && from < count)) {
      throw new Error("Unable to confirm the complete customer directory.");
    }
    if (count >= MAX_CUSTOMER_DIRECTORY_ROWS) break;
    customers.push(...data.map(mapNormalizedCustomer));
    // A server row cap may produce a short page even when more records exist.
    if (customers.length >= count) return customers;
  }
  throw new Error(
    `Normalized customer directory exceeded the safe ${MAX_CUSTOMER_DIRECTORY_ROWS.toLocaleString("en-IN")} row limit. Refine the server reader before showing partial customer history.`
  );
}

export interface NormalizedCustomerHistoryData {
  customers: Customer[];
  bills: Bill[];
  payments: Payment[];
  billVisitAt: Record<string, string>;
}

export function dedupeNormalizedCustomerHistoryPayments(payments: Payment[]): Payment[] {
  return Array.from(new Map(payments.map((entry) => [entry.id, entry])).values());
}

export function buildNormalizedCustomerBillVisitAt(
  bills: ProfileBill[],
  sessionRows: CustomerHistorySessionActivityRow[],
  tabRows: CustomerHistoryTabActivityRow[]
): Record<string, string> {
  const sessionStartedById = new Map(sessionRows.map((row) => [row.id, row.started_at]));
  const sessionStartedByBillId = new Map(
    sessionRows.filter((row) => row.closed_bill_id).map((row) => [row.closed_bill_id!, row.started_at])
  );
  const tabOpenedByBillId = new Map(
    tabRows.filter((row) => row.closed_bill_id).map((row) => [row.closed_bill_id!, row.opened_at])
  );
  const missingLinkedSession = bills.find((bill) => bill.sessionId && !sessionStartedById.has(bill.sessionId));
  if (missingLinkedSession?.sessionId) {
    throw new Error(
      `Normalized customer history is missing linked session ${missingLinkedSession.sessionId} for bill ${missingLinkedSession.id}.`
    );
  }
  return Object.fromEntries(
    bills.map((bill) => [
      bill.id,
      (bill.sessionId ? sessionStartedById.get(bill.sessionId) : undefined)
        ?? tabOpenedByBillId.get(bill.id)
        ?? sessionStartedByBillId.get(bill.id)
        ?? bill.issuedAt
    ])
  );
}

export async function loadNormalizedCustomerHistoryData(
  organizationId?: string,
  client: SupabaseClient = getSupabaseClient()
): Promise<NormalizedCustomerHistoryData> {
  const resolvedOrganizationId = organizationId ?? (await loadNormalizedActiveOrganization(client)).id;
  const customersPromise = loadNormalizedCustomerDirectory(resolvedOrganizationId, client);
  const bills: Bill[] = [];
  const payments: Payment[] = [];
  const sessionActivityById = new Map<string, CustomerHistorySessionActivityRow>();
  const tabActivityByBillId = new Map<string, CustomerHistoryTabActivityRow>();
  let cursor: NormalizedBillRegisterCursor | undefined;
  do {
    const page = await loadNormalizedBillRegisterPage({
      organizationId: resolvedOrganizationId,
      cursor,
      limit: 200
    }, client);
    bills.push(...page.bills);
    payments.push(...page.payments);
    const billIds = page.bills.map((bill) => bill.id);
    const sessionIds = page.bills.flatMap((bill) => bill.sessionId ? [bill.sessionId] : []);
    const [sessionsById, sessionsByBillId, tabsByBillId] = await Promise.all([
      sessionIds.length > 0
        ? readMany<CustomerHistorySessionActivityRow>(
            client
              .from("sessions")
              .select("id, started_at, closed_bill_id")
              .eq("organization_id", resolvedOrganizationId)
              .in("id", sessionIds),
            "loading normalized customer session activity by ID"
          )
        : Promise.resolve([]),
      billIds.length > 0
        ? readMany<CustomerHistorySessionActivityRow>(
            client
              .from("sessions")
              .select("id, started_at, closed_bill_id")
              .eq("organization_id", resolvedOrganizationId)
              .in("closed_bill_id", billIds),
            "loading normalized customer session activity by bill"
          )
        : Promise.resolve([]),
      billIds.length > 0
        ? readMany<CustomerHistoryTabActivityRow>(
            client
              .from("customer_tabs")
              .select("opened_at, closed_bill_id")
              .eq("organization_id", resolvedOrganizationId)
              .in("closed_bill_id", billIds),
            "loading normalized customer-tab activity by bill"
          )
        : Promise.resolve([])
    ]);
    for (const row of [...sessionsById, ...sessionsByBillId]) {
      sessionActivityById.set(row.id, row);
    }
    for (const row of tabsByBillId) {
      if (row.closed_bill_id) {
        tabActivityByBillId.set(row.closed_bill_id, row);
      }
    }
    cursor = page.hasMore ? page.nextCursor : undefined;
    if (page.hasMore && !cursor) {
      throw new Error("Normalized customer history pagination stopped before all bills were loaded.");
    }
  } while (cursor);
  return {
    customers: Array.from(new Map((await customersPromise).map((entry) => [entry.id, entry])).values()),
    bills,
    payments: dedupeNormalizedCustomerHistoryPayments(payments),
    billVisitAt: buildNormalizedCustomerBillVisitAt(
      bills,
      Array.from(sessionActivityById.values()),
      Array.from(tabActivityByBillId.values())
    )
  };
}

export interface ProfileSnapshot {
  organization: string;
  customers: CustomerRow[];
  bills: ProfileBillRow[];
  sessions: CustomerHistorySessionActivityRow[];
  tabs: CustomerHistoryTabActivityRow[];
}

export function mapProfileSnapshot(snapshot: ProfileSnapshot, org: string) {
  if (snapshot?.organization !== org ||
      ![snapshot.customers, snapshot.bills, snapshot.sessions, snapshot.tabs].every(Array.isArray) ||
      snapshot.customers.length >= MAX_CUSTOMER_DIRECTORY_ROWS) {
    throw new Error("Could not verify the complete customer history.");
  }
  const bills = snapshot.bills.map(mapProfileBill);
  return {
    customers: snapshot.customers.map(mapNormalizedCustomer),
    bills,
    billVisitAt: buildNormalizedCustomerBillVisitAt(bills, snapshot.sessions, snapshot.tabs)
  };
}

export async function loadProfileSnapshot(org: string, signal: AbortSignal, client = getSupabaseClient()) {
  const { data, error } = await withCustomerSearchTimeout(
    client.rpc("read_customer_profile_history", { p_org: org }).abortSignal(
      typeof AbortSignal.any === "function" ? AbortSignal.any([signal, AbortSignal.timeout(CUSTOMER_SEARCH_READ_TIMEOUT_MS)]) : signal
    ),
    "loading customer profiles"
  );
  if (error) throw error;
  return mapProfileSnapshot(data, org);
}
