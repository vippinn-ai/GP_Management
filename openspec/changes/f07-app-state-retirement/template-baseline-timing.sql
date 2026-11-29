-- Run the complete transaction only on staging tkbdyzxwwbhkpztgjjxh.
-- Uses a new synthetic ID per transaction and a fingerprint-checked temporary copy of the installed legacy writer.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '30s';

create temporary table template_timings(
  action text, locking_select_ms numeric, build_patch_ms numeric, rewrite_ms numeric, server_ms numeric
) on commit drop;

do $probe$
declare
  body text := (select replace(prosrc,E'\r\n',E'\n') from pg_proc where oid='public.commit_admin_data_change(jsonb)'::regprocedure);
  iid text := 'f07-template-timing-' || gen_random_uuid()::text;
  actor uuid;
  pass integer;
  audit_id text;
  patch jsonb;
  command jsonb;
  result jsonb;
begin
  if md5(body) is distinct from '4adde55492a76fd8e625f1a441e75a4c' then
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
  body := replace(body,'  v_event_metadata := jsonb_build_object(',E'  insert into pg_temp.template_timings values (payload->>''entity_id'',extract(epoch from(t_locked-t_lock))*1000,extract(epoch from(t_patched-t_patch))*1000,extract(epoch from(t_end-t_write))*1000,v_server_duration_ms);\n  v_event_metadata := jsonb_build_object(');
  execute format('create function pg_temp.f07_template_timing(payload jsonb) returns jsonb language plpgsql set search_path=public as %L',body);
  for pass in 1..3 loop
    audit_id := iid || '-audit-' || pass;
    patch := jsonb_build_object('expenseTemplates',jsonb_build_array(jsonb_build_object('id',iid,'title','F07 rollback measurement',
      'category','Rent','amount',case when pass=1 then 300 else 600 end,'frequency','monthly',
      'startMonth',case when pass=3 then '2026-01' else '2026-11' end,'active',true,'notes','','createdByUserId',actor)));
    if pass<3 then
      patch := patch || jsonb_build_object('auditLogs',jsonb_build_array(jsonb_build_object('id',audit_id,'userId',actor::text,
        'entityType','expense_template','entityId',iid,'action',case pass when 1 then 'expense_template_created' else 'expense_template_updated' end,
        'message','Rollback-only template timing','createdAt',clock_timestamp())));
    end if;
    command := jsonb_build_object('organization_id','org-primary','mutation_id',iid || '-cmd-' || pass,
      'mutation_kind','commitAdminDataChange','entity_type','admin_data','entity_id',case pass when 1 then 'Saving expense template...' else 'Updating expense template...' end,
      'user_id',actor::text,'payload',patch);
    result:=pg_temp.f07_template_timing(command);
    if result#>'{changed_rows,expense_templates}' is distinct from jsonb_build_array(iid)
      or not exists(select 1 from public.expense_templates where organization_id='org-primary' and id=iid
      and amount=case when pass=1 then 300 else 600 end and start_month=case when pass=3 then '2026-01' else '2026-11' end)
    then raise exception 'Staging template timing probe failed'; end if;
    update pg_temp.template_timings set action=(array['create','edit','backfill'])[pass] where action=command->>'entity_id';
  end loop;
  if (select count(*) from pg_temp.template_timings where locking_select_ms>=0 and build_patch_ms>=0 and rewrite_ms>=0 and server_ms>0)<>3
  then raise exception 'Timing markers not captured'; end if;
end;
$probe$;
select * from template_timings;
rollback;
