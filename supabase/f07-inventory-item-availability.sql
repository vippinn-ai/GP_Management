-- Requires the F07 catalog revision trigger, item writer fence and operational ledger.
begin;

-- Source commands lock their session/tab first. Archive locks only the item and
-- reads source lines without taking source locks, preserving that ordering.
create or replace function public.f07_check_item_sellable(org text, iid text)
returns void language plpgsql security definer set search_path=public as $$
declare available boolean;
begin
  select active into available from public.inventory_items where organization_id=org and id=iid for update;
  if available is distinct from true then
    perform public.raise_operational_rpc_error('inventory_item_inactive','Restore this inventory item before adding it.', '{}'::jsonb);
  end if;
end;
$$;
revoke all on function public.f07_check_item_sellable(text,text) from public,anon,authenticated;

create or replace function public.f07_check_source_line_availability()
returns trigger language plpgsql security definer set search_path=public as $$
declare billable boolean; same_parent boolean;
begin
  if new.inventory_item_id is null or new.quantity<=0 then return new; end if;
  if tg_table_name='session_items' then
    if tg_op='UPDATE' then same_parent:=old.session_id=new.session_id; end if;
    select status<>'closed' or (close_disposition='hopped' and closed_bill_id is null) into billable
      from public.sessions where organization_id=new.organization_id and id=new.session_id for share;
  else
    if tg_op='UPDATE' then same_parent:=old.customer_tab_id=new.customer_tab_id; end if;
    select status='open' into billable from public.customer_tabs where organization_id=new.organization_id and id=new.customer_tab_id for share;
  end if;
  if billable is not true then return new; end if;
  -- Existing stale lines can still be reduced or removed before archiving.
  if tg_op='UPDATE' and same_parent and old.organization_id=new.organization_id and old.inventory_item_id=new.inventory_item_id
    and new.quantity*coalesce(new.stock_units_per_sale,new.sold_as_pack_of,1)<=old.quantity*coalesce(old.stock_units_per_sale,old.sold_as_pack_of,1)
  then return new; end if;
  perform public.f07_check_item_sellable(new.organization_id,new.inventory_item_id);
  return new;
end;
$$;
create or replace trigger check_session_item_availability before insert or update of organization_id,session_id,inventory_item_id,quantity,stock_units_per_sale,sold_as_pack_of
  on public.session_items for each row execute function public.f07_check_source_line_availability();
create or replace trigger check_tab_item_availability before insert or update of organization_id,customer_tab_id,inventory_item_id,quantity,stock_units_per_sale,sold_as_pack_of
  on public.customer_tab_items for each row execute function public.f07_check_source_line_availability();

-- A historical replacement can retain original snapshots. A newly introduced
-- item, including a reusable item with no stock delta, must still be sellable.
create or replace function public.f07_check_replacement_line_availability()
returns trigger language plpgsql security definer set search_path=public as $$
declare replaced text;
begin
  select replacement_of_bill_id into replaced from public.bills where organization_id=new.organization_id and id=new.bill_id;
  if replaced is not null and not exists(select 1 from public.bill_lines
      where organization_id=new.organization_id and bill_id=replaced and id=new.id and inventory_item_id=new.inventory_item_id
        and new.quantity*coalesce(new.stock_units_per_sale,new.sold_as_pack_of,1)<=quantity*coalesce(stock_units_per_sale,sold_as_pack_of,1)) then
    perform public.f07_check_item_sellable(new.organization_id,new.inventory_item_id);
  end if;
  return new;
end;
$$;
create or replace trigger check_replacement_line_availability before insert on public.bill_lines
  for each row when(new.inventory_item_id is not null) execute function public.f07_check_replacement_line_availability();

-- Stale compatibility transitions must not reopen work containing a now-archived item.
create or replace function public.f07_check_reopened_source_availability()
returns trigger language plpgsql security definer set search_path=public as $$
declare iid text;
begin
  if tg_table_name='sessions' then
    if old.status<>'closed' or (old.close_disposition='hopped' and old.closed_bill_id is null)
      or (new.status='closed' and (new.close_disposition is distinct from 'hopped' or new.closed_bill_id is not null)) then return new; end if;
    for iid in select distinct inventory_item_id from public.session_items where organization_id=new.organization_id and session_id=new.id
      and inventory_item_id is not null and quantity>0 order by 1 loop
      perform public.f07_check_item_sellable(new.organization_id,iid);
    end loop;
  else
    for iid in select distinct inventory_item_id from public.customer_tab_items where organization_id=new.organization_id and customer_tab_id=new.id
      and inventory_item_id is not null and quantity>0 order by 1 loop
      perform public.f07_check_item_sellable(new.organization_id,iid);
    end loop;
  end if;
  return new;
