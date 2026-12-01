import { createClient } from "@supabase/supabase-js";
import { DEFAULT_BACKEND_FEATURE_FLAGS } from "./featureFlags";
import { loadNormalizedRealtimeOverlay } from "./normalizedRealtime";
import { describe, expect, it, vi } from "vitest";
import {
  buildNormalizedCatalogData,
  buildNormalizedComboData,
  buildNormalizedConfigData,
  buildNormalizedLiveData,
  readCoherentCustomerTab,
  loadNormalizedAppDataOverlay,
  loadNormalizedCatalogData,
  loadNormalizedInventoryItemsByIds,
  loadMissedCatalogEdits,
  mapNormalizedAuditLog
} from "./normalizedReads";

describe("normalized audit mapping", () => {
  it("uses the typed audit timestamp instead of a timezone-less raw timestamp", () => {
    expect(mapNormalizedAuditLog({
      id: "audit-pause-delete",
      action: "pause_log_deleted",
      entity_type: "session",
      entity_id: "session-1",
      message: "Deleted pause log entry for 8 Ball Pool.",
      audit_at: "2026-08-20T06:45:00.000Z",
      user_id: "user-1",
      raw_data: {
        id: "audit-pause-delete",
        action: "pause_log_deleted",
        entityType: "session",
        entityId: "session-1",
        message: "Deleted pause log entry for 8 Ball Pool.",
        createdAt: "2026-08-20T06:45:00",
        userId: "user-1"
      },
      created_at: "2026-08-20T06:45:00.000Z"
    }).createdAt).toBe("2026-08-20T06:45:00.000Z");
  });
});

describe("normalized config read mapping", () => {
  it("maps normalized organization, station, category, and pricing rows into current app models", () => {
    const result = buildNormalizedConfigData({
      organization: {
        id: "org-primary",
        name: "BreakPerfect",
        business_profile: {
          name: "BreakPerfect Gaming Lounge",
          logoText: "BP",
          address: "Rohini",
          primaryPhone: "999",
          receiptFooter: "Good games"
        }
      },
      inventoryCategories: [{ name: "Beverage" }, { name: "Snacks" }],
      stations: [
        {
          id: "station-1",
          name: "Pool 1",
          mode: "timed",
          active: true,
          ltp_enabled: true,
          notes: "Near counter",
          raw_data: {
            mode: "unit",
            ltpEnabled: false
          }
        }
      ],
      pricingRules: [
        {
          id: "price-1",
          station_id: "station-1",
          label: "First hour",
          start_minute: "0",
          end_minute: "60",
          hourly_rate: "300",
          raw_data: {
            startMinute: 0,
            endMinute: 60,
            hourlyRate: 300
          }
        }
      ]
    });

    expect(result).toEqual({
      organizationId: "org-primary",
      businessProfile: {
        name: "BreakPerfect Gaming Lounge",
        logoText: "BP",
        address: "Rohini",
        primaryPhone: "999",
        secondaryPhone: undefined,
        receiptFooter: "Good games"
      },
      inventoryCategories: ["Beverage", "Snacks"],
      stations: [
        {
          id: "station-1",
          name: "Pool 1",
          mode: "unit",
          active: true,
          ltpEnabled: false,
          notes: "Near counter"
        }
      ],
      pricingRules: [
        {
          id: "price-1",
          stationId: "station-1",
          label: "First hour",
          startMinute: 0,
          endMinute: 60,
          hourlyRate: 300
        }
      ]
    });
  });
});

