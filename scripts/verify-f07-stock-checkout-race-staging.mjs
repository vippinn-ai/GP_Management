// Uses dedicated synthetic fixtures under one staging-only organization. The
// coordinator holds that fixture's item row until pg_blocking_pids sees both RPCs.
// Run after the fixture SQL creates both items/tabs and authorizes these two test roles.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { checkout } from "./verify-f07-customer-tab-rejection-local.mjs";
import { sanitizeRunId } from "./playwright-staging-env.mjs";
import { inventoryRaceSessions,awaitInventoryRaceGate } from "./f07-inventory-race-staging.mjs";

const [directory,runInput,order] = process.argv.slice(2);
assert.ok(directory && runInput && ["sale-first","stock-first"].includes(order));
const run=sanitizeRunId(runInput);
const org="f07-stock-race-"+run;
const tab="race-tab-"+order, item="race-item-"+order;
const sessions=await inventoryRaceSessions(directory,org);
const {admin,adminId,cashier,cashierId}=sessions;
const financial={...checkout(tab,item),organization_id:org,mutation_id:run+"-"+order+"-checkout"};
const stock={organization_id:org,mutation_id:run+"-"+order+"-stock",entity_type:"inventory_item",entity_id:item,mutation_kind:"recordInventoryStockMovement",
  payload:{movement_type:order==="sale-first"?"restock":"adjustment",quantity:order==="sale-first"?4:2,reason:"F07 staging checkout overlap",
    stock_movement_id:"manual-"+order,audit_log_id:"audit-"+order,expected_catalog_revision:0}};
const checkpoint=await awaitInventoryRaceGate(sessions,directory,run,order,org);
async function execute(db,name,cmd){
  const {data,error}=await db.rpc(name,{payload:cmd});
  if(error)throw Error(name+" failed: "+error.code+" "+error.message);
  return data;
}
const commands=[()=>execute(cashier,"commit_checkout_bill_v2",financial),()=>execute(admin,"commit_inventory_stock_movement",stock)];
if(order==="stock-first")commands.reverse();
const first=commands[0]();
await delay(1500);
const second=commands[1]();
const results=await Promise.all([first,second]);
const sale=order==="sale-first"?results[0]:results[1], moved=order==="sale-first"?results[1]:results[0];
assert.equal(sale.mutation_id,financial.mutation_id);
assert.equal(moved.mutation_id,stock.mutation_id);
assert.deepEqual([moved.stock_before,moved.stock_after],order==="sale-first"?[9,13]:[10,8]);
const replay=await execute(admin,"commit_inventory_stock_movement",stock);
assert.deepEqual(replay,{...moved,idempotent:true});
const output={org,order,adminId,cashierId,stockBefore:moved.stock_before,stockAfter:moved.stock_after,
  stockEvent:moved.event_id,checkoutEvent:sale.event_id,stockServerMs:moved.server_duration_ms,checkoutServerMs:sale.server_duration_ms,replay:true};
writeFileSync(checkpoint+".result.json",JSON.stringify(output,null,2),{flag:"wx"});
console.log(JSON.stringify(output));
