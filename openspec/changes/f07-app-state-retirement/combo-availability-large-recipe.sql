-- Staging-only rollback probe: an archived/restored, previously unowned recipe with more than 1,000 fixed entries.
begin;
set local lock_timeout='1s';
set local statement_timeout='15s';
do $$
declare
  cid text:='f07-status-uncapped-proof';
  actor uuid; sku text; r jsonb; row_data jsonb; action text; ver bigint; original_digest text; rev bigint;
begin
  select m.user_id into strict actor from organization_members m join profiles p on p.id=m.user_id
    where m.organization_id='org-primary' and m.role='admin' and m.active and p.active order by m.user_id limit 1;
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
  select version, md5(data::text) into strict ver,original_digest from public.app_state where id='primary';
  select id into strict sku from inventory_items where organization_id='org-primary' and active and sell_base_item order by id limit 1;
  insert into combos(organization_id,id,name,type,price,raw_data,definition_revision) values('org-primary',cid,cid,'consumables',25,'{}',0);
  insert into combo_fixed_items(organization_id,combo_id,id,sellable_option_id,quantity)
    select 'org-primary',cid,'item-'||lpad(n::text,4,'0'),sku,1 from generate_series(1,1005) n;
  execute 'set local role authenticated';
  foreach action in array array['archive','restore'] loop
    select definition_revision into strict rev from combos where organization_id='org-primary' and id=cid;
    r:=commit_combo_availability(jsonb_build_object('organization_id','org-primary','entity_type','combo','entity_id',cid,'mutation_kind','setComboAvailability','mutation_id',cid||action,'user_id',actor,
      'payload',jsonb_build_object('action',action,'expected_revision',rev,'audit_log_id',cid||action||'-audit')));
  end loop;
  select to_jsonb(v) into strict row_data from read_combo_availability_recipes('org-primary',array[cid]) v;
  if jsonb_typeof(row_data)='array' then row_data:=row_data->0; end if;
  if (row_data->>'definition_revision')::int is distinct from 2 or (row_data->>'active')::boolean is distinct from true
    or jsonb_array_length(row_data#>'{raw_data,fixedItems}') is distinct from 1005
    or (row_data#>>'{raw_data,fixedItems,1004,id}') is distinct from 'item-1005' then raise exception 'Incomplete restored recipe'; end if;
  if not exists(select 1 from app_state where id='primary' and version=ver and md5(data::text)=original_digest) then raise exception 'Snapshot changed';end if;
end;$$;
select definition_revision,active,definition_owned,availability_owned,(select count(*) from combo_fixed_items where combo_id=c.id and organization_id=c.organization_id) as fixed_rows from combos c where organization_id='org-primary' and id='f07-status-uncapped-proof';
rollback;