describe("normalized catalog read mapping", () => {
  it("maps inventory rows and groups sale variants by source item", () => {
    const result = buildNormalizedCatalogData({
      inventoryItems: [
        {
          id: "item-momo",
          name: "Momo",
          category: "Food",
          price: "80",
          stock_qty: "100",
          low_stock_threshold: "10",
          unit: "piece",
          is_reusable: false,
          barcode: "SRC",
          active: true,
          archived_at: null,
          archived_by_user_id: null,
          archive_reason: null,
          sell_base_item: false,
          cigarette_pack: null,
          raw_data: {
            sellBaseItem: false
          }
        }
      ],
      saleVariants: [
        {
          inventory_item_id: "item-momo",
          id: "variant-plate",
          name: "Momo Plate",
          price: "80",
          stock_units_per_sale: "8",
          barcode: "PLATE",
          active: true,
          raw_data: null
        }
      ]
    });

    expect(result.inventoryItems).toEqual([
      {
        id: "item-momo",
        name: "Momo",
        category: "Food",
        price: 80,
        stockQty: 100,
        lowStockThreshold: 10,
        unit: "piece",
        isReusable: false,
        barcode: "SRC",
        active: true,
        archivedAt: undefined,
        archivedByUserId: undefined,
        archiveReason: undefined,
        cigarettePack: undefined,
        sellBaseItem: false,
        saleVariants: [
          {
            id: "variant-plate",
            name: "Momo Plate",
            price: 80,
            stockUnitsPerSale: 8,
            barcode: "PLATE",
            active: true
          }
        ]
      }
    ]);
  });
});

describe("normalized combo read mapping", () => {
  it("maps game combos with station targets, fixed items, and choice groups", () => {
    const createdAt = "2026-06-20T09:00:00.000Z";
    const updatedAt = "2026-06-20T10:00:00.000Z";

    const result = buildNormalizedComboData({
      combos: [
        {
          id: "combo-pool-pot",
          name: "Pool Pot Combo",
          type: "game",
          active: true,
          price: "799",
          included_minutes: "60",
          raw_data: {
            stationIds: ["stale-station"],
            fixedItems: [],
            choiceGroups: []
          },
          created_at: createdAt,
          updated_at: updatedAt
        }
      ],
      stationTargets: [
        { combo_id: "combo-pool-pot", station_id: "pool-1" },
        { combo_id: "combo-pool-pot", station_id: "pool-2" }
      ],
      fixedItems: [
        {
          combo_id: "combo-pool-pot",
          id: "fixed-maggi",
          sellable_option_id: "maggi-plain",
          quantity: "2",
          raw_data: null
        }
      ],
      choiceGroups: [
        {
          combo_id: "combo-pool-pot",
          id: "drink-choice",
          label: "Drinks",
          required_quantity: "2",
          raw_data: null
        }
      ],
      choiceOptions: [
        { combo_id: "combo-pool-pot", choice_group_id: "drink-choice", option_id: "coke" },
        { combo_id: "combo-pool-pot", choice_group_id: "drink-choice", option_id: "shake" }
      ]
    });

    expect(result.combos).toEqual([
      {
        id: "combo-pool-pot",
        name: "Pool Pot Combo",
        type: "game",
        active: true,
        stationIds: ["pool-1", "pool-2"],
        price: 799,
        includedMinutes: 60,
        fixedItems: [{ id: "fixed-maggi", sellableOptionId: "maggi-plain", quantity: 2 }],
        choiceGroups: [{ id: "drink-choice", label: "Drinks", requiredQuantity: 2, optionIds: ["coke", "shake"] }],
        createdAt,
        updatedAt
      }
    ]);
  });

  it("maps consumables combos with empty stations and zero included game minutes", () => {
    const result = buildNormalizedComboData({
      combos: [
        {
          id: "combo-snack",
          name: "Snack Combo",
          type: "consumables",
          active: true,
          price: "199",
          included_minutes: "120",
          raw_data: {
            stationIds: ["pool-1"]
          },
          created_at: "2026-06-20T09:00:00.000Z",
          updated_at: "2026-06-20T09:00:00.000Z"
        }
      ],
      stationTargets: [{ combo_id: "combo-snack", station_id: "pool-1" }],
      fixedItems: [
        {
          combo_id: "combo-snack",
          id: "fixed-momo",
          sellable_option_id: "momo-plate",
          quantity: "1",
          raw_data: null
        }
      ],
      choiceGroups: [],
      choiceOptions: []
    });

    expect(result.combos[0]).toMatchObject({
      id: "combo-snack",
      type: "consumables",
      stationIds: [],
      price: 199,
      includedMinutes: 0,
      fixedItems: [{ id: "fixed-momo", sellableOptionId: "momo-plate", quantity: 1 }],
      choiceGroups: []
    });
  });
});

