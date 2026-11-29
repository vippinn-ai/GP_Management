-- Qualified on both installed legacy admin function variants after f07-one-off-expenses.
begin;
revoke insert, update, delete, truncate on public.expense_templates, public.expense_template_overrides from public, anon, authenticated;

create index if not exists operational_mutations_committed_template_idx
  on public.operational_mutations (organization_id,entity_id)
  where entity_type='expense_template' and status='committed';
alter table public.audit_logs add column if not exists recurring_template_mutation_id text;
create or replace trigger keep_recurring_template_audit before update or delete on public.audit_logs
  for each row when (old.recurring_template_mutation_id is not null) execute function public.f07_keep_expense_audit();

-- Transaction-start timestamps can move backwards or repeat as writers wait for locks.
create or replace function public.f07_set_expense_template_revision()
returns trigger language plpgsql set search_path=pg_catalog as $$
begin
  new.updated_at := greatest(clock_timestamp(),old.updated_at+interval '1 microsecond');
  return new;
end;$$;
revoke all on function public.f07_set_expense_template_revision() from public, anon, authenticated;
do $guard$ begin
  if not exists(select 1 from pg_trigger where tgrelid='public.expense_templates'::regclass and tgname='expense_templates_set_updated_at'
      and tgenabled='O' and tgtype=19 and tgqual is null
      and tgfoid in ('public.set_updated_at()'::regprocedure,'public.f07_set_expense_template_revision()'::regprocedure)) then
    raise exception 'Unrecognized expense template revision trigger';
  end if;
end;$guard$;
create or replace trigger expense_templates_set_updated_at before update on public.expense_templates
  for each row execute function public.f07_set_expense_template_revision();

-- This is also the value used to recognize a compatible activation patch. Preserve
-- the legacy mapper's defaults for sparse template records.
create or replace function public.f07_expense_template_value(t public.expense_templates)
returns jsonb language sql stable set search_path=pg_catalog as $$
 with strings as (
   select jsonb_object_agg(key,value) as fields
   from jsonb_each(case when jsonb_typeof(t.raw_data)='object' then t.raw_data else '{}'::jsonb end)
   where jsonb_typeof(value)='string' and (value#>>'{}') ~ '[^[:space:]]'
 ), value as (
   select fields,trim(t.raw_data->>'amount') as raw_amount from strings
 )
 select jsonb_strip_nulls(jsonb_build_object('id',t.id,'title',coalesce(fields->>'title',t.title),
   'category',coalesce(fields->>'category',t.category,'Miscellaneous'),
   'amount',case when raw_amount ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][+-]?[0-9]+)?$'
     and pg_input_is_valid(raw_amount,'double precision') and pg_input_is_valid(raw_amount,'numeric')
     then raw_amount::numeric else coalesce(t.amount,0) end,'frequency','monthly',
   'startMonth',coalesce(fields->>'startMonth',t.start_month,''),
   'active',case lower(t.raw_data->>'active') when 'true' then true when 'false' then false else t.active end,
   'notes',coalesce(fields->>'notes',case when t.notes ~ '[^[:space:]]' then t.notes end),
   'createdByUserId',coalesce(fields->>'createdByUserId',t.created_by_user_id,''))) from value
$$;
revoke all on function public.f07_expense_template_value(public.expense_templates) from public, anon, authenticated;

-- Share the same per-template lock with legacy edits, activate/delete and monthly overrides.
-- The legacy handler still commits these last two workflows to its original snapshot.
create or replace function public.f07_guard_legacy_templates(org text, actor text, edits jsonb, removed jsonb,
    overrides jsonb, removed_overrides jsonb, audits jsonb)
returns jsonb language plpgsql set search_path=pg_catalog,public as $$
declare
  tid text; patch jsonb; saved public.expense_templates%rowtype; adopted boolean; position integer; prepared jsonb;
