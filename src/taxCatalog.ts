export interface TaxComponent { name: string; percent: number }
export interface TaxCategory { id: string; name: string; retired: boolean; components: TaxComponent[] }
export interface TaxCatalog {
  revision: number;
  categories: TaxCategory[];
  assignments: Record<string, string>;
  changedAt?: string;
  changedBy?: string;
}
export const defaultTaxCatalog: TaxCatalog = {
  revision: 0,
  categories: ["Food", "Alcohol", "Games", "Other"].map(name => ({
    id: name.toLowerCase(), name, retired: false, components: []
  })),
  assignments: {}
};
export const standardTaxIds = new Set(defaultTaxCatalog.categories.map(c => c.id));

export interface InventoryTaxAssignment { itemId: string; categoryId: string; revision: number }
export function inventoryTaxRpcArgs(assignment: InventoryTaxAssignment) {
  return { p_item: assignment.itemId, p_category: assignment.categoryId, p_revision: assignment.revision };
}
