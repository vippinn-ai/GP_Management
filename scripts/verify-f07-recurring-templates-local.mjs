// Run via verify-f07-session-rejection-local.mjs --recurring-templates [--older-admin].
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFile} from "node:fs/promises";

const sql = file => readFile(new URL("../supabase/" + file, import.meta.url), "utf8");

export async function verifyRecurringTemplates({admin, operator, observer, actor, secondActor, mustFail, waitForBlock}) {
  const older = process.argv.includes("--older-admin");
  for (const file of ["phase5-financial-checkout-rpc.sql","phase5-financial-adjustment-rpc.sql","phase6-admin-data-change-rpc.sql",
    "f07-inventory-item-edit.sql","f07-combo-definition.sql","f07-one-off-expenses.sql"]) {
    await admin.query(older && file === "phase6-admin-data-change-rpc.sql"
      ? execFileSync("git", ["show","7a78f5f40:supabase/"+file],{encoding:"utf8"}) : await sql(file));
  }
  const org="org-primary", id="rent";
  const template={title:"Rent",category:"Rent",amount:310,frequency:"monthly",startMonth:"2025-11",active:true};
  const make=(kind,key,input,who=actor,tid=id)=>({organization_id:org,user_id:who,mutation_kind:kind,entity_type:"expense_template",
    entity_id:tid,mutation_id:key,payload:{audit_log_id:"audit-"+key,...input}});
  const rpc=async (functionName,command,client)=>(await client.query("select "+functionName+"($1) receipt",[command])).rows[0].receipt;
  const run=(command,client=operator)=>rpc("commit_recurring_expense_template",command,client);
  const old=(key,patch,who=actor,client=operator)=>rpc("commit_admin_data_change",{organization_id:org,user_id:who,
    mutation_kind:"commitAdminDataChange",mutation_id:key,entity_type:"admin_data",entity_id:"admin_data",payload:patch},client);
  const create=make("createExpenseTemplate","create",{template});
  const edit=(key,rev,details=template,who=actor,tid=id)=>make("editExpenseTemplate",key,{template:details,expected_revision:rev},who,tid);
  const backfill=(key,rev,jan="2025-01")=>make("backfillExpenseTemplate",key,{expected_revision:rev,january_month:jan});
  const dbrow=async tid=>(await admin.query("select to_jsonb(t) row from expense_templates t where organization_id=$1 and id=$2",[org,tid])).rows[0]?.row;
  const snap=async ()=>(await admin.query("select version,md5(data::text) digest from app_state where id='primary'")).rows[0];
  const revision=receipt=>receipt.template.remoteRevision;
  await admin.query("update profiles set role='admin' where id=$1",[actor]);
  await admin.query("insert into expense_templates(organization_id,id,title,start_month,active,raw_data) values($1,'historic','Original','2025-06',false,$2)",
    [org,{imported:"preserved"}]);
  const historical=await dbrow("historic");
  const migration=await sql("f07-recurring-expense-templates.sql");
  await admin.query(migration);
  await admin.query(migration);
  assert.deepEqual(await dbrow("historic"),historical);
  assert.deepEqual((await admin.query(`select has_function_privilege('anon','commit_recurring_expense_template(jsonb)','execute') anon,
    has_function_privilege('authenticated','commit_recurring_expense_template(jsonb)','execute') member,
    has_table_privilege('authenticated','expense_templates','insert,update,delete,truncate') direct`)).rows[0],{anon:false,member:true,direct:false});
  const snapshot=await snap();
  await admin.query("alter table app_state rename to unavailable_template_snapshot");
  await mustFail(run({...create,user_id:secondActor},observer),"organization_access_denied");
  await admin.query("update profiles set role='manager' where id=$1",[secondActor]);
  await mustFail(run({...create,user_id:secondActor},observer),"organization_access_denied");
  await admin.query("update profiles set role='admin',active=false where id=$1",[secondActor]);
  await admin.query("update organization_members set active=true where organization_id=$1 and user_id=$2",[org,secondActor]);
  await mustFail(run({...create,user_id:secondActor},observer),"organization_access_denied");
  await admin.query("update profiles set active=true where id=$1",[secondActor]);
  await mustFail(run({...create,organization_id:"other"}),"organization_access_denied");
  for(const invalid of [{amount:0},{amount:0.001},{title:"  "},{startMonth:"2025-13"},{createdByUserId:secondActor}]) {
    await mustFail(run(make("createExpenseTemplate","invalid",{template:{...template,...invalid}})),"invalid_payload");
  }
  const first=await run(create);
  assert.equal(first.template.createdByUserId,actor);
  assert.deepEqual(first.changed_rows,{expense_templates:[id],audit_logs:["audit-create"],operational_events:[first.event_id]});
  await mustFail(run({...create,user_id:secondActor},observer),"mutation_identity_mismatch");
  await mustFail(run({...create,entity_id:"other"}),"mutation_identity_mismatch");
  await mustFail(run({...create,payload:{...create.payload,template:{...template,amount:300}}}),"mutation_identity_mismatch");
  await mustFail(run({...create,mutation_id:"same-id"}),"expense_template_changed");
  await mustFail(run(edit("bad-date","now")),"invalid_payload");
  const change=edit("edit",revision(first),{...template,amount:350,notes:"Lease"});
  await operator.query("begin");
  const edited=await run(change);
  const loser=mustFail(run(edit("peer-edit",revision(first),template,secondActor),observer),"expense_template_changed");
  await waitForBlock(observer);
  await operator.query("commit");
  await loser;
  await mustFail(run(backfill("future",revision(edited),"2026-01")),"expense_template_changed");
  const back=backfill("back",revision(edited));
  const extended=await run(back);
  assert.equal(extended.template.startMonth,"2025-01");
  assert.equal(extended.template.amount,350);
  assert.equal(extended.template.notes,"Lease");
  await mustFail(run(backfill("already",revision(extended))),"expense_template_changed");
  for(const [request,response] of [[create,first],[change,edited],[back,extended]]) assert.deepEqual(await run(request),{...response,idempotent:true});
  await mustFail(admin.query("delete from audit_logs where id='audit-create'"),"expense_audit_conflict");
  const corrected=await run(edit("historical",historical.updated_at,{...template,active:false},actor,"historic"));
  assert.equal(corrected.template.createdByUserId,"");
  assert.equal((await dbrow("historic")).raw_data.imported,"preserved");
  assert.equal((await dbrow("historic")).created_by_user_id,null);
  await admin.query("alter table unavailable_template_snapshot rename to app_state");
  assert.deepEqual(await snap(),snapshot);
  const audit=(key,what,tid=id,revision)=>({id:key,entityType:"expense_template",entityId:tid,userId:actor,action:what,
    expectedRevision:revision,createdAt:"2025-11-01T00:00:00Z",message:what});
  const toggle=(row,active,key)=>({expenseTemplates:[{...row,active}],auditLogs:[audit(key,
    active?"expense_template_activated":"expense_template_deactivated",row.id)]});
  await old("toggle",toggle(corrected.template,true,"activate-historical"));
  assert.equal((await dbrow("historic")).raw_data.imported,"preserved");
  assert.equal((await dbrow("historic")).created_by_user_id,null);
  await admin.query(`insert into expense_templates(organization_id,id,title,category,amount,start_month,active,raw_data)
    values($1,'legacy-divergent','Rent','Venue rental',0,'2025-11',false,$2)`,
    [org,{category:"  ",amount:"310.50",active:"TRUE",imported:"retained"}]);
  const divergent=await dbrow("legacy-divergent");
  const adopted=await run(make("backfillExpenseTemplate","adopt-divergent",{
    expected_revision:divergent.updated_at,january_month:"2025-01"},actor,divergent.id));
  assert.equal(adopted.template.amount,310.50);
  assert.equal(adopted.template.active,true);
  assert.equal(adopted.template.category,"Venue rental");
  await old("toggle-divergent",toggle(adopted.template,false,"deactivate-divergent"));
  assert.equal((await dbrow(divergent.id)).raw_data.imported,"retained");
  assert.equal((await dbrow(divergent.id)).created_by_user_id,null);
  await mustFail(old("stale-toggle",toggle(edited.template,false,"stale-toggle-audit")),"expense_template_changed");
  await mustFail(old("legacy-stale-edit",{expenseTemplates:[{...extended.template,title:"legacy edit"}]}),"expense_template_changed");
  await operator.query("begin");
  await old("deactivate",toggle(extended.template,false,"deactivate-audit"));
  const losingBackfill=mustFail(run(make("backfillExpenseTemplate","race-back",{expected_revision:revision(extended),january_month:"2024-01"},secondActor),observer),"expense_template_changed");
  await waitForBlock(observer);
  await operator.query("commit");
  await losingBackfill;
  const override={id:"rent-june",templateId:id,monthKey:"2025-06",amount:null,skipReason:"Skipped",createdByUserId:actor};
  await old("override",{expenseTemplateOverrides:[override]});
  const rows=await admin.query("select to_jsonb(o) r from expense_template_overrides o where id=$1",[override.id]);
  const reedit=await run(edit("reactivate",(await dbrow(id)).updated_at));
  const reback=await run(backfill("again-after-edit",revision(reedit)));
  assert.deepEqual((await admin.query("select to_jsonb(o) r from expense_template_overrides o where id=$1",[override.id])).rows,rows.rows);
  const deletion={expenseTemplateIdsToDelete:[id],auditLogs:[audit("delete-audit","expense_template_deleted",id,revision(reback))]};
  await mustFail(old("missed-override",deletion),"expense_template_changed");
  const complete={...deletion,expenseTemplateOverrideIdsToDelete:[override.id]};
  await mustFail(old("delete-stale",{...complete,auditLogs:[audit("delete-stale-audit","expense_template_deleted",id,revision(extended))]}),"expense_template_changed");
  await old("delete",complete);
  assert.equal(await dbrow(id),undefined);
  await mustFail(old("resurrect",{expenseTemplates:[{...template,id}]}),"expense_template_changed");
  await mustFail(old("orphan",{expenseTemplateOverrides:[override]}),"expense_template_changed");
  await mustFail(run({...create,mutation_id:"reuse-deleted"}),"expense_template_changed");
  assert.deepEqual(await run(create),{...first,idempotent:true});
  console.log(JSON.stringify({recurringTemplateTests:"passed",olderAdmin:older,nativeOperations:3,concurrentConflicts:2,
    snapshotUnavailable:true,sparseHistoricalAdoption:true,legacyToggleDeleteOverrides:true,receiptReplayAfterDeletion:true}));
}
