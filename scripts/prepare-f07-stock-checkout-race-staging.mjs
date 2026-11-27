// Generate one section at a time and run it only through the staging project's SQL connection.
// The generator never connects to a database or reads credentials.
import assert from "node:assert/strict";
import { sanitizeRunId, STAGING_PROJECT_REF } from "./playwright-staging-env.mjs";
import { inventoryRaceGateSql } from "./f07-inventory-race-staging.mjs";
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
    insert into inventory_items(organization_id,id,name,category,price,stock_qty,catalog_row_version) values(org,'race-item-'||label,'Tab water','QA stock race',12,10,0);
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
else if(["sale-first","stock-first"].includes(phase)) console.log(inventoryRaceGateSql({org,name:"F07 stock checkout isolated race "+run,phase,
  firstName:firstSale?"checkout":"movement",secondName:firstSale?"movement":"checkout",
  firstRpc:firstSale?"commit_checkout_bill_v2":"commit_inventory_stock_movement",secondRpc:firstSale?"commit_inventory_stock_movement":"commit_checkout_bill_v2"}));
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
