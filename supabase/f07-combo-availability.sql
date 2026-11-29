-- Requires f07-combo-definition.sql. Keep the existing application trigger,
-- including its shared row lock, for both legacy and server-owned definitions.
begin;
alter table public.combos add column if not exists availability_owned boolean not null default false;
do $adapter$
declare
  target oid:='public.f07_check_combo_application()'::regprocedure;
  body text;
  definition text;
  anchor text:='  if not definition.definition_owned then return null; end if;';
  guard text:='  if not definition.active or (definition.availability_owned and new.raw_data->''definitionRevision'' is distinct from to_jsonb(definition.definition_revision)) then perform public.raise_operational_rpc_error(''combo_definition_changed'',''Combo availability changed. Refresh before applying.'', ''{}''::jsonb); end if;';
  legacy oid:='public.f07_guard_legacy_combos(text,jsonb,jsonb,text)'::regprocedure;
  old_condition text:='if found and prior.definition_owned then';
  new_condition text:='if found and (prior.definition_owned or prior.availability_owned) then';
begin
  select replace(prosrc,chr(13),''),replace(pg_get_functiondef(oid),chr(13),'')
    into strict body,definition from pg_proc where oid=target and prosecdef;
  if md5(replace(body,guard||chr(10),'')) <> '4fa7b566c5a297430e92ed2fb882cab7' or strpos(body,anchor)=0 then
    raise exception 'Unrecognized F07 application gate';
  end if;
  if strpos(body,guard)=0 then execute replace(definition,anchor,guard||chr(10)||anchor); end if;
  select replace(prosrc,chr(13),''),replace(pg_get_functiondef(oid),chr(13),'')
    into strict body,definition from pg_proc where oid=legacy;
  if md5(replace(body,new_condition,old_condition)) <> 'ff17554cb48de9c1466bfa7463553623' then raise exception 'Unrecognized F07 legacy combo guard'; end if;
  if strpos(body,old_condition)>0 then execute replace(definition,old_condition,new_condition); end if;
end;
$adapter$;

