import { handoffStagingReceipt } from "./stagingReceiptPrinter";
import { jsPDF } from "jspdf";
import * as XLSX from "xlsx";
import type { Bill, BusinessProfile, Payment } from "./types";
import { currency, downloadBlob, escapeHtml, formatDateTime } from "./utils";

interface ReportRow {
  billNumber: string;
  date: string;
  station: string;
  customer: string;
  paymentMode: string;
  total: number;
  status: string;
}

interface ReceiptDisplayEntry {
  id: string;
  title: string;
  detail: string;
  amount: string;
  isDiscount?: boolean;
}

interface ReceiptPreviewModel {
  brandTitle: string;
  brandSubtitle: string;
  infoLines: string[];
  metaRows: Array<{ label: string; value: string }>;
  entries: ReceiptDisplayEntry[];
  subtotal: string;
  discount: string;
  roundOff?: string;
  total: string;
  previousDueSummary?: {
    billNumbers: string;
    total: string;
    cash: string;
    upi: string;
  };
  footer: string;
}

export function exportRowsToCsv(rows: ReportRow[], filename: string): void {
  const header = ["Bill Number", "Date", "Station", "Customer", "Payment Mode", "Total", "Status"];
  const lines = [header.join(",")];

  for (const row of rows) {
    lines.push(
      [
        row.billNumber,
        row.date,
        row.station,
        row.customer,
        row.paymentMode,
        row.total.toFixed(2),
        row.status
      ]
        .map((cell) => `"${String(cell).replaceAll('"', '""')}"`)
        .join(",")
    );
  }

  downloadBlob(new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" }), filename);
}

export function exportRowsToXlsx(rows: ReportRow[], filename: string): void {
  const sheet = XLSX.utils.json_to_sheet(rows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "Daily Report");
  const output = XLSX.write(workbook, { bookType: "xlsx", type: "array" });
  downloadBlob(
    new Blob([output], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    }),
    filename
  );
}

export function exportRowsToPdf(rows: ReportRow[], filename: string, businessName: string): void {
  const pdf = new jsPDF({ unit: "pt", format: "a4" });
  let y = 48;

  pdf.setFontSize(18);
  pdf.text(`${businessName} Daily Report`, 40, y);
  y += 24;
  pdf.setFontSize(10);
  pdf.text(`Generated: ${new Date().toLocaleString("en-IN")}`, 40, y);
  y += 28;

  pdf.setFontSize(9);
  for (const row of rows) {
    const line = `${row.billNumber} | ${row.date} | ${row.station} | ${row.customer} | ${row.paymentMode.toUpperCase()} | ${pdfSafeText(currency(row.total))} | ${row.status}`;
    const wrapped = pdf.splitTextToSize(line, 520);
    pdf.text(wrapped, 40, y);
    y += wrapped.length * 12 + 4;
    if (y > 780) {
      pdf.addPage();
      y = 48;
    }
  }

  pdf.save(filename);
}

