import type { Bill, BillLine, SessionItem } from "./types";

type Sale = Pick<SessionItem, "inventoryItemId" | "name" | "unitPrice" | "soldAsPackOf" | "saleVariantId" | "stockUnitsPerSale">;

// A name is a snapshot, never the identity of a product.
export function saleKey(item: Sale) {
  return JSON.stringify([item.inventoryItemId, item.name, item.unitPrice, item.soldAsPackOf,
    item.saleVariantId, item.stockUnitsPerSale ?? item.soldAsPackOf ?? 1]);
}

export function matchingItem(items: SessionItem[], line: SessionItem) {
  if (line.comboApplicationId || line.comboId || !line.inventoryItemId) return;
  const key = saleKey(line);
  return items.find(item => !item.comboApplicationId && !item.comboId && saleKey(item) === key);
}

// Keep the first row's position and target the last underlying item for a single step.
export function orderRows(items: SessionItem[]) {
  const rows: { id: string; item: SessionItem; quantity: number }[] = [];
  const groups = new Map<string, typeof rows[number]>();
  for (const item of items) {
    const key = saleKey(item);
    const standalone = item.inventoryItemId && !item.comboApplicationId && !item.comboId;
    const row = standalone ? groups.get(key) : undefined;
    if (row) {
      row.quantity += item.quantity;
      row.item = item;
    } else {
      const next = { id: item.id, item, quantity: item.quantity };
      rows.push(next);
      if (standalone) groups.set(key, next);
    }
  }
  return rows;
}

// Never change the issued bill or use combined lines for pricing/discount allocation.
export function receiptLines(bill: Bill): BillLine[] {
  const discounted = new Set(bill.lineDiscounts.map(d => d.targetId));
  const sections = new Map(bill.sectionPricing?.lines.map(s => [s.lineId, s]));
  const groups = new Map<string, BillLine>();
  const rows: BillLine[] = [];
  for (const line of bill.lines) {
    const section = sections.get(line.id);
    if (line.type !== "inventory_item" || !line.inventoryItemId || line.comboId || line.comboApplicationId ||
        line.discountAmount || discounted.has(line.id) || section?.allocations?.length ||
        line.total !== line.subtotal || Math.abs(line.quantity * line.unitPrice - line.subtotal) > 0.000001) {
      rows.push(line);
      continue;
    }
    const key = JSON.stringify([line.linkedSessionId, section?.section,
      saleKey({ ...line, inventoryItemId: line.inventoryItemId, name: line.description })]);
    const row = groups.get(key);
    if (row) {
      row.quantity += line.quantity;
      row.subtotal += line.subtotal;
      row.total += line.total;
    } else {
      const next = { ...line };
      groups.set(key, next);
      rows.push(next);
    }
  }
  return rows;
}
