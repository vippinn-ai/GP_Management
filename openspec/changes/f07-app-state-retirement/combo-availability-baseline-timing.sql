-- Run the complete transaction only on staging tkbdyzxwwbhkpztgjjxh.
-- Uses a new synthetic ID per transaction and a fingerprint-checked temporary copy of the installed legacy writer.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '30s';

create temporary table combo_timings(
  action text, locking_select_ms numeric, build_patch_ms numeric, rewrite_ms numeric, server_ms numeric
) on commit drop;

do $probe$
declare
  body text := (select replace(prosrc,E'\r\n',E'\n') from pg_proc where oid='public.commit_admin_data_change(jsonb)'::regprocedure);
  iid text := 'f07-combo-status-timing-' || gen_random_uuid()::text;
  actor uuid;
  option_id text;
  pass integer;
  audit_id text;
  patch jsonb;
  command jsonb;
  result jsonb;
begin
  if md5(body) is distinct from 'b14c1cdadd0f600f40cde31bb09cf4c5' then
    raise exception 'Staging legacy admin handler does not match the verified instrumented source';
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
  body := replace(body,'  v_event_metadata := jsonb_build_object(',E'  insert into pg_temp.combo_timings values (payload#>>''{payload,auditLogs,0,action}'',extract(epoch from(t_locked-t_lock))*1000,extract(epoch from(t_patched-t_patch))*1000,extract(epoch from(t_end-t_write))*1000,v_server_duration_ms);\n  v_event_metadata := jsonb_build_object(');
  execute format('create function pg_temp.f07_combo_timing(payload jsonb) returns jsonb language plpgsql set search_path=public as %L',body);
  select id into strict option_id from public.inventory_items where organization_id='org-primary'
    and active and sell_base_item order by id limit 1;
  patch := jsonb_build_object('name',iid,'price',25,'type','consumables','active',true,'stationIds','[]'::jsonb,
    'includedMinutes',0,'fixedItems',jsonb_build_array(jsonb_build_object('id',iid||'-fixed','sellableOptionId',option_id,'quantity',1)),'choiceGroups','[]'::jsonb);
  perform public.commit_combo_definition(jsonb_build_object('organization_id','org-primary','mutation_id',iid||'-create',
    'mutation_kind','saveComboDefinition','entity_type','combo','entity_id',iid,'user_id',actor::text,
    'payload',jsonb_build_object('action','create','audit_log_id',iid||'-created','combo',patch)));
  for pass in 1..2 loop
    audit_id := iid || '-audit-' || pass;
    select raw_data || jsonb_build_object('definitionRevision',definition_revision,'active',pass=2,'updatedAt',clock_timestamp()) into strict patch
      from public.combos where organization_id='org-primary' and id=iid;
    command := jsonb_build_object('organization_id','org-primary','mutation_id',iid || '-cmd-' || pass,
      'mutation_kind','commitAdminDataChange','entity_type','admin_data','entity_id','Updating combo status...',
      'user_id',actor::text,'payload',jsonb_build_object('combos',jsonb_build_array(patch),
        'auditLogs',jsonb_build_array(jsonb_build_object('id',audit_id,'userId',actor::text,'entityType','combo','entityId',iid,
        'action',case pass when 1 then 'combo_archived' else 'combo_restored' end,'message','Rollback-only combo save timing','createdAt',clock_timestamp()))));
    result:=pg_temp.f07_combo_timing(command);
    if result#>'{changed_rows,combos}' is distinct from jsonb_build_array(iid)
      or not exists(select 1 from public.combos where organization_id='org-primary' and id=iid and price=25 and active=(pass=2) and definition_revision=pass+1)
      or not exists(select 1 from public.combo_fixed_items where organization_id='org-primary' and combo_id=iid and quantity=1)
    then raise exception 'Staging combo timing probe failed'; end if;
  end loop;
  if (select count(*) from pg_temp.combo_timings where locking_select_ms>=0 and build_patch_ms>=0 and rewrite_ms>=0 and server_ms>0)<>2
  then raise exception 'Timing markers not captured'; end if;
end;
$probe$;
select * from combo_timings;
rollback;
