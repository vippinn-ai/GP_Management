import { mapNormalizedBill } from "./normalizedBillRegister";
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import {
  mapProfileSnapshot, type ProfileSnapshot,
  buildCustomerSearchFilter,
  buildNormalizedCustomerBillVisitAt,
  dedupeNormalizedCustomerHistoryPayments,
  loadNormalizedCustomerDirectory,
  mapNormalizedCustomer
} from "./normalizedCustomerSearch";

describe("normalized customer search filters", () => {
  it("builds a sanitized name and phone search filter", () => {
    expect(buildCustomerSearchFilter(" Vipin, 8800 ")).toBe("name.ilike.%Vipin%8800%,phone.ilike.%8800%");
  });

  it("returns no filter for blank or unsupported search text", () => {
    expect(buildCustomerSearchFilter(" ,,, ")).toBe("");
  });
});

describe("normalized customer search row mapping", () => {
  it("maps normalized customer rows into the current customer model", () => {
    expect(
      mapNormalizedCustomer({
        id: "customer-1",
        name: "Vipin",
        phone: "8800",
        first_seen_at: "2026-06-01T07:00:00.000Z",
        last_visit_at: "2026-06-20T10:00:00.000Z",
        notes: "Regular",
        raw_data: null,
        created_at: "2026-06-01T07:00:00.000Z",
        updated_at: "2026-06-20T10:00:00.000Z"
      })
    ).toEqual({
      id: "customer-1",
      name: "Vipin",
      phone: "8800",
      createdAt: "2026-06-01T07:00:00.000Z",
      lastVisitAt: "2026-06-20T10:00:00.000Z",
      notes: "Regular"
    });
  });

  it("uses raw-data date fallbacks for legacy customer rows", () => {
    expect(
      mapNormalizedCustomer({
        id: "customer-legacy",
        name: "Walk-in customer",
        phone: null,
        first_seen_at: null,
        last_visit_at: null,
        notes: null,
        raw_data: {
          name: "Legacy Customer",
          createdAt: "2026-05-01T07:00:00.000Z",
          lastVisitAt: "2026-05-02T07:00:00.000Z"
        },
        created_at: "2026-06-01T07:00:00.000Z",
        updated_at: "2026-06-02T07:00:00.000Z"
      })
    ).toMatchObject({
      id: "customer-legacy",
      name: "Walk-in customer",
      createdAt: "2026-05-01T07:00:00.000Z",
      lastVisitAt: "2026-05-02T07:00:00.000Z"
    });
  });
});

describe("normalized customer history activity", () => {
  it("preserves session and tab visit times instead of substituting bill issue time", () => {
    const bills = [
      { id: "replacement", sessionId: "session-original", issuedAt: "2026-08-20T18:00:00.000Z" },
      { id: "session-bill", issuedAt: "2026-08-20T17:00:00.000Z" },
      { id: "tab-bill", issuedAt: "2026-08-20T16:00:00.000Z" },
      { id: "tab-carryover-bill", issuedAt: "2026-08-20T15:30:00.000Z" },
      { id: "counter-bill", issuedAt: "2026-08-20T15:00:00.000Z" }
    ] as never;

    expect(buildNormalizedCustomerBillVisitAt(
      bills,
      [
        { id: "session-original", started_at: "2026-08-20T10:00:00.000Z", closed_bill_id: "original-bill" },
        { id: "session-direct", started_at: "2026-08-20T11:00:00.000Z", closed_bill_id: "session-bill" },
        { id: "session-carried", started_at: "2026-08-20T09:00:00.000Z", closed_bill_id: "tab-carryover-bill" }
      ],
      [
        { opened_at: "2026-08-20T12:00:00.000Z", closed_bill_id: "tab-bill" },
        { opened_at: "2026-08-20T13:00:00.000Z", closed_bill_id: "tab-carryover-bill" }
      ]
    )).toEqual({
      replacement: "2026-08-20T10:00:00.000Z",
      "session-bill": "2026-08-20T11:00:00.000Z",
      "tab-bill": "2026-08-20T12:00:00.000Z",
      "tab-carryover-bill": "2026-08-20T13:00:00.000Z",
      "counter-bill": "2026-08-20T15:00:00.000Z"
    });
  });

  it("fails closed when an explicitly linked session is missing", () => {
    expect(() => buildNormalizedCustomerBillVisitAt(
      [{ id: "bill-orphaned", sessionId: "session-missing", issuedAt: "2026-08-20T18:00:00.000Z" }] as never,
      [],
      []
    )).toThrow(/missing linked session session-missing for bill bill-orphaned/i);
  });

  it("deduplicates a settlement payment returned on checkout and source-bill pages", () => {
    expect(dedupeNormalizedCustomerHistoryPayments([
      { id: "payment-settlement", billId: "bill-old", amount: 25, relatedCheckoutBillId: "bill-new" },
      { id: "payment-current", billId: "bill-new", amount: 75 },
      { id: "payment-settlement", billId: "bill-old", amount: 25, relatedCheckoutBillId: "bill-new" }
    ] as never).map((payment) => payment.id)).toEqual(["payment-settlement", "payment-current"]);
  });
});

