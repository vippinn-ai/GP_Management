// Uses the disposable PostgreSQL database and two real authenticated connections
// from verify-f07-session-rejection-local.mjs --customer-tab.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { buildRejectionPrerequisite } from "./build-f07-rejection-prerequisite.mjs";

const org = "org-primary";
const call = async (client, name, command) =>
  (await client.query("select public." + name + "($1) as result", [command])).rows[0].result;

export function checkout(tabId, itemId = "tab-water") {
  const id = "bill-" + tabId;
  const bill = {id, billNumber:id, status:"issued", paymentMode:"cash", receiptType:"digital",
    amountPaid:12, amountDue:0, subtotal:12, total:12, totalDiscountAmount:0,
    lines:[{id:"line-"+tabId, type:"inventory_item", description:"Tab water", inventoryItemId:itemId,
      quantity:1, unitPrice:12, subtotal:12, total:12}]};
  return {organization_id:org, mutation_id:"checkout-"+tabId, mutation_kind:"commitCheckoutBill",
    entity_type:"customer_tab", entity_id:tabId, payload:{
      mode:"customer_tab", primary_bill:bill, bill_updates:[bill], source_customer_tab_ids:[tabId],
      customer_tab_updates:[{id:tabId, status:"closed", closedAt:new Date().toISOString(), closeDisposition:"billed", closedBillId:id}],
      payments:[{id:"pay-"+tabId, billId:id, mode:"cash", amount:12}],
      stock_movements:[{id:"move-"+tabId,itemId,type:"sale",reason:"Tab checkout",quantity:-1,relatedBillId:id}],
      audit_logs:[{id:"issue-"+tabId,action:"bill_issued",entityType:"bill",entityId:id,message:"Bill issued"}]
    }};
}

