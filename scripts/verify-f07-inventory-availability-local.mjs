// Disposable PostgreSQL only. Invoke verify-f07-session-rejection-local.mjs --item-availability [--older-admin].
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const org="org-primary";
const sql=file=>readFile(new URL("../supabase/"+file,import.meta.url),"utf8");
const rpc=async(client,name,cmd)=>(await client.query("select public."+name+"($1) as result",[cmd])).rows[0].result;
export function availability(org,id,key,action,rev,reason) {
  return {organization_id:org,entity_type:"inventory_item",entity_id:id,mutation_kind:"setInventoryItemAvailability",mutation_id:key,
    payload:{action,expected_catalog_revision:rev,audit_log_id:"audit-"+key,...(reason===undefined?{}:{reason})}};
}
export function tabAdd(org,id,tab,actor,key) {
  return {organization_id:org,entity_type:"customer_tab",entity_id:tab,user_id:actor,mutation_kind:"addCustomerTabItem",mutation_id:key,
    payload:{customerTabId:tab,quantityDelta:1,line:{id:"line-"+key,inventoryItemId:id,name:"QA item",quantity:1,unitPrice:12,stockUnitsPerSale:2}}};
}
export async function verifyItemAvailability({admin,operator,observer,actor,secondActor,mustFail,waitForBlock}) {
  for(const file of ["phase4-customer-tab-rpcs.sql","phase4-session-item-rpcs.sql","phase4-combo-rpcs.sql","f07-inventory-stock-movement.sql"]) await admin.query(await sql(file));
  const migration=await sql("f07-inventory-item-availability.sql");
  await admin.query(migration); await admin.query(migration);
  assert.deepEqual((await admin.query(`select has_function_privilege('anon','commit_inventory_item_availability(jsonb)','execute') as anon,
    has_function_privilege('authenticated','commit_inventory_item_availability(jsonb)','execute') as member`)).rows[0],{anon:false,member:true});
  const run=(cmd,client=operator)=>rpc(client,"commit_inventory_item_availability",cmd);
  const seed=async id=>{
    await admin.query("insert into inventory_items(organization_id,id,name,price,stock_qty,raw_data) values ($1,$2,'QA item',12,10,'{\"price\":12,\"stockQty\":10,\"untouched\":42}')",[org,id]);
    await admin.query("insert into customer_tabs(organization_id,id,customer_name) values ($1,$2,'QA')",[org,id]);
    await admin.query("insert into sessions(organization_id,id,status) values ($1,$2,'active')",[org,id]);
  };
  const read=async id=>(await admin.query(`select active,price::int,stock_qty::int as stock,catalog_revision::int as rev,catalog_row_version::int as seq,
    archived_by_user_id,archive_reason,archived_at is not null as stamped,raw_data from inventory_items where organization_id=$1 and id=$2`,[org,id])).rows[0];
  const a="availability-archive-first",b="availability-line-first";
  await seed(a);await seed(b);
  const first=availability(org,a,"qa-archive","archive",0,"  End of season  ");
  const second=availability(org,b,"qa-busy","archive",0);
  const add=(id,key)=>rpc(observer,"add_customer_tab_item",tabAdd(org,id,id,secondActor,key));
  await mustFail(run(first,observer),"organization_access_denied");
  await mustFail(run({...first,organization_id:"unassigned"}),"organization_access_denied");
  await mustFail(run({...first,user_id:actor}),"invalid_payload");
  await mustFail(run({...first,payload:{...first.payload,active:false}}),"invalid_payload");
  await mustFail(run(availability(org,a,"qa-wrong","restore",0)),"inventory_catalog_changed");
  await mustFail(run(availability(org,a,"qa-wrong","restore",0,"not an archive")),"invalid_payload");
  await admin.query("alter table app_state rename to unavailable_availability_snapshot");
  await operator.query("begin");
  const receipt=await run(first);
  const losingAdd=mustFail(add(a,"qa-losing-line"),"inventory_item_inactive");
  await waitForBlock(observer);
  await operator.query("commit");await losingAdd;
  assert.deepEqual([receipt.active,receipt.catalog_revision,receipt.catalog_row_version],[false,1,1]);
  assert.deepEqual(receipt.changed_rows,{inventory_items:[a],audit_logs:[first.payload.audit_log_id],operational_events:[receipt.event_id]});
  assert.deepEqual(await run(first),{...receipt,idempotent:true});
  await mustFail(run({...first,payload:{...first.payload,reason:"Other"}}),"mutation_identity_mismatch");
  const archived=await read(a);
  assert.equal(archived.stamped,true);assert.equal(archived.archived_by_user_id,actor);assert.equal(archived.archive_reason,"End of season");
  assert.deepEqual([archived.stock,archived.price,archived.raw_data.active,archived.raw_data.untouched],[10,12,false,42]);
  await observer.query("begin");await add(b,"qa-winning-line");
  const losingArchive=mustFail(run(second),"inventory_item_in_use");
  await waitForBlock(operator);await observer.query("commit");await losingArchive;
  assert.equal((await read(b)).active,true);
  const old=(kind,key,parentType,id,payload)=>({organization_id:org,entity_type:parentType,entity_id:id,user_id:secondActor,mutation_kind:kind,mutation_id:key,payload});
  const line={id:"archive-probe-line",inventoryItemId:a,name:"QA item",unitPrice:12,quantity:1};
  for(const [name,command] of [
    ["add_session_item",old("addSessionItem","qa-add-session","session",a,{sessionId:a,item:line})],
    ["apply_customer_tab_combo",old("applyCustomerTabCombo","qa-combo-tab","customer_tab",a,{customerTabId:a,comboApplication:{id:"qa-applied-tab"},items:[line]})],
    ["repeat_session_combo",old("repeatSessionCombo","qa-combo-session","session",a,{sessionId:a,comboApplication:{id:"qa-applied-session"},items:[line]})],
    ["start_session",old("startSession","qa-start-with-item","session","qa-start-availability",{session:{id:"qa-start-availability",stationId:"qa-availability-station",items:[line]}})]
  ]) {
    if(name==="start_session") await admin.query("insert into stations(organization_id,id,name) values ($1,'qa-availability-station','QA')",[org]);
    await mustFail(rpc(observer,name,command),"inventory_item_inactive");
  }
  assert.equal((await admin.query("select count(*)::int as n from session_combo_applications where id='qa-applied-session'")).rows[0].n,0);
  assert.equal((await admin.query("select count(*)::int as n from customer_tab_combo_applications where id='qa-applied-tab'")).rows[0].n,0);
  // Original billed snapshots survive. Extra replacement units are a new sale.
  await admin.query("insert into bills(organization_id,id,bill_number,status) values ($1,'qa-original','QA-ORIGINAL','issued')",[org]);
  await admin.query(`insert into bill_lines(organization_id,bill_id,id,type,description,inventory_item_id,quantity,unit_price)
    values ($1,'qa-original','qa-original-line','inventory_item','QA captured',$2,2,11)`,[org,a]);
  for(const n of [1,2,3]){
    await admin.query("insert into bills(organization_id,id,bill_number,replacement_of_bill_id,status) values ($1,$2,$2,'qa-original','issued')",[org,"qa-replace-"+n]);
    const write=admin.query(`insert into bill_lines(organization_id,bill_id,id,type,description,inventory_item_id,quantity,unit_price)
      values ($1,$2,'qa-original-line','inventory_item','QA captured',$3,$4,11)`,[org,"qa-replace-"+n,a,n]);
    if(n<=2)await write;else await mustFail(write,"inventory_item_inactive");
  }
  // Compare both parent-status/line-write serializations in independent PG sessions.
  // The DBA-created synthetic rows deliberately represent an already closed history.
  await admin.query("grant insert,update,select on customer_tab_items,customer_tabs to authenticated");
  for(const suffix of ["insert-first","reopen-first"]){
    const id="qa-parent-"+suffix;
    await admin.query("insert into customer_tabs(organization_id,id,status,customer_name) values ($1,$2,'closed','QA')",[org,id]);
    const insert=client=>client.query(`insert into customer_tab_items(organization_id,customer_tab_id,id,inventory_item_id,name,quantity)
      values ($1,$2,'qa-hidden',$3,'QA',1)`,[org,id,a]);
    const reopen=client=>client.query("update customer_tabs set status='open' where organization_id=$1 and id=$2",[org,id]);
    await operator.query("begin");
    if(suffix==="insert-first")await insert(operator);else await reopen(operator);
    const loser=mustFail(suffix==="insert-first"?reopen(observer):insert(observer),"inventory_item_inactive");
    await waitForBlock(observer);await operator.query("commit");await loser;
  }
  const restore=availability(org,a,"qa-restore","restore",1);
  await mustFail(run({...restore,payload:{...restore.payload,audit_log_id:first.payload.audit_log_id}}),"audit_id_conflict");
  assert.equal((await read(a)).rev,1);
  const restored=await run(restore);
  assert.deepEqual([restored.active,restored.catalog_revision,restored.catalog_row_version],[true,2,2]);
  const ledgerCount=async()=>(await admin.query("select count(*)::int as n from operational_mutations where organization_id=$1 and entity_id=$2 and mutation_kind='setInventoryItemAvailability'",[org,a])).rows[0].n;
  const afterRestoreCount=await ledgerCount();
  assert.equal(afterRestoreCount,2);
  assert.deepEqual(await run(first),{...receipt,idempotent:true});
  assert.equal(await ledgerCount(),afterRestoreCount);
  const now=await read(a);
  assert.deepEqual([now.active,now.rev,now.seq],[true,2,2]);
  assert.equal(now.archive_reason,null);assert.equal(now.archived_by_user_id,null);assert.equal(now.stamped,false);
  assert.deepEqual(now.raw_data,{price:12,stockQty:10,untouched:42,active:true});
  await mustFail(run(availability(org,a,"qa-stale","archive",0)),"inventory_catalog_changed");
  await add(a,"qa-add-restored");
  await admin.query("update customer_tabs set status='closed' where id=$1",[b]);
  await admin.query("insert into session_items(organization_id,session_id,id,inventory_item_id,name,quantity,sold_as_pack_of) values ($1,$2,'hop-line',$2,'QA',1,10)",[org,b]);
  await admin.query("update sessions set status='paused' where id=$1",[b]);
  await mustFail(run(second),"inventory_item_in_use");
  await admin.query("update sessions set status='closed',close_disposition='hopped' where id=$1",[b]);
  await mustFail(run(second),"inventory_item_in_use");
  await admin.query("update sessions set closed_bill_id='qa-original' where id=$1",[b]);
  const afterHop=await run(second);
  assert.equal(afterHop.active,false);
  await admin.query("alter table unavailable_availability_snapshot rename to app_state");
  const legacy=patch=>rpc(operator,"commit_admin_data_change",{organization_id:org,mutation_kind:"commitAdminDataChange",mutation_id:"qa-old-"+Object.keys(patch)[0],
    entity_type:"admin_data",entity_id:"availability",user_id:actor,payload:patch});
  await mustFail(legacy({inventoryItems:[{id:a,name:"QA item",stockQty:10,expectedStockQty:10,catalogRevision:2,active:false}]}),"inventory_item_in_use");
  await mustFail(legacy({inventoryItems:[{id:b,name:"QA item",stockQty:10,expectedStockQty:10,active:true}]}),"inventory_catalog_changed");
  await mustFail(legacy({auditLogs:[{id:first.payload.audit_log_id,action:"inventory_archived",entityType:"inventory_item",entityId:a,message:"wrong"}]}),"inventory_availability_history_conflict");
  const rows=(await admin.query(`select (select count(*)::int from operational_mutations where mutation_kind='setInventoryItemAvailability') as receipts,
    (select count(*)::int from audit_logs where inventory_availability_mutation_id is not null) as audits,
    (select count(*)::int from operational_events where event_type='inventory_item_availability_changed') as events,
    (select count(*)::int from stock_movements where item_id=any($1::text[])) as movements`,[[a,b]])).rows[0];
  assert.deepEqual(rows,{receipts:3,audits:3,events:3,movements:0});
  console.log(JSON.stringify({itemAvailability:true,bothAddArchiveOrders:true,bothReopenLineOrders:true,comboStartAndHop:true,
    immutableBilledSnapshots:true,legacyGuards:true,replay:true,snapshotUnavailable:true,...rows}));
}