export async function downloadReceiptPdf(business: BusinessProfile, bill: Bill, allBills?: Bill[], allPayments?: Payment[]): Promise<void> {
  const receipt = buildReceiptPreviewModel(business, bill, allBills, allPayments);
  const width = 80 * 72 / 25.4;
  const margin = 4 * 72 / 25.4;
  const printableWidth = width - margin * 2;
  const lineHeight = 10;
  const pdf = new jsPDF({ unit: "pt", format: [width, 300] });
  pdf.setFont("courier", "normal");
  pdf.setFontSize(8);
  const rows: Array<{ left: string; right?: string; bold?: boolean; centered?: boolean; size: number }> = [];
  function addRow(left: string, right?: string, bold = false, centered = false, size = 8) {
    pdf.setFontSize(size);
    pdf.setFont(centered ? "helvetica" : "courier", bold ? "bold" : "normal");
    const amount = right ? pdfSafeText(right) : undefined;
    const available = printableWidth - (amount ? pdf.getTextWidth(amount) + 6 : 0);
    const lines: string[] = pdf.splitTextToSize(pdfSafeText(left), available);
    lines.forEach((text, i) => rows.push({ left: text, right: i === lines.length - 1 ? amount : undefined, bold, centered, size }));
  }

  const balances = receiptBalanceRows(bill);
  const amountPaid = balances.find((row) => row.label === "Amount paid");
  const remaining = balances.find((row) => row.label === "Remaining due");
  addRow(receipt.brandTitle, undefined, true, true, 12);
  if (receipt.brandSubtitle) addRow(receipt.brandSubtitle, undefined, false, true);
  for (const line of receipt.infoLines) addRow(line, undefined, false, true);
  addRow(balances[0].value, undefined, true);
  addRow("");
  for (const row of receipt.metaRows) {
    if (!balances.some((balance) => balance.label === row.label)) {
      const label = row.label === "Bill No" ? "Bill" : row.label === "Issued At" ? "Issued" : row.label;
      addRow(label + ": " + row.value);
    }
  }
  const separator = "-".repeat(Math.floor(printableWidth / pdf.getTextWidth("-")));
  addRow(separator);
  for (const item of receipt.entries) {
    addRow(item.title);
    addRow(item.detail.replaceAll(" × ", " x "), item.amount);
  }
  addRow("Subtotal", receipt.subtotal);
  addRow("Discount", receipt.discount);
  if (receipt.roundOff) addRow("Round off", receipt.roundOff);
  addRow("TOTAL", receipt.total, true);
  if (amountPaid) addRow("Paid", amountPaid.value);
  if (remaining) addRow("Balance due", remaining.value);
  if (receipt.previousDueSummary) {
    const previous = receipt.previousDueSummary;
    addRow(separator);
    addRow("Previous dues paid", previous.total);
    addRow("Bills: " + previous.billNumbers);
    addRow("Cash", previous.cash);
    addRow("UPI", previous.upi);
  }
  addRow(separator);
  if (receipt.footer) addRow(receipt.footer);

  // Size paper after wrapping all fields. A very long copy continues on additional
  // labelled pages within jsPDF's maximum supported page dimension.
  const rowsPerPage = 600;
  for (const copy of receiptCopyLabels(bill)) {
    for (let start = 0; start < rows.length; start += rowsPerPage) {
      const pageRows = rows.slice(start, start + rowsPerPage);
      const height = margin * 2 + lineHeight + pageRows.reduce((sum, row) => sum + row.size + 2, 0);
      pdf.addPage([width, height], height < width ? "landscape" : "portrait");
      let y = margin + 7;
      pdf.setFont("courier", "bold");
      pdf.setFontSize(8);
      pdf.text(copy + (start ? " COPY (CONTINUED)" : " COPY"), width / 2, y, { align: "center" });
      for (const row of pageRows) {
        y += row.size + 2;
        pdf.setFontSize(row.size);
        pdf.setFont(row.centered ? "helvetica" : "courier", row.bold ? "bold" : "normal");
        pdf.text(row.left, row.centered ? width / 2 : margin, y, { align: row.centered ? "center" : "left" });
        if (row.right) pdf.text(row.right, width - margin, y, { align: "right" });
      }
    }
  }
  pdf.deletePage(1); // The initial page was used to measure text before sizing the copies.
  pdf.save(`${bill.billNumber}.pdf`);
}

type ReceiptBalance = Pick<Bill, "status" | "amountPaid" | "amountDue"> &
  Partial<Pick<Bill, "total" | "receiptBalanceUnverified">>;

export function receiptCopyLabels(bill: ReceiptBalance): ("CUSTOMER" | "VENUE")[] {
  const paid = receiptBalanceRows(bill).some(row => row.label === "Payment status" && row.value === "PAID");
  return paid ? ["CUSTOMER", "VENUE"] : ["CUSTOMER"];
}

