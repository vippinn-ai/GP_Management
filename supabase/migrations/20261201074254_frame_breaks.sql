-- F02: informational frame allocations. Install SQL before the compatible UI.
-- No financial table, game-pricing function or bill validator is changed.
begin;
alter table public.sessions add column if not exists frame_state jsonb;

-- Hosted normalized tables historically granted direct DML to API roles. These
-- two records are now command-owned: direct writes could bypass frame revision,
-- audit and lifecycle checks. Preserve SELECT and all definer-RPC execute grants.
-- TRUNCATE is not subject to RLS. Clear column grants too: a table REVOKE alone
-- does not remove an existing column-level INSERT/UPDATE privilege.
revoke insert,update,delete,truncate on public.sessions,public.session_pause_logs from public,anon,authenticated;
do $frame_acl$
declare target regclass; columns text;
begin
  foreach target in array array['public.sessions'::regclass,'public.session_pause_logs'::regclass] loop
    select string_agg(quote_ident(attname),',' order by attnum) into columns
      from pg_attribute where attrelid=target and attnum>0 and not attisdropped;
    execute format('revoke insert (%s),update (%s) on %s from public,anon,authenticated',columns,columns,target);
  end loop;
end $frame_acl$;

-- Protect every existing resume/checkout/hop/reject path, including older tills.
create or replace function public.f02_frame_lifecycle_guard() returns trigger
language plpgsql set search_path=public as $$
declare resumed timestamptz;
begin
  if old.frame_state->'pending' is not null and old.frame_state->'pending' <> 'null'::jsonb
    and new.status is distinct from old.status then
    perform public.raise_operational_rpc_error('frame_pending','Save the pending frame before resuming or closing this session.','{}'::jsonb);
  end if;
  if old.status='paused' and new.status='active' and (old.frame_state->>'awaitingResume')::boolean is true then
    if exists(select 1 from public.session_pause_logs where organization_id=old.organization_id and session_id=old.id and resumed_at is null) then
      perform public.raise_operational_rpc_error('invalid_pause_state','Resume the current frame pause first.','{}');
    end if;
    select resumed_at into resumed from public.session_pause_logs
      where organization_id=old.organization_id and session_id=old.id and id='frame-pause-'||(old.frame_state#>>'{frames,-1,id}');
    if resumed is null then
      perform public.raise_operational_rpc_error('invalid_pause_state','The frame resume time is missing.','{}'::jsonb);
    end if;
    new.frame_state:=jsonb_set(jsonb_set(old.frame_state,'{currentStartedAt}',to_jsonb(resumed)), '{awaitingResume}','false');
  end if;
  return new;
end $$;
revoke all on function public.f02_frame_lifecycle_guard() from public,anon,authenticated;
drop trigger if exists f02_frame_lifecycle_guard on public.sessions;
create trigger f02_frame_lifecycle_guard before update on public.sessions
for each row execute function public.f02_frame_lifecycle_guard();

-- Frame allocation edits must never be translated into edits of real pause boundaries.
create or replace function public.f02_frame_pause_guard() returns trigger
language plpgsql set search_path=public as $$
begin
  if old.id like 'frame-pause-%' then
    if TG_OP='DELETE' then
      perform public.raise_operational_rpc_error('frame_pause_protected','Frame pauses cannot be deleted. Edit the frame allocation instead.','{}');
    elsif new.paused_at is distinct from old.paused_at or
      (old.resumed_at is not null and new.resumed_at is distinct from old.resumed_at) or
      (new.resumed_at is not null and new.resumed_at<old.paused_at) then
      perform public.raise_operational_rpc_error('frame_pause_protected','Frame pause boundaries cannot be edited.','{}');
    end if;
  end if;
  if TG_OP='DELETE' then return old; end if;
  return new;
end $$;
revoke all on function public.f02_frame_pause_guard() from public,anon,authenticated;
drop trigger if exists f02_frame_pause_guard on public.session_pause_logs;
create trigger f02_frame_pause_guard before update or delete on public.session_pause_logs
for each row execute function public.f02_frame_pause_guard();

-- The maintenance RPC must not masquerade as the initial resume of a frame pause.
-- Patch the installed definition narrowly and fail closed on unfamiliar input.
do $patch$
declare original text; guard text := $guard$begin
  -- F02 protected frame pause
  if coalesce(payload#>>'{payload,pauseLog,id}','') like 'frame-pause-%' then
    perform public.raise_operational_rpc_error('frame_pause_protected','Frame pauses are fixed. Edit the frame allocation instead.','{}');
  end if;
$guard$;
begin
  select replace(pg_get_functiondef('public.edit_pause_log(jsonb)'::regprocedure),chr(13),'') into original;
  if strpos(original,'-- F02 protected frame pause')=0 then
    if strpos(original,E'begin\n')=0 then raise exception 'Unrecognized edit_pause_log prerequisite'; end if;
    original:=overlay(original placing guard from strpos(original,E'begin\n') for length(E'begin\n'));
    execute original;
  end if;
end $patch$;

create or replace function public.commit_session_frame(payload jsonb) returns jsonb
language plpgsql security definer set search_path=public as $$
declare
  org text:=payload->>'organization_id'; actor text:=payload->>'user_id'; mid text:=payload->>'mutation_id';
  sid text:=payload->>'entity_id'; cmd jsonb:=payload->'payload'; action text:=cmd->>'action';
  fid text:=cmd->>'frameId'; at_time timestamptz:=(cmd->>'at')::timestamptz;
  fingerprint text:=encode(sha256(convert_to(cmd::text,'UTF8')),'hex'); prior public.operational_events%rowtype;
  s public.sessions%rowtype; state jsonb; frame jsonb; frames jsonb; rate numeric:=0; minutes numeric;
  duration numeric; name text; start_at timestamptz; local_minute integer; after_revision timestamptz;
  pause_id text:='frame-pause-'||fid; event_id text:=gen_random_uuid()::text; audit_id text:='frame-audit-'||mid;
  receipt jsonb; changed jsonb; idx integer;
begin
  if auth.uid() is null or auth.uid()::text is distinct from actor or public.current_user_has_org_access(org) is not true
    or coalesce(public.current_user_org_role(org)::text,'') not in ('admin','manager','receptionist') then
    perform public.raise_operational_rpc_error('organization_access_denied','This session is unavailable.','{}');
  end if;
  if payload->>'mutation_kind' is distinct from 'frameSession' or payload->>'entity_type' is distinct from 'session'
    or cmd->>'sessionId' is distinct from sid or nullif(sid,'') is null or mid is null or length(mid)>128
    or fid is null or fid !~ '^[A-Za-z0-9_-]{1,128}$' or action not in ('begin','save','remove') or action is null
    or at_time is null then
    perform public.raise_operational_rpc_error('invalid_payload','Invalid frame action.','{}');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(org||chr(31)||mid,0));
  select * into prior from public.operational_events where organization_id=org and metadata->>'mutation_id'=mid;
  if found then
    if prior.event_type is distinct from 'session_frame' or prior.created_by is distinct from actor or prior.entity_id is distinct from sid
      or prior.metadata->>'request_digest' is distinct from fingerprint then
      perform public.raise_operational_rpc_error('mutation_identity_mismatch','This action ID is already in use.','{}');
    end if;
    return prior.metadata->'receipt'||jsonb_build_object('idempotent',true);
  end if;
  if exists(select 1 from public.operational_mutations where organization_id=org and mutation_id=mid) then
    perform public.raise_operational_rpc_error('mutation_identity_mismatch','This action ID is already in use.','{}');
  end if;
  select * into s from public.sessions where organization_id=org and id=sid for update;
  if not found or s.status not in ('active','paused') or s.mode<>'timed' or s.play_mode<>'group' then
    perform public.raise_operational_rpc_error('session_not_open','Frame breaks require an open Group game.','{}');
  end if;
  if s.updated_at is distinct from (cmd->>'expectedRevision')::timestamptz then
    perform public.raise_operational_rpc_error('session_revision_conflict','Refresh the session before changing frames.','{}');
  end if;
  -- Existing frames remain editable if the station is subsequently disabled.
  if action='begin' and not exists(select 1 from public.stations where organization_id=org and id=s.station_id
    and mode='timed' and raw_data->'frameBreakEnabled'='true'::jsonb) then
    perform public.raise_operational_rpc_error('frame_not_enabled','Enable frame breaks on this snooker/pool station.','{}');
  end if;
  state:=coalesce(s.frame_state,jsonb_build_object('currentStartedAt',s.started_at,'frames','[]'::jsonb));
  if action='begin' then
    if s.status<>'active' or state->'pending' is not null or coalesce((state->>'awaitingResume')::boolean,false)
      or cmd->'participantsConfirmed' is distinct from 'true'::jsonb then
      perform public.raise_operational_rpc_error('frame_pending','Confirm two or more players and finish the previous frame.','{}');
    end if;
    if jsonb_array_length(state->'frames')>=500 then perform public.raise_operational_rpc_error('invalid_payload','This session has reached 500 frames.','{}'); end if;
    if exists(select 1 from jsonb_array_elements(state->'frames') f where f->>'id'=fid) then
      perform public.raise_operational_rpc_error('invalid_payload','Frame identity already exists.','{}'); end if;
    start_at:=(state->>'currentStartedAt')::timestamptz;
    if start_at is null or at_time<start_at or at_time>clock_timestamp()+interval '5 seconds' or at_time<clock_timestamp()-interval '5 minutes' then
      perform public.raise_operational_rpc_error('invalid_payload','Refresh and tap Frame break again; the captured time is stale.','{}'); end if;
    perform 1 from public.session_pause_logs where organization_id=org and session_id=sid order by id for update;
    if exists(select 1 from public.session_pause_logs where organization_id=org and session_id=sid and resumed_at is null) then
      perform public.raise_operational_rpc_error('invalid_pause_state','The session has an open pause.','{}'); end if;
    select coalesce(sum(extract(epoch from upper(r)-lower(r))/60),0) into minutes
    from unnest(tstzmultirange(tstzrange(start_at,at_time,'[)')) - coalesce((select range_agg(tstzrange(greatest(paused_at,start_at),least(resumed_at,at_time),'[)'))
      from public.session_pause_logs where organization_id=org and session_id=sid and paused_at<at_time and resumed_at>start_at),'{}'::tstzmultirange)) r;
    local_minute:=extract(hour from s.started_at at time zone 'Asia/Kolkata')::integer*60 + extract(minute from s.started_at at time zone 'Asia/Kolkata')::integer;
    select coalesce((r->>'hourlyRate')::numeric,0) into rate from jsonb_array_elements(s.pricing_snapshot) r
      where (r->>'startMinute')::integer=(r->>'endMinute')::integer
      or ((r->>'startMinute')::integer<(r->>'endMinute')::integer and local_minute>=(r->>'startMinute')::integer and local_minute<(r->>'endMinute')::integer)
      or ((r->>'startMinute')::integer>(r->>'endMinute')::integer and (local_minute>=(r->>'startMinute')::integer or local_minute<(r->>'endMinute')::integer)) limit 1;
    rate:=coalesce(rate,0);
    frame:=jsonb_build_object('id',fid,'startedAt',start_at,'endedAt',at_time,'measuredMinutes',minutes,'durationMinutes',minutes,'loser','','hourlyRate',rate,'amount',round(minutes*rate/60,2));
    state:=state||jsonb_build_object('pending',frame);
    insert into public.session_pause_logs(organization_id,id,session_id,paused_at,raw_data)
      values(org,pause_id,sid,at_time,jsonb_build_object('id',pause_id,'sessionId',sid,'pausedAt',at_time));
    update public.sessions set status='paused',pause_log_ids=coalesce(pause_log_ids,'[]')||jsonb_build_array(pause_id),
      raw_data=coalesce(raw_data,'{}')||jsonb_build_object('status','paused','pauseLogIds',coalesce(pause_log_ids,'[]')||jsonb_build_array(pause_id))
      where organization_id=org and id=sid;
  else
    if s.status<>'paused' then perform public.raise_operational_rpc_error('invalid_pause_state','Pause the game before changing frames.','{}'); end if;
    frames:=state->'frames';
    if state#>>'{pending,id}'=fid then frame:=state->'pending'; idx:=null;
    else select value,ordinality::integer-1 into frame,idx from jsonb_array_elements(frames) with ordinality
      where value->>'id'=fid and coalesce((value->>'removed')::boolean,false)=false; end if;
    if frame is null then perform public.raise_operational_rpc_error('invalid_payload','Frame not found.','{}'); end if;
    if action='remove' then
      if idx is null then perform public.raise_operational_rpc_error('frame_pending','Save the pending frame first.','{}'); end if;
      frame:=frame||'{"removed":true}'::jsonb;
    else
      name:=btrim(cmd->>'loser'); duration:=(cmd->>'durationMinutes')::numeric;
      if name is null or length(name)=0 or length(name)>100 or name ~ '[[:cntrl:]]' or duration is null or duration<=0 or duration>10080 then
        perform public.raise_operational_rpc_error('invalid_payload','Enter a loser name and valid duration in minutes.','{}'); end if;
      frame:=frame||jsonb_build_object('loser',name,'durationMinutes',duration,'amount',round(duration*(frame->>'hourlyRate')::numeric/60,2));
    end if;
    if idx is null then state:=(state-'pending')||jsonb_build_object('frames',frames||jsonb_build_array(frame),'awaitingResume',true);
    else state:=jsonb_set(state,array['frames',idx::text],frame); end if;
  end if;
  update public.sessions set frame_state=state,updated_at=greatest(clock_timestamp(),s.updated_at+interval '1 microsecond')
    where organization_id=org and id=sid returning updated_at into after_revision;
  insert into public.audit_logs(organization_id,id,action,entity_type,entity_id,message,audit_at,user_id,raw_data)
    values(org,audit_id,'session_frame_'||action,'session',sid,'Frame '||action,clock_timestamp(),actor,
      jsonb_build_object('before',s.frame_state,'after',state,'frameId',fid));
  changed:=jsonb_build_object('sessions',jsonb_build_array(sid),'session_pause_logs',case when action='begin' then jsonb_build_array(pause_id) else '[]'::jsonb end,
    'audit_logs',jsonb_build_array(audit_id),'operational_events',jsonb_build_array(event_id));
  receipt:=jsonb_build_object('mutation_kind','frameSession','mutation_id',mid,'organization_id',org,'entity_type','session','entity_id',sid,
    'actor_id',actor,'event_id',event_id,'frame_id',fid,'session_revision_before',s.updated_at,'session_revision_after',after_revision,'changed_rows',changed,'server_time',clock_timestamp());
  insert into public.operational_events(organization_id,id,event_type,entity_type,entity_id,created_by,metadata)
    values(org,event_id,'session_frame','session',sid,actor,jsonb_build_object('mutation_id',mid,'mutation_kind','frameSession','request_digest',fingerprint,'changed_rows',changed,'receipt',receipt));
  return receipt;
end $$;
revoke all on function public.commit_session_frame(jsonb) from public,anon,service_role;
grant execute on function public.commit_session_frame(jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
