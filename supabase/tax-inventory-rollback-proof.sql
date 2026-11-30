-- Staging test of a tax-only edit through the hosted inventory writer and a
-- repeated command after its acknowledgment was lost. The transaction rolls back.
begin;
do $test$
declare
  org constant text := 'org-primary';
  actor uuid;
  item text;
  rev bigint;
  appver integer;
  payload jsonb;
  result jsonb;
  replay jsonb;
begin
  select m.user_id into strict actor from public.organization_members m join public.profiles p on p.id=m.user_id and p.active where m.organization_id=org and m.active and m.role='admin' limit 1;
  select i.id into strict item from public.inventory_items i where i.organization_id=org and i.active limit 1;
  select a.version into strict appver from public.app_state a where a.id='primary';
  perform set_config('request.jwt.claim.sub',actor::text,true);
  rev := (public.read_tax_catalog(org)->>'revision')::bigint;
  payload := jsonb_build_object('organization_id',org,'mutation_id','tax-wrapper-proof-'||txid_current(),'user_id',actor::text,'mutation_kind','commitAdminDataChange','entity_type','admin_data','entity_id',item,'base_app_state_version',appver,'payload',jsonb_build_object('inventoryItems','[]'::jsonb,'auditLogs',jsonb_build_array(jsonb_build_object('id','tax-wrapper-proof-'||txid_current(),'action','inventory_item_updated','entityType','inventory_item','entityId',item,'message','Rollback-only staging test','createdAt',now()))));
  result := public.commit_tax_inventory_change(payload,item,'other',rev);
  if coalesce(result->>'event_id','')='' or public.read_tax_catalog(org)#>>array['assignments',item] is distinct from 'other' then raise exception 'Inventory assignment was not visible'; end if;
  replay := public.commit_tax_inventory_change(payload,item,'other',rev);
  if (replay - 'idempotent') is distinct from (result - 'idempotent') or replay->>'idempotent' is distinct from 'true' or (public.read_tax_catalog(org)->>'revision')::bigint<>rev+1 then raise exception 'Inventory retry was not canonical'; end if;
  begin
    perform public.commit_tax_inventory_change(payload,item,'food',rev);
    raise exception 'Different retry incorrectly succeeded';
  exception when raise_exception then if sqlerrm not like 'Inventory assignment retry does not match%' then raise; end if; end;
end;
$test$;
rollback;
