import { expect, it } from "vitest";
import { orderRows, receiptLines } from "./itemQuantities";
import type { Bill, BillLine } from "./types";

const item = {id:"one", name:"Maggi", inventoryItemId:"noodles", quantity:1, unitPrice:60, addedAt:"2026-12-21"};
const line: BillLine = {...item, description:item.name, type:"inventory_item", subtotal:60, total:60, discountAmount:0};

it("keeps product, variant, pack, price, conversion and included rows separate", () => {
  const different = [{inventoryItemId:"other"}, {saleVariantId:"large"}, {soldAsPackOf:2},
    {stockUnitsPerSale:3}, {unitPrice:65}, {comboApplicationId:"included"}, {comboApplicationId:"included"}];
  const lines = [item, ...different.map((fields,i) => ({...item, id:String(i), ...fields})), {...item,id:"last",quantity:2}];
  const rows = orderRows(lines);
  expect(rows).toHaveLength(lines.length - 1);
  expect(rows[0]).toMatchObject({id:"one", quantity:3, item:{id:"last",quantity:2}});
  expect(lines[0].quantity).toBe(1);
});

it("never groups different game sources, section allocations or discounted lines", () => {
  const lines = [line, {...line,id:"discount"}, {...line,id:"source",linkedSessionId:"game"},
    {...line,id:"other"}, {...line,id:"included",comboId:"combo"}, {...line,id:"split"},
    {...line,id:"promotion",discountAmount:5,total:55}];
  const bill = {lines, lineDiscounts:[{targetId:"discount"}], sectionPricing:{lines:lines.map(row =>
    ({lineId:row.id,section:row.id==="other"?"Other":"Food",allocations:row.id==="split"?[{section:"Food",subtotal:60}]:undefined}))}} as Bill;
  expect(receiptLines(bill)).toEqual(lines);
});
