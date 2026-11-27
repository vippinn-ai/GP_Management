-- Run the complete transaction only on staging tkbdyzxwwbhkpztgjjxh.
-- The exact fixture, source event and installed source fingerprint are checked before any row write.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '30s';

create temporary table availability_timings(
  action text, locking_select_ms numeric, build_patch_ms numeric, rewrite_ms numeric, server_ms numeric
) on commit drop;

do $probe$
declare
  body text := (select replace(prosrc,E'\r\n',E'\n') from pg_proc where oid='public.commit_admin_data_change(jsonb)'::regprocedure);
  item public.inventory_items%rowtype;
  actor uuid;
  audit_id text;
  action text;
  patch jsonb;
  command jsonb;
  result jsonb;
begin
  if md5(body) is distinct from '8c57699293c52b39fa0b2b0f0da886be' then
    raise exception 'Staging legacy inventory handler does not match the verified instrumented source';
  end if;
  select * into strict item from public.inventory_items where organization_id='org-primary'
    and id='inventory-5b29b1e6-2bb0-4338-a502-3e32a27e3c32' and name='F07 Catalog f07-avail-1127a'
    and active and stock_qty=2 and category='Beverages';
  select created_by::uuid into strict actor from public.operational_events where organization_id=item.organization_id
    and id='event-d0493e2a-8b71-44bf-989e-6ed06beab82b' and event_type='admin_data_committed'
    and metadata->>'mutation_id'='admin-change-52bc7490-0130-4456-85a9-692cba73246a'
    and metadata #> '{changed_rows,inventory_items}' = jsonb_build_array(item.id);
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
  body := replace(body,'  v_started_at timestamptz',E'  t_lock timestamptz; t_locked timestamptz; t_patch timestamptz; t_patched timestamptz; t_write timestamptz; t_end timestamptz;\n  v_started_at timestamptz');
  body := replace(body,'  select app_state.data, app_state.version',E'  t_lock:=clock_timestamp();\n  select app_state.data, app_state.version');
  body := replace(body,'  if v_app_state_data is null then',E'  t_locked:=clock_timestamp();\n  if v_app_state_data is null then');
  body := replace(body,E'  v_next_app_state_data := jsonb_set(\n    v_next_app_state_data,\n    ''{inventoryItems}''',
    E'  t_patch:=clock_timestamp();\n  v_next_app_state_data := jsonb_set(\n    v_next_app_state_data,\n    ''{inventoryItems}''');
  body := replace(body,'  if jsonb_array_length(v_inventory_items) > 0 or jsonb_array_length(v_inventory_item_ids_to_delete) > 0 then',
    E'  t_patched:=clock_timestamp();\n  if jsonb_array_length(v_inventory_items) > 0 or jsonb_array_length(v_inventory_item_ids_to_delete) > 0 then');
  body := replace(body,'  update public.app_state',E'  t_write:=clock_timestamp();\n  update public.app_state');
  body := replace(body,'  v_server_duration_ms := extract',E'  t_end:=clock_timestamp();\n  v_server_duration_ms := extract');
  body := replace(body,'  v_event_metadata := jsonb_build_object(',E'  insert into pg_temp.availability_timings values (payload->>''entity_id'',extract(epoch from(t_locked-t_lock))*1000,extract(epoch from(t_patched-t_patch))*1000,extract(epoch from(t_end-t_write))*1000,v_server_duration_ms);\n  v_event_metadata := jsonb_build_object(');
  execute format('create function pg_temp.f07_availability_timing(payload jsonb) returns jsonb language plpgsql set search_path=public as %L',body);
  foreach action in array array['archive','restore'] loop
    audit_id := 'f07-avail-probe-audit-' || gen_random_uuid()::text;
    select * into strict item from public.inventory_items where organization_id='org-primary'
      and id='inventory-5b29b1e6-2bb0-4338-a502-3e32a27e3c32' and stock_qty=2;
    if item.active is distinct from (action='archive') then raise exception 'Stage availability probe precondition failed'; end if;
    patch := (item.raw_data - 'archivedAt' - 'archivedByUserId' - 'archiveReason') ||
      jsonb_build_object('active',action='restore','catalogRevision',item.catalog_revision,'expectedStockQty',item.stock_qty);
    if action='archive' then
      patch := patch || jsonb_build_object('archivedAt',clock_timestamp(),'archivedByUserId',actor::text,'archiveReason','F07 rollback-only availability');
    end if;
    command:=jsonb_build_object('organization_id',item.organization_id,'mutation_id','f07-avail-probe-'||gen_random_uuid()::text,
      'mutation_kind','commitAdminDataChange','entity_type','admin_data',
      'entity_id',case when action='archive' then 'Archiving inventory item...' else 'Restoring inventory item...' end,'user_id',actor::text,
      'payload',jsonb_build_object('inventoryItems',jsonb_build_array(patch),
        'auditLogs',jsonb_build_array(jsonb_build_object('id',audit_id,'userId',actor::text,'entityType','inventory_item',
          'entityId',item.id,'action',case when action='archive' then 'inventory_archived' else 'inventory_restored' end,
          'message','F07 rollback-only availability timing','createdAt',clock_timestamp()))));
    result:=pg_temp.f07_availability_timing(command);
    if result#>'{changed_rows,inventory_items}' is distinct from jsonb_build_array(item.id)
       or not exists(select 1 from public.inventory_items i where i.organization_id=item.organization_id and i.id=item.id
           and i.active=(action='restore') and i.stock_qty=2)
      then raise exception 'Stage availability probe did not match the owned fixture'; end if;
  end loop;
  if (select count(*) from pg_temp.availability_timings where locking_select_ms>=0 and build_patch_ms>=0 and rewrite_ms>=0 and server_ms>0)<>2
     then raise exception 'Stage availability timing hooks failed'; end if;
end;
$probe$;
select * from availability_timings;
rollback;