end;
$$;
create or replace trigger check_reopened_session_availability before update of status,close_disposition,closed_bill_id on public.sessions
  for each row when(old.status='closed') execute function public.f07_check_reopened_source_availability();
create or replace trigger check_reopened_tab_availability before update of status on public.customer_tabs
  for each row when(old.status<>'open' and new.status='open') execute function public.f07_check_reopened_source_availability();

-- The same archive predicate applies to normalized commands and versioned generic admin writes.
create or replace function public.f07_check_archive_usage()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  if exists(select 1 from public.session_items l join public.sessions s on s.organization_id=l.organization_id and s.id=l.session_id
      where l.organization_id=old.organization_id and l.inventory_item_id=old.id and l.quantity>0
      and (s.status<>'closed' or (s.close_disposition='hopped' and s.closed_bill_id is null)))
    or exists(select 1 from public.customer_tab_items l join public.customer_tabs t on t.organization_id=l.organization_id and t.id=l.customer_tab_id
      where l.organization_id=old.organization_id and l.inventory_item_id=old.id and l.quantity>0 and t.status='open')
  then perform public.raise_operational_rpc_error('inventory_item_in_use','Remove or bill open items and unbilled hopped lines before archiving.', '{}'::jsonb); end if;
  return new;
end;
$$;
create or replace trigger check_inventory_archive_usage before update of active on public.inventory_items
  for each row when(old.active and not new.active) execute function public.f07_check_archive_usage();

-- Generic compatibility upserts must not replace the archive or restore audit.
alter table public.audit_logs add column if not exists inventory_availability_mutation_id text;
create or replace function public.f07_keep_inventory_availability_audit()
returns trigger language plpgsql set search_path=public as $$
begin
  if tg_op='DELETE' and not exists(select 1 from public.organizations where id=old.organization_id) then return old; end if;
  perform public.raise_operational_rpc_error('inventory_availability_history_conflict','An inventory availability audit cannot be overwritten.', '{}'::jsonb);
  return null;
end;
$$;
create or replace trigger keep_inventory_availability_audit before update or delete on public.audit_logs
  for each row when(old.inventory_availability_mutation_id is not null) execute function public.f07_keep_inventory_availability_audit();

revoke all on function public.f07_check_source_line_availability(),public.f07_check_replacement_line_availability(),
  public.f07_check_reopened_source_availability(),public.f07_check_archive_usage(),public.f07_keep_inventory_availability_audit()
  from public,anon,authenticated;

