import { describe, expect, it } from "vitest";
import { mapNormalizedBill } from "./dataGateway/normalizedBillRegister";
import type { Bill, Payment } from "./types";
import { receiptCopies, pdfSafeText, receiptBalanceRows, receiptCopyLabels, receiptPaymentRows } from "./exporters";

describe("pdfSafeText", () => {
  it("uses a Helvetica-safe rupee label for PDF receipt amounts", () => {
    expect(pdfSafeText("₹20.00")).toBe("Rs 20.00");
    expect(pdfSafeText("2 × ₹10.00")).toBe("2 × Rs 10.00");
    expect(pdfSafeText("₹10.00 / ₹0.00")).toBe("Rs 10.00 / Rs 0.00");
  });

  it("does not alter non-currency receipt text", () => {
    expect(pdfSafeText("BILL-20260820-003")).toBe("BILL-20260820-003");
  });
});

describe("receipt balance disclosure", () => {
  it("withholds a paid claim and venue copy when historical balances lack evidence", () => {
    const paid = {status: "issued" as const, amountPaid: 50, amountDue: 0, total: 50};
    expect(receiptCopyLabels(paid)).toEqual(["CUSTOMER","VENUE"]);
    for (const bill of [{...paid, receiptBalanceUnverified: true as const}, {...paid, total: 70}, {...paid, status: "pending" as const}]) {
      expect(receiptBalanceRows(bill)[0].value).toBe("BALANCE UNAVAILABLE");
      expect(receiptCopyLabels(bill)).toEqual(["CUSTOMER"]);
    }
    expect(receiptCopyLabels({...paid, total: 0, amountPaid: 0})).toEqual(["CUSTOMER"]);
  });

  it("keeps partial payments and the remaining balance on the same receipt", () => {
    const rows = receiptBalanceRows({ status: "pending", amountPaid: 400, amountDue: 450 });
    expect(rows.map(row => row.value)).toEqual(["PART PAID", "₹400.00", "₹450.00"]);
  });

  it("shows an issued bill with a visible one-paise balance as partially paid", () => {
    expect(receiptBalanceRows({ status: "issued", amountPaid: 849.99, amountDue: 0.01 })[0].value).toBe("PART PAID");
  });

  it("identifies a refunded document even when historical amounts remain", () => {
    expect(receiptBalanceRows({ status: "refunded", amountPaid: 850, amountDue: 0 }))
      .toEqual([{ label: "Bill status", value: "REFUNDED" }]);
  });
});


describe("tender on a deferred receipt", () => {
  const bill = { id: "b", paymentMode: "deferred" as const, amountPaid: 12 };
  const leg = (id: string, mode: "cash" | "upi", amount: number, billId = "b") =>
    ({ id, billId, mode, amount, createdAt: "", receivedByUserId: "cashier" });
  it("uses only payments allocated to the printed bill", () => {
    expect(receiptPaymentRows(bill, [leg("1", "upi", 12), leg("2", "cash", 5, "old")])[0].value).toBe("UPI");
    expect(receiptPaymentRows(bill, [leg("1", "cash", 3), leg("2", "upi", 9)]).map(r => r.value))
      .toEqual(["SPLIT (CASH + UPI)", "₹3.00", "₹9.00"]);
  });
  it("preserves unpaid credit and avoids guessing missing or incomplete legacy evidence", () => {
    expect(receiptPaymentRows({...bill, amountPaid: 0})[0].value).toBe("DEFERRED");
    expect(receiptPaymentRows(bill)[0].value).toBe("METHOD UNAVAILABLE");
    expect(receiptPaymentRows({...bill, paymentMode: "cash", receiptPaymentModeUnverified: true})[0].value)
      .toBe("METHOD UNAVAILABLE");
    expect(receiptPaymentRows(bill, [leg("one", "upi", 10)])[0].value).toBe("METHOD UNAVAILABLE");
    expect(receiptPaymentRows(bill, [leg("one", "upi", 6), leg("one", "upi", 6)])[0].value).toBe("METHOD UNAVAILABLE");
  });
});