describe("normalized live read mapping", () => {
  it("maps open sessions, pause logs, customer tabs, item stock fields, and combo snapshots", () => {
    const result = buildNormalizedLiveData({
      sessions: [
        {
          id: "session-1",
          station_id: "pool-1",
          station_name_snapshot: "Pool 1",
          mode: "timed",
          started_at: "2026-06-20T10:00:00.000Z",
          ended_at: null,
          status: "paused",
          customer_id: "customer-1",
          customer_name: "Vipin",
          customer_phone: "8800",
          play_mode: "group",
          ltp_eligible: true,
          ltp_outcome: null,
          ltp_discount_applied: null,
          pricing_snapshot: [
            {
              id: "price-1",
              stationId: "pool-1",
              label: "First hour",
              startMinute: 0,
              endMinute: 60,
              hourlyRate: 300
            }
          ],
          pause_log_ids: [],
          continued_from_session_ids: [],
          closed_bill_id: null,
          close_disposition: null,
          close_reason: null,
          raw_data: null,
          created_at: "2026-06-20T10:00:00.000Z"
        }
      ],
      sessionPauseLogs: [
        {
          id: "pause-1",
          session_id: "session-1",
          paused_at: "2026-06-20T10:20:00.000Z",
          resumed_at: null,
          raw_data: null,
          created_at: "2026-06-20T10:20:00.000Z"
        }
      ],
      sessionItems: [
        {
          session_id: "session-1",
          id: "item-1",
          inventory_item_id: "momo",
          name: "Momo Plate",
          quantity: "2",
          unit_price: "0",
          added_at: "2026-06-20T10:05:00.000Z",
          sold_as_pack_of: null,
          sale_variant_id: "plate",
          stock_units_per_sale: "8",
          combo_application_id: "combo-app-1",
          combo_id: "combo-pot",
          raw_data: null,
          created_at: "2026-06-20T10:05:00.000Z"
        }
      ],
      sessionComboApplications: [
        {
          session_id: "session-1",
          id: "combo-app-1",
          combo_id: "combo-pot",
          combo_name: "Pool Pot Combo",
          price: "799",
          included_minutes: "60",
          applied_at: "2026-06-20T10:00:00.000Z",
          fixed_items: [
            {
              inventoryItemId: "momo",
              saleVariantId: "plate",
              name: "Momo Plate",
              sourceName: "Momo",
              quantity: 2,
              unitPrice: 80,
              stockUnitsPerSale: 8
            }
          ],
          choices: [
            {
              groupId: "drink",
              groupLabel: "Drinks",
              selections: [
                {
                  inventoryItemId: "coke",
                  name: "Coke",
                  sourceName: "Coke",
                  quantity: 1,
                  unitPrice: 40,
                  stockUnitsPerSale: 1
                }
              ]
            }
          ],
          raw_data: null,
          created_at: "2026-06-20T10:00:00.000Z"
        }
      ],
      customerTabs: [
        {
          id: "tab-1",
          customer_id: "customer-2",
          customer_name: "Amit",
          customer_phone: "9900",
          status: "open",
          opened_at: "2026-06-20T11:00:00.000Z",
          closed_at: null,
          continued_from_session_ids: [],
          closed_bill_id: null,
          close_disposition: null,
          close_reason: null,
          raw_data: null,
          created_at: "2026-06-20T11:00:00.000Z"
        }
      ],
      customerTabItems: [
        {
          customer_tab_id: "tab-1",
          id: "tab-item-1",
          inventory_item_id: "coke",
          name: "Coke",
          quantity: "1",
          unit_price: "40",
          added_at: "2026-06-20T11:01:00.000Z",
          sold_as_pack_of: null,
          sale_variant_id: null,
          stock_units_per_sale: "1",
          combo_application_id: null,
          combo_id: null,
          raw_data: null,
          created_at: "2026-06-20T11:01:00.000Z"
        }
      ],
      customerTabComboApplications: []
    });

    expect(result.sessions).toEqual([
      {
        id: "session-1",
        stationId: "pool-1",
        stationNameSnapshot: "Pool 1",
        mode: "timed",
        startedAt: "2026-06-20T10:00:00.000Z",
        endedAt: undefined,
        status: "paused",
        customerId: "customer-1",
        customerName: "Vipin",
        customerPhone: "8800",
        playMode: "group",
        ltpEligible: true,
        ltpOutcome: undefined,
        ltpDiscountApplied: undefined,
        pricingSnapshot: [
          {
            id: "price-1",
            stationId: "pool-1",
            label: "First hour",
            startMinute: 0,
            endMinute: 60,
            hourlyRate: 300
          }
        ],
        items: [
          {
            id: "item-1",
            inventoryItemId: "momo",
            name: "Momo Plate",
            quantity: 2,
            unitPrice: 0,
            addedAt: "2026-06-20T10:05:00.000Z",
            soldAsPackOf: undefined,
            saleVariantId: "plate",
            stockUnitsPerSale: 8,
            comboApplicationId: "combo-app-1",
            comboId: "combo-pot"
          }
        ],
        comboApplications: [
          {
            id: "combo-app-1",
            comboId: "combo-pot",
            applicationKind: "game",
            comboName: "Pool Pot Combo",
            price: 799,
            includedMinutes: 60,
            appliedAt: "2026-06-20T10:00:00.000Z",
            fixedItems: [
              {
                inventoryItemId: "momo",
                saleVariantId: "plate",
                name: "Momo Plate",
                sourceName: "Momo",
                quantity: 2,
                unitPrice: 80,
                stockUnitsPerSale: 8
              }
            ],
            choices: [
              {
                groupId: "drink",
                groupLabel: "Drinks",
                selections: [
                  {
                    inventoryItemId: "coke",
                    name: "Coke",
                    sourceName: "Coke",
                    quantity: 1,
                    unitPrice: 40,
                    stockUnitsPerSale: 1
                  }
                ],
                selection: undefined
              }
            ]
          }
        ],
        pauseLogIds: ["pause-1"],
        continuedFromSessionIds: undefined,
        closedBillId: undefined,
        closeDisposition: undefined,
        closeReason: undefined
      }
    ]);
    expect(result.sessionPauseLogs).toEqual([
      {
        id: "pause-1",
        sessionId: "session-1",
        pausedAt: "2026-06-20T10:20:00.000Z",
        resumedAt: undefined
      }
    ]);
    expect(result.customerTabs).toEqual([
      {
        id: "tab-1",
        customerId: "customer-2",
        customerName: "Amit",
        customerPhone: "9900",
        status: "open",
        createdAt: "2026-06-20T11:00:00.000Z",
        closedAt: undefined,
        items: [
          {
            id: "tab-item-1",
            inventoryItemId: "coke",
            name: "Coke",
            quantity: 1,
            unitPrice: 40,
            addedAt: "2026-06-20T11:01:00.000Z",
            soldAsPackOf: undefined,
            saleVariantId: undefined,
            stockUnitsPerSale: 1,
            comboApplicationId: undefined,
            comboId: undefined
          }
        ],
        comboApplications: [],
        continuedFromSessionIds: undefined,
        closedBillId: undefined,
        closeDisposition: undefined,
        closeReason: undefined
      }
    ]);
  });

  it("uses normalized session timing while retaining the legacy null-start fallback", () => {
    const baseSession = {
      station_id: "station-playstation",
      station_name_snapshot: "Playstation",
      mode: "timed",
      status: "closed",
      customer_id: "customer-1",
      customer_name: "QA Multi Hop Race",
      customer_phone: null,
      play_mode: "group",
      ltp_eligible: false,
      ltp_outcome: null,
      ltp_discount_applied: false,
      pricing_snapshot: [],
      pause_log_ids: [],
      continued_from_session_ids: [],
      closed_bill_id: null,
      close_disposition: "hopped",
      close_reason: null,
      created_at: "2026-08-24T11:53:15.991Z"
    };
    const result = buildNormalizedLiveData({
      sessions: [
        {
          ...baseSession,
          id: "session-carried",
          started_at: "2026-08-24T11:41:00.000Z",
          ended_at: "2026-08-24T11:44:00.000Z",
          raw_data: {
            startedAt: "2026-08-24T11:53:15.991Z",
            endedAt: "2026-08-24T11:59:00.000Z"
          }
        },
        {
          ...baseSession,
          id: "session-open",
          started_at: "2026-08-24T12:00:00.000Z",
          ended_at: null,
          status: "active",
          close_disposition: null,
          raw_data: { endedAt: "2026-08-24T12:05:00.000Z", status: "active" }
        },
        {
          ...baseSession,
          id: "session-legacy-null-start",
          started_at: null,
          ended_at: "2026-08-24T11:40:00.000Z",
          raw_data: { startedAt: "2026-08-24T11:39:00.000Z" }
        }
      ],
      sessionPauseLogs: [],
      sessionItems: [],
      sessionComboApplications: [],
      customerTabs: [],
      customerTabItems: [],
      customerTabComboApplications: []
    });

    expect(result.sessions[0]).toMatchObject({
      id: "session-carried",
      startedAt: "2026-08-24T11:41:00.000Z",
      endedAt: "2026-08-24T11:44:00.000Z",
      status: "closed",
      customerName: "QA Multi Hop Race",
      closeDisposition: "hopped"
    });
    expect(result.sessions[1]).toMatchObject({
      id: "session-open",
      startedAt: "2026-08-24T12:00:00.000Z",
      endedAt: undefined
    });
    expect(result.sessions[2]).toMatchObject({
      id: "session-legacy-null-start",
      startedAt: "2026-08-24T11:39:00.000Z",
      endedAt: "2026-08-24T11:40:00.000Z"
    });
  });
});