create or replace function public.commit_inventory_item_availability(payload jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  started timestamptz:=clock_timestamp();
  org text:=nullif(payload->>'organization_id','');
  mid text:=nullif(payload->>'mutation_id','');
  iid text:=nullif(payload->>'entity_id','');
  cmd jsonb:=payload->'payload';
  verb text:=cmd->>'action';
  aid text:=nullif(cmd->>'audit_log_id','');
  reason text:=nullif(btrim(cmd->>'reason'),'');
  actor uuid:=auth.uid();
  previous public.operational_mutations%rowtype;
  item public.inventory_items%rowtype;
  fingerprint text:=md5(cmd::text);
  stamp timestamptz;
  revision bigint;
  row_version bigint;
  eid text:='event-'||gen_random_uuid()::text;
  audit_action text;
  audit_message text;
  changed jsonb;
  elapsed numeric;
  receipt jsonb;
begin
  if jsonb_typeof(payload) is distinct from 'object' or jsonb_typeof(cmd) is distinct from 'object'
    or payload-array['organization_id','entity_id','entity_type','mutation_kind','mutation_id','payload']<>'{}'
    or cmd-array['action','expected_catalog_revision','reason','audit_log_id']<>'{}'
    or jsonb_typeof(payload->'organization_id') is distinct from 'string' or nullif(trim(org),'') is null
    or jsonb_typeof(payload->'entity_id') is distinct from 'string' or nullif(trim(iid),'') is null
    or jsonb_typeof(payload->'mutation_id') is distinct from 'string' or nullif(trim(mid),'') is null
    or payload->>'entity_type' is distinct from 'inventory_item' or payload->>'mutation_kind' is distinct from 'setInventoryItemAvailability'
    or verb is null or verb not in ('archive','restore') or jsonb_typeof(cmd->'audit_log_id') is distinct from 'string' or nullif(trim(aid),'') is null
    or (cmd ? 'reason' and (verb='restore' or jsonb_typeof(cmd->'reason')<>'string'))
    or jsonb_typeof(cmd->'expected_catalog_revision') is distinct from 'number' or cmd->>'expected_catalog_revision' !~ '^[0-9]+$'
  then perform public.raise_operational_rpc_error('invalid_payload','Invalid inventory availability command.', '{}'::jsonb); end if;
  if actor is null or public.current_user_has_org_access(org) is not true or public.current_user_org_role(org) is distinct from 'admin'
  then perform public.raise_operational_rpc_error('organization_access_denied','Only an administrator can archive or restore inventory.', '{}'::jsonb); end if;
  perform pg_advisory_xact_lock(hashtextextended(org||chr(31)||mid,0));
  select * into previous from public.operational_mutations where organization_id=org and mutation_id=mid for update;
  if found then
    if row(previous.mutation_kind,previous.entity_type,previous.entity_id,previous.actor_id,previous.request_fingerprint,previous.status)
      is distinct from row('setInventoryItemAvailability'::text,'inventory_item'::text,iid,actor,fingerprint,'committed'::text) then
      perform public.raise_operational_rpc_error('mutation_identity_mismatch','This command ID belongs to a different request.', '{}'::jsonb);
    end if;
    return previous.canonical_result||jsonb_build_object('idempotent',true);
  end if;
  if exists(select 1 from public.operational_events where organization_id=org and metadata ? 'mutation_id' and metadata->>'mutation_id'=mid) then
    perform public.raise_operational_rpc_error('mutation_identity_mismatch','This command ID already belongs to another operation.', '{}'::jsonb);
  end if;
  insert into public.operational_mutations(organization_id,mutation_id,mutation_kind,entity_type,entity_id,actor_id,request_fingerprint,status)
    values(org,mid,'setInventoryItemAvailability','inventory_item',iid,actor,fingerprint,'processing');
  select * into item from public.inventory_items where organization_id=org and id=iid for update;
  if not found or item.active<>(verb='archive') or to_jsonb(item.catalog_revision)<>cmd->'expected_catalog_revision' then
    perform public.raise_operational_rpc_error('inventory_catalog_changed','Item availability changed. Review the latest inventory.', '{}'::jsonb);
  end if;
  stamp:=clock_timestamp();
  update public.inventory_items set active=(verb='restore'),catalog_edit_owned=true,
    archived_at=case when verb='archive' then stamp end,archived_by_user_id=case when verb='archive' then actor::text end,
    archive_reason=reason,raw_data=(raw_data-array['archivedAt','archivedByUserId','archiveReason'])||
      jsonb_build_object('active',verb='restore')||case when verb='archive' then
        jsonb_strip_nulls(jsonb_build_object('archivedAt',stamp,'archivedByUserId',actor::text,'archiveReason',reason)) else '{}'::jsonb end,
    updated_at=stamp where organization_id=org and id=iid returning catalog_revision,catalog_row_version into revision,row_version;
  audit_action:=case when verb='archive' then 'inventory_archived' else 'inventory_restored' end;
  audit_message:=case when verb='archive' then 'Archived ' else 'Restored ' end||item.name||coalesce('. Reason: '||reason,'')||'.';
  insert into public.audit_logs(organization_id,id,action,entity_type,entity_id,message,audit_at,user_id,inventory_availability_mutation_id,raw_data)
    values(org,aid,audit_action,'inventory_item',iid,audit_message,stamp,actor::text,mid,
      jsonb_build_object('id',aid,'action',audit_action,'entityType','inventory_item','entityId',iid,'message',audit_message,'createdAt',stamp,'userId',actor::text))
    on conflict(organization_id,id) do nothing;
  if not found then perform public.raise_operational_rpc_error('audit_id_conflict','This audit ID is already in use.', '{}'::jsonb); end if;
  changed:=jsonb_build_object('inventory_items',jsonb_build_array(iid),'audit_logs',jsonb_build_array(aid),'operational_events',jsonb_build_array(eid));
  elapsed:=round((extract(epoch from clock_timestamp()-started)*1000)::numeric,3);
  insert into public.operational_events(organization_id,id,event_type,entity_type,entity_id,created_by,metadata)
    values(org,eid,'inventory_item_availability_changed','inventory_item',iid,actor::text,
      jsonb_build_object('mutation_id',mid,'mutation_kind','setInventoryItemAvailability','changed_rows',changed,'server_duration_ms',elapsed));
  receipt:=jsonb_build_object('organization_id',org,'mutation_id',mid,'mutation_kind','setInventoryItemAvailability','entity_type','inventory_item',
    'entity_id',iid,'event_id',eid,'server_time',stamp,'server_duration_ms',elapsed,'changed_rows',changed,'idempotent',false,
    'active',verb='restore','catalog_revision',revision,'catalog_row_version',row_version);
  update public.operational_mutations set status='committed',canonical_result=receipt,updated_at=clock_timestamp() where organization_id=org and mutation_id=mid;
  return receipt;
end;
$$;
revoke all on function public.commit_inventory_item_availability(jsonb) from public,anon;
grant execute on function public.commit_inventory_item_availability(jsonb) to authenticated;
commit;