it("keeps the customer bill identical across unpaid, partial and settled split payments", () => {
  const venue = { name: "Gaming Lounge", logoText: "", address: "", primaryPhone: "", receiptFooter: "" };
  const stamp = "2026-11-30T10:00:00Z";
  const bill: Bill = {
    id: "b1", billNumber: "BILL-001", createdAt: stamp, issuedAt: stamp, issuedByUserId: "staff",
    status: "pending", paymentMode: "deferred", subtotal: 90, total: 90, amountPaid: 0, amountDue: 90,
    billDiscountAmount: 0, totalDiscountAmount: 0, roundOffEnabled: false, roundOffAmount: 0,
    lineDiscounts: [], lines: [], receiptType: "digital"
  };
  const cash: Payment = {id:"p1", billId:bill.id, mode:"cash", amount:40, createdAt:stamp, receivedByUserId:"staff"};
  const unpaid = receiptCopies(venue, bill, [bill], []);
  const partial = receiptCopies(venue, {...bill, amountPaid:40, amountDue:50}, [], [cash]);
  const settled = receiptCopies(venue, {...bill, status:"issued", amountPaid:90, amountDue:0}, [],
    [cash, {...cash, id:"p2", mode:"upi", amount:50}]);
  expect(partial).toEqual(unpaid);
  expect(settled[0]).toEqual(unpaid[0]);
  expect(unpaid[0].html).toContain("TOTAL");
  expect(unpaid[0].html).not.toMatch(/Payment:|PAID|Paid|Balance due|DEFERRED/);
  for (const label of ["PAID", "Payment: SPLIT (CASH + UPI)", "Cash Paid", "UPI Paid", "Balance due"]) {
    expect(settled[1].html).toContain(label);
  }
});

