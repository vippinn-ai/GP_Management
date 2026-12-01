import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

export async function verifyF04({admin, operator, observer, actor, secondActor, mustFail, checkoutCommand, waitForBlock}) {
  const migration = await readFile(new URL("../supabase/migrations/20261201055105_session_food_combos.sql",import.meta.url),"utf8");
  for (const file of ["phase5-financial-checkout-rpc.sql", "phase5-financial-adjustment-rpc.sql", "phase6-admin-data-change-rpc.sql",
    "f07-inventory-item-edit.sql","phase4-combo-rpcs.sql","f07-combo-definition.sql","f07-combo-availability.sql"]) {
    await admin.query(await readFile(new URL("../supabase/"+file,import.meta.url),"utf8"));
  }
  await admin.query("alter table session_combo_applications disable trigger check_session_combo_definition");
  await assert.rejects(admin.query(migration),/Unrecognized F04 application validation/);
  await admin.query("rollback");
  await admin.query("alter table session_combo_applications enable trigger check_session_combo_definition");
  await admin.query(migration);
  await admin.query(migration);
  const org = "org-primary";
  const station = "qa-floor";
  let session = "f04-active";
  const recipe = "availability-sale-first";
  const item = "combo-a";
  await admin.query("insert into inventory_items(organization_id,id,name,price,stock_qty) values($1,$2,'Water',12,30)",[org,item]);
  await admin.query("insert into combos(organization_id,id,name,type,price,active,included_minutes,definition_revision) values($1,$2,'Legacy Bundle','consumables',25,true,0,2)",[org,recipe]);
  await admin.query("insert into combo_fixed_items(organization_id,combo_id,id,sellable_option_id,quantity) values($1,$2,'water',$3,1)",[org,recipe,item]);
  const apply = async command => (await operator.query("select apply_session_consumables_combo($1) receipt",[command])).rows[0].receipt;
  const stock = async () => (await admin.query("select stock_qty::int stock from inventory_items where organization_id=$1 and id=$2",[org,item])).rows[0].stock;
  await admin.query(`insert into sessions(organization_id,id,mode,status,station_id,station_name_snapshot,started_at,pricing_snapshot)
    values($1,$2,'timed','active',$3,'QA Floor',now()-interval '10 minutes','[{"hourlyRate":60,"startMinute":0,"endMinute":0}]')`,[org,session,station]);
  const command = async (key, userId=actor) => {
    const {rows:[{revision}]} = await admin.query("select updated_at::text revision from sessions where id=$1",[session]);
    const at = new Date().toISOString();
    const link = {comboId:recipe,comboApplicationId:"app-"+key};
    return {organization_id:org,user_id:userId,entity_type:"session",entity_id:session,mutation_id:key,mutation_kind:"applySessionConsumablesCombo",
      payload:{sessionId:session,expectedRevision:revision,comboApplication:{id:link.comboApplicationId,comboId:recipe,comboName:"Legacy Bundle",
        price:25,applicationKind:"consumables",definitionRevision:2,includedMinutes:0,appliedAt:at,choices:[],
        fixedItems:[{inventoryItemId:item,name:"Water",sourceName:"Water",unitPrice:12,quantity:1,stockUnitsPerSale:1}]},
        items:[{id:"line-"+key,...link,inventoryItemId:item,name:"Water",quantity:1,unitPrice:0,stockUnitsPerSale:1,addedAt:at}],
        stockMovements:[{id:"reservation-"+key,itemId:item,userId,type:"session_reservation",quantity:-1,createdAt:at}],
        auditLog:{id:"audit-"+key,action:"session_consumables_combo_applied",entityType:"session",entityId:session,userId,createdAt:at}}};
  };
  const before = await stock();
  const first = await command("f04-first");
  await mustFail(apply({...first,user_id:secondActor}),"organization_access_denied");
  await mustFail(apply({...first,organization_id:"other"}),"organization_access_denied");
  const forgedRepeat = {...first,mutation_kind:"repeatSessionCombo"};
  await assert.rejects(operator.query("select repeat_session_combo($1)",[forgedRepeat]),/session_food_package_kind/);
  const receipt = await apply(first);
  assert.ok(receipt.event_id);
  const event = await admin.query("select metadata from operational_events where id=$1", [receipt.event_id]);
  assert.deepEqual(event.rows[0].metadata.changed_rows, receipt.changed_rows);
  assert.equal((await apply(first)).event_id,receipt.event_id);
  assert.equal(await stock(),before);
  await mustFail(apply({...first,payload:{...first.payload,expectedRevision:"2001-01-01"}}),"mutation_identity_mismatch");
  await mustFail(apply({...first,mutation_id:"f04-stale"}),"session_revision_conflict");
  const bad = await command("f04-bad");
  bad.payload.comboApplication.price = 1;
  await mustFail(apply(bad),"combo_definition_changed");
  const valid = await command("f04-stock");
  await admin.query("update inventory_items set stock_qty=0 where organization_id=$1 and id=$2",[org,item]);
  await mustFail(apply(valid),"insufficient_stock");
  await admin.query("update inventory_items set stock_qty=$3 where organization_id=$1 and id=$2",[org,item,before]);
  assert.equal((await admin.query("select count(*)::int n from session_combo_applications where session_id=$1",[session])).rows[0].n,1);
  const checkout = await checkoutCommand(session);
  const bill = checkout.payload.primary_bill;
  const appId = first.payload.comboApplication.id;
  const link = {comboApplicationId:appId,comboId:recipe,linkedSessionId:session};
  bill.lines.push({id:"pkg",type:"combo_package",...link,description:"Legacy Bundle",quantity:1,unitPrice:25,subtotal:25,total:25},
    {id:"food",type:"inventory_item",...link,description:"Water (included in Legacy Bundle)",inventoryItemId:item,stockUnitsPerSale:1,quantity:1,unitPrice:0,subtotal:0,total:0});
  Object.assign(bill,{subtotal:35,total:35,amountPaid:35});
  checkout.payload.payments[0].amount=35;
  checkout.payload.stock_movements=[{id:"sale-"+session,itemId:item,type:"sale",reason:"Combo checkout",quantity:-1,relatedBillId:bill.id}];
  const issue = async () => (await operator.query("select commit_checkout_bill_v2($1) receipt",[checkout])).rows[0].receipt;
  const issued = await issue();
  assert.ok(issued);
  assert.ok(await issue());
  assert.equal(await stock(),before-1);
  assert.equal((await apply(first)).event_id,receipt.event_id);
  assert.deepEqual((await admin.query("select total::int total,(select count(*)::int from bill_lines where bill_id=$1) lines from bills where id=$1",[bill.id])).rows,[{total:35,lines:3}]);
  // Two transactions reserve the same last unit on distinct game sessions.
  await admin.query("update inventory_items set stock_qty=1 where organization_id=$1 and id=$2",[org,item]);
  await admin.query(`insert into sessions(organization_id,id,mode,status,station_name_snapshot,started_at)
    values($1,'f04-paused','timed','paused','QA Floor',now()),($1,'f04-rival','timed','active','QA Floor',now())`,[org]);
  session="f04-paused";
  const winner=await command("f04-last-unit");
  session="f04-rival";
  const contender=await command("f04-rival",secondActor);
  await operator.query("begin");
  await apply(winner);
  const rejected = mustFail(observer.query("select apply_session_consumables_combo($1)",[contender]),"insufficient_stock");
  await waitForBlock(observer);
  await operator.query("commit");
  await rejected;
  assert.equal((await admin.query("select status from sessions where id='f04-paused'")).rows[0].status,"paused");
  assert.equal((await admin.query("select count(*)::int n from session_items where session_id='f04-rival'")).rows[0].n,0);
  console.log("F04 PostgreSQL: repeated migration, persisted application, identity-bound replay, stale revision, changed price, insufficient stock, exact checkout, replay, paused game and concurrent last-unit reservation passed");
}