export async function verifyCustomerTabRejection({admin, operator, observer, actor, mustFail, waitForBlock}) {
  const olderOpenFile = "56aec8abfc69bcb8c90adbf12c82409755cbe47d:supabase/phase4-customer-tab-rpcs.sql";
  const olderLinkFile = "c947577f0460ef4ea4dd3de8bfe71b69758ad9cf:supabase/phase4-link-customer-tab-continuation-rpc.sql";
  for (const source of [olderOpenFile, olderLinkFile]) {
    await admin.query(execFileSync("git", ["show", source], {encoding:"utf8"}));
  }
  const catalog = async () => (await admin.query(`select oid::text as oid, oid::regprocedure::text as signature,
    md5(replace(prosrc,chr(13),'')) as body, proowner::text as owner, proacl::text as acl, proconfig, prosecdef
    from pg_proc where pronamespace='public'::regnamespace order by oid`)).rows;
  const before = await catalog();
  const target = before.find(row => row.signature === "reject_customer_tab(jsonb)");
  assert.equal(target.body, "c3bdf24959adf17d7a7b2afbb0a9b05b");
  assert.equal(before.find(r => r.signature === "open_customer_tab(jsonb)").body, "ae7d4393c979302043c45323d53cdd7b");
  assert.equal(before.find(r => r.signature === "link_customer_tab_continuation(jsonb)").body, "513a69a911d89c7c7a4a919f420cc690");
  assert.equal(before.find(r => r.signature === "update_customer_tab_item_quantity(jsonb)").body, "790c40c27db24214d2659e81c5b48534");

  const old = (kind, id, name, payload) => ({organization_id:org, mutation_kind:kind, mutation_id:id,
    user_id:actor, entity_type:"customer_tab", entity_id:name, payload});
  const legacy = old("rejectCustomerTab","old-tab-command","legacy-tab",{
    tab:{id:"legacy-tab",status:"closed",closedAt:new Date().toISOString(),closeDisposition:"rejected",closeReason:"Correction"},
    auditLog:{id:"tab-original-audit",action:"customer_tab_rejected",entityType:"customer_tab",entityId:"legacy-tab",
      message:"Correction",createdAt:new Date().toISOString(),userId:actor}});
  await admin.query("insert into customer_tabs(organization_id,id,customer_name) values ($1,'legacy-tab','Previous client')", [org]);
  const legacyReceipt = await call(operator,"reject_customer_tab",legacy);
  const prerequisite = buildRejectionPrerequisite("customer_tab");
  await admin.query(prerequisite);
  await admin.query(prerequisite);
  assert.deepEqual(await catalog(), before.map(row => row === target ? {...row,body:"9b684b6f028eab03c5643e7cd051b5f2"} : row));
  const replay = await call(operator,"reject_customer_tab",legacy);
  assert.equal(replay.event_id, legacyReceipt.event_id);
  assert.equal(replay.idempotent, true);

  await admin.query(await readFile(new URL("../supabase/f07-customer-tab-rejection.sql", import.meta.url),"utf8"));
  const grants = await admin.query(`select has_function_privilege('anon','commit_customer_tab_rejection(jsonb)','execute') as anon,
    has_function_privilege('authenticated','commit_customer_tab_rejection(jsonb)','execute') as member`);
  assert.deepEqual(grants.rows[0],{anon:false,member:true});
  const newTab = (id, customer) => call(operator, "open_customer_tab", old("openCustomerTab","open-"+id,id,
    {tab:{id,customerName:customer,status:"open",createdAt:new Date().toISOString()}}));
  const link = (id, key, sources=["tab-old-hop"]) => call(operator, "link_customer_tab_continuation", old("linkCustomerTabContinuation",key,id,
    {customerTabId:id,continuedFromSessionIds:sources,auditLogs:[]}));
  await admin.query(`insert into sessions(organization_id,id,status,close_disposition,customer_name)
    values ('org-primary','tab-old-hop','closed','hopped','Tab test'),('org-primary','tab-shared-hop','closed','hopped','Tab test');
    insert into customer_tabs(organization_id,id,customer_name,continued_from_session_ids)
    values ('org-primary','tab-sibling','Historical shared consumer','["tab-shared-hop"]');
    insert into inventory_items(organization_id,id,name,stock_qty) values ('org-primary','tab-water','Tab water',30);
    insert into customer_tabs(organization_id,id,customer_name) values ('org-primary','tab-checkout-wins','Test A'),
    ('org-primary','tab-reject-wins','Test B'),('org-primary','tab-dupe','Test C');
    insert into customer_tab_items(organization_id,customer_tab_id,id,inventory_item_id,name,quantity,unit_price)
    select 'org-primary',id,'water-'||id,'tab-water','Tab water',1,12 from customer_tabs
    where id in ('tab-checkout-wins','tab-reject-wins')`);
  await newTab("tab-original","Tab test");
  await link("tab-original","first-link-tab",["tab-old-hop","tab-shared-hop"]);
  await admin.query(`insert into customer_tab_items(organization_id,customer_tab_id,id,inventory_item_id,name,quantity,stock_units_per_sale,unit_price)
    values ('org-primary','tab-original','tab-packed','tab-water','Water packs',1,3,12);
    insert into customer_tab_combo_applications(organization_id,customer_tab_id,id,combo_name)
    values ('org-primary','tab-original','combo-proof','Original combo')`);
  async function command(tabId, mutationId = "reject-"+tabId) {
    const {rows:[tab]} = await admin.query("select updated_at::text as revision from customer_tabs where organization_id=$1 and id=$2",[org,tabId]);
    return {organization_id:org, mutation_kind:"rejectCustomerTab", mutation_id:mutationId, entity_type:"customer_tab",
      entity_id:tabId, payload:{expected_revision:tab.revision,audit_log_id:"audit-"+mutationId,reason:"Incorrect tab"}};
  }
  const run = (client,cmd) => call(client,"commit_customer_tab_rejection",cmd);
  const stale = await command("tab-original","reject-before-line-edit");
  const lineEdit = old("updateCustomerTabItemQuantity","edit-tab-packed","tab-original",
    {customerTabId:"tab-original",lineId:"tab-packed",quantity:2});
  await call(operator,"update_customer_tab_item_quantity",lineEdit);
  await mustFail(run(observer,stale),"customer_tab_changed");
  const afterEdit = (await admin.query(`select t.status, i.quantity::int as quantity,
    (select count(*)::int from operational_mutations where mutation_id=$1) as mutations,
    (select count(*)::int from operational_events where metadata->>'mutation_id'=$1) as events,
    (select count(*)::int from audit_logs where id=$2) as audits
    from customer_tabs t join customer_tab_items i on t.id=i.customer_tab_id and t.organization_id=i.organization_id
    where t.id='tab-original' and i.id='tab-packed'`, [stale.mutation_id,stale.payload.audit_log_id])).rows[0];
  assert.deepEqual(afterEdit,{status:"open",quantity:2,mutations:0,events:0,audits:0});
  const first = await command("tab-original");
  assert.notEqual(stale.payload.expected_revision,first.payload.expected_revision);
  await mustFail(run(operator,{...first,mutation_id:legacy.mutation_id}),"mutation_identity_mismatch");
  await mustFail(run(operator,{...first,organization_id:"other-venue"}),"organization_access_denied");
  await mustFail(run(operator,{...first,payload:{...first.payload,audit_log_id:"tab-original-audit"}}),"audit_id_conflict");
  const inventory = async () => (await admin.query(`select stock_qty::int as physical,
    stock_qty::int - (select coalesce(sum(i.quantity * coalesce(i.stock_units_per_sale,i.sold_as_pack_of,1)),0)::int
      from customer_tab_items i join customer_tabs t on t.organization_id=i.organization_id and t.id=i.customer_tab_id
      where t.status='open' and i.inventory_item_id='tab-water') as available from inventory_items where id='tab-water'`)).rows[0];
  assert.deepEqual(await inventory(),{physical:30,available:22});
  await admin.query("alter table app_state rename to unavailable_tab_snapshot");
  const receipt = await run(operator,first);
  assert.deepEqual(receipt.released_continued_from_session_ids,["tab-old-hop","tab-shared-hop"]);
  assert.deepEqual(receipt.changed_rows.customer_tabs,["tab-original"]);
  assert.deepEqual(await run(operator,first), {...receipt,idempotent:true});
  await mustFail(run(observer,first),"mutation_identity_mismatch");
  await mustFail(run(operator,{...first,payload:{...first.payload,reason:"Other reason"}}),"mutation_identity_mismatch");
  await mustFail(call(operator,"reject_customer_tab",{...legacy,mutation_id:first.mutation_id}),"mutation_identity_mismatch");
  assert.deepEqual(await inventory(),{physical:30,available:28});
  const state = (await admin.query(`select t.status,t.close_disposition,t.close_reason,t.continued_from_session_ids,
    t.raw_data->'continuedFromSessionIds' as raw_links,a.user_id,a.message,
    (select count(*)::int from customer_tab_items where customer_tab_id=t.id) as items,
    (select count(*)::int from customer_tab_combo_applications where customer_tab_id=t.id) as combos,
    (select count(*)::int from stock_movements where item_id='tab-water') as movements
    from customer_tabs t join audit_logs a on a.entity_id=t.id where t.id='tab-original'`)).rows;
  assert.deepEqual(state,[{status:"closed",close_disposition:"rejected",close_reason:"Incorrect tab",continued_from_session_ids:[],
    raw_links:[],user_id:actor,message:"Rejected customer tab for Tab test. Reason: Incorrect tab Released 2 prior game continuations.",
    items:1,combos:1,movements:0}]);
  const staleOpen = await call(operator,"open_customer_tab",old("openCustomerTab","old-open-again","tab-original",
    {tab:{id:"tab-original",customerName:"Tab test",status:"open"}}));
  assert.equal(staleOpen.idempotent,true);
  await mustFail(link("tab-original","stale-link"),"customer_tab_unavailable");
  await newTab("tab-after-rejection","Tab test");
  await link("tab-after-rejection","released-link");
  const resolved = (await admin.query(`select id,status,continued_from_session_ids as links from customer_tabs
    where id in ('tab-original','tab-after-rejection','tab-sibling') order by id`)).rows;
  assert.deepEqual(resolved,[{id:"tab-after-rejection",status:"open",links:["tab-old-hop"]},{id:"tab-original",status:"closed",links:[]},
    {id:"tab-sibling",status:"open",links:["tab-shared-hop"]}]);
  for (const update of ["status='open'", "close_disposition='billed', closed_bill_id='stale'",
    "raw_data=raw_data || jsonb_build_object('continuedFromSessionIds',jsonb_build_array('tab-old-hop'))"]) {
    await mustFail(admin.query("update customer_tabs set "+update+" where id='tab-original'"),"customer_tab_not_open");
  }

  for (const [id, winner, expectedError] of [["tab-reject-wins","reject","customer_tab_not_billable"],
    ["tab-checkout-wins","checkout","customer_tab_not_open"],["tab-dupe","two-rejections","customer_tab_not_open"]]) {
    const reject = await command(id);
    const billCommand = checkout(id);
    const otherReject = await command(id,"second-"+id);
    await operator.query("begin");
    if (winner === "checkout") await call(operator,"commit_checkout_bill_v2",billCommand);
    else await run(operator,reject);
    const losing = mustFail(winner === "reject" ? call(observer,"commit_checkout_bill_v2",billCommand) : run(observer,otherReject), expectedError);
    await waitForBlock(observer);
    await operator.query("commit");
    await losing;
  }
  assert.deepEqual(await inventory(),{physical:29,available:29});
  const evidence = (await admin.query(`select
    (select count(*)::int from bills where id in ('bill-tab-reject-wins','bill-tab-checkout-wins')) as bills,
    (select sum(amount)::int from payments where bill_id='bill-tab-checkout-wins') as paid,
    (select count(*)::int from stock_movements where item_id='tab-water' and quantity=-1) as sales,
    (select count(*)::int from operational_mutations where mutation_kind='rejectCustomerTab') as ledger,
    (select count(*)::int from operational_events where event_type='reject_customer_tab_v2') as events,
    (select count(*)::int from audit_logs where action='customer_tab_rejected' and entity_id<>'legacy-tab') as audits`)).rows[0];
  assert.deepEqual(evidence,{bills:1,paid:12,sales:1,ledger:3,events:3,audits:3});
  console.log(JSON.stringify({customerTabRejection:true,productionLegacyUpgradeAndReplay:true,productionOpenAndLink:true,
    snapshotUnavailable:true,staleLineEditRefused:true,existingSiblingLinkPreserved:true,
    packReservationsReleased:6,checkoutAndRejectionOverlapBothOrders:true,...evidence},null,2));
}