describe("catalog row and variant consistency", () => {
  it("discovers both legacy and canonical creations missed before the first subscription", async () => {
    const client = createClient("https://catalog.example.test", "test-key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: async input => {
        const url = new URL(String(input));
        expect(url.searchParams.get("organization_id")).toBe("eq.org");
        if (url.searchParams.get("select") === "id,catalog_row_version") {
          expect(url.searchParams.get("catalog_row_version")).toBe("gt.0");
          return Response.json([{ id: "legacy", catalog_row_version: 1 }, { id: "server", catalog_row_version: 1 }]);
        }
        expect(url.searchParams.get("id")).toBe("in.(legacy,server)");
        return Response.json(["legacy", "server"].map((id, version) => ({ id, catalog_row_version: 1,
          catalog_revision: version, stock_qty: 7, sale_variants: [] })));
      } }
    });
    const items = await loadMissedCatalogEdits("org", [], client);
    expect(items.map(({ id, stockQty }) => [id, stockQty])).toEqual([["legacy", 7], ["server", 7]]);
  });

  it("reads the revision, quantity and variants in one organization-scoped statement for startup and deltas", async () => {
    const reads: URL[] = [];
    const client = createClient("https://catalog.example.test", "test-key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: async input => {
        reads.push(new URL(String(input)));
        return Response.json([{ id: "item-1", name: "Juice", stock_qty: 6, price: 12, catalog_revision: 2,
          catalog_row_version: 4, sale_variants: [{ inventory_item_id: "item-1", id: "double", name: "Double",
            price: 22, stock_units_per_sale: 2, active: true }] }]);
      } }
    });
    const all = await loadNormalizedCatalogData("org", client);
    const changed = await loadNormalizedInventoryItemsByIds("org", ["item-1"], client);
    expect(all.inventoryItems).toEqual(changed);
    expect(changed[0]).toMatchObject({ stockQty: 6, price: 12, catalogRevision: 2, catalogRowVersion: 4,
      saleVariants: [{ id: "double", price: 22, stockUnitsPerSale: 2 }] });
    expect(reads).toHaveLength(2);
    expect(reads.every(url => url.pathname.endsWith("/inventory_items") &&
      url.searchParams.get("organization_id") === "eq.org" && url.searchParams.get("select")?.includes("sale_variants("))).toBe(true);
    expect(reads[1].searchParams.get("id")).toBe("in.(item-1)");
  });
});

