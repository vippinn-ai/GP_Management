// SQL phases only print SQL; run them on the checked staging project. The
// worker phases use two separately signed-in staging test users.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { availability,tabAdd } from "./verify-f07-inventory-availability-local.mjs";
import { inventoryRaceSessions,awaitInventoryRaceGate,inventoryRaceGateSql } from "./f07-inventory-race-staging.mjs";
import { STAGING_PROJECT_REF,sanitizeRunId } from "./playwright-staging-env.mjs";

const [phase,project,runInput,adminId,cashierId,dir]=process.argv.slice(2);
assert.equal(project,STAGING_PROJECT_REF);
const run=sanitizeRunId(runInput);
assert.equal(run,runInput);
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
assert.ok(uuid.test(adminId)&&uuid.test(cashierId)&&adminId!==cashierId);
const org="f07-availability-race-"+run,name="F07 availability isolated race "+run;
const orders=["archive-first","add-first"];
const snapshot="(select jsonb_build_object('version',version,'md5',md5(data::text),'updated_at',updated_at) from public.app_state where id='primary')";
if(phase==="seed"){
  console.log(`begin;
  do $seed$
  declare ord text;
  begin
    if to_regprocedure('public.commit_inventory_item_availability(jsonb)') is null then raise exception 'Availability RPC missing'; end if;
    insert into public.organizations(id,name) values('${org}','${name}');
    insert into public.organization_members(organization_id,user_id,role,active)
      select '${org}',user_id,role,true from public.organization_members where organization_id='org-primary' and active
      and ((role='admin' and user_id='${adminId}') or (role='receptionist' and user_id='${cashierId}'));
    if (select count(*) from public.organization_members where organization_id='${org}')<>2 then raise exception 'Unexpected staging account membership'; end if;
    foreach ord in array array['archive-first','add-first'] loop
      insert into public.inventory_items(organization_id,id,name,price,stock_qty,catalog_row_version) values('${org}','race-item-'||ord,'Tab water',12,10,0);
      insert into public.customer_tabs(organization_id,id,customer_name) values('${org}','race-tab-'||ord,'F07 availability QA');
    end loop;
  end;
  $seed$;
  select ${snapshot} as snapshot_before;
  commit;`);
}else if(orders.includes(phase)){
  const archive=phase==="archive-first";
  console.log(inventoryRaceGateSql({org,name,phase,firstName:archive?"archive":"add",secondName:archive?"add":"archive",
    firstRpc:archive?"commit_inventory_item_availability":"add_customer_tab_item",secondRpc:archive?"add_customer_tab_item":"commit_inventory_item_availability"}));
}else if(phase==="verify"){
  console.log(`select i.id,i.active,i.price,i.stock_qty,i.catalog_revision,i.catalog_row_version,i.archived_by_user_id,
    (select count(*) from public.customer_tab_items t where t.organization_id=i.organization_id and t.inventory_item_id=i.id) as lines,
    (select count(*) from public.operational_mutations m where m.organization_id=i.organization_id and m.entity_id=i.id and m.status='committed') as availability_receipts,
    (select count(*) from public.audit_logs a where a.organization_id=i.organization_id and a.entity_id=i.id and a.inventory_availability_mutation_id is not null) as archive_audits,
    (select jsonb_agg(jsonb_build_object('type',e.event_type,'actor',e.created_by,'id',e.id)) from public.operational_events e where e.organization_id=i.organization_id and
      e.metadata->>'mutation_id' in ('${run}-'||substring(i.id from 11)||'-add','${run}-'||substring(i.id from 11)||'-archive')) as events,
    (select count(*) from public.stock_movements where organization_id='${org}') as movements,
    (select count(*) from public.bills where organization_id='${org}') as bills,
    ${snapshot} as snapshot_after from public.inventory_items i where organization_id='${org}' order by i.id;`);
}else if(phase==="cleanup"){
  console.log(`begin;
  do $clean$
  begin
    perform 1 from public.organizations where id='${org}' and name='${name}' for update;
    if not found or (select count(*) from public.organization_members where organization_id='${org}')<>2
      or exists (select 1 from public.organization_members where organization_id='${org}' and user_id not in ('${adminId}','${cashierId}'))
      or (select count(*) from public.inventory_items where organization_id='${org}')<>2
      or exists (select 1 from public.inventory_items where organization_id='${org}' and id not in ('race-item-archive-first','race-item-add-first'))
      or (select count(*) from public.customer_tabs where organization_id='${org}')<>2
      or (select count(*) from public.customer_tab_items where organization_id='${org}')<>1
      or (select count(*) from public.operational_mutations where organization_id='${org}')<>1
      or exists (select 1 from public.bills where organization_id='${org}')
      or exists (select 1 from public.stock_movements where organization_id='${org}')
      then raise exception 'Unexpected isolated fixture contents'; end if;
    -- Tab deletion dirties the report date. The organization FK must still exist at that point.
    delete from public.customer_tabs where organization_id='${org}' and id in ('race-tab-archive-first','race-tab-add-first');
    delete from public.organizations where id='${org}' and name='${name}';
  end;
  $clean$;
  commit;`);
}else{
  assert.ok(phase.startsWith("worker-"));
  const order=phase.slice(7);
  assert.ok(orders.includes(order)&&dir);
  const sessions=await inventoryRaceSessions(dir,org);
  assert.deepEqual([sessions.adminId,sessions.cashierId],[adminId,cashierId]);
  const checkpoint=await awaitInventoryRaceGate(sessions,dir,run,order,org);
  const id="race-item-"+order, tab="race-tab-"+order;
  const actions={
    archive:{client:sessions.admin,fn:"commit_inventory_item_availability",cmd:availability(org,id,run+"-"+order+"-archive","archive",0,"Race QA")},
    add:{client:sessions.cashier,fn:"add_customer_tab_item",cmd:tabAdd(org,id,tab,cashierId,run+"-"+order+"-add")}
  };
  const firstName=order==="archive-first"?"archive":"add",secondName=firstName==="archive"?"add":"archive";
  const call=async({client,fn,cmd})=>client.rpc(fn,{payload:cmd});
  const first=call(actions[firstName]);await delay(1500);const second=call(actions[secondName]);
  const [winner,loser]=await Promise.all([first,second]);
  assert.ok(!winner.error,winner.error?.message);assert.equal(winner.data.mutation_id,actions[firstName].cmd.mutation_id);
  const code=JSON.parse(loser.error.details).code;
  assert.equal(code,firstName==="archive"?"inventory_item_inactive":"inventory_item_in_use");
  const replay=await call(actions[firstName]);
  assert.ok(!replay.error,replay.error?.message);assert.equal(replay.data.event_id,winner.data.event_id);assert.equal(replay.data.idempotent,true);
  const result={org,order,winner:firstName,eventId:winner.data.event_id,loser:secondName,denial:code,replay:true,adminId,cashierId};
  writeFileSync(checkpoint+".result.json",JSON.stringify(result,null,2),{flag:"wx"});console.log(JSON.stringify(result));
}
