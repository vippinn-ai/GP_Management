// Local PostgreSQL only. Invoke the shared fixture runner with --catalog-edit.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { checkout } from "./verify-f07-customer-tab-rejection-local.mjs";

const org = "org-primary";
const source = file => readFile(new URL("../supabase/" + file,import.meta.url),"utf8");
const invoke = async (client, name, data) => (await client.query("select public."+name+"($1) as receipt",[data])).rows[0].receipt;

export async function verifyInventoryItemEdit({admin, operator, observer, actor, mustFail, waitForBlock}) {
  for (const file of ["phase5-financial-checkout-rpc.sql","phase5-financial-adjustment-rpc.sql","phase6-admin-data-change-rpc.sql"]) {
    await admin.query(await source(file));
  }
  // Hosted projects grant table DML to browser roles by default.
  await admin.query("grant select, insert, update, delete, truncate on inventory_items, sale_variants, inventory_categories to authenticated, anon");
  const migration = await source("f07-inventory-item-edit.sql");
  await admin.query(migration);
  await admin.query(migration);
  const staging = !process.argv.includes("--older-admin");
  if (!staging) {
    const old = execFileSync("git",["show","7a78f5f40:supabase/phase6-admin-data-change-rpc.sql"],{encoding:"utf8"});
    await admin.query(old);
    await admin.query(migration);
  }
  const privilege = (await admin.query(`select has_function_privilege('anon','commit_inventory_item_edit(jsonb)','execute') as anon,
    has_function_privilege('authenticated','commit_inventory_item_edit(jsonb)','execute') as member`)).rows[0];
  assert.deepEqual(privilege,{anon:false,member:true});
  const tablePrivileges = (await admin.query(`select tab,r,has_table_privilege(r,tab,'SELECT') as reads,
    has_table_privilege(r,tab,'INSERT,UPDATE,DELETE,TRUNCATE') as writes from unnest(array['inventory_items','sale_variants','inventory_categories']) tab
    cross join unnest(array['anon','authenticated']) r`)).rows;
  assert.ok(tablePrivileges.every(p => p.reads && !p.writes));
  await admin.query("update profiles set role='admin' where id=$1",[actor]);
  const sku = "catalog-water";
  await admin.query("insert into inventory_items(organization_id,id,name,stock_qty,price) values ($1,$2,'Tab water',12,12)",[org,sku]);
  const v = {id:"pair",name:"Pair",price:22,stockUnitsPerSale:2,active:true,barcode:"222"};
  const edit = (key,rev,patch={}) => ({organization_id:org,mutation_id:key,entity_id:sku,mutation_kind:"editInventoryItem",entity_type:"inventory_item",
    payload:{expected_revision:rev,audit_log_id:"audit-"+key,item:{name:"Water",category:"Cold",price:14,lowStockThreshold:2,isReusable:false,
      sellBaseItem:true,saleVariants:[v],barcode:"111"},...patch}});
  const run = cmd => invoke(operator,"commit_inventory_item_edit",cmd);
  const read = async () => (await admin.query(`select raw_data,stock_qty::int as stock,catalog_revision::int as rev,catalog_row_version::int as write_seq,active,name,price::int as price,
    (select count(*)::int from sale_variants where inventory_item_id=i.id) as variants
    from inventory_items i where organization_id=$1 and id=$2`,[org,sku])).rows[0];
  const legacy = (key,patch) => invoke(operator,"commit_admin_data_change",{organization_id:org,mutation_kind:"commitAdminDataChange",
    mutation_id:key,entity_type:"admin_data",entity_id:"admin_data",user_id:actor,payload:patch});
  const newTab = async name => {
    await admin.query("insert into customer_tabs(organization_id,id,customer_name) values ($1,$2,'Catalog test')",[org,name]);
    await admin.query(`insert into customer_tab_items(organization_id,customer_tab_id,id,inventory_item_id,name,quantity,unit_price)
      values ($1,$2,'line-'||$2,$3,'Tab water',1,12)`,[org,name,sku]);
  };
  const first = edit("catalog-first",0);
  await mustFail(invoke(observer,"commit_inventory_item_edit",first),"organization_access_denied");
  await mustFail(run({...first,organization_id:"other"}),"organization_access_denied");
  await admin.query("alter table app_state rename to unavailable_catalog_snapshot");
  const receipt = await run(first);
  assert.deepEqual(receipt.changed_rows.inventory_categories,["Cold"]);
  assert.deepEqual(receipt.changed_rows.sale_variants,[sku]);
  assert.deepEqual(await run(first),{...receipt,idempotent:true});
  await mustFail(run({...first,payload:{...first.payload,audit_log_id:"new"}}),"mutation_identity_mismatch");
  await mustFail(run(edit("catalog-stale",0)),"inventory_catalog_changed");
  assert.equal((await read()).rev,1);
  await newTab("catalog-sale");
  const reusable = {...first.payload.item,isReusable:true,saleVariants:[]};
  await mustFail(run(edit("catalog-open-type",1,{item:reusable})),"inventory_stock_reserved");
  await mustFail(run(edit("catalog-open-zero",1,{stock:{expected:12,quantity:0}})),"inventory_stock_reserved");
  const sale = checkout("catalog-sale",sku);
  await observer.query("begin");
  await invoke(observer,"commit_checkout_bill_v2",sale);
  const metadataOnly = edit("catalog-race",1,{item:{...first.payload.item,price:17,barcode:"new"}});
  const waiting = run(metadataOnly);
  await waitForBlock(operator);
  await observer.query("commit");
  assert.equal((await waiting).changed_rows.inventory_categories,undefined);
  let row = await read();
  assert.deepEqual([row.stock,row.raw_data.stockQty,row.price,row.rev,row.variants],[11,11,17,2,1]);
  assert.equal(row.write_seq,3);
  const historical = (await admin.query("select unit_price::int as price,description from bill_lines where bill_id=$1",[sale.payload.primary_bill.id])).rows;
  assert.deepEqual(historical,[{price:12,description:"Tab water"}]);
  await mustFail(run(edit("catalog-billed-type",2,{item:reusable})),"inventory_reusable_history");
  await mustFail(run(edit("catalog-stock-cas",2,{stock:{expected:12,quantity:20}})),"inventory_stock_changed");
  await admin.query("alter table unavailable_catalog_snapshot rename to app_state");
  const currentRaw = {...row.raw_data,catalogRevision:row.rev,expectedStockQty:row.stock};
  await mustFail(legacy("legacy-stale",{inventoryItems:[{...currentRaw,catalogRevision:1,price:3,stockQty:16,saleVariants:[]}]}),"inventory_catalog_changed");
  await mustFail(legacy("legacy-billed-mode",{inventoryItems:[{...currentRaw,isReusable:true,saleVariants:[]}]}),"inventory_reusable_history");
  const unversioned = {...currentRaw};
  delete unversioned.catalogRevision;
  await mustFail(legacy("legacy-unknown",{inventoryItems:[unversioned]}),"inventory_catalog_changed");
  await mustFail(legacy("legacy-categories",{inventoryCategories:["Other"]}),"inventory_catalog_changed");
  await invoke(operator,"commit_admin_data_change",{organization_id:org,mutation_id:"catalog-restock",mutation_kind:"commitAdminDataChange",
    entity_type:"admin_data",entity_id:"admin_data",user_id:actor,payload:{inventoryItems:[{...currentRaw,stockQty:15}],
      stockMovements:[{id:"legacy-restock",itemId:sku,type:"restock",quantity:4,reason:"Received",createdAt:new Date().toISOString(),userId:actor}]}});
  row = await read();
  assert.deepEqual([row.stock,row.price,row.rev,row.variants],[15,17,2,1]);
  const archive = async(active,key) => {
    const r=await read();
    await legacy(key,{inventoryItems:[{...r.raw_data,active,catalogRevision:r.rev,expectedStockQty:r.stock}]});
    assert.equal((await read()).active,active);
  };
  await archive(false,"archive-proof");
  await mustFail(run(edit("inactive-item",3)),"inventory_catalog_changed");
  await archive(true,"restore-proof");
  const rev=(await read()).rev;
  const plain = {...first.payload.item,category:"Cigarettes",cigarettePack:{size:10,packPrice:95},saleVariants:[]};
  delete plain.barcode;
  await run(edit("catalog-pack",rev,{item:plain,stock:{expected:15,quantity:18}}));
  row=await read();
  assert.deepEqual([row.stock,row.variants,row.raw_data.cigarettePack,row.raw_data.barcode],[18,0,plain.cigarettePack,undefined]);
  const financial = {organization_id:org,mutation_id:"old-refund",user_id:actor,mutation_kind:"refundBill",entity_type:"bill",
    entity_id:sale.payload.primary_bill.id,payload:{bills:[{id:sale.payload.primary_bill.id,status:"refunded"}],inventoryItems:[currentRaw]}};
  await mustFail(invoke(operator,"commit_financial_adjustment",financial),"inventory_catalog_changed");
  assert.equal((await read()).stock,18);
  assert.equal((await admin.query("select status from bills where id=$1",[financial.entity_id])).rows[0].status,"issued");
  // Run the opposite lock order: a checkout already has the captured 12-unit
  // price, but the catalog command commits a new price before stock is debited.
  await newTab("catalog-edit-first");
  const nextSale=checkout("catalog-edit-first",sku);
  await mustFail(invoke(operator,"commit_checkout_bill",{organization_id:org,mutation_id:"legacy-full-checkout",mutation_kind:"commitCheckoutBill",
    entity_type:"customer_tab",entity_id:"catalog-edit-first",user_id:actor,payload:{mode:"customer_tab",bill:nextSale.payload.primary_bill,
      inventoryItems:[currentRaw]}}),"inventory_catalog_changed");
  await operator.query("begin");
  await run(edit("edit-before-checkout",row.rev,{item:{...plain,price:23}}));
  const pendingSale=invoke(observer,"commit_checkout_bill_v2",nextSale);
  await waitForBlock(observer);
  await operator.query("commit");
  await pendingSale;
  row=await read();
  assert.deepEqual([row.price,row.stock,row.raw_data.cigarettePack],[23,17,plain.cigarettePack]);
  const bill=sale.payload.primary_bill;
  const refund={organization_id:org,entity_type:"bill",entity_id:bill.id,mutation_id:"catalog-v2-refund",mutation_kind:"refundBill",
    payload:{bill_updates:[{...bill,status:"refunded",billDiscountAmount:0,roundOffAmount:0,voidReason:"Local QA",voidedAt:new Date().toISOString()}],
      bill_expectations:[{billId:bill.id,expectedStatus:"issued",expectedAmountDue:0,expectedAmountPaid:12}],
      stock_movements:[{id:"catalog-return",itemId:sku,type:"void_refund_reversal",reason:"Refund sale",quantity:1,relatedBillId:bill.id}],
      audit_logs:[{id:"catalog-refund-audit",entityType:"bill",entityId:bill.id,action:"bill_refunded",message:"Refund sale"}]}};
  await invoke(operator,"commit_financial_adjustment_v2",refund);
  const returned=await read();
  assert.deepEqual([returned.price,returned.stock,returned.rev,returned.write_seq],[row.price,18,row.rev,row.write_seq+1]);
  // Hopped sessions can be billed later. Check both generic and targeted policy,
  // using a reusable item with its only open interest in an unbilled hop.
  const reusableId="catalog-loaner";
  await admin.query("insert into inventory_items(organization_id,id,name,stock_qty,is_reusable) values ($1,$2,'Loaner',4,true)",[org,reusableId]);
  const loanerCmd={...edit("loaner-edit",0,{item:reusable}),entity_id:reusableId};
  await run(loanerCmd);
  await admin.query("insert into sessions(organization_id,id,status,close_disposition) values ($1,'catalog-old-hop','closed','hopped')",[org]);
  await admin.query(`insert into session_items(organization_id,id,session_id,inventory_item_id,name,quantity,stock_units_per_sale)
    values ($1,'catalog-hop-line','catalog-old-hop',$2,'Loaner pair',1,2)`,[org,reusableId]);
  const loaner=async (key,patch)=>run({...edit(key,1,patch),entity_id:reusableId});
  await mustFail(loaner("loaner-floor",{item:reusable,stock:{expected:4,quantity:1}}),"inventory_stock_reserved");
  await mustFail(loaner("loaner-mode",{item:first.payload.item}),"inventory_stock_reserved");
  await mustFail(legacy("loaner-legacy-floor",{inventoryItems:[{...reusable,id:reusableId,stockQty:1,expectedStockQty:4,catalogRevision:1}]}),"inventory_stock_reserved");
  const counts=(await admin.query(`select (select count(*)::int from audit_logs where action='inventory_updated' and entity_id=$1) as audits,
    (select count(*)::int from operational_events where event_type='inventory_item_edited' and entity_id=$1) as events,
    (select count(*)::int from operational_mutations where mutation_kind='editInventoryItem' and entity_id=$1) as edits,
    (select count(*)::int from stock_movements where item_id=$1) as movements`,[sku])).rows[0];
  assert.deepEqual(counts,{audits:4,events:4,edits:4,movements:4});
  console.log(JSON.stringify({catalog:true,genericAdmin:staging?"staging":"production",snapshotUnavailable:true,bothCheckoutLockOrders:true,realRefund:true,hoppedReservations:true,
    mixedVersionRestock:true,legacyCategoryAndReversalGuards:true,archiveRestore:true,priceHistory:true,counts}));
}