begin
  if edits='[]' and removed='[]' and overrides='[]' and removed_overrides='[]' then return edits; end if;
  if auth.uid() is null or actor is distinct from auth.uid()::text or public.current_user_org_role(org) is distinct from 'admin'
     or not exists(select 1 from public.profiles p where p.id=auth.uid() and p.active) then
    perform public.raise_operational_rpc_error('organization_access_denied','Administrator access is required to change recurring expenses.','{}');
  end if;
  for tid in select value->>'id' from jsonb_array_elements(edits)
    union select value from jsonb_array_elements_text(removed)
    union select value->>'templateId' from jsonb_array_elements(overrides)
    union select template_id from public.expense_template_overrides o where o.organization_id=org and removed_overrides ? o.id
    order by 1
  loop
    perform pg_advisory_xact_lock(hashtextextended(org||chr(31)||tid,9));
    select * into saved from public.expense_templates t where t.organization_id=org and t.id=tid for update;
    if exists(select 1 from jsonb_array_elements(overrides) o where o->>'templateId'=tid)
       and (removed ? tid or (saved.id is null and not exists(select 1 from jsonb_array_elements(edits) t where t->>'id'=tid))) then
      perform public.raise_operational_rpc_error('expense_template_changed','The recurring template no longer exists.','{}');
    end if;
    if removed ? tid and exists(select 1 from public.expense_template_overrides o where o.organization_id=org and o.template_id=tid
       and not (removed_overrides ? o.id)) then
      perform public.raise_operational_rpc_error('expense_template_changed','Review the current template overrides before deleting it.','{}');
    end if;
    select exists(select 1 from public.operational_mutations m where m.organization_id=org and m.entity_type='expense_template'
      and m.entity_id=tid and m.status='committed') into adopted;
    if not adopted then continue; end if;
    if removed ? tid and (saved.id is null or not exists(select 1 from jsonb_array_elements(audits) a where
        a->>'entityId'=tid and a->>'action'='expense_template_deleted' and a->>'userId'=actor
        and (a->>'expectedRevision')::timestamptz=saved.updated_at)) then
      perform public.raise_operational_rpc_error('expense_template_changed','Refresh and review the template before deleting it.','{}');
    end if;
    for patch,position in select value,(ordinality-1)::int from jsonb_array_elements(edits) with ordinality where value->>'id'=tid loop
      if saved.id is null or removed ? tid or (patch->>'remoteRevision')::timestamptz is distinct from saved.updated_at
         or (patch-array['active','remoteRevision','remoteOrganizationId']) is distinct from (public.f07_expense_template_value(saved)-'active')
         or jsonb_typeof(patch->'active') is distinct from 'boolean' or (patch->>'active')::boolean=(public.f07_expense_template_value(saved)->>'active')::boolean
         or not exists(select 1 from jsonb_array_elements(audits) a where a->>'entityId'=tid and a->>'userId'=actor and
           a->>'action'=case when (patch->>'active')::boolean then 'expense_template_activated' else 'expense_template_deactivated' end) then
        perform public.raise_operational_rpc_error('expense_template_changed','Refresh and use the current recurring expense template.','{}');
      end if;
      prepared:=(saved.raw_data-array['remoteRevision','remoteOrganizationId'])||(patch-array['remoteRevision','remoteOrganizationId']);
      if saved.created_by_user_id is null and not (saved.raw_data ? 'createdByUserId') then
        prepared:=prepared-'createdByUserId';
      end if;
      edits:=jsonb_set(edits,array[position::text],prepared);
    end loop;
  end loop;
  return edits;
end;$$;
revoke all on function public.f07_guard_legacy_templates(text,text,jsonb,jsonb,jsonb,jsonb,jsonb) from public,anon,authenticated;

do $adapter$
declare
  target oid:='public.commit_admin_data_change(jsonb)'::regprocedure;
  source text; definition text; anchor text:=E'  delete from public.expense_templates\n';
  guard text:='  v_expense_templates := public.f07_guard_legacy_templates(v_organization_id,payload->>''user_id'',v_expense_templates,v_expense_template_ids_to_delete,v_expense_template_overrides,v_expense_template_override_ids_to_delete,v_audit_logs);';
begin
  select replace(prosrc,chr(13),''),replace(pg_get_functiondef(oid),chr(13),'') into strict source,definition from pg_proc where oid=target and prosecdef;
  if md5(replace(source,guard||chr(10),'')) not in ('4adde55492a76fd8e625f1a441e75a4c','15c59b536dae1a48644678261c925692')
      or length(source)-length(replace(source,anchor,''))<>length(anchor) then raise exception 'Unrecognized admin RPC for recurring templates'; end if;
  if strpos(source,guard)=0 then execute replace(definition,anchor,guard||chr(10)||anchor); end if;
end;$adapter$;

