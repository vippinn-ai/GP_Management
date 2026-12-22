import { receiptLines } from "./itemQuantities";
import { brand as venueBrand, displayProfile, isBreakPerfect } from "./brand";
import { billPriceDisclosure } from "./billPriceDisclosure";
import { receiptTaxTable } from "./receiptTaxTable";
import { validatedSectionPricing } from "./sectionSnapshot";
import type { ReceiptCopy } from "./receiptPrinter";
import { jsPDF } from "jspdf";
import * as XLSX from "xlsx";
import type { Bill, BusinessProfile, Payment } from "./types";
import { currency, downloadBlob, escapeHtml, formatDateTime, formatMinutes } from "./utils";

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
  beforeRoundOff?: string;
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

type ReceiptBalance = Pick<Bill, "status" | "amountPaid" | "amountDue"> &
  Partial<Pick<Bill, "total" | "receiptBalanceUnverified">>;

export function receiptCopyLabels(bill: ReceiptBalance): ("CUSTOMER" | "VENUE")[] {
  const paid = receiptBalanceRows(bill).some(row => row.label === "Payment status" && row.value === "PAID");
  return paid ? ["CUSTOMER", "VENUE"] : ["CUSTOMER"];
}

function sectionItems(bill: Bill): string | undefined {
  const pricing = validatedSectionPricing(bill);
  if (!pricing) return;
  const amounts = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const byLine = new Map(pricing.lines.map(line => [line.lineId, line]));
  const hours = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
  const lines = receiptLines(bill);
  return pricing.sections.map(group => {
    const label = escapeHtml(group.label ?? group.section);
    const items = lines.flatMap(line => {
      const saved = byLine.get(line.id);
      if (!saved || (pricing.version === 2 && line.type === "combo_detail" && saved.billedMinutes === 0)) return [];
      if (saved.allocations?.length) {
        const part = saved.allocations.find(allocation => allocation.section === group.section);
        return part ? [{line, saved, share: part.subtotal as number | undefined}] : [];
      }
      return saved.section === group.section ? [{line, saved, share: undefined}] : [];
    });
    if (!items.length) return "";
    const summary = (label: string, value: number) =>
      `<div class="amount section-summary"><span>${escapeHtml(group.label ?? group.section)} ${label}</span><span>${amounts.format(value)}</span></div>`;
    let taxRows = "";
    if (pricing.version === 2) {
      taxRows = pricing.taxLayout === "components" ? receiptTaxTable(group.section)
        : '<div class="amount section-summary"><span>Tax</span><span>--</span></div>';
    }
    return `<section class="receipt-section"><h2>${label}</h2>
      <table><colgroup><col><col class="qty"><col class="rate"><col class="amt"></colgroup>
      <thead><tr><th>Item</th><th>Qty</th><th>Rate</th><th>Amount</th></tr></thead><tbody>
      ${items.map(({line, saved, share}) => {
        let qty = String(line.quantity);
        let rate = amounts.format(share === undefined ? line.unitPrice : share / line.quantity);
        let item = share === undefined ? line.description : line.description + " (category share)";
        if (line.type === "session_charge" && saved.billedMinutes !== undefined) {
          // The committed description retains the checkout RPC's audit format.
          // Remove only the generated suffix matching this charge's saved time.
          const duration = " (" + formatMinutes(saved.billedMinutes) + ")";
          const suffix = " session" + duration;
          if (item.endsWith(suffix)) item = item.slice(0, -suffix.length);
          else if (item.endsWith(" extra time" + duration)) item = item.slice(0, -duration.length);
          const billedHours = saved.billedMinutes / 60;
          qty = (billedHours > 0 && billedHours < 0.01 ? "<0.01" : hours.format(billedHours)) + " h";
          rate = saved.hourlyRate === undefined ? "—" : amounts.format(saved.hourlyRate) + "/hr";
        }
        return `<tr><td>${escapeHtml(item)}</td><td>${escapeHtml(qty)}</td><td>${rate}</td><td>${amounts.format(share ?? line.subtotal)}</td></tr>`;
      }).join("")}</tbody></table>
      ${summary("Subtotal", group.subtotal)}${summary("Discount", group.discount ? -group.discount : 0)}${taxRows}${summary("Total", group.total)}
    </section>`;
  }).join("");
}

interface CheckDetails {
  rows: { number: string; due: number; amount: number }[];
  total: number;
}

