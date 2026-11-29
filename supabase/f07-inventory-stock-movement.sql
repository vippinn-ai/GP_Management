-- Requires f07-inventory-item-edit.sql (row sequence, legacy item fence and reservations).
begin;

-- All application stock and audit writers use SECURITY DEFINER business RPCs.
-- Clients can still read history through their existing organization SELECT policies.
revoke insert, update, delete, truncate on public.stock_movements, public.audit_logs from public, anon, authenticated;

-- The generic admin and v1 financial writers upsert history rows. A movement and
-- audit emitted by this command are append-only, including during feature rollback.
alter table public.stock_movements add column if not exists manual_stock_mutation_id text;
alter table public.audit_logs add column if not exists manual_stock_mutation_id text;

create or replace function public.f07_keep_manual_stock_history()
returns trigger language plpgsql set search_path = public as $$
begin
  if old.manual_stock_mutation_id is not null and
      (tg_op <> 'DELETE' or exists(select 1 from public.organizations where id=old.organization_id)) then
    perform public.raise_operational_rpc_error('manual_stock_history_conflict',
      'A recorded manual stock movement or its audit cannot be overwritten.', '{}'::jsonb);
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$$;
create or replace trigger protect_manual_movement before update or delete on public.stock_movements
  for each row when (old.manual_stock_mutation_id is not null) execute function public.f07_keep_manual_stock_history();
create or replace trigger protect_manual_movement_audit before update or delete on public.audit_logs
  for each row when (old.manual_stock_mutation_id is not null) execute function public.f07_keep_manual_stock_history();

