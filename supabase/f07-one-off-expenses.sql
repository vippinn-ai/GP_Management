-- Install after the catalog and combo compatibility adapters.
begin;

revoke insert, update, delete, truncate on public.expenses from public, anon, authenticated;

-- The command ledger owns an ID after either creation or deletion. A deleted
-- historical expense can therefore never be resurrected by a stale admin patch.
create index if not exists operational_mutations_committed_expense_idx
  on public.operational_mutations (organization_id, entity_id)
  where entity_type = 'expense' and status = 'committed';

alter table public.audit_logs add column if not exists one_off_expense_mutation_id text;
create or replace function public.f07_keep_expense_audit()
returns trigger language plpgsql set search_path = pg_catalog, public as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from public.organizations where id = old.organization_id) then return old; end if;
  perform public.raise_operational_rpc_error('expense_audit_conflict', 'The original expense audit cannot be overwritten.', '{}'::jsonb);
  return null;
end;
$$;
revoke all on function public.f07_keep_expense_audit() from public, anon, authenticated;
create or replace trigger keep_one_off_expense_audit before update or delete on public.audit_logs
  for each row when (old.one_off_expense_mutation_id is not null) execute function public.f07_keep_expense_audit();

create or replace function public.f07_guard_legacy_expenses(org text, edited jsonb, removed jsonb, claimed_actor text)
returns void language plpgsql set search_path = pg_catalog, public as $$
declare
  expense_id text;
  actor_role public.app_role;
begin
  if edited = '[]'::jsonb and removed = '[]'::jsonb then return; end if;
  actor_role := public.current_user_org_role(org);
  if claimed_actor is distinct from auth.uid()::text or auth.uid() is null or actor_role is null
      or actor_role not in ('admin', 'manager') or (removed <> '[]'::jsonb and actor_role <> 'admin')
      or not exists (select 1 from public.profiles where id = auth.uid() and active) then
    perform public.raise_operational_rpc_error('organization_access_denied', 'Your role cannot make this expense change.', '{}'::jsonb);
  end if;
  if actor_role = 'manager' and exists (select 1 from jsonb_array_elements(edited) item
      where item->>'createdByUserId' is distinct from claimed_actor) then
    perform public.raise_operational_rpc_error('organization_access_denied', 'Expense creation must identify the signed-in operator.', '{}'::jsonb);
  end if;
  for expense_id in select value->>'id' from jsonb_array_elements(edited) where value ? 'id'
    union select value from jsonb_array_elements_text(removed) order by 1
  loop
    perform pg_advisory_xact_lock(hashtextextended(org || chr(31) || expense_id, 7));
    if actor_role = 'manager' and exists (select 1 from public.expenses where organization_id = org and id = expense_id) then
      perform public.raise_operational_rpc_error('organization_access_denied', 'Managers can create a new expense only.', '{}'::jsonb);
    end if;
    if exists (select 1 from public.operational_mutations where organization_id = org and entity_type = 'expense'
        and entity_id = expense_id and status = 'committed') then
      perform public.raise_operational_rpc_error('expense_changed', 'Refresh and use the current expense screen.', '{}'::jsonb);
    end if;
  end loop;
end;
$$;
revoke all on function public.f07_guard_legacy_expenses(text,jsonb,jsonb,text) from public, anon, authenticated;

do $adapter$
declare
  target oid := 'public.commit_admin_data_change(jsonb)'::regprocedure;
  body text; definition text;
  anchor text := E'  delete from public.expenses\n';
  catalog_guard text := '  perform public.f07_guard_legacy_catalog(v_organization_id,v_inventory_items,v_inventory_item_ids_to_delete,payload->>''user_id'',true);';
  combo_guard text := '  perform public.f07_guard_legacy_combos(v_organization_id,v_combos,v_combo_ids_to_delete,payload->>''user_id'');';
  expense_guard text := '  perform public.f07_guard_legacy_expenses(v_organization_id,v_expenses,v_expense_ids_to_delete,payload->>''user_id'');';
begin
  select replace(prosrc,chr(13),''), replace(pg_get_functiondef(oid),chr(13),'') into strict body,definition
    from pg_proc where oid = target and prosecdef;
  if (length(body)-length(replace(body,anchor,''))) <> length(anchor) or
      strpos(body,catalog_guard) = 0 or strpos(body,combo_guard) = 0 or
      md5(replace(replace(replace(body,expense_guard||chr(10),''),combo_guard||chr(10),''),catalog_guard||chr(10),'')) not in
      ('bdb7a830e937eec62dc7314b51dc8476','f8c3f655399ab8ae7c2ecdc05b19bbe2') then
    raise exception 'Unrecognized legacy admin RPC';
  end if;
  if strpos(body,expense_guard) = 0 then execute replace(definition,anchor,expense_guard||chr(10)||anchor); end if;
end;
$adapter$;

