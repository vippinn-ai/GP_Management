-- Local candidate. Run after the dedicated hop and rejection RPCs.
-- Historical rows have no authenticated creator evidence. Null means manager review.
begin;
-- Browser clients may read membership and order history. Only authorized
-- server functions may change grants, accounting rows or receipt evidence.
revoke insert, update, delete, truncate on public.organization_members, public.profiles,
  public.operational_events, public.audit_logs, public.bills, public.payments, public.bill_lines,
  public.bill_discounts, public.bill_line_discounts, public.stock_movements, public.customers,
  public.inventory_items, public.combos, public.combo_station_targets, public.combo_fixed_items,
  public.combo_choice_groups, public.combo_choice_options, public.operational_mutations
  from public,anon,authenticated;
alter table public.sessions add column if not exists order_owner uuid;
alter table public.customer_tabs add column if not exists order_owner uuid;

-- Check new evidence only. AFTER INSERT avoids treating an ignored duplicate
-- on an idempotent replay as a newly authored row.
create or replace function public.f131_check_actor()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  actor text := auth.uid()::text;
  record_data jsonb := to_jsonb(new);
begin
  -- Maintenance outside an authenticated browser has separate DB privileges.
  if actor is null then return new; end if;
  if (record_data->>tg_argv[0]) is distinct from actor
      or coalesce(record_data#>>'{raw_data,userId}', actor) <> actor
      or public.current_user_org_role(new.organization_id) is null
      or not exists(select 1 from public.profiles where id=auth.uid() and active) then
    raise exception 'Activity must match the signed-in venue operator' using errcode='42501';
  end if;
  return new;
end $$;
revoke all on function public.f131_check_actor() from public,anon,authenticated;

do $$
declare tbl text;
begin
  foreach tbl in array array['audit_logs','operational_events','stock_movements'] loop
    execute format('drop trigger if exists f131_actor on public.%I',tbl);
    execute format('create trigger f131_actor after insert on public.%I for each row execute function public.f131_check_actor(%L)',
      tbl,case when tbl='operational_events' then 'created_by' else 'user_id' end);
  end loop;
end $$;

create or replace function public.f131_order_guard()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  actor uuid := auth.uid();
  org text := case when tg_op='DELETE' then old.organization_id else new.organization_id end;
  role_name public.app_role := public.current_user_org_role(org);
  elevated boolean := coalesce(role_name in ('admin','manager'),false);
  child_id text;
  assigned uuid;
  source_id text;
  source_owner uuid;
  inherited boolean := false;
begin
  if actor is null or role_name is null or not exists(select 1 from public.profiles where id=actor and active) then
    raise exception 'Active venue membership required' using errcode='42501';
  end if;
  if tg_op='UPDATE' and old.organization_id is distinct from org then
    raise exception 'Cannot move an order between venues' using errcode='42501';
  end if;
  if tg_table_name in ('sessions','customer_tabs') then
    if tg_op='INSERT' then
      assigned := actor;
    else
      assigned := old.order_owner;
      if not elevated and assigned is distinct from actor then
        raise exception 'Order belongs to another cashier or requires manager assignment' using errcode='42501';
      end if;
      if tg_op='DELETE' then return old; end if;
      if old.id is distinct from new.id then raise exception 'Cannot rename order'; end if;
      if new.order_owner is distinct from assigned then
        if not elevated or new.order_owner is null then raise exception 'Manager transfer required' using errcode='42501'; end if;
        assigned := new.order_owner;
      end if;
    end if;
    -- Source orders must belong to the same operator. A manager starting a
    -- continuation on behalf of a cashier preserves that cashier's ownership.
    if tg_op='INSERT' or new.continued_from_session_ids is distinct from old.continued_from_session_ids then
      for source_id in select jsonb_array_elements_text(coalesce(nullif(new.continued_from_session_ids,'null'), '[]')) order by 1 loop
        select order_owner into source_owner from public.sessions
          where organization_id=org and id=source_id for update;
        if source_owner is null then raise exception 'Unassigned continuation requires manager review' using errcode='42501'; end if;
        if tg_op='INSERT' and elevated and not inherited then assigned := source_owner; inherited := true; end if;
        if source_owner is distinct from assigned then raise exception 'Transfer the source order first' using errcode='42501'; end if;
      end loop;
    end if;
    new.order_owner := assigned;
    return new;
  end if;
  -- Lock the current parent so a transfer and a child write cannot cross.
  child_id := (case when tg_op='DELETE' then to_jsonb(old) else to_jsonb(new) end)->>tg_argv[0];
  if tg_op='UPDATE' and child_id is distinct from (to_jsonb(old)->>tg_argv[0]) then
    raise exception 'Cannot reparent an order line' using errcode='42501';
  end if;
  if tg_argv[0]='session_id' then
    select order_owner into assigned from public.sessions where organization_id=org and id=child_id for update;
  else
    select order_owner into assigned from public.customer_tabs where organization_id=org and id=child_id for update;
  end if;
  if not found or (not elevated and assigned is distinct from actor) then
    raise exception 'Order line requires its cashier or a manager' using errcode='42501';
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
revoke all on function public.f131_order_guard() from public, anon, authenticated;

do $$
declare tbl text;
begin
  foreach tbl in array array['sessions','customer_tabs','session_pause_logs','session_items',
    'session_combo_applications','customer_tab_items','customer_tab_combo_applications'] loop
    execute format('revoke insert,update,delete,truncate on public.%I from public, anon, authenticated',tbl);
    execute format('drop trigger if exists f131_guard on public.%I',tbl);
    execute format('create trigger f131_guard before insert or update or delete on public.%I for each row execute function public.f131_order_guard(%L)',
      tbl,case when tbl like 'customer_tab%' then 'customer_tab_id' else 'session_id' end);
  end loop;
end $$;

create or replace function public.transfer_order(payload jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog, public as $$
declare
  org text := payload->>'organization_id';
  actor uuid := auth.uid();
  recipient uuid := (payload->>'recipient')::uuid;
  kind text := payload->>'entity_type';
  target text := payload->>'entity_id';
  cmd text := nullif(payload->>'mutation_id','');
  expected timestamptz := (payload->>'expected_revision')::timestamptz;
  prev public.operational_mutations%rowtype;
  prior uuid;
  revision timestamptz;
  sources jsonb;
  ids jsonb;
  changes jsonb;
  result jsonb;
  audit text := gen_random_uuid()::text;
  note text;
  fp text := md5(payload::text);
begin
  if actor is null or coalesce(public.current_user_org_role(org)::text,'') not in ('admin','manager')
    or not exists(select 1 from public.profiles where id=actor and active)
    then raise exception 'Only a manager or admin may transfer' using errcode='42501'; end if;
  if cmd is null or expected is null or target is null or coalesce(kind,'') not in ('session','customer_tab') then
    raise exception 'Incomplete transfer'; end if;
  perform pg_advisory_xact_lock(hashtextextended(org || chr(31) || cmd,0));
  select * into prev from public.operational_mutations where organization_id=org and mutation_id=cmd;
  if found then
    if prev.actor_id<>actor or prev.mutation_kind<>'transferOrder' or prev.request_fingerprint<>fp or prev.status<>'committed'
      then raise exception 'Transfer identity mismatch'; end if;
    return prev.canonical_result;
  end if;
  perform 1 from public.organization_members m join public.profiles p on p.id=m.user_id
    where m.organization_id=org and m.user_id=recipient and m.active and p.active and m.role='receptionist' for share;
  if not found then raise exception 'Choose an active receptionist at this venue'; end if;
  if kind='session' then
    select order_owner,updated_at,continued_from_session_ids into prior,revision,sources from public.sessions
      where organization_id=org and id=target and (status in ('active','paused') or (status='closed' and close_disposition='hopped')) and closed_bill_id is null for update;
  else
    select order_owner,updated_at,continued_from_session_ids into prior,revision,sources from public.customer_tabs
      where organization_id=org and id=target and status='open' and closed_bill_id is null for update;
  end if;
  if revision is distinct from expected then raise exception 'Order changed. Refresh before transferring.'; end if;
  if recipient=prior then raise exception 'Already assigned'; end if;
  -- Include every linked unbilled game, once, even for multi-hop chains.
  with recursive chain(id) as (
    select jsonb_array_elements_text(coalesce(nullif(sources,'null'),'[]'))
    union
    select jsonb_array_elements_text(coalesce(nullif(s.continued_from_session_ids,'null'),'[]'))
      from public.sessions s join chain c on s.id=c.id where s.organization_id=org
  ) select coalesce(jsonb_agg(id order by id),'[]') into ids from chain;
  if jsonb_array_length(ids)>0 then
    perform 1 from public.sessions where organization_id=org and id in (select jsonb_array_elements_text(ids))
      order by id for update;
    if (select count(*) from public.sessions where organization_id=org and id in (select jsonb_array_elements_text(ids))
      and status='closed' and close_disposition='hopped' and closed_bill_id is null and order_owner is not distinct from prior)
      <>jsonb_array_length(ids) then raise exception 'Review inconsistent hop ownership'; end if;
  end if;
  if kind='session' then ids := ids || jsonb_build_array(target);
  end if;
  -- A released hop can stand on its own between games. Never split a live
  -- chain, including historical data with more than one consumer.
  if jsonb_array_length(ids)>0 and (exists(
    select 1 from public.sessions s where s.organization_id=org and not (ids ? s.id)
      and not (s.status='closed' and s.close_disposition is not distinct from 'rejected' and s.closed_bill_id is null)
      and s.continued_from_session_ids ?| array(select jsonb_array_elements_text(ids))
  ) or exists(
    select 1 from public.customer_tabs t where t.organization_id=org and not (kind='customer_tab' and t.id=target)
      and not (t.status='closed' and t.close_disposition is not distinct from 'rejected' and t.closed_bill_id is null)
      and t.continued_from_session_ids ?| array(select jsonb_array_elements_text(ids))
  )) then raise exception 'Transfer the linked order together'; end if;
  if kind='customer_tab' then update public.customer_tabs set order_owner=recipient where organization_id=org and id=target; end if;
  update public.sessions set order_owner=recipient where organization_id=org and id in (select jsonb_array_elements_text(ids));
  changes := jsonb_build_object('sessions',ids,'customer_tabs',case when kind='customer_tab' then jsonb_build_array(target) else '[]'::jsonb end,
    'audit_logs',jsonb_build_array(audit));
  note := format('Order transferred from %s to %s',coalesce(prior::text,'unassigned'),recipient);
  insert into public.audit_logs(organization_id,id,action,entity_type,entity_id,user_id,audit_at,message,raw_data)
    values(org,audit,'order_transferred',kind,target,actor::text,clock_timestamp(),note,
      jsonb_build_object('previousOwner',prior,'newOwner',recipient,'includedSessions',ids));
  insert into public.operational_events(organization_id,event_type,entity_type,entity_id,created_by,metadata)
    values(org,'order_transferred',kind,target,actor::text,jsonb_build_object('mutation_id',cmd,'changed_rows',changes));
  result := jsonb_build_object('mutation_id',cmd,'entity_id',target,'entity_type',kind,'recipient',recipient,'organization_id',org,'changed_rows',changes);
  insert into public.operational_mutations(organization_id,mutation_id,mutation_kind,entity_type,entity_id,actor_id,request_fingerprint,status,canonical_result)
    values(org,cmd,'transferOrder',kind,target,actor,fp,'committed',result);
  return result;
end $$;
revoke all on function public.transfer_order(jsonb) from public,anon;
grant execute on function public.transfer_order(jsonb) to authenticated;
commit;
