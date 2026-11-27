-- F07 normalized game hop. The legacy endpoint remains available during staged adoption.
begin;
create table if not exists public.operational_mutations (
  organization_id text not null references public.organizations (id) on delete cascade,
  mutation_id text not null,
  mutation_kind text not null,
  entity_type text not null,
  entity_id text not null,
  actor_id uuid not null,
  request_fingerprint text not null,
  status text not null check (status in ('processing', 'committed')),
  canonical_result jsonb,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  primary key (organization_id, mutation_id)
);

create index if not exists operational_mutations_org_created_idx
  on public.operational_mutations (organization_id, created_at desc, mutation_id desc);

alter table public.operational_mutations enable row level security;
revoke all on table public.operational_mutations from public;
revoke all on table public.operational_mutations from anon;
revoke all on table public.operational_mutations from authenticated;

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
    or exists (select 1 from jsonb_object_keys(case when jsonb_typeof(payload->'payload')='object' then payload->'payload' else '{}'::jsonb end) key where key not in ('effective_ended_at','audit_log_id','expected_revision'))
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

  v_request_fingerprint := md5(jsonb_build_object(
    'kind', v_mutation_kind, 'entity_type', v_entity_type, 'entity_id', v_entity_id,
    'expected_revision', v_expected_revision, 'effective_ended_at', v_effective_end, 'audit_log_id', v_audit_log_id
  )::text);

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
    raw_data = jsonb_set(jsonb_set(jsonb_set(jsonb_set(jsonb_set(
      jsonb_set(coalesce(v_session.raw_data, '{}'::jsonb), '{startedAt}', to_jsonb(v_session.started_at), true),
      '{endedAt}', to_jsonb(v_effective_end), true),
      '{status}', '"closed"'::jsonb, true),
      '{closedBillId}', 'null'::jsonb, true),
      '{closeDisposition}', '"hopped"'::jsonb, true),
      '{closeReason}', 'null'::jsonb, true),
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

revoke all on function public.commit_game_hop(jsonb) from public, anon;
grant execute on function public.commit_game_hop(jsonb) to authenticated;
-- Older checkout writers accept a client-supplied session status. A committed
-- hop stays closed for its lifetime, including after its bill is issued.
create or replace function public.protect_committed_game_hop()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (
    select 1 from public.operational_mutations
    where organization_id = old.organization_id and entity_type = 'session'
      and entity_id = old.id and mutation_kind = 'hopSession' and status = 'committed'
  ) then
    perform public.raise_operational_rpc_error('session_not_open', 'A committed game hop cannot be reopened.', '{}'::jsonb);
  end if;
  return new;
end;
$$;

revoke all on function public.protect_committed_game_hop() from public, anon, authenticated;
drop trigger if exists protect_committed_game_hop on public.sessions;
create trigger protect_committed_game_hop before update on public.sessions
for each row when (old.status = 'closed' and new.status is distinct from old.status)
execute function public.protect_committed_game_hop();
commit;