create or replace function public.commit_inventory_stock_movement(payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  started timestamptz := clock_timestamp();
  org text := nullif(btrim(payload->>'organization_id'),'');
  mid text := nullif(btrim(payload->>'mutation_id'),'');
  iid text := nullif(btrim(payload->>'entity_id'),'');
  cmd jsonb := payload->'payload';
  movement_id text := nullif(btrim(cmd->>'stock_movement_id'),'');
  audit_id text := nullif(btrim(cmd->>'audit_log_id'),'');
  move_type text := cmd->>'movement_type';
  move_reason text := nullif(btrim(cmd->>'reason'),'');
  fingerprint text := md5(cmd::text);
  actor uuid := auth.uid();
  prior public.operational_mutations%rowtype;
  item public.inventory_items%rowtype;
  delta numeric;
  resulting_stock numeric;
  write_seq bigint;
  movement_time timestamptz;
  event_id text := 'event-'||gen_random_uuid()::text;
  audit_message text;
  changed jsonb;
  elapsed_ms numeric;
  receipt jsonb;
begin
  if jsonb_typeof(payload) is distinct from 'object' or jsonb_typeof(cmd) is distinct from 'object'
    or payload - array['organization_id','mutation_id','mutation_kind','entity_type','entity_id','payload'] <> '{}'
    or cmd - array['movement_type','quantity','reason','stock_movement_id','audit_log_id','expected_catalog_revision'] <> '{}'
    or jsonb_typeof(payload->'organization_id') is distinct from 'string' or org is null
    or jsonb_typeof(payload->'mutation_id') is distinct from 'string' or mid is null
    or jsonb_typeof(payload->'entity_id') is distinct from 'string' or iid is null
    or payload->>'entity_type' is distinct from 'inventory_item'
    or payload->>'mutation_kind' is distinct from 'recordInventoryStockMovement'
    or jsonb_typeof(cmd->'stock_movement_id') is distinct from 'string' or movement_id is null
    or jsonb_typeof(cmd->'audit_log_id') is distinct from 'string' or audit_id is null
    or jsonb_typeof(cmd->'reason') is distinct from 'string' or move_reason is null
    or move_type is null or move_type not in ('restock','adjustment')
    or jsonb_typeof(cmd->'quantity') is distinct from 'number' or cmd->>'quantity' !~ '^[1-9][0-9]{0,8}$'
    or jsonb_typeof(cmd->'expected_catalog_revision') is distinct from 'number' or cmd->>'expected_catalog_revision' !~ '^[0-9]+$'
  then
    perform public.raise_operational_rpc_error('invalid_payload','Invalid manual inventory movement.', '{}'::jsonb);
  end if;
  if actor is null or public.current_user_has_org_access(org) is not true or public.current_user_org_role(org) is distinct from 'admin' then
    perform public.raise_operational_rpc_error('organization_access_denied','Only an administrator can record stock movements.', '{}'::jsonb);
  end if;

  perform pg_advisory_xact_lock(hashtextextended(org||chr(31)||mid,0));
  select * into prior from public.operational_mutations where organization_id=org and mutation_id=mid for update;
  if found then
    if row(prior.mutation_kind,prior.entity_type,prior.entity_id,prior.actor_id,prior.request_fingerprint,prior.status)
      is distinct from row('recordInventoryStockMovement'::text,'inventory_item'::text,iid,actor,fingerprint,'committed'::text) then
      perform public.raise_operational_rpc_error('mutation_identity_mismatch','This command ID belongs to a different request.', '{}'::jsonb);
    end if;
    return prior.canonical_result || jsonb_build_object('idempotent',true);
  end if;
  if exists(select 1 from public.operational_events where organization_id=org and metadata ? 'mutation_id' and metadata->>'mutation_id'=mid) then
    perform public.raise_operational_rpc_error('mutation_identity_mismatch','This command ID is already in use.', '{}'::jsonb);
  end if;
  insert into public.operational_mutations(organization_id,mutation_id,mutation_kind,entity_type,entity_id,actor_id,request_fingerprint,status)
    values(org,mid,'recordInventoryStockMovement','inventory_item',iid,actor,fingerprint,'processing');

  select * into item from public.inventory_items where organization_id=org and id=iid for update;
  if not found or not item.active then
    perform public.raise_operational_rpc_error('inventory_item_inactive','Restore the inventory item before recording a movement.', '{}'::jsonb);
  end if;
  if to_jsonb(item.catalog_revision) <> cmd->'expected_catalog_revision' then
    perform public.raise_operational_rpc_error('inventory_catalog_changed','Item details changed. Review the item and quantity again.', '{}'::jsonb);
  end if;
  delta := (cmd->>'quantity')::numeric * case when move_type='restock' then 1 else -1 end;
  resulting_stock := item.stock_qty + delta;
  if resulting_stock < 0 then
    perform public.raise_operational_rpc_error('inventory_stock_insufficient','There are insufficient physical units for this deduction.', '{}'::jsonb);
  end if;
  if resulting_stock > 999999999.999 then
    perform public.raise_operational_rpc_error('invalid_payload','This restock exceeds the supported stock quantity.', '{}'::jsonb);
  end if;
  if delta < 0 then
    perform public.f07_check_catalog_stock_policy(org,iid,false,resulting_stock);
  end if;
  movement_time := clock_timestamp();
  update public.inventory_items set stock_qty=resulting_stock,
    raw_data=jsonb_set(raw_data,'{stockQty}',to_jsonb(resulting_stock),true),
    catalog_edit_owned=true,updated_at=movement_time
  where organization_id=org and id=iid returning catalog_row_version into write_seq;
  insert into public.stock_movements(organization_id,id,item_id,type,quantity,reason,movement_at,user_id,manual_stock_mutation_id,raw_data)
    values(org,movement_id,iid,move_type,delta,move_reason,movement_time,actor::text,mid,
      jsonb_build_object('id',movement_id,'itemId',iid,'type',move_type,'quantity',delta,'reason',move_reason,
        'createdAt',movement_time,'userId',actor::text))
    on conflict(organization_id,id) do nothing;
  if not found then
    perform public.raise_operational_rpc_error('movement_id_conflict','This stock movement ID is already in use.', '{}'::jsonb);
  end if;
  audit_message := move_type||' for '||item.name||'.';
  insert into public.audit_logs(organization_id,id,action,entity_type,entity_id,message,audit_at,user_id,manual_stock_mutation_id,raw_data)
    values(org,audit_id,'stock_movement','inventory_item',iid,audit_message,movement_time,actor::text,mid,
      jsonb_build_object('id',audit_id,'action','stock_movement','entityType','inventory_item','entityId',iid,'message',audit_message,
        'createdAt',movement_time,'userId',actor::text))
    on conflict(organization_id,id) do nothing;
  if not found then
    perform public.raise_operational_rpc_error('audit_id_conflict','This audit ID is already in use.', '{}'::jsonb);
  end if;
  changed := jsonb_build_object('inventory_items',jsonb_build_array(iid),'stock_movements',jsonb_build_array(movement_id),
    'audit_logs',jsonb_build_array(audit_id),'operational_events',jsonb_build_array(event_id));
  elapsed_ms := round((extract(epoch from clock_timestamp()-started)*1000)::numeric,3);
  insert into public.operational_events(id,organization_id,event_type,entity_type,entity_id,created_by,metadata)
    values(event_id,org,'inventory_stock_movement_recorded','inventory_item',iid,actor::text,
      jsonb_build_object('mutation_id',mid,'mutation_kind','recordInventoryStockMovement','changed_rows',changed,'server_duration_ms',elapsed_ms));
  receipt := jsonb_build_object('organization_id',org,'mutation_id',mid,'mutation_kind','recordInventoryStockMovement','entity_type','inventory_item',
    'entity_id',iid,'event_id',event_id,'server_time',movement_time,'server_duration_ms',elapsed_ms,'changed_rows',changed,'idempotent',false,
    'stock_before',item.stock_qty,'stock_after',resulting_stock,'catalog_row_version',write_seq);
  update public.operational_mutations set status='committed',canonical_result=receipt,updated_at=clock_timestamp() where organization_id=org and mutation_id=mid;
  return receipt;
end;
$$;
revoke all on function public.commit_inventory_stock_movement(jsonb) from public,anon;
grant execute on function public.commit_inventory_stock_movement(jsonb) to authenticated;
commit;
