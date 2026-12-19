// F131_DEPS points to a disposable installation of @electric-sql/pglite@0.6.1.
// No connection string or application credentials. Each run creates a blank in-memory database.
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
const require = createRequire(resolve(process.env.F131_DEPS ?? ".", "package.json"));
const { PGlite } = require("@electric-sql/pglite");
const { pgcrypto } = require("@electric-sql/pglite/contrib/pgcrypto");
const db = new PGlite({extensions:{pgcrypto}});
const org = 'org-primary';
const users = [randomUUID(),randomUUID(),randomUUID(),randomUUID(),randomUUID()];
const [a,b,manager,disabled,admin] = users;
async function checkoutCommand(sessionId) {
  const { rows: [session] } = await db.query(
    "select started_at::text as start, (started_at + interval '10 minutes')::text as end from sessions where id=$1", [sessionId]);
  const billId = "bill-" + sessionId;
  const bill = {
    id: billId, billNumber: "LOCAL-" + sessionId, sessionId, stationId: "qa-floor", status: "issued",
    paymentMode: "cash", receiptType: "digital", amountPaid: 10, amountDue: 0, subtotal: 10,
    total: 10, totalDiscountAmount: 0, billDiscountAmount: 0, roundOffEnabled: false, roundOffAmount: 0,
    lines: [{id: "line-session-" + sessionId, type: "session_charge", description: "QA Floor session (10 min)",
      linkedSessionId: sessionId, quantity: 1, unitPrice: 10, subtotal: 10, discountAmount: 0, total: 10}]
  };
  return {
    organization_id: org, mutation_id: "checkout-" + sessionId, mutation_kind: "commitCheckoutBill",
    entity_type: "session", entity_id: sessionId, payload: {
      mode: "session", primary_bill: bill, bill_updates: [bill], source_session_ids: [sessionId],
      session_updates: [{id: sessionId, status: "closed", closeDisposition: "billed", closedBillId: billId,
        startedAt: session.start, endedAt: session.end}],
      payments: [{id: "payment-" + sessionId, billId, mode: "cash", amount: 10}],
      audit_logs: [
        {id: "issued-" + sessionId, action: "bill_issued", entityType: "bill", entityId: billId, message: "Bill issued"},
        {id: "timing-" + sessionId, action: "session_checkout_details_updated", entityType: "session",
          entityId: sessionId, message: "End time set during checkout"}
      ]
    }
  };
}
const install = async file => {
  try { await db.exec(await readFile(new URL("../supabase/"+file,import.meta.url),"utf8")); }
  catch (e) { console.error(file,e.message,e.position,e.where); throw e; }
};
const rows = async (sql,params=[]) => (await db.query(sql,params)).rows;
const actor = async id => rows("select set_config('request.jwt.claim.sub',$1,false)",[id]);
try {
  await db.exec(`create role authenticated; create role anon; create role service_role;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
    $$select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid$$;
    create publication supabase_realtime;`);
  for (const file of ["schema.sql","phase1-normalized-schema.sql","phase4-start-session-rpc.sql",
    "phase4-customer-tab-rpcs.sql","phase10-financial-v2-rpcs.sql","f07-game-hop.sql","f07-session-rejection.sql","f07-customer-tab-rejection.sql"])
    await install(file);
  await rows("insert into organizations(id,name) values ($1,'Local proof')",[org]);
  for (const id of users) {
    await rows("insert into auth.users values ($1)",[id]);
    await rows("insert into profiles(id,username,auth_email,name,role,active) values ($1,$2,$2,$2,$3,$4)",
      [id,id,id===manager?'manager':id===admin?'admin':'receptionist',id!==disabled]);
  }
  await db.exec("insert into sessions(organization_id,id,started_at) values ('org-primary','legacy',now()); alter table app_state rename to unavailable_document;");
  console.log("Local PostgreSQL schema and actors ready");
  await install("f131-order-ownership.sql");
  await install("f131-order-ownership.sql");
  await install('f131-order-recovery.sql');
  await install('f131-pos-notifications.sql');
  await db.exec('grant select on sessions,customer_tabs to authenticated;');
  const session = async id => (await rows('select order_owner,status,updated_at::text revision from sessions where id=$1',[id]))[0];
  const tab = async id => (await rows('select order_owner,status,updated_at::text revision from customer_tabs where id=$1',[id]))[0];
  const rpc = async (name,cmd) => (await rows('select public.'+name+'($1) result',[cmd]))[0].result;
  const transfer = cmd => rpc('transfer_order',cmd);
  const cmdFor = async (kind,id,to) => ({organization_id:org,mutation_id:randomUUID(),entity_type:kind,
    entity_id:id,expected_revision:(await (kind==='session'?session:tab)(id)).revision,recipient:to});
  const reject = async (kind,id) => ({organization_id:org,mutation_id:randomUUID(),entity_type:kind,entity_id:id,
    mutation_kind:kind==='session'?'rejectSession':'rejectCustomerTab',
    payload:{expected_revision:(await (kind==='session'?session:tab)(id)).revision,reason:"Duplicate",audit_log_id:randomUUID()}});
  const start = id => rows("insert into sessions(organization_id,id,started_at,order_owner) values ($1,$2,now()-interval '5 min',$3)",[org,id,b]);
  await actor(a);
  await start('game'); await start('hop'); await start('pool2');
  assert.equal((await session('game')).order_owner,a);
  assert.equal((await session('legacy')).order_owner,null);
  await rows("update sessions set status='closed',close_disposition='hopped' where id='hop'");
  await actor(manager);
  await rows("insert into customer_tabs(organization_id,id,customer_name,opened_at,continued_from_session_ids) values ($1,'food','Local',now(),'[\"hop\"]')",[org]);
  assert.equal((await tab('food')).order_owner,a);
  const move = await cmdFor('session','game',b), foodMove = await cmdFor('customer_tab','food',b);
  const stale=await reject('session','game');
  await actor(b);
  await assert.rejects(rows("update sessions set customer_name='bad' where id='game'"),/another cashier/);
  await assert.rejects(rows("insert into session_items(organization_id,id,session_id,name) values ($1,'bad','game','bad')",[org]),/cashier/);
  await assert.rejects(rpc('commit_session_rejection',stale),/cashier/);
  await assert.rejects(transfer(move),/manager/);
  await db.exec('set role authenticated');
  await assert.rejects(rows("update sessions set order_owner=$1 where id='game'",[b]),/permission denied/);
  await actor(manager);
  await assert.rejects(transfer({...move,recipient:disabled}),/active receptionist/);
  await assert.rejects(transfer({...move,organization_id:'another'}),/manager/);
  const result=await transfer(move);
  assert.deepEqual(await transfer(move),result);
  await assert.rejects(transfer({...move,recipient:a}),/identity mismatch/);
  await assert.rejects(transfer({...move,recipient:a,mutation_id:randomUUID()}),/Order changed/);
  await assert.rejects(transfer(await cmdFor('session','hop',b)),/linked order/);
  await transfer(foodMove);
  await db.exec('reset role');
  assert.equal((await tab('food')).order_owner,b);
  assert.equal((await session('hop')).order_owner,b);
  assert.equal((await session('game')).order_owner,b);
  await transfer(await cmdFor('session','legacy',a));
  assert.equal((await session('legacy')).order_owner,a);
  await actor(a);
  await assert.rejects(rpc('commit_session_rejection',stale),/changed/);
  await assert.rejects(rows("update customer_tabs set customer_name='bad' where id='food'"),/another cashier/);
  await actor(b);
  for(const [type,id,fn] of [['session','game','commit_session_rejection'],['customer_tab','food','commit_customer_tab_rejection']]) {
    const cmd=await reject(type,id);
    await db.exec('set role authenticated');
    const first=await rpc(fn,cmd);
    const proof = () => rows("select read_order_receipt($1,$2,$3,$4,$5) ok",[org,cmd.mutation_id,cmd.mutation_kind,id,cmd.payload.audit_log_id]);
    assert.equal((await proof())[0].ok,true);
    const floor = (await rows("select read_floor_versions($1) inventory",[org]))[0].inventory;
    assert.ok(floor.sessions.pool2);
    assert.equal((type==='session'?floor.sessions:floor.tabs)[id],undefined);
    await actor(a); assert.equal((await proof())[0].ok,false); await actor(b);
    const retry=await rpc(fn,cmd);
    assert.equal(retry.idempotent,true); assert.equal(retry.event_id,first.event_id);
    await db.exec('reset role');
    assert.equal((await (type==='session'?session:tab)(id)).status,'closed');
    assert.equal((await rows("select count(*)::int n from audit_logs where id=$1",[cmd.payload.audit_log_id]))[0].n,1);
  }
  assert.equal((await rows("select count(*)::int n from audit_logs where action='order_transferred' and user_id=$1",[manager]))[0].n,3);
  await actor(manager);
  await transfer(await cmdFor('session','hop',a));
  assert.equal((await session('hop')).order_owner,a);
  assert.equal((await session('pool2')).status,'active');
  console.log('PASS ownership, parent/line denial, inactive recipient, direct writes, cross-venue, transfers, hop inheritance, unassigned order, stale actor, game and tab receipt replay, audit, no app_state');
  // Load the dedicated catalog definitions without rewriting historical legacy
  // adapter functions whose deployment-specific fingerprints are not in this fixture.
  for (const file of ["inventory-item-edit","inventory-item-creation","inventory-item-availability","combo-definition","combo-availability"]) {
    const src=await readFile(new URL("../supabase/f07-"+file+".sql",import.meta.url),"utf8");
    if(file==="inventory-item-edit") await db.exec(src.slice(0,src.indexOf("create or replace function public.f07_guard_legacy_catalog"))+"commit;");
    if(file==="combo-definition") {
      await db.exec(src.slice(0,src.indexOf("do $adapter$"))+src.slice(src.indexOf("create or replace function public.f07_combo_option")));
      continue;
    }
    if(file==="combo-availability" || file==="inventory-item-availability") {await db.exec(src);continue;}
    const start=src.indexOf("create or replace function public.commit_");
    assert.ok(start>=0);
    if(file==="inventory-item-creation") await db.exec(src.slice(src.indexOf("alter table public.audit_logs"),start));
    await db.exec(src.slice(start,src.indexOf("$$;",src.indexOf("$$",start)+2)+3));
  }
  await install('f07-inventory-stock-movement.sql');
  await install('migrations/20261130043000_tax_catalog.sql');
  const definitions = () => rows(`select oid::regprocedure::text signature,pg_get_functiondef(oid) definition
    from pg_proc where pronamespace='public'::regnamespace and proname in
    ('commit_inventory_item_creation','commit_inventory_item_edit','commit_inventory_item_availability',
     'commit_inventory_stock_movement','commit_combo_definition','commit_combo_availability','commit_tax_inventory_change')
    order by oid`);
  const prior=await definitions();
  assert.equal(prior.length,7);
  await install('f131-manager-catalog.sql');
  await install('f131-manager-catalog.sql');
  const create={organization_id:org,mutation_id:randomUUID(),mutation_kind:'createInventoryItem',entity_type:'inventory_item',entity_id:'drink',
    payload:{audit_log_id:randomUUID(),item:{name:'Water',category:'Drinks',price:40,stockQty:6,lowStockThreshold:1,
      unit:'piece',isReusable:false,sellBaseItem:true,saleVariants:[]}}};
  await actor(b);
  await assert.rejects(rpc("commit_inventory_item_creation",create),/administrator/);
  await actor(manager);
  await rpc("commit_inventory_item_creation",create);
  const stock={...create,mutation_id:randomUUID(),mutation_kind:'recordInventoryStockMovement',
    payload:{quantity:2,movement_type:'restock',reason:'Delivery',stock_movement_id:randomUUID(),audit_log_id:randomUUID(),expected_catalog_revision:1}};
  await rpc('commit_inventory_stock_movement',stock);
  assert.equal((await rpc('commit_inventory_stock_movement',stock)).idempotent,true);
  assert.equal((await rows("select stock_qty::int n from inventory_items where id='drink'"))[0].n,8);
  const itemRevision=async()=>Number((await rows("select catalog_revision from inventory_items where id='drink'"))[0].catalog_revision);
  const edit={...create,mutation_id:randomUUID(),mutation_kind:"editInventoryItem",payload:{expected_revision:await itemRevision(),
    audit_log_id:randomUUID(),item:{name:"Water",category:"Drinks",price:45,lowStockThreshold:2,isReusable:false,sellBaseItem:true,saleVariants:[]}}};
  const assign=()=>rows("select commit_tax_inventory_change($1,'drink','food',0) result",[edit]);
  await assign();
  assert.equal((await assign())[0].result.idempotent,true);
  assert.equal((await rows("select read_tax_catalog($1) catalog",[org]))[0].catalog.assignments.drink,"food");
  for(const action of ["archive","restore"]) {
    const change={...create,mutation_kind:"setInventoryItemAvailability",mutation_id:randomUUID(),
      payload:{action,expected_catalog_revision:await itemRevision(),audit_log_id:randomUUID()}};
    await rpc("commit_inventory_item_availability",change);
  }
  const bundle={organization_id:org,entity_type:"combo",entity_id:"drinks",user_id:manager};
  for(const [index,action] of ["create","edit","archive","restore"].entries()) {
    const defining=index<2;
    const change={...bundle,mutation_kind:defining?"saveComboDefinition":"setComboAvailability",mutation_id:randomUUID(),
      payload:{action,audit_log_id:randomUUID(),...(index?{expected_revision:index}:{}),
        ...(defining?{combo:{name:"Drinks pair",type:"consumables",active:true,price:70+index,includedMinutes:0,
          stationIds:[],fixedItems:[{id:"fixed",sellableOptionId:"drink",quantity:2}],choiceGroups:[]}}:{})}};
    const fn=defining?"commit_combo_definition":"commit_combo_availability";
    await rpc(fn,change);
    assert.equal((await rpc(fn,change)).idempotent,true);
  }
  assert.equal((await rows("select price::int n from combos where id='drinks' and active"))[0].n,71);
  console.log("PASS manager item edit, tax assignment, item availability, combo creation, edit, archive, restore and replay");
  await assert.rejects(rows("select commit_tax_inventory_change($1,'drink','x',1)",[{...create,mutation_kind:'commitAdminDataChange'}]),/Administrator/);
  await actor(a);
  await assert.rejects(rpc('commit_inventory_stock_movement',stock),/administrator/);
  console.log("PASS manager creates inventory and restocks once, cashier denied, generic tax/admin escalation denied");
  const foodCmd=(kind,payload,user_id=a)=>({organization_id:org,entity_type:"customer_tab",entity_id:"snacks",user_id,
    mutation_id:randomUUID(),mutation_kind:kind,payload});
  await rpc("open_customer_tab",foodCmd("openCustomerTab",{tab:{id:"snacks",customerName:"Test",status:"open",createdAt:new Date().toISOString()}}));
  const staleFood=await reject("customer_tab","snacks");
  const available=async()=> (await rows(`select stock_qty::int physical,stock_qty::int -
    (select coalesce(sum(i.quantity*coalesce(i.stock_units_per_sale,i.sold_as_pack_of,1)),0)::int
     from customer_tab_items i join customer_tabs t on t.organization_id=i.organization_id and t.id=i.customer_tab_id
     where t.status='open' and i.inventory_item_id='drink') as available from inventory_items where id='drink'`))[0];
  const addFood=id=>foodCmd("addCustomerTabItem",{customerTabId:"snacks",quantityDelta:2,
    line:{id,inventoryItemId:"drink",name:"Water",quantity:2,unitPrice:45,stockUnitsPerSale:1}});
  const add=addFood("water");
  await rpc("add_customer_tab_item",add);
  await rpc("add_customer_tab_item",add);
  assert.deepEqual(await available(),{physical:8,available:6});
  await assert.rejects(rpc("commit_customer_tab_rejection",staleFood),/changed|updated/i);
  const changeFood=(quantity,user)=>foodCmd("updateCustomerTabItemQuantity",{customerTabId:"snacks",lineId:"water",quantity},user);
  await actor(b);
  await assert.rejects(rpc("update_customer_tab_item_quantity",changeFood(3,b)),/cashier|another/);
  await actor(a);
  await rpc("update_customer_tab_item_quantity",changeFood(3,a));
  assert.deepEqual(await available(),{physical:8,available:5});
  await rpc("remove_customer_tab_item",foodCmd("removeCustomerTabItem",{customerTabId:"snacks",lineId:"water",
    auditLog:{id:randomUUID(),action:"customer_tab_item_removed",entityType:"customer_tab",entityId:"snacks",userId:a,message:"Remove water"}}));
  assert.deepEqual(await available(),{physical:8,available:8});
  await rpc("add_customer_tab_item",addFood("water-again"));
  await rpc("commit_customer_tab_rejection",await reject("customer_tab","snacks"));
  assert.deepEqual(await available(),{physical:8,available:8});
  console.log("PASS food add and replay, stale rejection, owner-only quantity, removal, rejection and released stock");
  await rows("insert into bills(organization_id,id,bill_number,status,issued_by_user_id,subtotal,total,amount_due) values ($1,'due','L-1','pending',$2,100,100,100)",[org,a]);
  const settle={organization_id:org,mutation_id:randomUUID(),mutation_kind:'settlePendingBills',entity_type:'bill',entity_id:'due',
    payload:{bill_updates:[{id:'due',billNumber:'L-1',status:'issued',subtotal:100,totalDiscountAmount:0,billDiscountAmount:0,roundOffAmount:0,total:100,amountPaid:100,amountDue:0,
      settledAt:new Date().toISOString(),paymentMode:'cash'}],payments:[{id:'cash',billId:'due',mode:'cash',amount:100}],
      bill_expectations:[{billId:'due',expectedStatus:'pending',expectedAmountPaid:0,expectedAmountDue:100}],
      audit_logs:[{id:'cash-audit',action:'bill_settled',entityType:'bill',entityId:'due',message:'Cash received'}]}};
  await actor(b);
  await db.exec("set role authenticated");
  const paid=await rpc('commit_financial_adjustment_v2',settle);
  assert.deepEqual(await rpc('commit_financial_adjustment_v2',settle),paid);
  await actor(a);
  await assert.rejects(rpc('commit_financial_adjustment_v2',{...settle,mutation_id:randomUUID()}),/changed|conflict|updated/i);
  await db.exec('reset role');
  assert.equal((await rows("select count(*)::int n from payments where bill_id='due'"))[0].n,1);
  assert.equal((await rows("select user_id from audit_logs where id='cash-audit'"))[0].user_id,b);
  console.log("PASS other cashier settles, collector audited, same ID replay, stale duplicate refused");
  await actor(a);
  await rows("insert into stations(organization_id,id,name) values ($1,'qa-floor','QA Floor')",[org]);
  const beginGame = (id,actorId=a,auditId=a) => rpc('start_session',{organization_id:org,mutation_kind:'startSession',entity_type:'session',
    user_id:actorId,entity_id:id,mutation_id:'open-'+id,payload:{session:{id,stationId:'qa-floor',stationNameSnapshot:'QA Floor',
    startedAt:new Date(Date.now()-605000).toISOString(),status:'active',mode:'timed',playMode:'group',
    pricingSnapshot:[{startMinute:0,endMinute:0,hourlyRate:60}]},auditLogs:[{id:'started-'+id,action:'session_started',
    userId:auditId,entityType:'session',entityId:id,message:'Start'}]}});
  await assert.rejects(beginGame('wrong-event',b),/signed-in venue operator/);
  await assert.rejects(beginGame('wrong-audit',a,b),/signed-in venue operator/);
  assert.equal(await session('wrong-event'),undefined);
  assert.equal(await session('wrong-audit'),undefined);
  await beginGame('first');
  await assert.rejects(beginGame('early'),/started on another device/i);
  const endFirst=await reject('session','first');
  await rpc('commit_session_rejection',endFirst);
  await beginGame('restart');
  assert.equal((await session('restart')).order_owner,a);
  assert.equal((await rpc('commit_session_rejection',endFirst)).idempotent,true);
  assert.equal((await session('restart')).status,'active');
  const issue=await checkoutCommand('restart');
  await actor(b);
  await assert.rejects(rpc('commit_checkout_bill_v2',issue),/cashier|another/);
  assert.equal((await rows("select count(*)::int n from bills where session_id='restart'"))[0].n,0);
  await actor(a);
  const ticket=await rpc('commit_checkout_bill_v2',issue);
  assert.deepEqual(await rpc('commit_checkout_bill_v2',issue),ticket);
  assert.equal((await rows("select count(*)::int n from bills where session_id='restart'"))[0].n,1);
  assert.equal((await rows("select amount::int n from payments where bill_id='bill-restart'"))[0].n,10);
  console.log("PASS start, early reuse denial, reject, restart, prior receipt replay, wrong owner checkout rollback, owner checkout and one payment");
  await install('f131-customer-profile.sql');
  await actor(admin);
  await rows("insert into customers(organization_id,id,name) values ($1,'c','Customer')",[org]);
  for(const table of ["sessions","customer_tabs","bills"]) await rows("update "+table+" set customer_id='c'");
  const change={organization_id:org,customer_id:'c',mutation_id:randomUUID(),previous_name:'Customer',previous_phone:'',name:'Updated',phone:'123'};
  await actor(manager);await assert.rejects(rpc("update_customer_profile",change),/Administrator/);
  await actor(admin);
  const saved=await rpc("update_customer_profile",change);
  assert.deepEqual(await rpc("update_customer_profile",change),saved);
  await assert.rejects(rpc("update_customer_profile",{...change,mutation_id:randomUUID()}),/Customer changed/);
  for(const table of ["sessions","customer_tabs","bills"]) assert.equal((await rows("select bool_and(customer_name='Updated' and raw_data->>'customerPhone'='123') ok from "+table))[0].ok,true);
  console.log("PASS profile edit authorization, stale version, linked orders and bills without full app_state");
  const versions=async()=> (await rows("select public.read_pos_versions($1) as v",[org]))[0].v;
  await actor(admin);
  const recent=(await versions()).recent;
  assert.ok(recent.length>0 && recent.length<=16);
  await actor(disabled);
  assert.equal(await versions(),null);
  await actor(admin);
  assert.equal((await rows("select public.read_pos_versions('not-your-venue') v"))[0].v,null);
  assert.equal((await rows("select has_function_privilege('anon','public.read_pos_versions(text)','execute') v"))[0].v,false);
  console.log("PASS scoped POS change history and inactive user denial");
  const ledger=()=>rows("select (select jsonb_agg(b order by id) from bills b) bills,(select jsonb_agg(p order by id) from payments p) payments,(select jsonb_agg(i order by id) from inventory_items i) items,(select jsonb_agg(s order by id) from sessions s) games,(select jsonb_agg(t order by id) from customer_tabs t) tabs");
  const posted=await ledger();
  assert.ok(posted[0].bills.length && posted[0].payments.length);
  const candidate=await definitions();
  assert.equal(candidate.filter((d,i)=>d.definition!==prior[i].definition).length,7);
  // Prior staging ACLs. Only reproduce inside this private in-memory transaction.
  const tables=["bill_discounts","bill_line_discounts","bill_lines","bills","customer_tab_items","customer_tabs",
    "customers","organization_members","payments","profiles","session_items","operational_events"];
  const grants=()=>rows(`select table_name,grantee,privilege_type,is_grantable from information_schema.table_privileges
    where table_schema='public' and grantee in ('anon','authenticated') and privilege_type in ('INSERT','UPDATE','DELETE','TRUNCATE')
    and table_name in ('${tables.join("','")}') order by 1,2,3`);
  const protectedGrants=await grants();
  await db.exec("begin");
  for(const role of ["anon","authenticated"]){
    const selected=role==="anon"?tables:tables.slice(0,-1);
    await db.exec("grant insert,update,delete,truncate on "+selected.join(",")+" to "+role);
  }
  assert.equal((await grants()).length,92);
  for(const fn of prior)await db.exec(fn.definition);
  assert.deepEqual(await definitions(),prior);
  assert.deepEqual(await ledger(),posted);
  await db.exec("rollback");
  assert.deepEqual(await grants(),protectedGrants);
  assert.deepEqual(await definitions(),candidate);
  assert.deepEqual(await ledger(),posted);
  console.log("PASS restore all seven catalog functions after sales and reverse restore without changing bills, payments or inventory");
} catch(e) { console.error(e.message,e.detail,e.where,e.stack?.split("\n").slice(-3)); process.exitCode=1; }
finally {await db.close();}
