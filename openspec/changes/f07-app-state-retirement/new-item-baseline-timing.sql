-- Run the complete transaction only on staging tkbdyzxwwbhkpztgjjxh.
-- Uses a new synthetic ID per transaction and a fingerprint-checked temporary copy of the installed legacy writer.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '30s';

create temporary table creation_timings(
  action text, locking_select_ms numeric, build_patch_ms numeric, rewrite_ms numeric, server_ms numeric
) on commit drop;

do $probe$
declare
  body text := (select replace(prosrc,E'\r\n',E'\n') from pg_proc where oid='public.commit_admin_data_change(jsonb)'::regprocedure);
  iid text := 'f07-new-item-timing-' || gen_random_uuid()::text;
  actor uuid;
  audit_id text;
  patch jsonb;
  command jsonb;
  result jsonb;
begin
  if md5(body) is distinct from '8c57699293c52b39fa0b2b0f0da886be' then
    raise exception 'Staging legacy inventory handler does not match the verified instrumented source';
  end if;
  select m.user_id into strict actor from public.organization_members m join public.profiles p on p.id=m.user_id
    where m.organization_id='org-primary' and m.role='admin' and m.active and p.active order by m.user_id limit 1;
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
  body := replace(body,'  v_event_metadata := jsonb_build_object(',E'  insert into pg_temp.creation_timings values (payload->>''entity_id'',extract(epoch from(t_locked-t_lock))*1000,extract(epoch from(t_patched-t_patch))*1000,extract(epoch from(t_end-t_write))*1000,v_server_duration_ms);\n  v_event_metadata := jsonb_build_object(');
  execute format('create function pg_temp.f07_creation_timing(payload jsonb) returns jsonb language plpgsql set search_path=public as %L',body);
  audit_id := iid || '-audit';
  patch := jsonb_build_object('id',iid,'name',iid,'price',20,'stockQty',2,'unit','piece','category','Beverages',
    'sellBaseItem',true,'isReusable',false,'lowStockThreshold',1,'active',true);
  command := jsonb_build_object('organization_id','org-primary','mutation_id',iid || '-cmd',
    'mutation_kind','commitAdminDataChange','entity_type','admin_data','entity_id','Saving inventory item...','user_id',actor::text,
    'payload',jsonb_build_object('inventoryItems',jsonb_build_array(patch),
      'auditLogs',jsonb_build_array(jsonb_build_object('id',audit_id,'userId',actor::text,'entityType','inventory_item','entityId',iid,
        'action','inventory_created','message','Rollback-only creation timing','createdAt',clock_timestamp()))));
  result:=pg_temp.f07_creation_timing(command);
  if result#>'{changed_rows,inventory_items}' is distinct from jsonb_build_array(iid)
    or not exists(select 1 from public.inventory_items where organization_id='org-primary' and id=iid and active and stock_qty=2)
    or (select count(*) from pg_temp.creation_timings where locking_select_ms>=0 and build_patch_ms>=0 and rewrite_ms>=0 and server_ms>0)<>1
  then raise exception 'Staging creation timing probe failed'; end if;
end;
$probe$;
select * from creation_timings;
rollback;