describe("normalized customer directory paging", () => {
  function directory(total: number, serverPageLimit: number) {
    const offsets: number[] = [];
    const client = createClient("https://directory.example.test", "test-key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: async (input, init) => {
          const url = new URL(String(input));
          expect(url.searchParams.get("organization_id")).toBe("eq.org-primary");
          expect(url.searchParams.get("order")).toBe("last_visit_at.desc,id.desc");
          expect(new Headers(init?.headers).get("prefer")).toContain("count=exact");
          const offset = Number(url.searchParams.get("offset"));
          offsets.push(offset);
          const size = Math.min(Number(url.searchParams.get("limit")), serverPageLimit, total - offset);
          const rows = Array.from({ length: size }, (_, index) => ({ id: String(offset + index), name: "Customer" }));
          return new Response(JSON.stringify(rows), { headers: { "content-range": `${offset}-${offset + size - 1}/${total}` } });
        }
      }
    });
    return { client, offsets };
  }

  it.each([
    [1000, [0, 1000]],
    [400, [0, 400, 800, 1200]]
  ] as const)("returns the complete ordered directory with a server page limit of %i", async (limit, expectedOffsets) => {
    const { client, offsets } = directory(1528, limit);
    const customers = await loadNormalizedCustomerDirectory("org-primary", client);
    expect(customers.map(({ id }) => id)).toEqual(Array.from({ length: 1528 }, (_, i) => String(i)));
    expect(offsets).toEqual(expectedOffsets);
  });

  it("refuses the existing directory size limit and an incomplete response that cannot advance", async () => {
    await expect(loadNormalizedCustomerDirectory("org-primary", directory(20000, 1000).client)).rejects.toThrow("safe");
    await expect(loadNormalizedCustomerDirectory("org-primary", directory(20, 0).client)).rejects.toThrow("complete");
  });
});


describe("compact customer profiles", () => {
  const row = {
    id: "b1", bill_number: "1", customer_id: "client", amount_paid: "13.45", total: "20",
    issued_at: "2026-12-03T03:00:00Z", created_at_source: null, status: "issued", station_id: null,
    session_id: "s", raw_data: { status: "pending", amountPaid: "12.40", stationId: "pool", total: "invalid" }
  };
  const snapshot: ProfileSnapshot = { organization:"test", customers:[], bills:[row], tabs:[],
    sessions:[{id:"s",started_at:"2026-12-02T23:00:00Z",closed_bill_id:"b1"}] };
  it("preserves the register amounts, status, attribution and visit date", () => {
    const result = mapProfileSnapshot(snapshot,"test");
    const full = mapNormalizedBill({
      ...row, issued_by_user_id: null, customer_name: null, customer_phone: null, payment_mode: null,
      amount_due: 0, subtotal: 20, total_discount_amount: 0, bill_discount_amount: 0, round_off_enabled: false,
      round_off_amount: 0, receipt_type: null, replacement_of_bill_id: null, replaced_by_bill_id: null,
      replaced_at: null, replaced_by_user_id: null, replace_reason: null, voided_at: null, voided_by_user_id: null,
      void_reason: null, settled_at: null, settled_by_user_id: null
    });
    expect(full).toMatchObject(result.bills[0]);
    expect(result.bills[0]).toMatchObject({ amountPaid:12.40, total:20, status:"pending",stationId:"pool" });
    expect(result.billVisitAt.b1).toBe(snapshot.sessions[0].started_at);
  });
  it("withholds incomplete, wrong-venue and orphaned results", () => {
    expect(() => mapProfileSnapshot(snapshot,"other")).toThrow();
    expect(() => mapProfileSnapshot({...snapshot,customers:Array(20000)},"test")).toThrow();
    expect(() => mapProfileSnapshot({...snapshot,sessions:[]},"test")).toThrow();
    expect(() => mapProfileSnapshot({...snapshot,tabs:null} as never,"test")).toThrow();
  });
});
