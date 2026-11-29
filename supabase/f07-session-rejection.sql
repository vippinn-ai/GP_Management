-- Requires f07-game-hop.sql's operational mutation ledger.
begin;

create index if not exists operational_events_org_mutation_id_idx
on public.operational_events (organization_id, (metadata->>'mutation_id'))
where metadata ? 'mutation_id';

create or replace function public.commit_session_rejection(payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_started timestamptz := clock_timestamp();
  v_org text := nullif(payload->>'organization_id', '');
  v_id text := nullif(payload->>'mutation_id', '');
  v_session_id text := nullif(payload->>'entity_id', '');
  v_command jsonb := payload->'payload';
  v_reason text := nullif(btrim(v_command->>'reason'), '');
  v_audit_id text := nullif(v_command->>'audit_log_id', '');
  v_expected_revision timestamptz;
  v_actor uuid := auth.uid();
  v_role public.app_role;
  v_fingerprint text;
  v_previous public.operational_mutations%rowtype;
  v_session public.sessions%rowtype;
  v_pause public.session_pause_logs%rowtype;
  v_open_pauses integer := 0;
  v_ended_at timestamptz;
  v_sources jsonb;
  v_message text;
  v_event_id text := 'event-' || gen_random_uuid()::text;
  v_changed jsonb;
  v_duration numeric;
  v_result jsonb;
begin
  if jsonb_typeof(payload) is distinct from 'object'
    or jsonb_typeof(v_command) is distinct from 'object'
    or v_org is null or v_id is null or v_session_id is null
    or payload->>'mutation_kind' is distinct from 'rejectSession'
    or payload->>'entity_type' is distinct from 'session'
    or jsonb_typeof(v_command->'reason') is distinct from 'string' or v_reason is null
    or jsonb_typeof(v_command->'audit_log_id') is distinct from 'string' or v_audit_id is null
    or jsonb_typeof(v_command->'expected_revision') is distinct from 'string'
  then
    perform public.raise_operational_rpc_error('invalid_payload', 'The session rejection command is incomplete.', '{}'::jsonb);
  end if;
  if payload - array['organization_id','mutation_id','mutation_kind','entity_type','entity_id','payload'] <> '{}'::jsonb
    or v_command - array['reason','audit_log_id','expected_revision'] <> '{}'::jsonb
  then
    perform public.raise_operational_rpc_error('invalid_payload', 'The session rejection command contains unexpected fields.', '{}'::jsonb);
  end if;

  v_role := public.current_user_org_role(v_org);
  if v_actor is null or public.current_user_has_org_access(v_org) is not true
    or v_role is null or v_role not in ('admin','manager','receptionist')
  then
    perform public.raise_operational_rpc_error('organization_access_denied', 'You do not have access to this organization.', '{}'::jsonb);
  end if;
  begin
    v_expected_revision := (v_command->>'expected_revision')::timestamptz;
  exception when invalid_datetime_format or datetime_field_overflow then
    perform public.raise_operational_rpc_error('invalid_payload', 'The expected session revision is invalid.', '{}'::jsonb);
  end;
  v_fingerprint := md5(jsonb_build_array(v_session_id, extract(epoch from v_expected_revision), v_reason, v_audit_id)::text);
  perform pg_advisory_xact_lock(hashtextextended(v_org || chr(31) || v_id, 0));
  insert into public.operational_mutations (
    organization_id, mutation_id, mutation_kind, entity_type, entity_id, actor_id, request_fingerprint, status
  ) values (v_org, v_id, 'rejectSession', 'session', v_session_id, v_actor, v_fingerprint, 'processing')
  on conflict (organization_id, mutation_id) do nothing;
  select * into strict v_previous from public.operational_mutations
  where organization_id = v_org and mutation_id = v_id for update;
  if v_previous.mutation_kind <> 'rejectSession' or v_previous.entity_type <> 'session'
    or v_previous.entity_id <> v_session_id or v_previous.actor_id <> v_actor
    or v_previous.request_fingerprint <> v_fingerprint
  then
    perform public.raise_operational_rpc_error('mutation_identity_mismatch', 'This mutation ID belongs to a different request.', '{}'::jsonb);
  end if;
  if v_previous.status = 'committed' then
    return v_previous.canonical_result || jsonb_build_object('idempotent', true);
  end if;
  if exists (select 1 from public.operational_events where organization_id = v_org
      and metadata ? 'mutation_id' and metadata->>'mutation_id' = v_id) then
    perform public.raise_operational_rpc_error('mutation_identity_mismatch', 'This mutation ID already belongs to another operation.', '{}'::jsonb);
  end if;

  -- Checkout and other session transitions lock the same canonical session.
  select * into v_session from public.sessions
  where organization_id = v_org and id = v_session_id for update;
  if not found or v_session.status not in ('active','paused') then
    perform public.raise_operational_rpc_error('session_not_open', 'The session is no longer open.', '{}'::jsonb);
  end if;
  if v_session.closed_bill_id is not null then
    perform public.raise_operational_rpc_error('session_already_billed', 'The session already has a bill.', '{}'::jsonb);
  end if;
  if v_session.updated_at is distinct from v_expected_revision then
    perform public.raise_operational_rpc_error('session_changed', 'The session changed. Review it before rejecting.', '{}'::jsonb);
  end if;

  for v_pause in select * from public.session_pause_logs
    where organization_id = v_org and session_id = v_session_id and resumed_at is null
    order by paused_at, id for update
  loop
    v_open_pauses := v_open_pauses + 1;
    if v_open_pauses > 1 or v_session.status <> 'paused' or v_pause.paused_at is null then
      perform public.raise_operational_rpc_error('invalid_pause_state', 'The open pause history is inconsistent.', '{}'::jsonb);
    end if;
  end loop;
  if v_session.status = 'paused' and v_open_pauses <> 1 then
    perform public.raise_operational_rpc_error('invalid_pause_state', 'The paused session has no open pause.', '{}'::jsonb);
  end if;

  v_ended_at := clock_timestamp();
  if v_session.started_at > v_ended_at or v_pause.paused_at > v_ended_at then
    perform public.raise_operational_rpc_error('invalid_session_timing', 'The session or pause starts in the future.', '{}'::jsonb);
  end if;
  v_sources := coalesce(nullif(v_session.continued_from_session_ids, 'null'::jsonb), '[]'::jsonb);
  if jsonb_typeof(v_sources) <> 'array' then
    perform public.raise_operational_rpc_error('invalid_payload', 'The continuation history is inconsistent.', '{}'::jsonb);
  end if;
  update public.sessions set ended_at = v_ended_at, status = 'closed', close_disposition = 'rejected',
    closed_bill_id = null, close_reason = v_reason, continued_from_session_ids = '[]'::jsonb,
    raw_data = coalesce(raw_data, '{}'::jsonb) || jsonb_build_object(
      'status','closed','endedAt',v_ended_at,'closeDisposition','rejected','closedBillId',null,
      'closeReason',v_reason,'continuedFromSessionIds','[]'::jsonb
    ), updated_at = v_ended_at
  where organization_id = v_org and id = v_session_id;

  if v_open_pauses = 1 then
    update public.session_pause_logs set resumed_at = v_ended_at,
      raw_data = coalesce(raw_data, '{}'::jsonb) || jsonb_build_object('resumedAt', v_ended_at),
      updated_at = v_ended_at
    where organization_id = v_org and id = v_pause.id;
  end if;

  -- Reservations follow live session status. Rejection leaves sale lines and
  -- physical stock intact, and releases incoming continuation links.
  v_message := 'Rejected ' || coalesce(nullif(v_session.station_name_snapshot,''), 'session') || '. Reason: ' || v_reason;
  if jsonb_array_length(v_sources) > 0 then
    v_message := v_message || ' Released ' || jsonb_array_length(v_sources) || ' prior game continuation'
      || case when jsonb_array_length(v_sources) = 1 then '.' else 's.' end;
  end if;
  insert into public.audit_logs (organization_id, id, action, entity_type, entity_id, message, audit_at, user_id, raw_data)
  values (v_org, v_audit_id, 'session_rejected', 'session', v_session_id, v_message, v_ended_at, v_actor::text,
    jsonb_build_object('id',v_audit_id,'action','session_rejected','entityType','session','entityId',v_session_id,
      'message',v_message,'createdAt',v_ended_at,'userId',v_actor::text))
  on conflict (organization_id, id) do nothing;
  if not found then
    perform public.raise_operational_rpc_error('audit_id_conflict', 'The rejection audit ID is already in use.', '{}'::jsonb);
  end if;

  v_changed := jsonb_build_object('sessions',jsonb_build_array(v_session_id),
    'session_pause_logs',case when v_open_pauses = 1 then jsonb_build_array(v_pause.id) else '[]'::jsonb end,
    'audit_logs',jsonb_build_array(v_audit_id),'operational_events',jsonb_build_array(v_event_id));
  v_duration := round((extract(epoch from clock_timestamp() - v_started) * 1000)::numeric, 3);
  insert into public.operational_events (id, organization_id, event_type, entity_type, entity_id, created_by, metadata)
  values (v_event_id, v_org, 'reject_session_v2', 'session', v_session_id, v_actor::text,
    jsonb_build_object('mutation_id',v_id,'mutation_kind','rejectSession','changed_rows',v_changed,
      'released_continued_from_session_ids',v_sources,'server_duration_ms',v_duration));
  v_result := jsonb_build_object('mutation_id',v_id,'organization_id',v_org,'entity_type','session',
    'entity_id',v_session_id,'event_id',v_event_id,'server_time',v_ended_at,'server_duration_ms',v_duration,
    'changed_rows',v_changed,'released_continued_from_session_ids',v_sources,'idempotent',false);
  update public.operational_mutations set status = 'committed', canonical_result = v_result, updated_at = clock_timestamp()
  where organization_id = v_org and mutation_id = v_id;
  return v_result;
end;
$$;
revoke all on function public.commit_session_rejection(jsonb) from public, anon;
grant execute on function public.commit_session_rejection(jsonb) to authenticated;

-- Legacy writers can change a closed disposition without changing the status.
-- Protect the fields used by both typed and compatibility-aware readers.
create or replace function public.protect_committed_session_rejection()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if exists (
    select 1 from public.operational_mutations where organization_id = old.organization_id
      and mutation_kind = 'rejectSession' and entity_id = old.id and status = 'committed'
  ) then
    perform public.raise_operational_rpc_error('session_not_open', 'A rejected session cannot be reopened or billed.', '{}'::jsonb);
  end if;
  return new;
end;
$$;
revoke all on function public.protect_committed_session_rejection() from public, anon, authenticated;
drop trigger if exists protect_committed_session_rejection on public.sessions;
create trigger protect_committed_session_rejection before update on public.sessions
for each row when (old.close_disposition = 'rejected' and (
  (new.status, new.close_disposition, new.closed_bill_id, new.ended_at, new.close_reason, new.continued_from_session_ids)
  is distinct from
  (old.status, old.close_disposition, old.closed_bill_id, old.ended_at, old.close_reason, old.continued_from_session_ids)
  or (new.raw_data->'status', new.raw_data->'closeDisposition', new.raw_data->'closedBillId', new.raw_data->'endedAt',
      new.raw_data->'closeReason', new.raw_data->'continuedFromSessionIds')
  is distinct from
     (old.raw_data->'status', old.raw_data->'closeDisposition', old.raw_data->'closedBillId', old.raw_data->'endedAt',
      old.raw_data->'closeReason', old.raw_data->'continuedFromSessionIds')
))
execute function public.protect_committed_session_rejection();
commit;
