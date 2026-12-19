-- One consistent snapshot for profile statistics. Keep RLS and the caller's
-- venue permissions. No receipt contents, line items or payment history.
create or replace function public.read_customer_profile_history(p_org text)
returns json language plpgsql stable security invoker set search_path=pg_catalog as $$
begin
  if auth.uid() is null or public.current_user_has_org_access(p_org) is not true
     or not exists(select 1 from public.profiles where id=auth.uid() and active
       and (public.current_user_org_role(p_org) = 'admin' or to_jsonb(tab_permissions) ? 'customers')) then
    raise exception 'Active membership required' using errcode='42501';
  end if;
  if exists(select 1 from public.customers where organization_id=p_org offset 19999) then
    raise exception 'Customer directory exceeds the safe size';
  end if;
  return json_build_object(
    'organization',p_org,
    'customers',(select coalesce(json_agg(c),'[]') from (
      select id,name,phone,first_seen_at,last_visit_at,notes,created_at,updated_at,
        json_build_object('name',raw_data->'name','phone',raw_data->'phone','createdAt',raw_data->'createdAt',
          'lastVisitAt',raw_data->'lastVisitAt','notes',raw_data->'notes') raw_data
      from public.customers where organization_id=p_org order by last_visit_at desc,id desc) c),
    'bills',(select coalesce(json_agg(b),'[]') from (
      select id,bill_number,status,issued_at,created_at_source,customer_id,station_id,session_id,amount_paid,total,
        json_build_object('status',raw_data->'status','issuedAt',raw_data->'issuedAt','customerId',raw_data->'customerId',
          'stationId',raw_data->'stationId','sessionId',raw_data->'sessionId',
          'amountPaid',raw_data->'amountPaid','total',raw_data->'total') raw_data
      from public.bills where organization_id=p_org and issued_at is not null order by issued_at desc,id desc) b),
    'sessions',(select coalesce(json_agg(s),'[]') from (
      select id,started_at,closed_bill_id from public.sessions where organization_id=p_org order by started_at,id) s),
    'tabs',(select coalesce(json_agg(t),'[]') from (
      select opened_at,closed_bill_id from public.customer_tabs where organization_id=p_org
      and closed_bill_id is not null order by opened_at,id) t)
  );
end $$;
revoke all on function public.read_customer_profile_history(text) from public,anon;
grant execute on function public.read_customer_profile_history(text) to authenticated;

-- Preserve the installed F07 invalidation protocol and allocation arithmetic.
-- Filter before joining historical sessions or grouping unrelated bill lines.
do $upgrade$
declare
  target oid := 'public.refresh_analytics_for_business_dates(text,date[])'::regprocedure;
  original text;
  definition text;
  body text;
begin
  select replace(prosrc, chr(13), ''), replace(pg_get_functiondef(oid), chr(13), '')
    into strict original,definition from pg_proc where oid=target and prosecdef;
  if md5(original) <> 'e9f1a8c71bfee99d622a8e8f7c3ef3a8' then
    raise exception 'Unexpected analytics refresh baseline';
  end if;
  body := replace(original, '    where bills.organization_id = p_organization_id',
    $filter$    where bills.organization_id = p_organization_id
      and bills.status = 'pending' and bills.amount_due > 0$filter$);
  body := replace(body,'  line_totals as (',$paid$  selected_payments as materialized (
    select organization_id, bill_id, paid_at, mode, amount
    from public.payments
    where organization_id = p_organization_id and bill_id is not null and amount > 0
      and paid_at is not null and public.analytics_business_date(paid_at) = any(v_dates)
  ),
  line_totals as materialized ($paid$);
  body := replace(body, '    where bill_lines.organization_id = p_organization_id',
    $lines$    where bill_lines.organization_id = p_organization_id
      and bill_lines.bill_id in (select bill_id from selected_payments)$lines$);
  -- Only the first of three payment queries shares the selected_payments CTE.
  body := overlay(body placing '    from selected_payments payments'
    from strpos(body, '    from public.payments' || chr(10) || '    join public.bills')
    for length('    from public.payments'));
  if md5(body) <> '540bcc4018a649d75acb4a023dc6dffa' then raise exception 'Unexpected analytics patch'; end if;
  execute replace(definition, original, body);
end $upgrade$;