describe("normalized floor overlay readiness", () => {
  it("starts independent venue reads together and rejects an incomplete overlay", async () => {
    let finishCatalog!: (response: Response) => void;
    const slowCatalog = new Promise<Response>((resolve) => { finishCatalog = resolve; });
    const started = new Set<string>();
    const client = createClient("https://floor.example.test", "test-key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: async (input) => {
          const url = new URL(String(input));
          const table = url.pathname.split("/").pop()!;
          started.add(table);
          if (table === "organizations") return Response.json({ id: "org-primary", name: "Venue" });
          expect(url.searchParams.get("organization_id")).toBe("eq.org-primary");
          return table === "inventory_items" ? slowCatalog : Response.json([]);
        }
      }
    });
    const snapshot = loadNormalizedAppDataOverlay({
      normalizedConfigReads: true, normalizedCatalogReads: true, normalizedComboReads: true,
      normalizedLiveReads: true, client
    });
    await expect.poll(() => ["inventory_items", "combos", "sessions"].every(table => started.has(table))).toBe(true);
    finishCatalog(Response.json({ message: "catalog unavailable" }, { status: 403 }));
    await expect(snapshot).rejects.toMatchObject({ message: "catalog unavailable" });
  });
});

describe("complete targeted customer tab recovery", () => {
  it.each(["open", "closed"])("reads every page of %s tab history and withholds a racing parent", async status => {
    let racing = false;
    let parents = 0;
    const client = createClient("https://floor.example.test", "test-key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: async input => {
        const url = new URL(String(input));
        const table = url.pathname.split("/").pop();
        expect(url.searchParams.get("organization_id")).toBe("eq.venue");
        if (table === "customer_tabs") {
          expect(url.searchParams.get("id")).toBe("eq.tab");
          return Response.json([{ id: "tab", status, updated_at: racing ? String(++parents) : "2026-11-29T00:00:00Z" }]);
        }
        expect(url.searchParams.get("customer_tab_id")).toBe("eq.tab");
        const offset = Number(url.searchParams.get("offset"));
        // A server-side row cap smaller than the requested page size.
        const count = table === "customer_tab_items" ? 3 : 1;
        return Response.json([{ id: table + String(offset), customer_tab_id: "tab" }], {
          headers: { "content-range": offset + "-" + offset + "/" + count }
        });
      } }
    });
    const tab = await readCoherentCustomerTab("venue", "tab", client);
    expect(tab).toMatchObject({ status, remoteRevision: "2026-11-29T00:00:00Z" });
    expect(tab?.items).toHaveLength(3);
    expect(tab?.comboApplications).toHaveLength(1);
    racing = true;
    expect(await readCoherentCustomerTab("venue", "tab", client)).toBeUndefined();
  });
});

