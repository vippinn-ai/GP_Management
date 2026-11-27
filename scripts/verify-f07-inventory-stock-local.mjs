// F07_PG_DEPS=/tmp/f07-local-pg node scripts/verify-f07-session-rejection-local.mjs --stock-movement [--older-admin]
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { checkout } from "./verify-f07-customer-tab-rejection-local.mjs";

const org = "org-primary";
const sku = "manual-stock-item";
function movement(key, type, quantity, extra = {}) {
  return {organization_id:org,mutation_id:key,mutation_kind:"recordInventoryStockMovement",entity_type:"inventory_item",entity_id:sku,
    payload:{movement_type:type,quantity,reason:"  Local inventory check  ",stock_movement_id:"movement-"+key,
      audit_log_id:"audit-"+key,expected_catalog_revision:0,...extra}};
}
async function rpc(client, name, command) {
  return (await client.query("select public."+name+"($1) as receipt",[command])).rows[0].receipt;
}
export async function verifyManualStockMovement({admin,operator,observer,actor,secondActor,mustFail,waitForBlock}) {
  const sql=await readFile(new URL("../supabase/f07-inventory-stock-movement.sql",import.meta.url),"utf8");
  await admin.query("grant select,insert,update,delete,truncate on stock_movements,audit_logs to authenticated,anon");
  await admin.query(sql);
  await admin.query(sql);
  const grants=(await admin.query(`select role,tab,has_table_privilege(role,tab,'SELECT') as reads,
    has_table_privilege(role,tab,'INSERT,UPDATE,DELETE,TRUNCATE') as writes,
    has_function_privilege(role,'commit_inventory_stock_movement(jsonb)','EXECUTE') as calls
    from unnest(array['anon','authenticated']) role cross join unnest(array['audit_logs','stock_movements']) tab`)).rows;
  assert.ok(grants.every(r=>r.reads&&!r.writes&&r.calls===(r.role==="authenticated")));
  await admin.query("insert into inventory_items(organization_id,id,name,stock_qty,price) values ($1,$2,'Tab water',10,12)",[org,sku]);
  const run = (cmd,client=operator)=>rpc(client,"commit_inventory_stock_movement",cmd);
  const state=async()=> (await admin.query(`select stock_qty::float as qty,(raw_data->>'stockQty')::float as raw,
    catalog_revision::int as rev,catalog_row_version::int as seq,catalog_edit_owned as owned
    from inventory_items where organization_id=$1 and id=$2`,[org,sku])).rows[0];
  async function newTab(id) {
    await admin.query("insert into customer_tabs(organization_id,id,customer_name) values ($1,$2,'Stock test')",[org,id]);
    await admin.query(`insert into customer_tab_items(organization_id,customer_tab_id,id,name,quantity,unit_price,inventory_item_id)
      values ($1,$2,'line-'||$2,'Tab water',1,12,$3)`,[org,id,sku]);
  }
  const legacy=(key,patch)=>rpc(operator,"commit_admin_data_change",{organization_id:org,user_id:actor,mutation_id:key,mutation_kind:"commitAdminDataChange",
    entity_type:"admin_data",entity_id:"admin_data",payload:patch});
  const first=movement("manual-first","restock",20);
  await mustFail(run(first,observer),"organization_access_denied");
  await mustFail(run({...first,organization_id:"unknown-org"}),"organization_access_denied");
  for (const extra of [{quantity:0},{quantity:1.25},{quantity:-2},{quantity:1000000000},{movement_type:"sale"},{reason:" "},{user_id:actor},{expected_catalog_revision:-1}]) {
    await mustFail(run({...first,payload:{...first.payload,...extra}}),"invalid_payload");
  }
  await mustFail(run({...first,user_id:actor}),"invalid_payload");
  await admin.query("alter table app_state rename to manual_unavailable_snapshot");
  const receipt=await run(first);
  assert.deepEqual([receipt.stock_before,receipt.stock_after,receipt.catalog_row_version],[10,30,1]);
  assert.deepEqual(receipt.changed_rows,{inventory_items:[sku],stock_movements:["movement-manual-first"],audit_logs:["audit-manual-first"],operational_events:[receipt.event_id]});
  assert.deepEqual(await state(),{qty:30,raw:30,rev:0,seq:1,owned:true});
  assert.deepEqual(await run(first),{...receipt,idempotent:true});
  await mustFail(run({...first,payload:{...first.payload,reason:"Different reason"}}),"mutation_identity_mismatch");
  await admin.query("update profiles set role='admin' where id=$1",[secondActor]);
  await mustFail(run(first,observer),"mutation_identity_mismatch");
  await mustFail(run(movement("manual-dupe-move","adjustment",1,{stock_movement_id:first.payload.stock_movement_id})),"movement_id_conflict");
  await mustFail(run(movement("manual-dupe-audit","adjustment",1,{audit_log_id:first.payload.audit_log_id})),"audit_id_conflict");
  await mustFail(run(movement("manual-negative","adjustment",31)),"inventory_stock_insufficient");
  await mustFail(run({...first,mutation_id:"manual-missing",entity_id:"nonexistent"}),"inventory_item_inactive");
  const olderKey=(await admin.query("select metadata->>'mutation_id' as id from operational_events where metadata->>'mutation_kind'='commitAdminDataChange' limit 1")).rows[0].id;
  await mustFail(run({...first,mutation_id:olderKey}),"mutation_identity_mismatch");
  assert.equal((await state()).seq,1);
  const deduct=await run(movement("manual-deduct","adjustment",3));
  assert.deepEqual([deduct.stock_before,deduct.stock_after],[30,27]);
  const history=(await admin.query(`select m.quantity::int as delta,m.type,m.reason,m.user_id,m.raw_data->>'userId' as raw_actor,
    a.user_id as audit_actor,a.message,m.movement_at=a.audit_at as same_time from stock_movements m join audit_logs a
    on a.organization_id=m.organization_id and a.manual_stock_mutation_id=m.manual_stock_mutation_id
    where m.organization_id=$1 and m.item_id=$2 order by m.quantity desc`,[org,sku])).rows;
  assert.deepEqual(history.map(h=>[h.delta,h.type,h.reason,h.user_id,h.raw_actor,h.audit_actor,h.message,h.same_time]),[
    [20,"restock","Local inventory check",actor,actor,actor,"restock for Tab water.",true],
    [-3,"adjustment","Local inventory check",actor,actor,actor,"adjustment for Tab water.",true]]);
  // A checkout and a manual movement each acquire the canonical inventory row.
  await newTab("manual-sale-first");
  await observer.query("begin");
  await rpc(observer,"commit_checkout_bill_v2",checkout("manual-sale-first",sku));
  const afterSale=run(movement("manual-after-sale","restock",4));
  await waitForBlock(operator);
  await observer.query("commit");
  const added=await afterSale;
  assert.deepEqual([added.stock_before,added.stock_after],[26,30]);
  await newTab("manual-move-first");
  await operator.query("begin");
  await run(movement("manual-before-sale","adjustment",2));
  const sale=rpc(observer,"commit_checkout_bill_v2",checkout("manual-move-first",sku));
  await waitForBlock(observer);
  await operator.query("commit");
  await sale;
  assert.deepEqual(await state(),{qty:27,raw:27,rev:0,seq:6,owned:true});
  // Concurrent identical commands and different admins issuing separate movements.
  const once=movement("manual-duplicate","restock",1);
  await operator.query("begin");
  const winning=await run(once);
  await observer.query("select set_config('request.jwt.claim.sub',$1,false)",[actor]);
  const replay=run(once,observer);
  await waitForBlock(observer);
  await operator.query("commit");
  assert.deepEqual(await replay,{...winning,idempotent:true});
  await observer.query("select set_config('request.jwt.claim.sub',$1,false)",[secondActor]);
  await operator.query("begin");
  await run(movement("manual-concurrent-a","restock",2));
  const other=run(movement("manual-concurrent-b","adjustment",3),observer);
  await waitForBlock(observer);
  await operator.query("commit");
  const applied=await other;
  assert.deepEqual([applied.stock_before,applied.stock_after],[30,27]);
  await admin.query("alter table manual_unavailable_snapshot rename to app_state");
  const current={id:sku,name:"Tab water",price:12,stockQty:28,expectedStockQty:27,catalogRevision:0,active:true,unit:"piece",sellBaseItem:true};
  await mustFail(legacy("manual-legacy-stale",{inventoryItems:[{...current,expectedStockQty:10}]}),"inventory_catalog_changed");
  await mustFail(legacy("manual-legacy-overwrite",{inventoryItems:[current],
    stockMovements:[{id:first.payload.stock_movement_id,itemId:sku,type:"restock",quantity:1}]}),"manual_stock_history_conflict");
  await mustFail(legacy("manual-legacy-audit",{inventoryItems:[current],auditLogs:[{id:first.payload.audit_log_id,
    action:"stock_movement",entityType:"inventory_item",entityId:sku,message:"Different audit"}]}),"manual_stock_history_conflict");
  assert.equal((await state()).qty,27);
  await legacy("manual-legacy-fresh",{inventoryItems:[current],stockMovements:[{id:"manual-fresh-row",itemId:sku,type:"restock",quantity:1,reason:"Fresh"}]});
  assert.equal((await state()).qty,28);
  await admin.query("update inventory_items set price=14 where organization_id=$1 and id=$2",[org,sku]);
  await mustFail(run(movement("manual-config-stale","restock",2)),"inventory_catalog_changed");
  await admin.query("update inventory_items set active=false where organization_id=$1 and id=$2",[org,sku]);
  await mustFail(run(movement("manual-archived","restock",2)),"inventory_item_inactive");
  // Same floor for consumables and reusable stock, including still-billable hops.
  for (const reusable of [false,true]) {
    const id="manual-reserved-"+reusable;
    await admin.query("insert into inventory_items(organization_id,id,name,stock_qty,is_reusable) values ($1,$2,'Reserved stock',8,$3)",[org,id,reusable]);
    await admin.query("insert into sessions(organization_id,id,status,close_disposition) values ($1,$2,'closed','hopped')",[org,id]);
    await admin.query("insert into session_items(organization_id,id,session_id,inventory_item_id,name,quantity,stock_units_per_sale) values ($1,$2,$2,$2,'3 units',1,3)",[org,id]);
    await admin.query("insert into customer_tabs(organization_id,id,customer_name) values ($1,$2,'Test')",[org,id]);
    await admin.query("insert into customer_tab_items(organization_id,id,customer_tab_id,inventory_item_id,name,quantity,stock_units_per_sale) values ($1,$2,$2,$2,'2 units',1,2)",[org,id]);
    await mustFail(run({...movement(id+"-low","adjustment",4),entity_id:id}),"inventory_stock_reserved");
    const atFloor=await run({...movement(id+"-exact","adjustment",3),entity_id:id});
    assert.equal(atFloor.stock_after,5);
  }
  const counts=(await admin.query(`select (select count(*)::int from stock_movements where item_id=$1 and manual_stock_mutation_id is not null) as movements,
    (select count(*)::int from audit_logs where entity_id=$1 and manual_stock_mutation_id is not null) as audits,
    (select count(*)::int from operational_events where entity_id=$1 and event_type='inventory_stock_movement_recorded') as events,
    (select count(*)::int from operational_mutations where entity_id=$1 and mutation_kind='recordInventoryStockMovement' and status='committed') as ledger,
    (select count(*)::int from bill_lines where inventory_item_id=$1 and unit_price=12 and total=12) as captured_sales`,[sku])).rows[0];
  assert.deepEqual(counts,{movements:7,audits:7,events:7,ledger:7,captured_sales:2});
  console.log(JSON.stringify({manualStock:true,legacyAdmin:process.argv.includes("--older-admin")?"production":"staging",
    bothCheckoutLockOrders:true,concurrentManualDeltas:true,replayAndIdentity:true,historyAndLegacyFences:true,
    snapshotUnavailable:true,consumableAndReusableLivePlusHopFloors:true,...counts}));
}
