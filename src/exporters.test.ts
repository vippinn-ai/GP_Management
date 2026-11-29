import { describe, expect, it } from "vitest";
import { pdfSafeText, receiptBalanceRows, receiptCopyLabels } from "./exporters";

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
