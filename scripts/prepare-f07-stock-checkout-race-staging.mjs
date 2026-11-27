// Generate one section at a time and run it only through the staging project's SQL connection.
// The generator never connects to a database or reads credentials.
import assert from "node:assert/strict";
import { sanitizeRunId, STAGING_PROJECT_REF } from "./playwright-staging-env.mjs";
const [projectRef,phase,runInput,admin,cashier]=process.argv.slice(2);
assert.equal(projectRef,STAGING_PROJECT_REF);
assert.ok(["seed","sale-first","stock-first","verify","retire"].includes(phase));
const run=sanitizeRunId(runInput);
assert.equal(run,runInput);
const org="f07-stock-race-"+run;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
assert.ok(uuid.test(admin)&&uuid.test(cashier)&&admin!==cashier,"Distinct staging test account IDs required");
const firstSale=phase==="sale-first";
if(phase==="seed") console.log(`begin;
do $seed$
declare org constant text:='f07-stock-race-${run}'; label text;
begin
  if to_regprocedure('public.commit_inventory_stock_movement(jsonb)') is null then raise exception 'Stock RPC is not installed'; end if;
  insert into organizations(id,name) values(org,'F07 stock checkout isolated race ${run}');
  insert into organization_members(organization_id,user_id,role,active)
    select org,user_id,role,true from organization_members where organization_id='org-primary' and active
      and ((user_id='${admin}' and role='admin')
       or (user_id='${cashier}' and role='receptionist'));
  if (select count(*) from organization_members where organization_id=org)<>2 then raise exception 'Missing approved staging test member'; end if;
  foreach label in array array['sale-first','stock-first'] loop
    insert into inventory_items(organization_id,id,name,category,price,stock_qty) values(org,'race-item-'||label,'Tab water','QA stock race',12,10);
    insert into customer_tabs(organization_id,id,customer_name) values(org,'race-tab-'||label,'Stock race QA');
    insert into customer_tab_items(organization_id,customer_tab_id,id,inventory_item_id,name,quantity,unit_price)
      values(org,'race-tab-'||label,'line-'||label,'race-item-'||label,'Tab water',1,12);
  end loop;
end;
$seed$;
select (select count(*) from inventory_items where organization_id='f07-stock-race-${run}') as items,
  (select count(*) from customer_tabs where organization_id='f07-stock-race-${run}') as tabs;
commit;
`);
else if(["sale-first","stock-first"].includes(phase)) console.log(`begin;
update public.organizations set business_profile=business_profile||jsonb_build_object('${phase}',true)
where id='${org}' and name='F07 stock checkout isolated race ${run}';
commit;
begin;
set local lock_timeout='2s';
set local statement_timeout='28s';
do $gate$
declare
  root_pid integer := pg_backend_pid();
  observed jsonb;
  deadline timestamptz:=clock_timestamp()+interval '24 seconds';
begin
  perform 1 from public.inventory_items where organization_id='${org}' and id='race-item-${phase}' and stock_qty=10
    and catalog_row_version=0 and name='Tab water' for update;
  if not found then raise exception 'Missing or previously used stock race fixture'; end if;
  -- This private advisory marker advertises that our exact fixture row is held.
  perform pg_advisory_xact_lock(77071127,${firstSale?1:2});
  loop
    perform pg_stat_clear_snapshot();
    with recursive queue(pid) as (
      select pid from pg_stat_activity where root_pid=any(pg_blocking_pids(pid))
      union select a.pid from pg_stat_activity a join queue q on q.pid=any(pg_blocking_pids(a.pid))
    )
    select jsonb_agg(jsonb_build_object('pid',a.pid,'rpc',case when position('commit_inventory_stock_movement' in a.query)>0 then 'movement'
      when position('commit_checkout_bill_v2' in a.query)>0 then 'checkout' else 'unknown' end,
      'wait_event',a.wait_event,'query_start',a.query_start,'blockers',pg_blocking_pids(a.pid)) order by a.query_start)
    into observed from queue join pg_stat_activity a using(pid) where a.wait_event_type='Lock';
    if jsonb_array_length(observed)>=2 then exit; end if;
    if clock_timestamp()>deadline then raise exception 'Two RPC waiters were not observed (%).',observed; end if;
    perform pg_sleep(0.025);
  end loop;
  if observed->0->>'rpc'<> '${firstSale?"checkout":"movement"}' or observed->1->>'rpc'<>'${firstSale?"movement":"checkout"}' then raise exception 'Wrong RPC arrival order %',observed; end if;
  perform set_config('f07.queue_observation',jsonb_build_object('coordinator',root_pid,'waiters',observed)::text,true);
end;
$gate$;
select current_setting('f07.queue_observation')::jsonb as queue_observation;
commit;
`);
else if(phase==="verify") console.log(`with item_result as (
  select i.id,i.stock_qty as final_stock,i.catalog_revision,i.catalog_row_version, b.status,b.amount_paid, bl.unit_price,
    p.amount as cash_received, m.quantity as manual_delta, sm.quantity as sale_delta,
    m.user_id as movement_actor,a.user_id as audit_actor,a.action,f.actor_user_id as checkout_actor,
    o.canonical_result->'stock_before' as manual_before,o.canonical_result->'stock_after' as manual_after,
    (select count(*) from operational_events where organization_id=i.organization_id and metadata->>'mutation_id'=o.mutation_id) as movement_events,
    (select count(*) from operational_events where organization_id=i.organization_id and metadata->>'mutation_id'=f.mutation_id) as checkout_events
  from inventory_items i
  join operational_mutations o on o.organization_id=i.organization_id and o.entity_id=i.id and o.mutation_kind='recordInventoryStockMovement'
  join stock_movements m on m.organization_id=i.organization_id and m.manual_stock_mutation_id=o.mutation_id
  join audit_logs a on a.organization_id=i.organization_id and a.manual_stock_mutation_id=o.mutation_id
  join bill_lines bl on bl.organization_id=i.organization_id and bl.inventory_item_id=i.id
  join bills b on b.organization_id=bl.organization_id and b.id=bl.bill_id
  join payments p on p.organization_id=b.organization_id and p.bill_id=b.id
  join stock_movements sm on sm.organization_id=b.organization_id and sm.related_bill_id=b.id and sm.item_id=i.id and sm.type='sale'
  join customer_tabs t on t.organization_id=b.organization_id and t.closed_bill_id=b.id
  join financial_mutations f on f.organization_id=i.organization_id and f.entity_id=t.id and f.status='committed'
  where i.organization_id='f07-stock-race-${run}'
)
select * from item_result order by id;
`);
else console.log(`begin;
do $retire$
begin
  perform 1 from public.organizations where id='${org}' and name='F07 stock checkout isolated race ${run}' for update;
  if not found or (select count(*) from public.organization_members where organization_id='${org}')<>2
    or exists(select 1 from public.organization_members where organization_id='${org}' and user_id not in('${admin}','${cashier}')) then
    raise exception 'Unexpected staging fixture ownership';
  end if;
  update public.organizations set active=false where id='${org}';
  delete from public.organization_members where organization_id='${org}' and user_id in('${admin}','${cashier}');
end;
$retire$;
select (select count(*) from public.organizations where id='${org}' and active) as active_orgs,
  (select count(*) from public.organization_members where organization_id='${org}') as memberships;
commit;`);