create or replace function public.commit_one_off_expense(payload jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  started timestamptz := clock_timestamp();
  org text := payload->>'organization_id';
  mid text := payload->>'mutation_id';
  kind text := payload->>'mutation_kind';
  expense_id text := payload->>'entity_id';
  cmd jsonb := payload->'payload';
  proposed jsonb := cmd->'expense';
  aid text := cmd->>'audit_log_id';
  actor uuid := auth.uid();
  actor_role public.app_role := public.current_user_org_role(org);
  fingerprint text := md5(cmd::text);
  prior public.operational_mutations%rowtype;
  saved public.expenses%rowtype;
  expected_revision timestamptz;
  spent timestamptz;
  mode text := proposed->>'paymentMode';
  amount numeric; cash numeric; upi numeric;
  stamp timestamptz; elapsed numeric;
  canonical jsonb; audit jsonb; action text; message text;
  eid text := 'event-' || gen_random_uuid()::text;
  changed jsonb; receipt jsonb;
begin
  if jsonb_typeof(payload) is distinct from 'object' or jsonb_typeof(cmd) is distinct from 'object'
      or payload - array['organization_id','mutation_id','mutation_kind','entity_type','entity_id','user_id','payload'] <> '{}'
      or jsonb_typeof(payload->'organization_id') is distinct from 'string' or nullif(btrim(org),'') is null
      or jsonb_typeof(payload->'mutation_id') is distinct from 'string' or nullif(btrim(mid),'') is null
      or jsonb_typeof(payload->'entity_id') is distinct from 'string' or nullif(btrim(expense_id),'') is null
      or payload->>'entity_type' is distinct from 'expense' or kind is null or kind not in ('createExpense','deleteExpense')
      or jsonb_typeof(cmd->'audit_log_id') is distinct from 'string' or nullif(btrim(aid),'') is null then
    perform public.raise_operational_rpc_error('invalid_payload','Invalid one-off expense command.', '{}'::jsonb);
  end if;
  if actor is null or payload->>'user_id' is distinct from actor::text or actor_role is null
      or actor_role not in ('admin','manager') or (kind = 'deleteExpense' and actor_role <> 'admin')
      or not exists (select 1 from public.profiles where id = actor and active) then
    perform public.raise_operational_rpc_error('organization_access_denied','Your role cannot make this expense change.', '{}'::jsonb);
  end if;
  if kind = 'createExpense' then
    if cmd - array['expense','audit_log_id'] <> '{}' or jsonb_typeof(proposed) is distinct from 'object'
        or proposed - array['title','category','amount','cashAmount','upiAmount','paymentMode','spentAt','notes'] <> '{}'
        or jsonb_typeof(proposed->'title') is distinct from 'string' or nullif(btrim(proposed->>'title'),'') is null
        or jsonb_typeof(proposed->'category') is distinct from 'string'
        or (proposed ? 'notes' and jsonb_typeof(proposed->'notes') is distinct from 'string')
        or jsonb_typeof(proposed->'spentAt') is distinct from 'string' or mode is null or mode not in ('cash','upi','split')
        or exists (select 1 from unnest(array['amount','cashAmount','upiAmount']) as field
          where jsonb_typeof(proposed->field) is distinct from 'number' or proposed->>field !~ '^[0-9]{1,10}([.][0-9]{1,2})?$') then
      perform public.raise_operational_rpc_error('invalid_payload','Invalid expense details or currency precision.', '{}'::jsonb);
    end if;
    amount := (proposed->>'amount')::numeric; cash := (proposed->>'cashAmount')::numeric; upi := (proposed->>'upiAmount')::numeric;
    if amount <= 0 or amount <> cash + upi or (mode = 'cash' and upi <> 0) or (mode = 'upi' and cash <> 0)
        or (mode = 'split' and (cash <= 0 or upi <= 0)) then
      perform public.raise_operational_rpc_error('invalid_payload','Expense cash and UPI amounts must equal the total.', '{}'::jsonb);
    end if;
  elsif cmd - array['expected_revision','audit_log_id'] <> '{}' or jsonb_typeof(cmd->'expected_revision') is distinct from 'string' then
    perform public.raise_operational_rpc_error('invalid_payload','Review the expense before deleting.', '{}'::jsonb);
  end if;
  begin
    if kind = 'createExpense' then spent := (proposed->>'spentAt')::timestamptz;
    else expected_revision := (cmd->>'expected_revision')::timestamptz; end if;
    if not isfinite(coalesce(spent,expected_revision)) or
        coalesce(proposed->>'spentAt',cmd->>'expected_revision') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?(Z|[+-][0-9]{2}(:?[0-9]{2})?)$' then
      raise invalid_datetime_format;
    end if;
  exception when invalid_datetime_format or datetime_field_overflow or invalid_time_zone_displacement_value then
    perform public.raise_operational_rpc_error('invalid_payload','Invalid expense timestamp.', '{}'::jsonb);
  end;

  perform pg_advisory_xact_lock(hashtextextended(org || chr(31) || mid, 0));
  insert into public.operational_mutations(organization_id,mutation_id,mutation_kind,entity_type,entity_id,actor_id,request_fingerprint,status)
    values(org,mid,kind,'expense',expense_id,actor,fingerprint,'processing') on conflict (organization_id,mutation_id) do nothing;
  select * into strict prior from public.operational_mutations where organization_id = org and mutation_id = mid for update;
  if row(prior.mutation_kind,prior.entity_type,prior.entity_id,prior.actor_id,prior.request_fingerprint)
      is distinct from row(kind,'expense'::text,expense_id,actor,fingerprint) then
    perform public.raise_operational_rpc_error('mutation_identity_mismatch','This mutation ID belongs to another request.', '{}'::jsonb);
  end if;
  if prior.status = 'committed' then return prior.canonical_result || jsonb_build_object('idempotent',true); end if;
  if exists (select 1 from public.operational_events where organization_id = org and metadata ? 'mutation_id' and metadata->>'mutation_id' = mid) then
    perform public.raise_operational_rpc_error('mutation_identity_mismatch','This mutation ID already has an event.', '{}'::jsonb);
  end if;

  perform pg_advisory_xact_lock(hashtextextended(org || chr(31) || expense_id, 7));
  stamp := clock_timestamp();
  if kind = 'createExpense' then
    if exists (select 1 from public.operational_mutations where organization_id = org and entity_type = 'expense'
        and entity_id = expense_id and status = 'committed') then
      perform public.raise_operational_rpc_error('expense_changed','This expense ID has already been used.', '{}'::jsonb);
    end if;
    canonical := proposed || jsonb_build_object('id',expense_id,'title',btrim(proposed->>'title'),'createdByUserId',actor);
    insert into public.expenses(organization_id,id,title,category,amount,payment_mode,cash_amount,upi_amount,spent_at,notes,created_by_user_id,raw_data,updated_at)
      values(org,expense_id,canonical->>'title',canonical->>'category',amount,mode,cash,upi,spent,canonical->>'notes',actor::text,canonical,stamp)
      on conflict (organization_id,id) do nothing returning * into saved;
    if not found then perform public.raise_operational_rpc_error('expense_changed','An expense with this ID already exists.', '{}'::jsonb); end if;
    canonical := canonical || jsonb_build_object('remoteRevision',saved.updated_at);
    action := 'expense_created';
    message := 'Logged ' || upper(mode) || ' expense ' || saved.title || ' for ₹' || saved.amount::text ||
      case when mode = 'split' then ' (Cash ₹' || saved.cash_amount::text || ', UPI ₹' || saved.upi_amount::text || ')' else '' end || '.';
  else
    delete from public.expenses where organization_id = org and id = expense_id and updated_at = expected_revision returning * into saved;
    if not found then perform public.raise_operational_rpc_error('expense_changed','The expense changed or was removed. Review the latest expenses.', '{}'::jsonb); end if;
    action := 'expense_deleted';
    message := 'Removed expense ' || saved.title || '.';
  end if;

  audit := jsonb_build_object('id',aid,'action',action,'entityType','expense','entityId',expense_id,'message',message,'createdAt',stamp,'userId',actor);
  insert into public.audit_logs(organization_id,id,action,entity_type,entity_id,message,audit_at,user_id,raw_data,one_off_expense_mutation_id)
    values(org,aid,action,'expense',expense_id,message,stamp,actor::text,audit,mid) on conflict (organization_id,id) do nothing;
  if not found then perform public.raise_operational_rpc_error('audit_id_conflict','This audit ID is already in use.', '{}'::jsonb); end if;
  changed := jsonb_build_object('expenses',jsonb_build_array(expense_id),'audit_logs',jsonb_build_array(aid),'operational_events',jsonb_build_array(eid));
  elapsed := round(extract(epoch from clock_timestamp()-started)*1000,3);
  insert into public.operational_events(organization_id,id,event_type,entity_type,entity_id,created_by,metadata)
    values(org,eid,case when kind='createExpense' then 'create_one_off_expense' else 'delete_one_off_expense' end,
      'expense',expense_id,actor::text,jsonb_build_object('mutation_id',mid,'mutation_kind',kind,'changed_rows',changed,'server_duration_ms',elapsed));
  receipt := jsonb_build_object('organization_id',org,'actor_id',actor,'mutation_id',mid,'mutation_kind',kind,'entity_type','expense','entity_id',expense_id,
    'expense',canonical,'audit_log',audit,'event_id',eid,'server_time',stamp,'server_duration_ms',elapsed,'changed_rows',changed,'idempotent',false);
  update public.operational_mutations set status='committed',canonical_result=receipt,updated_at=clock_timestamp() where organization_id=org and mutation_id=mid;
  return receipt;
end;
$$;
revoke all on function public.commit_one_off_expense(jsonb) from public, anon;
grant execute on function public.commit_one_off_expense(jsonb) to authenticated;
commit;
