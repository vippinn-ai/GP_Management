// Runs in the disposable PostgreSQL database from verify-f07-session-rejection-local.mjs --item-creation [--older-admin].
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const org="org-primary";
const variant={id:"pair",name:" Pair ",price:22.25,stockUnitsPerSale:2,active:true,barcode:" 222 "};
const item={name:" Cold water ",category:" New coolers ",price:12.25,stockQty:7,lowStockThreshold:2,unit:"piece",
  isReusable:false,barcode:" 111 ",sellBaseItem:false,saleVariants:[variant,{id:"old",name:"Retired",price:20,stockUnitsPerSale:3,active:false}]};
const command=(id,key,fields={})=>({organization_id:org,entity_type:"inventory_item",entity_id:id,mutation_kind:"createInventoryItem",mutation_id:key,
  payload:{audit_log_id:"creation-audit-"+key,item:{...item,...fields}}});
const rpc=async(client,name,cmd)=>(await client.query("select public."+name+"($1) as result",[cmd])).rows[0].result;
export async function verifyItemCreation({admin,operator,observer,actor,secondActor,mustFail,waitForBlock}){
  const sql=await readFile(new URL("../supabase/f07-inventory-item-creation.sql",import.meta.url),"utf8");
  await admin.query("insert into inventory_items(organization_id,id,name) values ($1,'pre-creation-rollout','Historical')",[org]);
  await admin.query(sql);await admin.query(sql);
  assert.equal((await admin.query("select catalog_row_version::int as n from inventory_items where id='pre-creation-rollout'")).rows[0].n,0);
  const grant=(await admin.query(`select has_function_privilege('anon','commit_inventory_item_creation(jsonb)','execute') as anon,
    has_function_privilege('authenticated','commit_inventory_item_creation(jsonb)','execute') as member`)).rows[0];
  assert.deepEqual(grant,{anon:false,member:true});
  const run=(client,cmd)=>rpc(client,"commit_inventory_item_creation",cmd);
  const base=command("new-item-base","new-first");
  await mustFail(run(observer,base),"organization_access_denied");
  await mustFail(run(operator,{...base,organization_id:"no-membership"}),"organization_access_denied");
  await mustFail(run(operator,{...base,user_id:actor}),"invalid_payload");
  for(const patch of [{active:false},{id:"other"},{catalogRevision:2},{name:"  "},{category:" "},{stockQty:-1},{stockQty:1.5},{price:1.234},
    {stockQty:1_000_000_000},{lowStockThreshold:-1},{unit:"box"},{isReusable:true},{category:"Cigarettes"},
    {saleVariants:[variant,variant]},{cigarettePack:{size:10,packPrice:90}},{saleVariants:[{...variant,stockUnitsPerSale:0}]}]){
    await mustFail(run(operator,command("bad","bad-key",patch)),"invalid_payload");
  }
  // Separate requests with the same actor and key must serialize before any domain changes.
  await admin.query("update profiles set role='admin' where id=$1",[secondActor]);
  await observer.query("select set_config('request.jwt.claim.sub',$1,false)",[actor]);
  await admin.query("alter table app_state rename to unavailable_creation_snapshot");
  await operator.query("begin");
  const first=await run(operator,base);
  const duplicate=run(observer,base);
  await waitForBlock(observer);await operator.query("commit");
  assert.deepEqual(await duplicate,{...first,idempotent:true});
  await observer.query("select set_config('request.jwt.claim.sub',$1,false)",[secondActor]);
  await mustFail(run(observer,base),"mutation_identity_mismatch");
  await mustFail(run(operator,{...base,entity_id:"other-id"}),"mutation_identity_mismatch");
  await mustFail(run(operator,command(base.entity_id,base.mutation_id,{price:99})),"mutation_identity_mismatch");
  assert.deepEqual([first.active,first.catalog_revision,first.catalog_row_version],[true,1,1]);
  assert.deepEqual(first.changed_rows,{inventory_items:[base.entity_id],sale_variants:[base.entity_id],inventory_categories:["New coolers"],
    audit_logs:[base.payload.audit_log_id],operational_events:[first.event_id]});
  const stored=async id=>(await admin.query(`select name,category,price::float,stock_qty::float as stock,unit,is_reusable,active,barcode,sell_base_item,
    cigarette_pack,raw_data,catalog_edit_owned as owned,catalog_revision::int as rev,catalog_row_version::int as seq
    from inventory_items where organization_id=$1 and id=$2`,[org,id])).rows[0];
  const row=await stored(base.entity_id);
  assert.deepEqual([row.name,row.category,row.price,row.stock,row.unit,row.barcode,row.active,row.owned,row.rev,row.seq],
    ["Cold water","New coolers",12.25,7,"piece","111",true,true,1,1]);
  assert.deepEqual(row.raw_data.saleVariants,[{...variant,name:"Pair",barcode:"222"},item.saleVariants[1]]);
  const child=(await admin.query(`select id,name,price::float,stock_units_per_sale::int as units,barcode,active,raw_data
    from sale_variants where organization_id=$1 and inventory_item_id=$2 order by id desc`,[org,base.entity_id])).rows;
  assert.deepEqual(child.map(v=>[v.id,v.price,v.units,v.active,v.raw_data]),[
    ["pair",22.25,2,true,row.raw_data.saleVariants[0]],["old",20,3,false,row.raw_data.saleVariants[1]]]);
  const audit=(await admin.query(`select action,entity_type,entity_id,user_id,message,inventory_creation_mutation_id from audit_logs where organization_id=$1 and id=$2`,[org,base.payload.audit_log_id])).rows[0];
  assert.deepEqual(audit,{action:"inventory_created",entity_type:"inventory_item",entity_id:base.entity_id,user_id:actor,message:"Created Cold water.",inventory_creation_mutation_id:base.mutation_id});
  await mustFail(run(operator,command(base.entity_id,"another-attempt")),"inventory_item_exists");
  // Distinct commands and actors may also propose the same new item ID.
  await operator.query("begin");
  const collidingId="same-normalized-id";
  const winning=await run(operator,command(collidingId,"normalized-id-winner"));
  const secondKey=command(collidingId,"normalized-id-loser",{category:"Do not retain loser category",stockQty:99});
  const losing=mustFail(run(observer,secondKey),"inventory_item_exists");
  await waitForBlock(observer);await operator.query("commit");await losing;
  assert.equal(winning.entity_id,collidingId);
  assert.equal((await stored(collidingId)).stock,7);
  assert.equal((await admin.query("select count(*)::int as n from inventory_categories where name='Do not retain loser category'")).rows[0].n,0);
  const failed=command("no-item-after-conflict","audit-already-taken",{category:"Do not retain this category"});
  failed.payload.audit_log_id=base.payload.audit_log_id;
  await mustFail(run(operator,failed),"audit_id_conflict");
  assert.equal(await stored(failed.entity_id),undefined);
  assert.equal((await admin.query("select count(*)::int as n from inventory_categories where name='Do not retain this category'")).rows[0].n,0);
  // Different operators create distinct items with the same new category. Both
  // succeed even when name and barcode also match. Exactly one category is created.
  await operator.query("begin");
  const a=await run(operator,command("shared-cat-a","create-a",{category:"Simultaneous custom"}));
  const bPending=run(observer,command("shared-cat-b","create-b",{category:"Simultaneous custom"}));
  await waitForBlock(observer);await operator.query("commit");
  const b=await bPending;
  assert.deepEqual(a.changed_rows.inventory_categories,["Simultaneous custom"]);
  assert.equal(b.changed_rows.inventory_categories,undefined);
  assert.equal((await admin.query("select count(*)::int as n from inventory_categories where name='Simultaneous custom' and catalog_edit_owned")).rows[0].n,1);
  await run(operator,command("qa-cigarette","create-pack",{category:"Cigarettes",stockQty:17,saleVariants:[],sellBaseItem:true,cigarettePack:{size:10,packPrice:100}}));
  const cigarette=await stored("qa-cigarette");
  assert.deepEqual([cigarette.stock,cigarette.cigarette_pack],[17,{size:10,packPrice:100}]);
  await run(operator,command("qa-loaner","create-reusable",{category:"Reusable equipment",stockQty:0,isReusable:true,sellBaseItem:true,saleVariants:[],barcode:"  "}));
  const loaner=await stored("qa-loaner");
  assert.equal(loaner.barcode,null);assert.equal(loaner.raw_data.barcode,undefined);
  assert.deepEqual([loaner.stock,loaner.is_reusable,loaner.sell_base_item,loaner.active],[0,true,true,true]);
  await admin.query("alter table unavailable_creation_snapshot rename to app_state");
  const generic=(client,key,patch,user)=>rpc(client,"commit_admin_data_change",{organization_id:org,mutation_id:key,mutation_kind:"commitAdminDataChange",
    entity_type:"admin_data",entity_id:"qa-create",user_id:user,payload:patch});
  const whole=id=>({id,name:"Legacy new item",category:"New coolers",price:3,stockQty:1,lowStockThreshold:1,unit:"piece",isReusable:false,active:true,sellBaseItem:true});
  // Normalized insert commits first. The older full-row CREATE must not turn into
  // an overwrite just because it observed a missing row before the PK conflict.
  await operator.query("begin");
  await run(operator,command("new-wins-id","normalized-winner"));
  const losingLegacy=mustFail(generic(observer,"older-loser",{inventoryItems:[whole("new-wins-id")]},secondActor),"inventory_catalog_changed");
  await waitForBlock(observer);await operator.query("commit");await losingLegacy;
  assert.equal((await stored("new-wins-id")).price,12.25);
  // The older writer wins first. Its INSERT is discoverable by sparse join,
  // and the other transaction cannot replace its item or write a creation audit.
  await observer.query("begin");
  await generic(observer,"older-winner",{inventoryItems:[whole("old-wins-id")]},secondActor);
  const losingNew=mustFail(run(operator,command("old-wins-id","normalized-loser")),"inventory_item_exists");
  await waitForBlock(operator);await observer.query("commit");await losingNew;
  let legacyRow=await stored("old-wins-id");
  assert.deepEqual([legacyRow.price,legacyRow.seq,legacyRow.rev,legacyRow.owned],[3,1,0,false]);
  const edit=await rpc(operator,"commit_inventory_item_edit",{organization_id:org,mutation_id:"edit-old-created",mutation_kind:"editInventoryItem",
    entity_type:"inventory_item",entity_id:"old-wins-id",payload:{expected_revision:0,audit_log_id:"edit-legacy-created",item:{
      name:"Legacy new item",category:"New coolers",price:4,lowStockThreshold:1,isReusable:false,sellBaseItem:true,saleVariants:[]}}});
  assert.equal(edit.entity_id,"old-wins-id");legacyRow=await stored("old-wins-id");
  assert.deepEqual([legacyRow.price,legacyRow.seq,legacyRow.rev],[4,2,1]);
  await mustFail(generic(operator,"stale-category-list",{inventoryCategories:["Only stale category"]},actor),"inventory_catalog_changed");
  await mustFail(generic(operator,"stale-audit",{auditLogs:[{id:base.payload.audit_log_id,action:"inventory_created",
    entityType:"inventory_item",entityId:base.entity_id,message:"Wrong creation audit"}]},actor),"inventory_creation_history_conflict");
  // Adopt an old unowned category while its actual generic insertion is uncommitted.
  const categories=(await admin.query("select name from inventory_categories where organization_id=$1 order by name",[org])).rows.map(v=>v.name);
  await observer.query("begin");
  await generic(observer,"old-add-category",{inventoryCategories:[...categories,"New legacy category"]},secondActor);
  const adoption=run(operator,command("adopt-category","adopt-winner",{category:"New legacy category"}));
  await waitForBlock(operator);await observer.query("commit");
  assert.equal((await adoption).changed_rows.inventory_categories,undefined);
  assert.equal((await admin.query("select catalog_edit_owned as owned from inventory_categories where name='New legacy category'")).rows[0].owned,true);
  await mustFail(generic(observer,"omit-adopted",{inventoryCategories:categories},secondActor),"inventory_catalog_changed");
  const moves=(await admin.query(`select count(*)::int as n from stock_movements m join audit_logs a on a.organization_id=m.organization_id
    and a.entity_id=m.item_id and a.inventory_creation_mutation_id is not null`)).rows[0].n;
  const counts=(await admin.query(`select (select count(*)::int from operational_mutations where mutation_kind='createInventoryItem' and status='committed') as receipts,
    (select count(*)::int from audit_logs where inventory_creation_mutation_id is not null) as audits,
    (select count(*)::int from operational_events where event_type='inventory_item_created') as events`)).rows[0];
  assert.deepEqual(counts,{receipts:8,audits:8,events:8});assert.equal(moves,0);
  console.log(JSON.stringify({itemCreation:true,oldRowsUntouched:true,legacyNewRowDiscoverable:true,identicalConcurrentRetry:true,
    distinctNormalizedIdsCollideSafely:true,bothLegacyCreationOrders:true,sharedNewCategory:true,adoptedLegacyCategory:true,protectedAudit:true,
    noSnapshot:true,noOpeningMovements:true,...counts}));
}
