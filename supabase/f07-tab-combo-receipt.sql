-- Issue revisions from the locked row. Other transactions can start earlier
-- and commit later, so transaction-start time alone is not a revision token.
begin;
create or replace function public.f07_set_customer_tab_revision()
returns trigger language plpgsql set search_path=pg_catalog as $$
begin
  new.updated_at:=greatest(clock_timestamp(),old.updated_at+interval '1 microsecond');
  return new;
end;
$$;
revoke all on function public.f07_set_customer_tab_revision() from public,anon,authenticated;
do $guard$
begin
  if (select md5(replace(prosrc,chr(13),'')) from pg_proc where oid='public.set_updated_at()'::regprocedure)
    <> '98c445da624def56331f5e3b2700a76c' then raise exception 'Unrecognized original revision function'; end if;
  if not exists (select 1 from pg_trigger where tgrelid='public.customer_tabs'::regclass
    and tgname='customer_tabs_set_updated_at' and tgtype=19 and tgenabled='O' and tgqual is null
    and tgfoid in ('public.set_updated_at()'::regprocedure,'public.f07_set_customer_tab_revision()'::regprocedure))
  then raise exception 'Unrecognized customer tab revision trigger'; end if;
end;
$guard$;
create or replace trigger customer_tabs_set_updated_at before update on public.customer_tabs
  for each row execute function public.f07_set_customer_tab_revision();

-- Preserve the RPC OID, grants, existing write order, and the receipt shape for
-- already committed historical applications. Both event replay branches verify
-- the stored actor and application before returning any revision evidence.
do $upgrade$
declare
  target oid:='public.apply_customer_tab_combo(jsonb)'::regprocedure;
  body text;
  definition text;
  original constant text:='f6d817793d51e197dd251b25f7300357';
  installed constant text:='14674d09a16ca53b3c0838bba91e6203';
begin
  select replace(prosrc,chr(13),''),replace(pg_get_functiondef(oid),chr(13),'')
    into strict body,definition from pg_proc where oid=target and prosecdef and proconfig=array['search_path=public'];
  if md5(body)=installed then return; end if;
  if md5(body)<>original then raise exception 'Unrecognized Apply Tab Combo RPC'; end if;

  definition:=replace(definition,'  v_tab_status text;', $sql$  v_tab_status text;
  v_line_count integer;
  v_before timestamptz;
  v_after timestamptz;
  v_evidence jsonb := '{}'::jsonb;
  v_event public.operational_events%rowtype;
  v_fingerprint text := md5((payload->'payload')::text);$sql$);
  definition:=replace(definition,'  select operational_events.id, operational_events.metadata
  into v_event_id, v_event_metadata', '  select operational_events.* into v_event');
  definition:=replace(definition,'  if v_event_id is not null then
    return jsonb_build_object(', $sql$  if found then
    if v_event.event_type is distinct from 'apply_customer_tab_combo' or v_event.entity_type is distinct from 'customer_tab'
      or v_event.entity_id is distinct from v_customer_tab_id or v_event.created_by is distinct from v_user_id
      or v_event.metadata->>'combo_application_id' is distinct from v_combo_application_id
      or (v_event.metadata ? 'request_fingerprint' and v_event.metadata->>'request_fingerprint' is distinct from v_fingerprint) then
      perform public.raise_operational_rpc_error('mutation_identity_mismatch','This command ID belongs to another application.', '{}'::jsonb);
    end if;
    v_event_id:=v_event.id;
    v_event_metadata:=v_event.metadata;
    v_evidence:=coalesce(v_event_metadata->'tab_revision_receipt','{}'::jsonb);
    return v_evidence || jsonb_build_object($sql$);
  definition:=replace(definition,'  select customer_tabs.status
  into v_tab_status', '  select customer_tabs.status,customer_tabs.updated_at
  into v_tab_status,v_before');
  definition:=replace(definition,'    and customer_tabs.id = v_customer_tab_id;

  if v_audit_log_id', $sql$    and customer_tabs.id = v_customer_tab_id
  returning customer_tabs.updated_at into strict v_after;

  if v_before is null or not isfinite(v_after) or v_before>=v_after then
    perform public.raise_operational_rpc_error('invalid_tab_revision','Unable to advance the tab revision.', '{}'::jsonb);
  end if;
  v_evidence:=jsonb_build_object('tab_revision_before',v_before,'tab_revision_after',v_after,
    'actor_id',auth.uid(),'combo_application_id',v_combo_application_id);

  if v_audit_log_id$sql$);
  definition:=replace(definition,'''customer_tab_item_ids'', v_customer_tab_item_ids,', $sql$'customer_tab_item_ids', v_customer_tab_item_ids,
      'request_fingerprint',v_fingerprint,
      'tab_revision_receipt',v_evidence,$sql$);
  definition:=replace(definition,'  on conflict (organization_id, customer_tab_id, id) do nothing;', $sql$  on conflict (organization_id, customer_tab_id, id) do nothing;
  get diagnostics v_line_count=row_count;
  if v_line_count<>jsonb_array_length(v_items) then
    perform public.raise_operational_rpc_error('combo_line_conflict','Some combo lines could not be applied.', '{}'::jsonb);
  end if;$sql$);
  definition:=replace(definition,'    on conflict (organization_id, id) do nothing;', $sql$    on conflict (organization_id, id) do nothing;
    if not found then perform public.raise_operational_rpc_error('audit_id_conflict','The combo audit ID is already in use.', '{}'::jsonb); end if;$sql$);
  definition:=replace(definition,E'\n  return jsonb_build_object(',E'\n  return v_evidence || jsonb_build_object(');
  -- Serialize identity checks before the first replay lookup only.
  definition:=replace(definition,$sql$  if v_customer_tab_id is null or v_combo_application_id is null then$sql$,
    $sql$  if auth.uid() is null or auth.uid()::text is distinct from v_user_id then
    perform public.raise_operational_rpc_error('organization_access_denied','The signed-in operator must match this command.', '{}'::jsonb);
  end if;
  if (payload ? 'entity_type' and payload->>'entity_type' is distinct from 'customer_tab')
    or (payload ? 'entity_id' and payload->>'entity_id' is distinct from v_customer_tab_id) then
    perform public.raise_operational_rpc_error('invalid_payload','The combo application target does not match the tab.', '{}'::jsonb);
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_organization_id||chr(31)||v_mutation_id,0));
  if exists(select 1 from public.operational_mutations where organization_id=v_organization_id and mutation_id=v_mutation_id) then
    perform public.raise_operational_rpc_error('mutation_identity_mismatch','This command ID is already in use.', '{}'::jsonb);
  end if;
  if v_customer_tab_id is null or v_combo_application_id is null then$sql$);
  execute definition;
  if (select md5(replace(prosrc,chr(13),'')) from pg_proc where oid=target)<>installed then
    raise exception 'Apply Tab Combo upgrade fingerprint mismatch';
  end if;
end;
$upgrade$;
notify pgrst,'reload schema';
commit;