function receiptArticles(business: BusinessProfile, bill: Bill, allBills?: Bill[], allPayments?: Payment[], venueOnly = false, check?: CheckDetails, reprint = false) {
  const receipt = buildReceiptPreviewModel(business, bill, allBills, allPayments, false);
  const safe = (value: string) => escapeHtml(value.replaceAll("₹", "Rs "));
  const row = (label: string, value: string) =>
    `<div class="amount"><span>${safe(label)}</span><span>${safe(value)}</span></div>`;
  const balances = receiptBalanceRows(bill);
  const status = balances.find(r => r.label === "Payment status" || r.label === "Bill status");
  const extra = receipt.previousDueSummary;
  const grouped = sectionItems(bill);
  const items = grouped ?? `<table class="receipt-items"><thead><tr><th scope="col">Item</th><th scope="col">Amount</th></tr></thead>
      <tbody>${receipt.entries.map(e => `<tr><td>${safe(e.title)}<div class="item-detail">${safe(e.detail.replace(" × ", " x "))}</div></td><td>${safe(e.amount)}</td></tr>`).join("")}</tbody>
    </table>`;
  const content = (venue: boolean) => `
    <div class="receipt-brand">
      <div class="receipt-brand-title">${safe(receipt.brandTitle)}</div>
      ${receipt.brandSubtitle ? `<div class="receipt-brand-subtitle">${safe(receipt.brandSubtitle)}</div>` : ""}
      <div class="receipt-info">${receipt.infoLines.map(line => `<div>${safe(line)}</div>`).join("")}</div>
    </div>
    ${status && (venue || status.label === "Bill status") ? `<div>${safe(status.value)}</div>` : ""}
    <div class="meta">${[...receipt.metaRows, ...(venue ? receiptPaymentRows(bill, allPayments) : [])].map(r =>
      `<div>${safe(r.label === "Bill No" ? (check ? "Check" : "Bill") : r.label === "Issued At" ? (check ? "Reviewed" : "Issued") : r.label)}: ${safe(r.value)}</div>`).join("")}</div>
    ${grouped ? "<div>Amounts in INR</div>" : ""}
    ${items}
    ${grouped ? "" : row("Subtotal", receipt.subtotal) + row("Discount", receipt.discount)}
    ${receipt.beforeRoundOff ? row("Before round-off", receipt.beforeRoundOff) : ""}${receipt.roundOff ? row("Round off", receipt.roundOff) : ""}<div class="receipt-total">${row(grouped ? "GRAND TOTAL" : "TOTAL", receipt.total)}</div>
    ${check ? check.rows.map(due => row("Previous " + due.number + (due.amount < due.due ? " of Rs " + due.due.toFixed(2) : ""), "Rs " + due.amount.toFixed(2))).join("") +
      `<div class="receipt-total">${row("AMOUNT PAYABLE", "Rs " + (bill.total + check.total).toFixed(2))}</div>` : ""}
    ${(venue ? balances : []).filter(r => r.label === "Amount paid" || r.label === "Remaining due").map(r =>
      row(r.label === "Amount paid" ? "Paid" : "Balance due", r.value)).join("")}
    ${venue && extra ? `<hr>${row("Previous dues paid",extra.total)}${row("Bills",extra.billNumbers)}${row("Cash / UPI",extra.cash+" / "+extra.upi)}` : ""}
    ${grouped ? `<footer>${safe(receipt.footer)}</footer>` : `<hr><div>${safe(receipt.footer)}</div>`}`;
  return receiptCopyLabels(bill).filter(copy => !venueOnly || copy === "VENUE").map(copy => ({
    copy, article: `<article class="receipt-shell${grouped ? " grouped" : ""}" data-copy="${copy}"><header>${check ? "UNPAID - CUSTOMER CHECK" : reprint ? "VENUE REPRINT" : copy + " COPY"}</header>${content(copy === "VENUE")}</article>`
  }));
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
    .receipt-info {overflow-wrap:anywhere;margin-top:2.5mm;font-size:11px;line-height:1.45;white-space:pre-line}
    .meta {margin-top:1em}
    hr {border:0;border-top:1px dashed black;margin:.45em 0}
    .receipt-items {width:100%;border-collapse:collapse;margin:.55em 0 .4em;border-block:1px solid black}
    .receipt-items th,.receipt-items td {text-align:left;vertical-align:top;padding:.28em 0}
    .receipt-items th {border-bottom:1px dashed black}
    .receipt-items :is(th,td):first-child {padding-right:1ch;overflow-wrap:anywhere}
    .receipt-items :is(th,td):last-child {width:1%;min-width:10ch;text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
    .grouped {padding:2mm 1mm;font:12px/1.35 Arial,sans-serif;font-variant-numeric:tabular-nums}
    .grouped header {font-weight:normal}
    .grouped .receipt-brand {margin:4px 0 0}
    .grouped .receipt-brand-title {font:bold 17px Arial;letter-spacing:1px}
    .grouped .receipt-brand-subtitle {font-size:12px;margin-top:1px}
    .grouped .receipt-info {margin-top:5px;font:11px/1.3 Arial}
    .grouped .meta {border-top:1px dashed;margin-top:8px;padding-top:5px}
    .receipt-section {border-top:1px solid;margin-top:7px;padding-top:5px}
    .receipt-section h2 {margin:0 0 3px;font-size:12px;font-weight:700;letter-spacing:.05em;text-transform:uppercase}
    .receipt-section table {width:100%;border-collapse:collapse;table-layout:fixed;margin-bottom:3px}
    .receipt-section .qty {width:13%}
    .receipt-section .rate {width:24%}
    .receipt-section .amt {width:21%}
    .receipt-section th,.receipt-section td {text-align:right;vertical-align:top;padding:3px 0 3px 2px}
    .receipt-section th:first-child,.receipt-section td:first-child {text-align:left;padding:3px 5px 3px 0}
    .receipt-section thead th,.receipt-section tbody {border-bottom:1px dashed}
    .receipt-section .receipt-tax {margin:4px 0}
    .receipt-tax td,.receipt-tax th {white-space:nowrap}
    .grouped .amount {line-height:1.4}
    .section-summary:last-child {font-weight:bold;margin-top:2px}
    .grouped .receipt-total {font-size:14px;border-block:3px double;margin:9px 0 4px;padding:4px 0}
    .grouped footer {text-align:center;margin:8px 0 3px}
    .item-detail {font-size:11px}
    .receipt-total {border-top:1px dashed black;margin-top:.25em;padding-top:.25em;font-weight:bold}
    .amount {display:grid;grid-template-columns:minmax(0,1fr) auto;gap:1ch}
    .amount span:last-child {text-align:right}
    .receipt-shell+.receipt-shell {margin-top:1em;break-before:page}
    @media print {.receipt-shell+.receipt-shell {margin-top:0}}
  </style></head><body>${copies}</body></html>`;
}

export function receiptHtml(business: BusinessProfile, bill: Bill, allBills?: Bill[], allPayments?: Payment[]): string {
  return wrapReceiptSheets(bill.billNumber, receiptArticles(business, bill, allBills, allPayments).map(row => row.article).join(""));
}

export function venueReprint(business: BusinessProfile, bill: Bill, bills: Bill[], payments: Payment[]): ReceiptCopy | null {
  if (bill.status !== "issued") return null;
  const [sheet] = receiptArticles(business, bill, bills, payments, true, undefined, true);
  if (!sheet) return null;
  const suffix = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  const job = bill.billNumber + "-REPRINT-" + suffix;
  return { billId: job, billNumber: job, copy: "VENUE", html: wrapReceiptSheets(bill.billNumber, sheet.article) };
}

export function customerCheckCopy(business: BusinessProfile, bill: Bill, details: CheckDetails): ReceiptCopy {
  const [{ article }] = receiptArticles(business, bill, [], [], false, details);
  return { billId: bill.id, billNumber: bill.billNumber, copy: "CUSTOMER", html: wrapReceiptSheets(bill.billNumber, article) };
}

export function receiptCopies(business: BusinessProfile, bill: Bill, allBills: Bill[], payments: Payment[], venueOnly = false): ReceiptCopy[] {
  return receiptArticles(business, bill, allBills, payments, venueOnly).map(({copy, article}) => ({
    billId: bill.id, billNumber: bill.billNumber, copy, html: wrapReceiptSheets(bill.billNumber, article)
  }));
}

export function buildReceiptPreviewModel(business: BusinessProfile, bill: Bill, allBills?: Bill[], allPayments?: Payment[], includePaymentDetails = true): ReceiptPreviewModel {
  business = displayProfile(business);
  const brand = getReceiptBrandHeader(business);
  const replacementOfBill = bill.replacementOfBillId
    ? allBills?.find((entry) => entry.id === bill.replacementOfBillId)
    : undefined;
  const replacedByBill = bill.replacedByBillId
    ? allBills?.find((entry) => entry.id === bill.replacedByBillId)
    : undefined;
  const infoLines = [business.address, business.primaryPhone, business.secondaryPhone, isBreakPerfect(business.name) && venueBrand.website].filter(Boolean) as string[];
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
    ...receiptLines(bill).map((line) => ({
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
      ...(includePaymentDetails ? [...receiptPaymentRows(bill, allPayments), ...receiptBalanceRows(bill)] : []),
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
    beforeRoundOff: bill.receiptPricingDisclosureVersion === 1 && (bill.roundOffEnabled || Math.abs(bill.roundOffAmount) > 0.0001)
      ? currency(billPriceDisclosure(bill.total, bill.roundOffAmount).beforeRoundPaise / 100) : undefined,
    roundOff:
      bill.roundOffEnabled || Math.abs(bill.roundOffAmount) > 0.0001
        ? currency(bill.receiptPricingDisclosureVersion === 1 ? billPriceDisclosure(bill.total, bill.roundOffAmount).roundOffPaise / 100 : bill.roundOffAmount)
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
  if (isBreakPerfect(normalizedName)) return { title: "BREAK PERFECT", subtitle: "Billiards and Bar" };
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