function receiptSheets(business: BusinessProfile, bill: Bill, allBills?: Bill[], allPayments?: Payment[], venueOnly = false): string {
  const receipt = buildReceiptPreviewModel(business, bill, allBills, allPayments);
  const safe = (value: string) => escapeHtml(value.replaceAll("₹", "Rs "));
  const row = (label: string, value: string) =>
    `<div class="amount"><span>${safe(label)}</span><span>${safe(value)}</span></div>`;
  const balances = receiptBalanceRows(bill);
  const status = balances.find(r => r.label === "Payment status" || r.label === "Bill status");
  const extra = receipt.previousDueSummary;
  const content = `
    <div class="receipt-brand">
      <div class="receipt-brand-title">${safe(receipt.brandTitle)}</div>
      ${receipt.brandSubtitle ? `<div class="receipt-brand-subtitle">${safe(receipt.brandSubtitle)}</div>` : ""}
      <div class="receipt-info">${receipt.infoLines.map(line => `<div>${safe(line)}</div>`).join("")}</div>
    </div>
    <div>${safe(status?.value ?? "")}</div>
    <div class="meta">${receipt.metaRows.filter(r => !balances.some(b => b.label === r.label)).map(r =>
      `<div>${safe(r.label === "Bill No" ? "Bill" : r.label === "Issued At" ? "Issued" : r.label)}: ${safe(r.value)}</div>`).join("")}</div>
    <hr>${receipt.entries.map(e => `<div>${safe(e.title)}</div>${row(e.detail.replace(" × ", " x "), e.amount)}`).join("")}
    ${row("Subtotal", receipt.subtotal)}${row("Discount", receipt.discount)}
    ${receipt.roundOff ? row("Round off", receipt.roundOff) : ""}${row("TOTAL", receipt.total)}
    ${balances.filter(r => r.label === "Amount paid" || r.label === "Remaining due").map(r =>
      row(r.label === "Amount paid" ? "Paid" : "Balance due", r.value)).join("")}
    ${extra ? `<hr>${row("Previous dues paid",extra.total)}${row("Bills",extra.billNumbers)}${row("Cash / UPI",extra.cash+" / "+extra.upi)}` : ""}
    <hr><div>${safe(receipt.footer)}</div>`;
  return receiptCopyLabels(bill).filter(copy => !venueOnly || copy === "VENUE").map(copy =>
    `<article class="receipt-shell" data-copy="${copy}"><header>${copy} COPY</header>${content}</article>`).join("");
}