create or replace function public.commit_combo_availability(payload jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  started timestamptz:=clock_timestamp();
  org text:=payload->>'organization_id';
  mid text:=payload->>'mutation_id';
  cid text:=payload->>'entity_id';
  cmd jsonb:=payload->'payload';
  verb text:=cmd->>'action';
  aid text:=cmd->>'audit_log_id';
  actor uuid:=auth.uid();
  fingerprint text:=md5(cmd::text);
  previous public.operational_mutations%rowtype;
  combo_name text;
  current_revision bigint;
  current_active boolean;
  stamp timestamptz;
  audit_action text;
  msg text;
  eid text:='event-'||gen_random_uuid()::text;
  changed jsonb;
  receipt jsonb;
  elapsed numeric;
begin
  if jsonb_typeof(payload) is distinct from 'object' or jsonb_typeof(cmd) is distinct from 'object'
    or payload-array['organization_id','entity_id','entity_type','mutation_kind','mutation_id','user_id','payload']<>'{}'
    or cmd-array['action','expected_revision','audit_log_id']<>'{}'
    or jsonb_typeof(payload->'organization_id') is distinct from 'string' or nullif(trim(org),'') is null
    or jsonb_typeof(payload->'entity_id') is distinct from 'string' or nullif(trim(cid),'') is null
    or jsonb_typeof(payload->'mutation_id') is distinct from 'string' or nullif(trim(mid),'') is null
    or payload->>'entity_type' is distinct from 'combo' or payload->>'mutation_kind' is distinct from 'setComboAvailability'
    or verb is null or verb not in ('archive','restore')
    or jsonb_typeof(cmd->'audit_log_id') is distinct from 'string' or nullif(trim(aid),'') is null
    or jsonb_typeof(cmd->'expected_revision') is distinct from 'number' or cmd->>'expected_revision' !~ '^[0-9]+$'
  then perform public.raise_operational_rpc_error('invalid_payload','Invalid combo availability command.', '{}'::jsonb); end if;
  if actor is null or payload->>'user_id' is distinct from actor::text or public.current_user_has_org_access(org) is not true
    or public.current_user_org_role(org) is distinct from 'admin'
  then perform public.raise_operational_rpc_error('organization_access_denied','Only the signed-in administrator can change combo availability.', '{}'::jsonb); end if;

  perform pg_advisory_xact_lock(hashtextextended(org||chr(31)||mid,0));
  select * into previous from public.operational_mutations where organization_id=org and mutation_id=mid for update;
  if found then
    if row(previous.mutation_kind,previous.entity_type,previous.entity_id,previous.actor_id,previous.request_fingerprint,previous.status)
      is distinct from row('setComboAvailability'::text,'combo'::text,cid,actor,fingerprint,'committed'::text)
    then perform public.raise_operational_rpc_error('mutation_identity_mismatch','This command ID belongs to another request.', '{}'::jsonb); end if;
    return previous.canonical_result||jsonb_build_object('idempotent',true);
  end if;
  if exists(select 1 from public.operational_events where organization_id=org and metadata ? 'mutation_id' and metadata->>'mutation_id'=mid)
  then perform public.raise_operational_rpc_error('mutation_identity_mismatch','This command ID is already in use.', '{}'::jsonb); end if;

  perform pg_advisory_xact_lock(hashtextextended(org||chr(31)||cid,2));
  select name,definition_revision,active into combo_name,current_revision,current_active
    from public.combos where organization_id=org and id=cid for update;
  if not found or current_active<>(verb='archive') or to_jsonb(current_revision)<>cmd->'expected_revision'
  then perform public.raise_operational_rpc_error('combo_definition_changed','Refresh the combo before changing its availability.', '{}'::jsonb); end if;
  stamp:=clock_timestamp();
  update public.combos set active=(verb='restore'),availability_owned=true,updated_at=stamp,
    raw_data=raw_data||jsonb_build_object('active',verb='restore','updatedAt',stamp)
    where organization_id=org and id=cid returning definition_revision into current_revision;

  audit_action:=case when verb='archive' then 'combo_archived' else 'combo_restored' end;
  msg:=case when verb='archive' then 'Archived' else 'Restored' end||' combo '||combo_name||'.';
  insert into public.audit_logs(organization_id,id,action,entity_type,entity_id,message,audit_at,user_id,combo_definition_mutation_id,raw_data)
    values(org,aid,audit_action,'combo',cid,msg,stamp,actor::text,mid,
      jsonb_build_object('id',aid,'action',audit_action,'entityType','combo','entityId',cid,'message',msg,'createdAt',stamp,'userId',actor::text))
    on conflict(organization_id,id) do nothing;
  if not found then perform public.raise_operational_rpc_error('audit_id_conflict','This audit ID is already in use.', '{}'::jsonb); end if;
  changed:=jsonb_build_object('combos',jsonb_build_array(cid),'audit_logs',jsonb_build_array(aid),'operational_events',jsonb_build_array(eid));
  elapsed:=round((extract(epoch from clock_timestamp()-started)*1000)::numeric,3);
  insert into public.operational_events(organization_id,id,event_type,entity_type,entity_id,created_by,metadata)
    values(org,eid,'combo_availability_changed','combo',cid,actor::text,jsonb_build_object('mutation_id',mid,'mutation_kind','setComboAvailability','changed_rows',changed,'server_duration_ms',elapsed));
  receipt:=jsonb_build_object('organization_id',org,'entity_id',cid,'entity_type','combo','mutation_id',mid,'mutation_kind','setComboAvailability',
    'action',verb,'active',verb='restore','definition_revision',current_revision,'event_id',eid,'idempotent',false,
    'changed_rows',changed,'server_time',stamp,'server_duration_ms',elapsed);
  insert into public.operational_mutations(organization_id,mutation_id,mutation_kind,entity_type,entity_id,actor_id,request_fingerprint,status,canonical_result)
    values(org,mid,'setComboAvailability','combo',cid,actor,fingerprint,'committed',receipt);
  return receipt;
end;
$$;
revoke all on function public.commit_combo_availability(jsonb) from public,anon;
grant execute on function public.commit_combo_availability(jsonb) to authenticated;
notify pgrst, 'reload schema';
commit;
