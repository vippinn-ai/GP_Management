// Run using verify-f07-session-rejection-local.mjs --one-off-expenses [--older-admin].
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFile} from "node:fs/promises";

const sql = file => readFile(new URL("../supabase/" + file, import.meta.url), "utf8");
const org = "org-primary";
async function rpc(client, name, cmd) {
  return (await client.query("select public." + name + "($1) as receipt", [cmd])).rows[0].receipt;
}

export async function verifyOneOffExpenses({admin, operator, observer, actor, secondActor, mustFail, waitForBlock}) {
  const older = process.argv.includes("--older-admin");
  for (const file of ["phase5-financial-checkout-rpc.sql","phase5-financial-adjustment-rpc.sql","phase6-admin-data-change-rpc.sql",
      "f07-inventory-item-edit.sql","f07-combo-definition.sql","phase7-analytics-summary-rpc.sql"]) {
    await admin.query(older && file === "phase6-admin-data-change-rpc.sql"
      ? execFileSync("git", ["show", "7a78f5f40:supabase/" + file], {encoding:"utf8"}) : await sql(file));
  }
  await admin.query("grant select, insert, update, delete, truncate on expenses to anon, authenticated");
  const migration = await sql("f07-one-off-expenses.sql");
  await admin.query(migration);
  await admin.query(migration);
  assert.deepEqual((await admin.query(`select has_function_privilege('anon','commit_one_off_expense(jsonb)','execute') anon,
    has_function_privilege('authenticated','commit_one_off_expense(jsonb)','execute') member,
    has_table_privilege('authenticated','expenses','insert,update,delete,truncate') writes,
    has_table_privilege('authenticated','expenses','select') reads`)).rows[0],{anon:false,member:true,writes:false,reads:true});

  await admin.query("update profiles set role='admin' where id=$1",[actor]);
  const split = {title:"Power",category:"Utilities",paymentMode:"split",cashAmount:13.11,upiAmount:0.29,amount:13.40,spentAt:"2025-07-10T06:30:00.000Z",notes:"Desk"};
  const make = (kind, id, key, input, who=actor) => ({organization_id:org, user_id:who, mutation_kind:kind, entity_type:"expense", entity_id:id,
    mutation_id:key, payload:{audit_log_id:"audit-"+key,...input}});
  const create = (id,key=id,expense=split,who=actor) => make("createExpense",id,key,{expense},who);
  const del = (id,key,revision,who=actor) => make("deleteExpense",id,key,{expected_revision:revision},who);
  const run = (cmd,client=operator) => rpc(client,"commit_one_off_expense",cmd);
  const old = (key,patch,who=actor,client=operator,baseVersion) => rpc(client,"commit_admin_data_change",{
    organization_id:org,user_id:who,entity_type:"admin_data",entity_id:"admin_data",mutation_kind:"commitAdminDataChange",mutation_id:key,base_app_state_version:baseVersion,payload:patch});
  const report = async () => (await operator.query("select load_analytics_summary($1,'2025-07-10','2025-07-10','2025-07-09','2025-07-09') as r",[org])).rows[0].r;
  const snap = () => admin.query("select version, md5(data::text) digest from app_state where id='primary'").then(r=>r.rows);
  const beforeSnap = await snap();
  assert.equal(beforeSnap.length,1);
  const initialReport = await report();
  await admin.query("alter table app_state rename to unavailable_expense_snapshot");
  const cmd = create("power");
  await mustFail(run(create("no-access","no-access",split,secondActor),observer),"organization_access_denied");
  await mustFail(run({...cmd,organization_id:"other"}),"organization_access_denied");
  await mustFail(run({...cmd,user_id:secondActor}),"organization_access_denied");
  for (const change of [{amount:13.41},{paymentMode:"upi"},{cashAmount:-0.1},{amount:1.222},{spentAt:"infinity"},{spentAt:"yesterday"},{title:"  "},{createdByUserId:actor}]) {
    await mustFail(run(create("invalid","invalid",{...split,...change})),"invalid_payload");
  }
  const first = await run(cmd);
  assert.equal(first.expense.createdByUserId,actor);
  assert.equal(first.expense.title,split.title);
  assert.equal(first.audit_log.action,"expense_created");
  assert.deepEqual(first.changed_rows,{expenses:["power"],audit_logs:["audit-power"],operational_events:[first.event_id]});
  assert.deepEqual(await run(cmd),{...first,idempotent:true});
  await mustFail(run(create("power","another-create")),"expense_changed");
  await mustFail(run(create("power","power",{...split,notes:"different"})),"mutation_identity_mismatch");
  await mustFail(run(create("other-target","power")),"mutation_identity_mismatch");
  await mustFail(run(del("power","stale","2025-07-10T06:00:00Z")),"expense_changed");
  const withExpense = await report();
  assert.equal(withExpense.summary.one_time_expenses,initialReport.summary.one_time_expenses+13.4);
  assert.deepEqual(withExpense.summary.expense_payment_mode_totals,{cash:13.11,upi:0.29,unknown:0});
  assert.ok(withExpense.expense_by_category.some(row=>Object.values(row).includes("Utilities") && Object.values(row).includes(13.4)));
  await admin.query("update profiles set role='manager' where id=$1",[secondActor]);
  await mustFail(run({...cmd,user_id:secondActor},observer),"mutation_identity_mismatch");
  await mustFail(run(del("power","manager-delete",first.expense.remoteRevision,secondActor),observer),"organization_access_denied");
  const mgr = await run(create("manager","manager",{...split,paymentMode:"cash",amount:2,cashAmount:2,upiAmount:0},secondActor),observer);
  await run(del("manager","delete-manager",mgr.expense.remoteRevision));
  const debit = del("power","power-delete",first.expense.remoteRevision);
  const badAudit = {...debit,payload:{...debit.payload,audit_log_id:"audit-power"}};
  await mustFail(run(badAudit),"audit_id_conflict");
  await operator.query("begin");
  const removed = await run(debit);
  await admin.query("update profiles set role='admin' where id=$1",[secondActor]);
  const competitor = mustFail(run(del("power","peer-delete",first.expense.remoteRevision,secondActor),observer),"expense_changed");
  await waitForBlock(observer);
  await operator.query("commit");
  await competitor;
  assert.equal(removed.expense,null);
  assert.deepEqual(await run(debit),{...removed,idempotent:true});
  assert.deepEqual(await run(cmd),{...first,idempotent:true});
  assert.deepEqual(await report(),initialReport);
  await admin.query("alter table unavailable_expense_snapshot rename to app_state");
  assert.deepEqual(await snap(),beforeSnap);
  await mustFail(old("legacy-resurrect",{expenses:[{...split,id:"power",createdByUserId:actor}]}),"expense_changed");
  await mustFail(old("legacy-remove",{expenseIdsToDelete:["power"]}),"expense_changed");
  await mustFail(run(create("power","recreate-tombstone")),"expense_changed");
  await mustFail(admin.query("update audit_logs set message='changed' where id='audit-power'"),"expense_audit_conflict");
  const legacyRow = {id:"historic",title:"Historic",category:"Repairs",amount:4,spentAt:split.spentAt,createdByUserId:actor};
  await old("historical",{expenses:[legacyRow]});
  await admin.query("update profiles set role='manager' where id=$1",[secondActor]);
  const managerLegacy = {...split,id:"manager-legacy",createdByUserId:secondActor};
  const legacyManager = (key,patch,baseVersion) => old(key,patch,secondActor,observer,baseVersion);
  await mustFail(legacyManager("manager-legacy-spoof",{expenses:[{...managerLegacy,createdByUserId:actor}]}),"organization_access_denied");
  await mustFail(legacyManager("manager-legacy-edit-peer",{expenses:[{...managerLegacy,id:legacyRow.id}]}),"organization_access_denied");
  await mustFail(legacyManager("manager-legacy-remove",{expenseIdsToDelete:[legacyRow.id]}),"organization_access_denied");
  const managerVersion = (await snap())[0].version;
  await legacyManager("manager-legacy-create",{expenses:[managerLegacy]},managerVersion);
  await mustFail(legacyManager("manager-legacy-create",{expenses:[managerLegacy]},managerVersion),"version_conflict");
  await mustFail(legacyManager("manager-legacy-edit-own",{expenses:[{...managerLegacy,title:"Another title"}]}),"organization_access_denied");
  await admin.query("update profiles set active=false where id=$1",[secondActor]);
  await admin.query("update organization_members set active=true where organization_id=$1 and user_id=$2",[org,secondActor]);
  await mustFail(legacyManager("inactive-profile",{expenses:[{...managerLegacy,id:"inactive"}]}),"organization_access_denied");
  await mustFail(run(create("inactive","inactive",split,secondActor),observer),"organization_access_denied");
  await admin.query("update profiles set role='admin', active=true where id=$1",[secondActor]);
  await old("manager-legacy-cleanup",{expenseIdsToDelete:[managerLegacy.id]});
  const oldRevision = (await admin.query("select updated_at::text rev from expenses where id='historic'")).rows[0].rev;
  await observer.query("begin");
  await old("legacy-first",{expenses:[{...legacyRow,title:"Revised"}]},secondActor,observer);
  const stale = mustFail(run(del("historic","stale-historical",oldRevision)),"expense_changed");
  await waitForBlock(operator);
  await observer.query("commit");
  await stale;
  const row = (await admin.query("select updated_at::text rev,payment_mode from expenses where id='historic'")).rows[0];
  assert.equal(row.payment_mode,null);
  await operator.query("begin");
  await run(del("historic","legacy-delete",row.rev));
  const staleLegacy = mustFail(old("legacy-last",{expenses:[legacyRow]},secondActor,observer),"expense_changed");
  await waitForBlock(observer);
  await operator.query("commit");
  await staleLegacy;
  assert.deepEqual(await report(),initialReport);
  console.log(JSON.stringify({oneOffExpense:true,olderAdmin:older,repeatInstall:true,noSnapshot:true,originalReceipts:true,
    competingDelete:true,legacyBothLockOrders:true,tombstones:true,reportCashUpiAndCategory:true,permissions:true}));
  const {verifyExpenseReportRaces} = await import("./verify-f07-expense-report-races-local.mjs");
  await verifyExpenseReportRaces({admin,operator,observer,actor,waitForBlock});
}
