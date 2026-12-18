const now = new Date().toISOString();
const startedAt = new Date(Date.now() - 45 * 60000).toISOString();
const stations = ["Pool 03", "Pool 02", "Snooker 01", "Arcade"].map((name, i) => ({
  id: "station" + i,
  name,
  mode: i === 3 ? "unit_sale" : "timed",
  active: true,
  ltpEnabled: true,
  frameBreakEnabled: i !== 3
}));
const pricingRules = stations.map((s) => ({
  id: "rate-" + s.id,
  stationId: s.id,
  label: "All day",
  startMinute: 0,
  endMinute: 1440,
  hourlyRate: 240
}));
const inventoryItems = [
  ["Cola", "Beverages", 60],
  ["Fries", "Food", 140],
  ["Burger", "Food", 180],
  ["Arcade coin", "Arcade", 20]
].map(([name, category, price], i) => ({
  id: "item" + i,
  name,
  category,
  price,
  active: true,
  stockQty: 100,
  lowStockThreshold: 3,
  unit: "each",
  isReusable: false
}));
const users = ["admin", "receptionist"].map((role) => ({
  id: role,
  username: role,
  name: "Review " + role,
  password: "local-pos",
  role,
  active: true
}));
const customer = { customerId: "aman", customerName: "Aman", customerPhone: "" };
export const fixture = {
  users,
  stations,
  pricingRules,
  inventoryItems,
  inventoryCategories: ["Food", "Beverages", "Arcade"],
  businessProfile: {
    name: "BreakPerfect local review",
    logoText: "BP",
    address: "",
    primaryPhone: "",
    receiptFooter: ""
  },
  customers: [{ id: "aman", name: "Aman", phone: "", createdAt: startedAt, lastVisitAt: now }],
  sessions: [
    {
      ...customer,
      id: "sample-game",
      stationId: "station0",
      stationNameSnapshot: "Pool 03",
      mode: "timed",
      startedAt,
      status: "active",
      items: [],
      pricingSnapshot: [pricingRules[0]],
      pauseLogIds: [],
      playMode: "group",
      ltpEligible: false
    }
  ],
  customerTabs: [{ id: "sample-tab", customerName: "Sara", status: "open", createdAt: now, items: [] }],
  combos: [
    {
      id: "meal",
      name: "Burger & cola",
      type: "consumables",
      active: true,
      stationIds: [],
      price: 210,
      includedMinutes: 0,
      fixedItems: [
        { id: "burger", sellableOptionId: "item2", quantity: 1 },
        { id: "drink", sellableOptionId: "item0", quantity: 1 }
      ],
      choiceGroups: [],
      definitionRevision: 1,
      createdAt: now,
      updatedAt: now
    }
  ],
  bills: [120, 80].map((total, i) => ({
    ...customer,
    id: "prior" + i,
    billNumber: "LOCAL-DUE-" + (i + 1),
    status: "pending",
    issuedAt: startedAt,
    createdAt: startedAt,
    issuedByUserId: "admin",
    total,
    subtotal: total,
    amountDue: total,
    amountPaid: 0,
    totalDiscountAmount: 0,
    billDiscountAmount: 0,
    paymentMode: "deferred",
    roundOffEnabled: false,
    roundOffAmount: 0,
    lineDiscounts: [],
    lines: [],
    receiptType: "digital"
  })),
  auditLogs: [
    ["session_started", "session", "sample-game", "admin"],
    ["customer_tab_opened", "customer_tab", "sample-tab", "receptionist"]
  ].map(([action, entityType, entityId, userId]) => ({
    id: "audit-" + entityId,
    action,
    entityType,
    entityId,
    userId,
    message: "Opened review record",
    createdAt: startedAt
  }))
};