describe("section-priced thermal copies", () => {
  const venue = { name: "Break Perfect Gaming Lounge", logoText: "", address: "", primaryPhone: "", receiptFooter: "" };
  const stamp = "2026-11-30T10:00:00Z";
  const bill: Bill = {
    id: "mixed", billNumber: "BILL-MIXED", status: "issued", paymentMode: "cash",
    createdAt: stamp, issuedAt: stamp, issuedByUserId: "cashier", receiptType: "digital",
    subtotal: 135, totalDiscountAmount: 9, billDiscountAmount: 9, roundOffEnabled: false,
    roundOffAmount: 0, total: 126, amountPaid: 126, amountDue: 0, lineDiscounts: [],
    lines: [
      { id: "time", type: "session_charge", description: "Pool", quantity: 1, unitPrice: 90,
        subtotal: 90, total: 90, discountAmount: 0 },
      { id: "snack", type: "inventory_item", description: "Pita <chips>", quantity: 3, unitPrice: 15,
        subtotal: 45, total: 45, discountAmount: 0 }
    ],
    sectionPricing: {
      version: 1, taxMode: "off",
      sectionDiscounts: { Gaming: { type: "percentage", value: 10, reason: "Offer" } },
      sections: [{ section: "Food", subtotal: 45, discount: 0, total: 45, lineDiscount: 0, sectionDiscount: 0, wholeBillShare: 0 },
        { section: "Gaming", subtotal: 90, discount: 9, total: 81, lineDiscount: 0, sectionDiscount: 9, wholeBillShare: 0 }],
      lines: [{ lineId: "time", section: "Gaming", billedMinutes: 45, hourlyRate: 120 },
        { lineId: "snack", section: "Food" }]
    }
  };
  const parse = (html: string) => new DOMParser().parseFromString(html, "text/html");
  const cells = (element: Element) => Array.from(element.children, child => child.textContent);
  it("groups equivalent saved rows on both layouts and both copies without changing the bill", () => {
    const rows = [1, 2].map(quantity => ({...bill.lines[1], inventoryItemId: "chips",
      id: "chips-" + quantity, quantity, subtotal: 15 * quantity, total: 15 * quantity}));
    const pricing = {...bill.sectionPricing!, lines: [bill.sectionPricing!.lines[0],
      ...rows.map(row => ({lineId: row.id, section: "Food"}))]};
    for (const sectionPricing of [pricing, undefined]) {
      const saved = {...bill, sectionPricing, lines: [bill.lines[0], ...rows]};
      const before = JSON.stringify(saved);
      const copies = receiptCopies(venue, saved, [], []);
      expect(copies.map(copy => copy.copy)).toEqual(["CUSTOMER", "VENUE"]);
      for (const copy of copies) {
        const dom = parse(copy.html);
        const matches = [...dom.querySelectorAll("tbody tr")].filter(row => row.textContent?.includes("Pita"));
        expect(matches).toHaveLength(1);
        if (sectionPricing) expect(cells(matches[0])).toEqual(["Pita <chips>", "3", "15.00", "45.00"]);
        else expect(matches[0].textContent).toMatch(/3 x .*15.*45/);
      }
      expect(JSON.stringify(saved)).toEqual(before);
    }
  });

  it("updates legacy contact lines on both copies without editing the saved profile", () => {
    const saved = Object.freeze({ ...venue, address: "H2/17, 1st Floor", primaryPhone: "+91 7011287542", secondaryPhone: "Custom number" });
    const copies = receiptCopies(saved, bill, [], []);
    expect(copies).toHaveLength(2);
    for (const { html } of copies) {
      const header = parse(html).querySelector(".receipt-brand")!.textContent;
      expect(header).toContain("Billiards and Bar");
      expect(header).toContain("G3s Garg Trade Centre");
      expect(header).toContain("www.breakperfectbilliardsandbar.com");
      expect(header).toContain("Custom number");
      expect(header).not.toMatch(/Gaming Lounge|H2\/17|7011287542/);
    }
    const other = receiptCopies({ ...saved, name: "Other Club" }, bill, [], [])[0];
    expect(other.html).toContain("OTHER CLUB");
    expect(other.html).not.toContain("breakperfectbilliardsandbar.com");
  });

  it("prints saved item prices, billed time and category amounts on both copies", () => {
    const copies = receiptCopies(venue, bill, [], []);
    expect(copies.map(copy => copy.copy)).toEqual(["CUSTOMER", "VENUE"]);
    for (const copy of copies) {
      const dom = parse(copy.html);
      const headers = dom.querySelector(".receipt-section thead tr")!;
      expect(cells(headers)).toEqual(["Item", "Qty", "Rate", "Amount"]);
      const groups = Array.from(dom.querySelectorAll(".receipt-section"));
      expect(groups.map(g => g.querySelector("h2")!.textContent)).toEqual(["Food", "Gaming"]);
      expect(groups.map(g => cells(g.querySelector("tbody tr")!))).toEqual([
        ["Pita <chips>", "3", "15.00", "45.00"], ["Pool", "0.75 h", "120.00/hr", "90.00"]
      ]);
      expect(groups.map(g => cells(g.querySelector("thead tr")!))).toEqual([
        ["Item", "Qty", "Rate", "Amount"], ["Item", "Qty", "Rate", "Amount"]
      ]);
      expect(Array.from(groups[1].querySelectorAll(".section-summary"), cells)).toEqual([
        ["Gaming Subtotal", "90.00"], ["Gaming Discount", "-9.00"], ["Gaming Total", "81.00"]
      ]);
      expect(dom.querySelector(".receipt-total")?.textContent).toContain("GRAND TOTAL");
      expect(dom.querySelectorAll("article > .amount")).toHaveLength(copy.copy === "VENUE" ? 2 : 0);
      expect(dom.body.textContent).not.toMatch(/GST|CGST|SGST|VAT/);
    }
    expect(parse(copies[0].html).body.textContent).not.toMatch(/Payment:|PAID|Balance due/);
    expect(receiptCopies(venue, bill, [], [], true).map(copy => copy.copy)).toEqual(["VENUE"]);
  });
  it("renders validated section cents when normalized line rounding differs from saved source precision", () => {
    const original = bill.lines.map(line => ({
      ...line, quantity: 1, unitPrice: 10.005, subtotal: 10.005, total: 10.005
    }));
    const lines = original.map(line => ({...line, unitPrice: 10.01, subtotal: 10.01, total: 10.01}));
    const pricing = {
      ...bill.sectionPricing!, sectionDiscounts: {}, wholeBillDiscount: {type: "amount", value: 1.01, reason: "offer"},
      lines: [{lineId: "snack", section: "Food"}, {lineId: "time", section: "Gaming"}],
      sections: [
        {section: "Food", subtotal: 10.01, wholeBillShare: 0.51, discount: 0.51, total: 9.5, lineDiscount: 0, sectionDiscount: 0},
        {section: "Gaming", subtotal: 10, wholeBillShare: 0.5, discount: 0.5, total: 9.5, lineDiscount: 0, sectionDiscount: 0}
      ]
    };
    const row = {
      id: "b1", bill_number: "BILL-FRACTION", issued_at: stamp, issued_by_user_id: "cashier", status: "issued",
      amount_paid: 19, amount_due: 0, total: 19, subtotal: 20.01, bill_discount_amount: 1.01, total_discount_amount: 1.01,
      created_at_source: stamp, customer_name: null, customer_phone: null, customer_id: null, payment_mode: "cash",
      station_id: null, session_id: null, round_off_enabled: false, round_off_amount: 0, receipt_type: "digital",
      replacement_of_bill_id: null, replaced_by_bill_id: null, replaced_at: null, replaced_by_user_id: null, replace_reason: null,
      voided_at: null, voided_by_user_id: null, void_reason: null, settled_at: null, settled_by_user_id: null,
      raw_data: {sectionPricing: pricing, lines: original}
    };
    const normalized = mapNormalizedBill(row, {lines});
    const receipt = parse(receiptCopies(venue, normalized, [], [])[0].html);
    expect(receipt.querySelectorAll(".receipt-section h2")).toHaveLength(2);
    expect(receipt.body.textContent).toContain("Gaming Subtotal10.00");
    expect(receipt.body.textContent).toContain("GRAND TOTALRs 19.00");
  });
  it("prints the saved station name as the item on both copies", () => {
    const named = {
      ...bill, customerName: "QA Guest",
      lines: bill.lines.map(line => line.id === "time"
        ? {...line, description: "Pool Table 2 session (45 min)"} : line)
    };
    for (const copy of receiptCopies(venue, named, [], [])) {
      const row = parse(copy.html).querySelectorAll(".receipt-section")[1].querySelector("tbody tr")!;
      expect(cells(row)).toEqual(["Pool Table 2", "0.75 h", "120.00/hr", "90.00"]);
    }
  });
  it("keeps sub-hundredth hours visible and places rounding immediately before the grand total", () => {
    const pricing = bill.sectionPricing!;
    const tiny = {
      ...bill, roundOffEnabled: true, roundOffAmount: 0.01, total: 126.01, amountPaid: 126.01,
      sectionPricing: {...pricing, lines: pricing.lines.map(l =>
        l.billedMinutes === undefined ? l : {...l, billedMinutes: 0.3, hourlyRate: 18000})}
    };
    const dom = parse(receiptCopies(venue, tiny, [], [])[0].html);
    expect(dom.querySelectorAll(".receipt-section")[1].querySelector("td:nth-child(2)")?.textContent).toBe("<0.01 h");
    expect(dom.querySelector(".receipt-total")?.previousElementSibling?.textContent).toContain("Round off");
  });
  it("preserves the original item list when no complete snapshot is available", () => {
    const damaged = {...bill.sectionPricing!, lines: bill.sectionPricing!.lines.slice(0, 1)};
    for (const sectionPricing of [undefined, damaged]) {
      const dom = parse(receiptCopies(venue, {...bill, sectionPricing}, [], [])[0].html);
      expect(dom.querySelector(".receipt-section")).toBeNull();
      expect(dom.querySelectorAll(".receipt-items tbody tr")).toHaveLength(2);
    }
  });
});
