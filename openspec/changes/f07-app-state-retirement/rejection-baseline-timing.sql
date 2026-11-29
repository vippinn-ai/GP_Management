-- In a fresh staging SQL connection only. Roll back all test rows, snapshot rewrites and transient DDL.
-- The manager account used in the browser trials can be inactive. Select an existing active
-- org-primary admin for this isolated transaction and install a pg_temp copy of the legacy handler.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '20s';

create temporary table rejection_probe_timings (
  snapshot_locking_select_ms numeric,
  build_patch_ms numeric,
  rewrite_row_ms numeric,
  server_total_ms numeric
) on commit drop;

do $qa$
declare
  original_body text := (select prosrc from pg_proc where oid = 'public.reject_session(jsonb)'::regprocedure);
  body text;
  fixture public.sessions%rowtype;
  actor uuid;
  synthetic_id text := 'f07-reject-probe-' || gen_random_uuid()::text;
  audit_id text := 'f07-reject-audit-' || gen_random_uuid()::text;
  expected_actor uuid := '10581fdd-c9f1-4d84-a274-85a0f42d0b67';
  payload jsonb;
  response jsonb;
begin
  select * into strict fixture from public.sessions
    where organization_id='org-primary' and id='session-8b87f9e2-42d0-4493-94c6-fa9484583ad1'
    and customer_name='F07 Reject baseline a1' and status='closed' and close_disposition='rejected'
    and closed_bill_id is null;
  if not exists(select 1 from public.operational_events where organization_id=fixture.organization_id
    and event_type='reject_session' and entity_id=fixture.id and created_by=expected_actor::text) then
    raise exception 'Exact staging baseline fixture provenance unavailable';
  end if;
  -- The installed staging body uses CRLF. Require byte identity after CRLF-to-LF conversion.
  original_body := replace(original_body, E'\r\n', E'\n');
  if md5(original_body) is distinct from 'fe7f0231dfa0f6a9a4a8b2753732b3bb' then
    raise exception 'Installed staging body differs from instrumented source; investigate before timing';
  end if;
  select m.user_id into strict actor from public.organization_members m join public.profiles p on p.id=m.user_id
    where m.organization_id=fixture.organization_id and m.active and p.active and m.role='admin'
    order by m.created_at,m.user_id limit 1;
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
  body := replace(original_body, '  v_started_at timestamptz', E'  t_lock_start timestamptz; t_lock_end timestamptz; t_patch timestamptz; t_write timestamptz; t_end timestamptz;\n  v_started_at timestamptz');
  body := replace(body, '  select app_state.data, app_state.version', E'  t_lock_start := clock_timestamp();\n  select app_state.data, app_state.version');
  body := replace(body, '  if v_app_state_data is null then', E'  t_lock_end := clock_timestamp();\n  if v_app_state_data is null then');
  body := replace(body, '  v_next_app_state_data := coalesce', E'  t_patch := clock_timestamp();\n  v_next_app_state_data := coalesce');
  body := replace(body, '  update public.app_state', E'  t_write := clock_timestamp();\n  update public.app_state');
  body := replace(body, '  v_server_duration_ms := round', E'  t_end := clock_timestamp();\n  v_server_duration_ms := round');
  body := replace(body, '  v_changed_rows := jsonb_build_object(', E'  insert into pg_temp.rejection_probe_timings values (extract(epoch from(t_lock_end-t_lock_start))*1000,extract(epoch from(t_write-t_patch))*1000,extract(epoch from(t_end-t_write))*1000,v_server_duration_ms);\n  v_changed_rows := jsonb_build_object(');
  execute format('create function pg_temp.f07_reject_probe(payload jsonb) returns jsonb language plpgsql set search_path=public as %L',body);

  -- Insert a fresh normalized synthetic row without ever touching app_state prior to the probe SELECT.
  insert into public.sessions(organization_id,id,customer_name,status,started_at,station_name_snapshot)
    values(fixture.organization_id,synthetic_id,'F07 SQL probe','active',now()-interval '2 minutes', 'F07 SQL probe');
  payload := jsonb_build_object('organization_id',fixture.organization_id,'mutation_id',gen_random_uuid()::text,
    'mutation_kind','rejectSession','user_id',actor::text,'payload',jsonb_build_object(
      'session',fixture.raw_data || jsonb_build_object('id',synthetic_id,'closeReason','F07 SQL probe'),
      'auditLog',jsonb_build_object('id',audit_id,'action','session_rejected','entityType','session',
        'entityId',synthetic_id,'createdAt',clock_timestamp())));
  response := pg_temp.f07_reject_probe(payload);
  if response->>'entity_id' is distinct from synthetic_id or (select count(*) from pg_temp.rejection_probe_timings)<>1 then
    raise exception 'Probe result did not match fixture';
  end if;
end;
$qa$;
select snapshot_locking_select_ms,build_patch_ms,rewrite_row_ms,server_total_ms from rejection_probe_timings;
rollback;
