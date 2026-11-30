import type { TaxComponent } from "./taxCatalog";

export function receiptTaxComponents(categoryId: string): string[] {
  if (categoryId === "alcohol") return ["VAT"];
  if (["food", "games", "other"].includes(categoryId)) return ["SGST", "CGST"];
  return ["--"];
}

// The base is an explicitly supplied example amount in paise. Real checkout
// supplies no declared rate, so the two numeric cells both show hyphens.
export function taxCells(basePaise: number, percent?: number) {
  if (percent === undefined || !Number.isFinite(percent) || percent <= 0 || percent > 100) {
    return {rate: "--", amount: "--"};
  }
  const basisPoints = Math.round(percent * 100);
  const amountPaise = Math.round(basePaise * basisPoints / 10000);
  return {rate: basisPoints / 100 + "%", amount: (amountPaise / 100).toFixed(2)};
}

export function draftReceiptComponents(categoryId: string, components: TaxComponent[]) {
  const defaults = receiptTaxComponents(categoryId);
  const proposed = new Map(components.map(component => [component.name.trim().toUpperCase(), component.percent]));
  const names = [...new Set([...defaults.filter(name => name !== "--"), ...proposed.keys()].filter(Boolean))];
  return (names.length ? names : ["--"]).map(name => ({name, ...taxCells(10000, proposed.get(name))}));
}

export function receiptTaxTable(categoryId: string, example?: {basePaise: number; rateBasisPoints: number}): string {
  const cells = taxCells(example?.basePaise ?? 0, example && example.rateBasisPoints / 100);
  const rows = receiptTaxComponents(categoryId).map(name =>
    `<tr><td>${name}</td><td>${cells.rate}</td><td>${cells.amount}</td></tr>`);
  return `<table class="receipt-tax"><colgroup><col><col class="rate"><col class="amt"></colgroup>
    <thead><tr><th scope="col">Tax</th><th scope="col">Rate</th><th scope="col">Amount</th></tr></thead>
    <tbody>${rows.join("")}</tbody></table>`;
}
