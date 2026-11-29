-- F03: an explicit LTP result is saved atomically with the hop.
-- Committed replays retain their original outcome; missing-field normalized fingerprints are unchanged.
begin;
create or replace function public.commit_game_hop(payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_started_at timestamptz := clock_timestamp();
  v_organization_id text := nullif(payload->>'organization_id', '');
  v_mutation_id text := nullif(payload->>'mutation_id', '');
  v_mutation_kind text := nullif(payload->>'mutation_kind', '');
  v_entity_type text := nullif(payload->>'entity_type', '');
  v_entity_id text := nullif(payload->>'entity_id', '');
  v_actor uuid := auth.uid();
  v_actor_role public.app_role;
  v_effective_end timestamptz;
  v_expected_revision timestamptz;
  v_audit_log_id text := nullif(payload #>> '{payload,audit_log_id}', '');
  v_request_fingerprint text;
  v_ltp_outcome text := nullif(payload #>> '{payload,ltp_outcome}', '');
  v_existing public.operational_mutations%rowtype;
  v_session public.sessions%rowtype;
  v_pause_id text;
  v_open_pause_count integer := 0;
  v_event_id text := 'event-' || gen_random_uuid()::text;
  v_audit_message text;
  v_audit_raw jsonb;
  v_changed_rows jsonb;
  v_result jsonb;
  v_duration numeric;
begin
  if jsonb_typeof(payload) is distinct from 'object' or v_organization_id is null or v_mutation_id is null
    or v_mutation_kind is distinct from 'hopSession' or v_entity_type is distinct from 'session' or v_entity_id is null
    or v_audit_log_id is null or payload ? 'user_id' or payload ? 'base_app_state_version'
    or jsonb_typeof(payload->'payload') is distinct from 'object'
    or exists (select 1 from jsonb_object_keys(case when jsonb_typeof(payload)='object' then payload else '{}'::jsonb end) key where key not in ('organization_id','mutation_id','mutation_kind','label','entity_type','entity_id','client_created_at','payload'))
    or exists (select 1 from jsonb_object_keys(case when jsonb_typeof(payload->'payload')='object' then payload->'payload' else '{}'::jsonb end) key where key not in ('effective_ended_at','audit_log_id','expected_revision','ltp_outcome'))
  then
    perform public.raise_operational_rpc_error('invalid_payload', 'The normalized hop payload is invalid.', '{}'::jsonb);
  end if;

  begin
    v_expected_revision := nullif(payload #>> '{payload,expected_revision}', '')::timestamptz;
    v_effective_end := nullif(payload #>> '{payload,effective_ended_at}', '')::timestamptz;
  exception when others then
    perform public.raise_operational_rpc_error('invalid_session_timing', 'The session end time is invalid.', '{}'::jsonb);
  end;
  if v_expected_revision is null or v_effective_end is null or v_effective_end > clock_timestamp() then
    perform public.raise_operational_rpc_error('invalid_session_timing', 'The session end time is invalid.', '{}'::jsonb);
  end if;

  v_actor_role := public.current_user_org_role(v_organization_id);
  if v_actor is null or not public.current_user_has_org_access(v_organization_id)
    or v_actor_role is null or v_actor_role not in ('admin'::public.app_role, 'manager'::public.app_role, 'receptionist'::public.app_role)
  then
    perform public.raise_operational_rpc_error('organization_access_denied', 'You do not have access to this organization.', jsonb_build_object('organization_id', v_organization_id));
  end if;

  v_request_fingerprint := md5((jsonb_build_object(
    'kind', v_mutation_kind, 'entity_type', v_entity_type, 'entity_id', v_entity_id,
    'expected_revision', v_expected_revision, 'effective_ended_at', v_effective_end, 'audit_log_id', v_audit_log_id
  ) || case when (payload->'payload') ? 'ltp_outcome'
    then jsonb_build_object('ltp_outcome', payload #> '{payload,ltp_outcome}')
    else '{}'::jsonb end)::text);

  perform pg_advisory_xact_lock(hashtextextended(v_organization_id || chr(31) || v_mutation_id, 0));
  insert into public.operational_mutations (
    organization_id, mutation_id, mutation_kind, entity_type, entity_id,
    actor_id, request_fingerprint, status
  ) values (
    v_organization_id, v_mutation_id, v_mutation_kind, v_entity_type, v_entity_id,
    v_actor, v_request_fingerprint, 'processing'
  ) on conflict (organization_id, mutation_id) do nothing;

  select * into v_existing
  from public.operational_mutations
  where organization_id = v_organization_id and mutation_id = v_mutation_id
  for update;

  if v_existing.mutation_kind <> v_mutation_kind or v_existing.entity_type <> v_entity_type
    or v_existing.entity_id <> v_entity_id or v_existing.actor_id <> v_actor
    or v_existing.request_fingerprint <> v_request_fingerprint
  then
    perform public.raise_operational_rpc_error('mutation_identity_mismatch', 'This mutation ID belongs to different intent.', jsonb_build_object('mutation_id', v_mutation_id));
  end if;
  if v_existing.status = 'committed' and v_existing.canonical_result is not null then
    return v_existing.canonical_result || jsonb_build_object('idempotent', true);
  end if;

  select * into v_session from public.sessions
  where organization_id = v_organization_id and id = v_entity_id
  for update;
  if not found or v_session.status = 'closed' then
    perform public.raise_operational_rpc_error('session_not_open', 'The session is no longer open.', jsonb_build_object('session_id', v_entity_id));
  end if;
  if v_session.updated_at is distinct from v_expected_revision then
    perform public.raise_operational_rpc_error('session_changed', 'Session changed after checkout opened. Reopen checkout to review it.', '{}'::jsonb);
  end if;
  if v_session.closed_bill_id is not null then
    perform public.raise_operational_rpc_error('session_already_billed', 'The session is already linked to a bill.', jsonb_build_object('session_id', v_entity_id, 'bill_id', v_session.closed_bill_id));
  end if;
  if v_session.started_at is null or v_effective_end < v_session.started_at then
    perform public.raise_operational_rpc_error('invalid_session_timing', 'The session end time precedes its canonical start.', jsonb_build_object('session_id', v_entity_id));
  end if;

  if (v_session.ltp_eligible and v_session.play_mode = 'solo'
      and (v_ltp_outcome is null or v_ltp_outcome not in ('won','lost')))
    or (not (v_session.ltp_eligible and v_session.play_mode = 'solo') and v_ltp_outcome is not null)
  then
    perform public.raise_operational_rpc_error('invalid_ltp_result', 'Select and save the LTP result before hopping. Refresh an older terminal.', '{}'::jsonb);
  end if;

  perform 1 from public.session_pause_logs
  where organization_id = v_organization_id and session_id = v_entity_id and resumed_at is null
  order by paused_at, id for update;
  select count(*), min(id) into v_open_pause_count, v_pause_id
  from public.session_pause_logs
  where organization_id = v_organization_id and session_id = v_entity_id and resumed_at is null;
  if v_open_pause_count > 1 then
    perform public.raise_operational_rpc_error('invalid_pause_state', 'The session has multiple open pauses.', jsonb_build_object('session_id', v_entity_id));
  end if;
  if (v_session.status = 'paused' and v_open_pause_count <> 1)
    or (v_session.status <> 'paused' and v_open_pause_count <> 0)
  then
    perform public.raise_operational_rpc_error('invalid_pause_state', 'The session status and open pause do not agree.', jsonb_build_object('session_id', v_entity_id, 'status', v_session.status, 'open_pause_count', v_open_pause_count));
  end if;
  if v_pause_id is not null and exists (
    select 1 from public.session_pause_logs
    where organization_id = v_organization_id and id = v_pause_id and paused_at > v_effective_end
  ) then
    perform public.raise_operational_rpc_error('invalid_pause_state', 'The session end time precedes its open pause.', jsonb_build_object('session_id', v_entity_id, 'pause_id', v_pause_id));
  end if;

  update public.sessions set
    ended_at = v_effective_end,
    status = 'closed',
    closed_bill_id = null,
    close_disposition = 'hopped',
    close_reason = null,
    ltp_outcome = v_ltp_outcome,
    ltp_discount_applied = false,
    raw_data = jsonb_set(jsonb_set(jsonb_set(jsonb_set(jsonb_set(
      jsonb_set(coalesce(v_session.raw_data, '{}'::jsonb), '{startedAt}', to_jsonb(v_session.started_at), true),
      '{endedAt}', to_jsonb(v_effective_end), true),
      '{status}', '"closed"'::jsonb, true),
      '{closedBillId}', 'null'::jsonb, true),
      '{closeDisposition}', '"hopped"'::jsonb, true),
      '{closeReason}', 'null'::jsonb, true) || jsonb_build_object(
        'ltpEligible',v_session.ltp_eligible,'playMode',v_session.play_mode,
        'ltpOutcome',v_ltp_outcome,'ltpDiscountApplied',false),
    updated_at = timezone('utc', now())
  where organization_id = v_organization_id and id = v_entity_id;

  if v_pause_id is not null then
    update public.session_pause_logs set
      resumed_at = v_effective_end,
      raw_data = jsonb_set(coalesce(raw_data, '{}'::jsonb), '{resumedAt}', to_jsonb(v_effective_end), true),
      updated_at = timezone('utc', now())
    where organization_id = v_organization_id and id = v_pause_id;
  end if;

  v_audit_message := 'Game hop: closed ' || coalesce(nullif(v_session.station_name_snapshot, ''), 'session') || ' without billing. Station released for next customer.';
  v_audit_raw := jsonb_build_object(
    'id', v_audit_log_id, 'action', 'session_hopped', 'entityType', 'session',
    'entityId', v_entity_id, 'message', v_audit_message,
    'createdAt', timezone('utc', now()), 'userId', v_actor::text
  );
  insert into public.audit_logs (organization_id, id, action, entity_type, entity_id, message, audit_at, user_id, raw_data)
  values (v_organization_id, v_audit_log_id, 'session_hopped', 'session', v_entity_id, v_audit_message, timezone('utc', now()), v_actor::text, v_audit_raw)
  on conflict (organization_id, id) do nothing;
  if not found then
    perform public.raise_operational_rpc_error('audit_id_conflict', 'The hop audit ID is already in use.', jsonb_build_object('audit_log_id', v_audit_log_id));
  end if;

  v_changed_rows := jsonb_build_object(
    'sessions', jsonb_build_array(v_entity_id),
    'session_pause_logs', case when v_pause_id is null then '[]'::jsonb else jsonb_build_array(v_pause_id) end,
    'audit_logs', jsonb_build_array(v_audit_log_id),
    'operational_events', jsonb_build_array(v_event_id)
  );
  v_duration := round((extract(epoch from (clock_timestamp() - v_started_at)) * 1000)::numeric, 3);
  insert into public.operational_events (id, organization_id, event_type, entity_type, entity_id, created_by, metadata)
  values (v_event_id, v_organization_id, 'hop_session_v2', 'session', v_entity_id, v_actor::text,
    jsonb_build_object('mutation_id', v_mutation_id, 'mutation_kind', v_mutation_kind, 'server_duration_ms', v_duration, 'changed_rows', v_changed_rows));

  v_result := jsonb_build_object(
    'mutation_id', v_mutation_id, 'organization_id', v_organization_id,
    'entity_type', 'session', 'entity_id', v_entity_id, 'event_id', v_event_id,
    'server_time', timezone('utc', now()), 'server_duration_ms', v_duration,
    'station_id', v_session.station_id, 'changed_rows', v_changed_rows, 'idempotent', false
  );
  update public.operational_mutations set status = 'committed', canonical_result = v_result, updated_at = timezone('utc', now())
  where organization_id = v_organization_id and mutation_id = v_mutation_id;
  return v_result;
end;
$$;

create or replace function public.hop_session(payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_started_at timestamptz := clock_timestamp();
  v_organization_id text := nullif(payload->>'organization_id', '');
  v_mutation_id text := nullif(payload->>'mutation_id', '');
  v_mutation_kind text := nullif(payload->>'mutation_kind', '');
  v_user_id text := nullif(payload->>'user_id', '');
  v_expected_version integer := nullif(payload->>'base_app_state_version', '')::integer;
  v_session jsonb := coalesce(payload #> '{payload,session}', '{}'::jsonb);
  v_pause_log jsonb := payload #> '{payload,pauseLog}';
  v_audit_log jsonb := payload #> '{payload,auditLog}';
  v_session_id text := nullif(v_session->>'id', '');
  v_pause_log_id text := nullif(v_pause_log->>'id', '');
  v_audit_log_id text := nullif(v_audit_log->>'id', '');
  v_event_id text;
  v_event_metadata jsonb := '{}'::jsonb;
  v_ltp_fingerprint text;
  v_app_state_data jsonb;
  v_next_app_state_data jsonb;
  v_app_state_version integer;
  v_next_app_state_version integer;
  v_updated_by uuid;
  v_current_status text;
  v_ltp_eligible boolean;
  v_play_mode text;
  v_ltp_outcome text := nullif(v_session->>'ltpOutcome', '');
  v_current_started_at timestamptz;
  v_server_duration_ms numeric;
  v_changed_rows jsonb;
begin
  if v_organization_id is null then
    perform public.raise_operational_rpc_error('invalid_payload', 'The operational change is missing an organization.', '{}'::jsonb);
  end if;

  if not (select public.current_user_has_org_access(v_organization_id)) then
    perform public.raise_operational_rpc_error(
      'organization_access_denied',
      'You do not have access to this organization.',
      jsonb_build_object('organization_id', v_organization_id)
    );
  end if;

  if v_mutation_id is null or v_mutation_kind <> 'hopSession' or v_user_id is null then
    perform public.raise_operational_rpc_error(
      'invalid_payload',
      'The hop session payload is incomplete.',
      jsonb_build_object('mutation_id', v_mutation_id, 'mutation_kind', v_mutation_kind)
    );
  end if;

  if v_session_id is null or v_session->>'status' <> 'closed' or v_session->>'closeDisposition' <> 'hopped' then
    perform public.raise_operational_rpc_error(
      'invalid_payload',
      'The hop session payload is missing a closed hopped session.',
      jsonb_build_object('session_id', v_session_id)
    );
  end if;

  v_ltp_fingerprint := md5(jsonb_build_object('session_id',v_session_id,'actor',auth.uid(),
    'ltp_outcome',v_ltp_outcome)::text);
  select operational_events.id, operational_events.metadata
  into v_event_id, v_event_metadata
  from public.operational_events
  where operational_events.organization_id = v_organization_id
    and operational_events.metadata->>'mutation_id' = v_mutation_id
  order by operational_events.created_at desc
  limit 1;

  if v_event_id is not null then
    if v_event_metadata ? 'ltp_hop_fingerprint'
      and v_event_metadata->>'ltp_hop_fingerprint' is distinct from v_ltp_fingerprint then
      perform public.raise_operational_rpc_error('mutation_identity_mismatch', 'This mutation ID belongs to a different LTP decision.', '{}'::jsonb);
    end if;
    return jsonb_build_object(
      'mutation_id', v_mutation_id,
      'organization_id', v_organization_id,
      'entity_type', 'session',
      'entity_id', v_session_id,
      'app_state_version', nullif(v_event_metadata->>'app_state_version', '')::integer,
      'event_id', v_event_id,
      'server_time', timezone('utc', now()),
      'server_duration_ms', nullif(v_event_metadata->>'server_duration_ms', '')::numeric,
      'idempotent', true,
      'changed_rows', coalesce(v_event_metadata->'changed_rows', '{}'::jsonb)
    );
  end if;

  perform pg_advisory_xact_lock(hashtext(v_organization_id || ':hop-session:' || v_session_id));

  select app_state.data, app_state.version
  into v_app_state_data, v_app_state_version
  from public.app_state
  where app_state.id = 'primary'
  for update;

  if v_app_state_data is null then
    perform public.raise_operational_rpc_error('app_state_missing', 'App state is not initialized.', '{}'::jsonb);
  end if;

  if v_expected_version is not null and v_app_state_version <> v_expected_version then
    perform public.raise_operational_rpc_error(
      'app_state_conflict',
      'Remote data changed in another browser. Refreshing latest data.',
      jsonb_build_object('expected_version', v_expected_version, 'actual_version', v_app_state_version)
    );
  end if;

  select sessions.status, sessions.started_at, sessions.ltp_eligible, sessions.play_mode
  into v_current_status, v_current_started_at, v_ltp_eligible, v_play_mode
  from public.sessions
  where sessions.organization_id = v_organization_id
    and sessions.id = v_session_id
  for update;

  if v_current_status is null or v_current_status = 'closed' then
    perform public.raise_operational_rpc_error(
      'session_not_open',
      'The session is no longer open.',
      jsonb_build_object('session_id', v_session_id)
    );
  end if;

  if v_current_started_at is null then
    perform public.raise_operational_rpc_error(
      'invalid_session_timing',
      'The session start time is missing.',
      jsonb_build_object('session_id', v_session_id)
    );
  end if;

  if (v_ltp_eligible and v_play_mode = 'solo'
      and (v_ltp_outcome is null or v_ltp_outcome not in ('won','lost')))
    or (not (v_ltp_eligible and v_play_mode = 'solo') and v_ltp_outcome is not null)
  then
    perform public.raise_operational_rpc_error('invalid_ltp_result', 'Select and save the LTP result before hopping. Refresh an older terminal.', '{}'::jsonb);
  end if;
  v_session := v_session || jsonb_build_object('ltpEligible',v_ltp_eligible,'playMode',v_play_mode,
    'ltpOutcome',v_ltp_outcome,'ltpDiscountApplied',false);

  -- A live timing edit can commit before an older browser snapshot is used to
  -- submit the hop. Preserve the locked normalized start time in compatibility
  -- JSON so stale client state cannot overwrite the authoritative value.
  v_session := jsonb_set(v_session, '{startedAt}', to_jsonb(v_current_started_at), true);

  update public.sessions
  set
    ended_at = nullif(v_session->>'endedAt', '')::timestamptz,
    status = 'closed',
    closed_bill_id = nullif(v_session->>'closedBillId', ''),
    close_disposition = 'hopped',
    close_reason = null,
    ltp_outcome = v_ltp_outcome,
    ltp_discount_applied = false,
    raw_data = v_session,
    updated_at = timezone('utc', now())
  where sessions.organization_id = v_organization_id
    and sessions.id = v_session_id;

  if jsonb_typeof(v_pause_log) = 'object' and v_pause_log_id is not null then
    insert into public.session_pause_logs (
      organization_id,
      id,
      session_id,
      paused_at,
      resumed_at,
      raw_data
    )
    values (
      v_organization_id,
      v_pause_log_id,
      v_session_id,
      nullif(v_pause_log->>'pausedAt', '')::timestamptz,
      nullif(v_pause_log->>'resumedAt', '')::timestamptz,
      v_pause_log
    )
    on conflict (organization_id, id) do update
    set
      resumed_at = excluded.resumed_at,
      raw_data = excluded.raw_data,
      updated_at = timezone('utc', now());
  end if;

  if jsonb_typeof(v_audit_log) = 'object' and v_audit_log_id is not null then
    insert into public.audit_logs (
      organization_id,
      id,
      action,
      entity_type,
      entity_id,
      message,
      audit_at,
      user_id,
      raw_data
    )
    values (
      v_organization_id,
      v_audit_log_id,
      coalesce(nullif(v_audit_log->>'action', ''), 'session_hopped'),
      nullif(v_audit_log->>'entityType', ''),
      nullif(v_audit_log->>'entityId', ''),
      nullif(v_audit_log->>'message', ''),
      nullif(v_audit_log->>'createdAt', '')::timestamptz,
      nullif(v_audit_log->>'userId', ''),
      v_audit_log
    )
    on conflict (organization_id, id) do nothing;
  end if;

  v_next_app_state_data := coalesce(v_app_state_data, '{}'::jsonb);
  v_next_app_state_data := jsonb_set(
    v_next_app_state_data,
    '{sessions}',
    public.patch_app_state_array_by_id(v_next_app_state_data->'sessions', jsonb_build_array(v_session)),
    true
  );
  if jsonb_typeof(v_pause_log) = 'object' and v_pause_log_id is not null then
    v_next_app_state_data := jsonb_set(
      v_next_app_state_data,
      '{sessionPauseLogs}',
      public.patch_app_state_array_by_id(v_next_app_state_data->'sessionPauseLogs', jsonb_build_array(v_pause_log)),
      true
    );
  end if;
  if jsonb_typeof(v_audit_log) = 'object' and v_audit_log_id is not null then
    v_next_app_state_data := jsonb_set(
      v_next_app_state_data,
      '{auditLogs}',
      public.patch_app_state_array_by_id(v_next_app_state_data->'auditLogs', jsonb_build_array(v_audit_log)),
      true
    );
  end if;

  if v_user_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    v_updated_by := v_user_id::uuid;
  end if;

  update public.app_state
  set
    data = v_next_app_state_data,
    version = v_app_state_version + 1,
    updated_at = timezone('utc', now()),
    updated_by = v_updated_by
  where app_state.id = 'primary'
  returning app_state.version into v_next_app_state_version;

  v_server_duration_ms := round((extract(epoch from (clock_timestamp() - v_started_at)) * 1000)::numeric, 3);
  v_changed_rows := jsonb_build_object(
    'sessions', jsonb_build_array(v_session_id),
    'session_pause_logs', case when v_pause_log_id is null then '[]'::jsonb else jsonb_build_array(v_pause_log_id) end,
    'audit_logs', case when v_audit_log_id is null then '[]'::jsonb else jsonb_build_array(v_audit_log_id) end
  );

  insert into public.operational_events (
    organization_id,
    event_type,
    entity_type,
    entity_id,
    created_by,
    metadata
  )
  values (
    v_organization_id,
    'hop_session',
    'session',
    v_session_id,
    v_user_id,
    jsonb_build_object(
      'mutation_id', v_mutation_id,
      'ltp_hop_fingerprint', v_ltp_fingerprint,
      'mutation_kind', v_mutation_kind,
      'app_state_version', v_next_app_state_version,
      'server_duration_ms', v_server_duration_ms,
      'changed_rows', v_changed_rows
    )
  )
  returning id into v_event_id;

  return jsonb_build_object(
    'mutation_id', v_mutation_id,
    'organization_id', v_organization_id,
    'entity_type', 'session',
    'entity_id', v_session_id,
    'app_state_version', v_next_app_state_version,
    'event_id', v_event_id,
    'server_time', timezone('utc', now()),
    'server_duration_ms', v_server_duration_ms,
    'changed_rows', v_changed_rows || jsonb_build_object('operational_events', jsonb_build_array(v_event_id))
  );
end;
$$;
commit;