describe("terminal rejection parent read", () => {
  it.each(["reject_session_v2", "session_updated"])("hydrates %s once and limits early publication to canonical rejection", async (eventType) => {
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const reads: string[] = [], publish = vi.fn();
    const stamp = "2026-12-01T12:01:00Z";
    const client = createClient("https://fixture.example.test", "test-key", {
      global: { fetch: async (input) => {
        const url = new URL(String(input)), table = url.pathname.split("/").pop()!;
        expect(url.searchParams.get("organization_id")).toBe("eq.org-primary");
        reads.push(table);
        if (table === "sessions") {
          expect(url.searchParams.get("id")).toContain("source");
          return Response.json([{id:"source", station_id:"station", status:"closed", close_disposition:"rejected",
            ended_at: stamp, close_reason:"reason", closed_bill_id:null, updated_at:stamp,
            raw_data:{status:"active",closeDisposition:"hopped",closedBillId:"stale",continuedFromSessionIds:["stale"]}}]);
        }
        await gate;
        return Response.json([]);
      }}
    });
    const hydration = loadNormalizedRealtimeOverlay({
      id:"evt", entity_id:"source", entity_type:"session", organization_id:"org-primary", created_at:stamp, event_type:eventType,
      metadata:{mutation_kind:"rejectSession",changed_rows:{sessions:["source"],audit_logs:["audit"]}}
    },{...DEFAULT_BACKEND_FEATURE_FLAGS,normalizedLiveReads:true,normalizedPeerRecovery:true},client,undefined,publish);
    await vi.waitFor(() => expect(reads).toContain("session_items"));
    if (eventType === "reject_session_v2") expect(publish).toHaveBeenCalledExactlyOnceWith({
      sessionId:"source",stationId:"station",endedAt:stamp,revision:stamp,reason:"reason"
    });
    else expect(publish).not.toHaveBeenCalled();
    finish();
    const {appData} = await hydration;
    expect(appData.sessions?.[0]).toMatchObject({status:"closed",closeDisposition:"rejected",closedBillId:undefined,continuedFromSessionIds:undefined});
    expect(reads.sort()).toEqual(["audit_logs","session_combo_applications","session_items","session_pause_logs","sessions"]);
  });
});