create or replace function public.commit_recurring_expense_template(payload jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  started timestamptz:=clock_timestamp(); actor uuid:=auth.uid(); org text:=payload->>'organization_id';
  mid text:=payload->>'mutation_id'; kind text:=payload->>'mutation_kind'; tid text:=payload->>'entity_id';
  cmd jsonb:=payload->'payload'; proposed jsonb:=cmd->'template'; aid text:=cmd->>'audit_log_id';
  prior public.operational_mutations%rowtype; saved public.expense_templates%rowtype;
  revision timestamptz; canonical jsonb; jan text:=cmd->>'january_month'; action text; event_type text;
  audit jsonb; eid text:='event-'||gen_random_uuid()::text; changed jsonb; receipt jsonb; stamp timestamptz; elapsed numeric;
begin
  if jsonb_typeof(payload) is distinct from 'object' or jsonb_typeof(cmd) is distinct from 'object'
    or payload-array['organization_id','user_id','mutation_id','mutation_kind','entity_type','entity_id','payload']<>'{}'
    or payload->>'entity_type' is distinct from 'expense_template'
    or exists(select 1 from unnest(array['organization_id','entity_id','mutation_id']) key where
      jsonb_typeof(payload->key) is distinct from 'string' or nullif(btrim(payload->>key),'') is null)
    or kind is null or kind not in ('createExpenseTemplate','editExpenseTemplate','backfillExpenseTemplate')
    or jsonb_typeof(cmd->'audit_log_id') is distinct from 'string' or nullif(btrim(aid),'') is null then
    perform public.raise_operational_rpc_error('invalid_payload','Invalid recurring expense template command.','{}');
  end if;
  if actor is null or payload->>'user_id' is distinct from actor::text or public.current_user_org_role(org) is distinct from 'admin'
     or not exists(select 1 from public.profiles p where p.id=actor and p.active) then
    perform public.raise_operational_rpc_error('organization_access_denied','Administrator access is required to change recurring expenses.','{}');
  end if;
  if kind='backfillExpenseTemplate' then
    if cmd-array['audit_log_id','expected_revision','january_month']<>'{}' or jan is null or jan !~ '^[0-9]{4}-01$' then
      perform public.raise_operational_rpc_error('invalid_payload','Choose the January month for this template.','{}');
    end if;
  else
    if cmd-array['audit_log_id','template','expected_revision']<>'{}' or (kind='createExpenseTemplate' and cmd ? 'expected_revision')
      or jsonb_typeof(proposed) is distinct from 'object' or proposed-array['title','category','amount','frequency','startMonth','active','notes']<>'{}'
      or jsonb_typeof(proposed->'title') is distinct from 'string' or nullif(btrim(proposed->>'title'),'') is null
      or jsonb_typeof(proposed->'category') is distinct from 'string' or proposed->>'frequency' is distinct from 'monthly'
      or jsonb_typeof(proposed->'amount') is distinct from 'number' or proposed->>'amount' !~ '^[0-9]{1,10}([.][0-9]{1,2})?$'
      or (proposed->>'amount')::numeric<=0 or jsonb_typeof(proposed->'active') is distinct from 'boolean'
      or jsonb_typeof(proposed->'startMonth') is distinct from 'string' or proposed->>'startMonth' !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
      or (proposed ? 'notes' and jsonb_typeof(proposed->'notes') is distinct from 'string') then
      perform public.raise_operational_rpc_error('invalid_payload','Invalid monthly expense template details.','{}');
    end if;
  end if;
  if kind<>'createExpenseTemplate' then
    begin
      if jsonb_typeof(cmd->'expected_revision') is distinct from 'string' or
          cmd->>'expected_revision' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?(Z|[+-][0-9]{2}(:?[0-9]{2})?)$' then raise invalid_datetime_format; end if;
      revision:=(cmd->>'expected_revision')::timestamptz;
    exception when invalid_datetime_format or datetime_field_overflow or invalid_time_zone_displacement_value then
      perform public.raise_operational_rpc_error('invalid_payload','Review the template before changing it.','{}');
    end;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(org||chr(31)||mid,0));
  insert into public.operational_mutations(organization_id,mutation_id,mutation_kind,entity_type,entity_id,actor_id,request_fingerprint,status)
    values(org,mid,kind,'expense_template',tid,actor,md5(cmd::text),'processing') on conflict(organization_id,mutation_id) do nothing;
  select * into strict prior from public.operational_mutations where organization_id=org and mutation_id=mid for update;
  if row(prior.mutation_kind,prior.entity_type,prior.entity_id,prior.actor_id,prior.request_fingerprint)
       is distinct from row(kind,'expense_template'::text,tid,actor,md5(cmd::text)) then
    perform public.raise_operational_rpc_error('mutation_identity_mismatch','This command ID belongs to another request.','{}');
  end if;
  if prior.status='committed' then return prior.canonical_result||jsonb_build_object('idempotent',true); end if;
  if exists(select 1 from public.operational_events e where e.organization_id=org and e.metadata ? 'mutation_id' and e.metadata->>'mutation_id'=mid) then
    perform public.raise_operational_rpc_error('mutation_identity_mismatch','This command ID already has an event.','{}');
  end if;

  perform pg_advisory_xact_lock(hashtextextended(org||chr(31)||tid,9));
  stamp:=clock_timestamp();
  if kind='createExpenseTemplate' then
    if exists(select 1 from public.operational_mutations m where m.organization_id=org and m.entity_type='expense_template'
        and m.entity_id=tid and m.status='committed') then
      perform public.raise_operational_rpc_error('expense_template_changed','This template ID was already used.','{}');
    end if;
    insert into public.expense_templates(organization_id,id,title,category,amount,frequency,start_month,active,notes,created_by_user_id,raw_data)
      values(org,tid,btrim(proposed->>'title'),btrim(proposed->>'category'),(proposed->>'amount')::numeric,'monthly',
        proposed->>'startMonth',(proposed->>'active')::boolean,nullif(btrim(proposed->>'notes'),''),actor::text,
        jsonb_strip_nulls(proposed||jsonb_build_object('id',tid,'title',btrim(proposed->>'title'),'category',btrim(proposed->>'category'),
          'notes',nullif(btrim(proposed->>'notes'),''),'createdByUserId',actor))) on conflict(organization_id,id) do nothing returning * into saved;
    if not found then perform public.raise_operational_rpc_error('expense_template_changed','This template already exists.','{}'); end if;
    action:='expense_template_created';event_type:='create_expense_template';
  else
    select * into saved from public.expense_templates t where t.organization_id=org and t.id=tid for update;
    if not found or saved.updated_at is distinct from revision then
      perform public.raise_operational_rpc_error('expense_template_changed','Refresh and review the latest recurring expense template.','{}');
    end if;
    if kind='editExpenseTemplate' then
      update public.expense_templates t set title=btrim(proposed->>'title'),category=btrim(proposed->>'category'),
        amount=(proposed->>'amount')::numeric,frequency='monthly',start_month=proposed->>'startMonth',active=(proposed->>'active')::boolean,
        notes=nullif(btrim(proposed->>'notes'),''),
        raw_data=(t.raw_data-array['notes','remoteRevision','remoteOrganizationId'])||jsonb_strip_nulls(proposed||
          jsonb_build_object('id',tid,'title',btrim(proposed->>'title'),'category',btrim(proposed->>'category'),
            'notes',nullif(btrim(proposed->>'notes'),'')))
        where t.organization_id=org and t.id=tid returning * into saved;
      action:='expense_template_updated';event_type:='edit_expense_template';
    else
      if (public.f07_expense_template_value(saved)->>'startMonth') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' or jan>=public.f07_expense_template_value(saved)->>'startMonth' then
        perform public.raise_operational_rpc_error('expense_template_changed','January must extend the current template coverage.','{}');
      end if;
      update public.expense_templates t set start_month=jan,raw_data=jsonb_set(t.raw_data,'{startMonth}',to_jsonb(jan))
        where t.organization_id=org and t.id=tid returning * into saved;
      action:='expense_template_backfilled';event_type:='backfill_expense_template';
    end if;
  end if;
  canonical:=public.f07_expense_template_value(saved)||jsonb_build_object('remoteRevision',saved.updated_at,'remoteOrganizationId',org);
  audit:=jsonb_build_object('id',aid,'action',action,'entityType','expense_template','entityId',tid,'userId',actor,'createdAt',stamp,
    'message',case kind when 'createExpenseTemplate' then 'Created monthly template '||saved.title||'.'
      when 'editExpenseTemplate' then 'Updated monthly template '||saved.title||'.' else 'Extended monthly template '||saved.title||' to '||jan||'.' end);
  insert into public.audit_logs(organization_id,id,action,entity_type,entity_id,message,audit_at,user_id,raw_data,recurring_template_mutation_id)
    values(org,aid,action,'expense_template',tid,audit->>'message',stamp,actor::text,audit,mid) on conflict(organization_id,id) do nothing;
  if not found then perform public.raise_operational_rpc_error('audit_id_conflict','This audit ID is already in use.','{}'); end if;
  changed:=jsonb_build_object('expense_templates',jsonb_build_array(tid),'audit_logs',jsonb_build_array(aid),'operational_events',jsonb_build_array(eid));
  elapsed:=round(extract(epoch from clock_timestamp()-started)*1000,3);
  insert into public.operational_events(organization_id,id,event_type,entity_type,entity_id,created_by,metadata)
    values(org,eid,event_type,'expense_template',tid,actor::text,jsonb_build_object('mutation_id',mid,'mutation_kind',kind,'changed_rows',changed,'server_duration_ms',elapsed));
  receipt:=jsonb_build_object('organization_id',org,'actor_id',actor,'mutation_id',mid,'mutation_kind',kind,'entity_type','expense_template','entity_id',tid,
    'template',canonical,'audit_log',audit,'event_id',eid,'server_time',stamp,'server_duration_ms',elapsed,'changed_rows',changed,'idempotent',false);
  update public.operational_mutations set status='committed',canonical_result=receipt,updated_at=clock_timestamp() where organization_id=org and mutation_id=mid;
  return receipt;
end;$$;
revoke all on function public.commit_recurring_expense_template(jsonb) from public,anon;
grant execute on function public.commit_recurring_expense_template(jsonb) to authenticated;
commit;
