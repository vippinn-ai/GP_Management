// Invoke the shared, disposable PostgreSQL fixture with --tab-combo-receipt.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { checkout } from "./verify-f07-customer-tab-rejection-local.mjs";

const org="org-primary";
const code=file=>readFile(new URL("../supabase/"+file,import.meta.url),"utf8");
const rpc=async(client,name,command)=>(await client.query("select public."+name+"($1) receipt",[command])).rows[0].receipt;

export async function verifyTabComboReceipt({admin,operator,observer,actor,secondActor,mustFail,waitForBlock}) {
  await admin.query(await code("phase4-customer-tab-rpcs.sql"));
  await admin.query(await code("f07-customer-tab-rejection.sql"));
  await admin.query("insert into combos(organization_id,id,name,type,price) values ($1,'receipt-combo','Receipt Combo','consumables',25)",[org]);
  const ids=["receipt-old","receipt-fast","receipt-race","receipt-sale"];
  const revision=async(tab)=>(await admin.query("select to_jsonb(updated_at) rev from customer_tabs where organization_id=$1 and id=$2",[org,tab])).rows[0].rev;
  const seed=(tab,key,who,payload,kind)=>({organization_id:org,user_id:who,entity_type:"customer_tab",entity_id:tab,mutation_id:key,mutation_kind:kind,payload});
  for(const tab of ids) await rpc(observer,"open_customer_tab",seed(tab,"open-"+tab,secondActor,{tab:{id:tab,status:"open",customerName:"Receipt QA "+tab}},"openCustomerTab"));
  const apply=(tab,key,who=actor)=>{
    const selection={inventoryItemId:"combo-a",name:"Water",sourceName:"Water",unitPrice:12,stockUnitsPerSale:1,quantity:1};
    const comboApplication={id:"app-"+key,comboId:"receipt-combo",comboName:"Receipt Combo",price:25,includedMinutes:0,
      appliedAt:"2026-11-29T13:00:00Z",fixedItems:[selection],choices:[]};
    return seed(tab,key,who,{customerTabId:tab,comboApplication,items:[{id:"line-"+key,...selection,unitPrice:0,comboId:"receipt-combo",comboApplicationId:comboApplication.id}],auditLog:{id:"audit-"+key,action:"customer_tab_combo_applied",
      entityType:"customer_tab",entityId:tab,userId:who,message:"Applied Receipt Combo"}},"applyCustomerTabCombo");
  };
  const use=(cmd,client=operator)=>rpc(client,"apply_customer_tab_combo",cmd);
  const reject=(tab,key,rev)=>rpc(operator,"commit_customer_tab_rejection",{organization_id:org,entity_type:"customer_tab",entity_id:tab,
    mutation_kind:"rejectCustomerTab",mutation_id:key,payload:{audit_log_id:"audit-"+key,reason:"Test correction",expected_revision:rev}});
  const legacy=apply(ids[0],"receipt-legacy"),old=await use(legacy);
  const catalog=async()=>(await admin.query(`select p.oid::text id,p.proacl::text acl,p.proowner::text owner,p.proconfig cfg,p.prosecdef definer
    from pg_proc p where p.oid='public.apply_customer_tab_combo(jsonb)'::regprocedure`)).rows;
  const catalogBefore=await catalog(), historicalRevision=await revision(ids[0]);
  const beforeTriggers=(await admin.query("select tgrelid::regclass::text tab,tgname,tgfoid::regprocedure::text fn from pg_trigger where not tgisinternal and tgrelid<>'customer_tabs'::regclass order by 1,2")).rows;
  const migration=await code("f07-tab-combo-receipt.sql");
  await admin.query(migration); await admin.query(migration);
  assert.deepEqual(await catalog(),catalogBefore);
  assert.deepEqual((await admin.query("select tgrelid::regclass::text tab,tgname,tgfoid::regprocedure::text fn from pg_trigger where not tgisinternal and tgrelid<>'customer_tabs'::regclass order by 1,2")).rows,beforeTriggers);
  assert.equal(await revision(ids[0]),historicalRevision);
  const historical=await use(legacy);
  assert.equal(historical.event_id,old.event_id);
  assert.equal(historical.tab_revision_after,undefined);
  const fallback=await use({...legacy,mutation_id:"receipt-legacy-event-missing"});
  assert.equal(fallback.idempotent,true);
  assert.equal(fallback.event_id,null);
  assert.equal(fallback.tab_revision_after,undefined);
  await admin.query("alter table app_state rename to unavailable_tab_combo_snapshot");
  const instant=apply(ids[1],"receipt-immediate");
  const base=await revision(ids[1]);
  const first=await use(instant);
  assert.equal(first.tab_revision_before,base);
  assert.equal(first.tab_revision_after,await revision(ids[1]));
  assert.notEqual(first.tab_revision_before,first.tab_revision_after);
  assert.equal(first.actor_id,actor);
  assert.equal(first.combo_application_id,instant.payload.comboApplication.id);
  assert.deepEqual(first.changed_rows.customer_tab_items,["line-receipt-immediate"]);
  assert.deepEqual(first.changed_rows.audit_logs,["audit-receipt-immediate"]);
  const event=(await admin.query("select metadata from operational_events where id=$1",[first.event_id])).rows[0].metadata;
  assert.deepEqual(event.tab_revision_receipt,{actor_id:actor,combo_application_id:first.combo_application_id,tab_revision_before:base,tab_revision_after:first.tab_revision_after});
  await reject(ids[1],"receipt-immediate-reject",first.tab_revision_after);
  const lost=await use(instant);
  for(const field of ["event_id","tab_revision_before","tab_revision_after","actor_id","combo_application_id","changed_rows"]) assert.deepEqual(lost[field],first[field]);
  await mustFail(use({...instant,user_id:secondActor}),"organization_access_denied");
  await mustFail(use({...instant,user_id:secondActor},observer),"mutation_identity_mismatch");
  await mustFail(use({...instant,payload:{...instant.payload,comboApplication:{...instant.payload.comboApplication,price:26}}}),"mutation_identity_mismatch");

  // Both operators enter separate real DB transactions. The older one waits
  // behind a newer writer, then applies. The pre-apply token is that writer's.
  const tab=ids[2],draft=await revision(tab),competing=apply(tab,"receipt-competing",secondActor);
  await operator.query("begin"); await operator.query("select now()");
  await observer.query("begin");
  const theirs=await use(competing,observer);
  const waiting=use(apply(tab,"receipt-waiting"));
  await waitForBlock(operator); await observer.query("commit");
  const mine=await waiting;
  assert.equal(mine.tab_revision_before,theirs.tab_revision_after);
  assert.notEqual(mine.tab_revision_before,draft);
  assert.ok((await operator.query("select $1::timestamptz>$2::timestamptz later",[mine.tab_revision_after,mine.tab_revision_before])).rows[0].later);
  const chained=await use(apply(tab,"receipt-same-transaction"));
  assert.equal(chained.tab_revision_before,mine.tab_revision_after);
  assert.ok((await operator.query("select $1::timestamptz>$2::timestamptz later",[chained.tab_revision_after,chained.tab_revision_before])).rows[0].later);
  await operator.query("commit");
  await mustFail(reject(tab,"receipt-stale-reject",mine.tab_revision_after),"customer_tab_changed");
  assert.equal((await use(apply(tab,"receipt-waiting"))).tab_revision_after,mine.tab_revision_after);

  // A later cashier item edit invalidates the last Apply revision.
  await admin.query("insert into customer_tab_items(organization_id,customer_tab_id,id,inventory_item_id,name,quantity,unit_price) values ($1,$2,'receipt-normal-line','combo-a','Water',1,12)",[org,tab]);
  await rpc(observer,"update_customer_tab_item_quantity",seed(tab,"receipt-real-edit",secondActor,{customerTabId:tab,lineId:"receipt-normal-line",quantity:2},"updateCustomerTabItemQuantity"));
  await mustFail(reject(tab,"receipt-stale-after-quantity",chained.tab_revision_after),"customer_tab_changed");
  const auditCollision=apply(tab,"receipt-audit-collision");
  auditCollision.payload.auditLog.id="audit-receipt-waiting";
  await mustFail(use(auditCollision),"audit_id_conflict");

  const lineCollision=apply(tab,"receipt-line-collision");
  lineCollision.payload.items[0].id="line-receipt-waiting";
  const priorCollisionRevision=await revision(tab);
  await mustFail(use(lineCollision),"combo_line_conflict");
  assert.equal(await revision(tab),priorCollisionRevision);
  assert.deepEqual((await admin.query("select id from customer_tab_combo_applications where organization_id=$1 and id=any($2::text[])",[org,[lineCollision.payload.comboApplication.id,auditCollision.payload.comboApplication.id]])).rows,[]);

  // Checkout uses the same parent timestamp trigger, preserving the bill and its linked tab.
  await admin.query("insert into customer_tab_items(organization_id,customer_tab_id,id,inventory_item_id,name,quantity,unit_price) values ($1,$2,'receipt-sale-line','combo-a','Tab water',1,12)",[org,ids[3]]);
  const bill=checkout(ids[3],"combo-a");
  await rpc(observer,"commit_checkout_bill_v2",bill);
  assert.deepEqual((await admin.query("select t.close_disposition,b.total::int total from customer_tabs t join bills b on t.organization_id=b.organization_id and t.closed_bill_id=b.id where t.organization_id=$1 and t.id=$2",[org,ids[3]])).rows,[{close_disposition:"billed",total:12}]);
  await admin.query("alter table unavailable_tab_combo_snapshot rename to app_state");
  console.log(JSON.stringify({tabComboReceipt:true,legacyReplay:true,exactReplayAfterRejection:true,immediateReject:true,
    olderWaitingTransaction:true,sameTransactionAdvances:true,staleAfterRealEdit:true,unrelatedTriggersPreserved:true,checkout:12}));
}