function wrapReceiptSheets(billNumber: string, copies: string): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Receipt ${escapeHtml(billNumber)}</title><style>
    @page {size:auto; margin:0}
    * {box-sizing:border-box}
    body {margin:0;color:black;background:white;font:12px/1.25 "Courier New",monospace}
    .receipt-shell {width:72mm;margin:0 auto;padding:2mm 0;overflow-wrap:anywhere}
    header {text-align:center;font-weight:bold}
    .receipt-brand {text-align:center;font-family:Arial,sans-serif;margin:1mm 0 2mm}
    .receipt-brand-title {font-size:16px;font-weight:800;letter-spacing:.08em}
    .receipt-brand-subtitle {font-size:10px;margin-top:1mm}
    .receipt-info {margin-top:2.5mm;font-size:11px;line-height:1.45;white-space:pre-line}
    .meta {margin-top:1em}
    hr {border:0;border-top:1px dashed black;margin:.45em 0}
    .amount {display:grid;grid-template-columns:minmax(0,1fr) auto;gap:1ch}
    .amount span:last-child {text-align:right}
    .receipt-shell+.receipt-shell {margin-top:1em;break-before:page}
    @media print {.receipt-shell+.receipt-shell {margin-top:0}}
  </style></head><body>${copies}</body></html>`;
}

export function receiptHtml(business: BusinessProfile, bill: Bill, allBills?: Bill[], allPayments?: Payment[]): string {
  return wrapReceiptSheets(bill.billNumber, receiptSheets(business, bill, allBills, allPayments));
}

function openReceiptSheets(billNumber: string, sheets: string, automatic: boolean) {
  if (!sheets) return;
  const html = wrapReceiptSheets(billNumber, sheets);
  const receiptWindow = window.open("", "_blank", "width=420,height=720");
  receiptWindow?.document.write(html);
  receiptWindow?.document.close();
  if (automatic) void handoffStagingReceipt(billNumber, html);
}

export function openReceiptWindow(business: BusinessProfile, bill: Bill, allBills?: Bill[], allPayments?: Payment[], settledPreviousBills: Bill[] = [], automatic = false): void {
  const sheets = receiptSheets(business, bill, allBills, allPayments);
  const previous = settledPreviousBills.map(b => receiptSheets(business, b, allBills, allPayments, true)).join("");
  openReceiptSheets(bill.billNumber, sheets + previous, automatic);
}

export function openSettlementVenueCopies(data: Pick<import("./types").AppData, "bills" | "payments" | "businessProfile">, ids: Set<string>): void {
  const settled = data.bills.filter(b => ids.has(b.id) && receiptCopyLabels(b).includes("VENUE"));
  if (settled.length) openReceiptSheets(settled[0].billNumber,
    settled.map(b => receiptSheets(data.businessProfile, b, data.bills, data.payments, true)).join(""), true);
}

export function buildReceiptPreviewModel(business: BusinessProfile, bill: Bill, allBills?: Bill[], allPayments?: Payment[]): ReceiptPreviewModel {
  const brand = getReceiptBrandHeader(business);
  const replacementOfBill = bill.replacementOfBillId
    ? allBills?.find((entry) => entry.id === bill.replacementOfBillId)
    : undefined;
  const replacedByBill = bill.replacedByBillId
    ? allBills?.find((entry) => entry.id === bill.replacedByBillId)
    : undefined;
  const infoLines = [business.address, business.primaryPhone, business.secondaryPhone].filter(Boolean) as string[];
  const previousDuePayments = (allPayments ?? []).filter(
    (payment) => payment.relatedCheckoutBillId === bill.id && payment.billId !== bill.id
  );
  const previousDueSummary = previousDuePayments.length > 0
    ? {
        billNumbers: Array.from(new Set(previousDuePayments.map((payment) => {
          const relatedBill = allBills?.find((entry) => entry.id === payment.billId);
          return relatedBill?.billNumber ?? payment.billId;
        }))).join(", "),
        total: currency(previousDuePayments.reduce((sum, payment) => sum + payment.amount, 0)),
        cash: currency(previousDuePayments.reduce((sum, payment) => sum + (payment.mode === "cash" ? payment.amount : 0), 0)),
        upi: currency(previousDuePayments.reduce((sum, payment) => sum + (payment.mode === "upi" ? payment.amount : 0), 0))
      }
    : undefined;
  const entries: ReceiptDisplayEntry[] = [
    ...bill.lines.map((line) => ({
      id: line.id,
      title: line.description,
      detail: `${line.quantity} × ${currency(line.unitPrice)}`,
      amount: currency(line.subtotal)  // show undiscounted line total; discounts shown as separate entries below
    })),
    ...bill.lineDiscounts.map((discount) => ({
      id: discount.id,
      title: `Discount`,
      detail: discount.reason,
      amount: `-${currency(discount.amount)}`,
      isDiscount: true
    }))
  ];

  return {
    brandTitle: brand.title,
    brandSubtitle: brand.subtitle,
    infoLines,
    metaRows: [
      { label: "Bill No", value: bill.billNumber },
      { label: "Issued At", value: formatDateTime(bill.issuedAt) },
      ...(bill.customerName ? [{ label: "Customer", value: bill.customerName }] : []),
      ...(bill.customerPhone ? [{ label: "Phone", value: bill.customerPhone }] : []),
      ...receiptPaymentRows(bill, allPayments),
      ...receiptBalanceRows(bill),
      ...(bill.replacementOfBillId
        ? [{ label: "Replaces", value: replacementOfBill?.billNumber ?? bill.replacementOfBillId }]
        : []),
      ...(bill.replacedByBillId
        ? [{ label: "Superseded By", value: replacedByBill?.billNumber ?? bill.replacedByBillId }]
        : [])
    ],
    entries,
    subtotal: currency(bill.subtotal),
    discount: currency(bill.totalDiscountAmount),
    roundOff:
      bill.roundOffEnabled || Math.abs(bill.roundOffAmount) > 0.0001
        ? currency(bill.roundOffAmount)
        : undefined,
    total: currency(bill.total),
    previousDueSummary,
    footer: business.receiptFooter
  };
}

export function receiptPaymentRows(bill: Pick<Bill, "id" | "paymentMode" | "amountPaid" | "receiptBalanceUnverified" | "receiptPaymentModeUnverified">, payments: Payment[] = []) {
  const recordedMode = !bill.receiptPaymentModeUnverified && bill.paymentMode
    ? bill.paymentMode.toUpperCase() : "METHOD UNAVAILABLE";
  if (recordedMode === "CASH" || recordedMode === "UPI") {
    return [{ label: "Payment", value: recordedMode }];
  }
  if (bill.amountPaid === 0 && !bill.receiptBalanceUnverified) {
    return [{ label: "Payment", value: recordedMode }];
  }
  const totals = { cash: 0, upi: 0 };
  const unknown = [{ label: "Payment", value: "METHOD UNAVAILABLE" }];
  const seen = new Set<string>();
  for (const p of payments.filter(p => p.billId === bill.id)) {
    const paise = Math.round(p.amount * 100);
    if (!p.id || seen.has(p.id) || (p.mode !== "cash" && p.mode !== "upi") || !Number.isSafeInteger(paise) || paise <= 0) return unknown;
    seen.add(p.id);
    totals[p.mode] += paise;
  }
  const paid = totals.cash + totals.upi;
  if (bill.receiptBalanceUnverified || !paid || paid !== Math.round(bill.amountPaid * 100)) return unknown;
  if (!totals.cash || !totals.upi) return [{ label: "Payment", value: totals.cash ? "CASH" : "UPI" }];
  return [
    { label: "Payment", value: "SPLIT (CASH + UPI)" },
    { label: "Cash Paid", value: currency(totals.cash / 100) },
    { label: "UPI Paid", value: currency(totals.upi / 100) }
  ];
}

export function receiptBalanceRows(bill: ReceiptBalance) {
  if (bill.status !== "issued" && bill.status !== "pending") {
    return [{ label: "Bill status", value: bill.status?.toUpperCase() || "UNAVAILABLE" }];
  }

  const paid = Math.round(bill.amountPaid * 100);
  const due = Math.round(bill.amountDue * 100);
  if (bill.receiptBalanceUnverified || ![bill.amountPaid, bill.amountDue].every(amount => Number.isFinite(amount) && amount >= 0) ||
      (bill.total !== undefined && paid + due !== Math.round(bill.total * 100)) ||
      (bill.status === "pending" && due === 0)) {
    return [{ label: "Payment status", value: "BALANCE UNAVAILABLE" }];
  }

  const status = due === 0 ? (paid > 0 ? "PAID" : "NO CHARGE") : paid > 0 ? "PART PAID" : "UNPAID";
  return [
    { label: "Payment status", value: status },
    { label: "Amount paid", value: currency(bill.amountPaid) },
    { label: "Remaining due", value: currency(bill.amountDue) }
  ];
}

function getReceiptBrandHeader(business: BusinessProfile) {
  const normalizedName = business.name.replace(/\s+/g, " ").trim();
  const match = normalizedName.match(/(.+?)\s+gaming lounge$/i);
  const rawTitle = match ? match[1] : normalizedName;
  return {
    title: rawTitle.replace(/([a-z])([A-Z])/g, "$1 $2").toUpperCase(),
    subtitle: match ? "Gaming Lounge" : ""
  };
}

export function pdfSafeText(value: string): string {
  return value.replaceAll("₹", "Rs ");
}

export type { ReportRow, ReceiptPreviewModel };
