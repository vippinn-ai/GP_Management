-- Additive reads for the visible register and a single selected receipt.
-- Legacy read_peer_view remains available to previously loaded browsers.
begin;
set local lock_timeout='150ms';
set local statement_timeout='4s';

create function public.read_peer_register_list(p_org text, p_query jsonb, p_digest text)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare
  page_size integer := (p_query->>'limit')::integer;
  projection jsonb;
  fingerprint text;
begin
  if auth.uid() is null or public.current_user_has_org_access(p_org) is not true then
    raise exception 'Venue access required' using errcode='42501';
  end if;
  if page_size is null or page_size not between 1 and 5000 then
    raise exception 'Unsupported visible register size';
  end if;

  -- Keep the extra cursor row out of the payload and the receipt joins.
  with candidates as materialized (
    select b.id,b.issued_at from public.bills b where b.organization_id=p_org and issued_at is not null
        and (p_query->>'status' is null or status=p_query->>'status')
        and (p_query->>'paymentMode' is null or payment_mode=p_query->>'paymentMode')
        and (not coalesce((p_query->>'customerTabOnly')::boolean,false) or station_id is null)
        and (p_query->>'stationId' is null or station_id=p_query->>'stationId')
        and (p_query->>'fromIso' is null or issued_at >= (p_query->>'fromIso')::timestamptz)
        and (p_query->>'toIsoExclusive' is null or issued_at < (p_query->>'toIsoExclusive')::timestamptz)
        and (p_query->>'pattern' is null or bill_number ilike p_query->>'pattern' or customer_name ilike p_query->>'pattern' or customer_phone ilike p_query->>'pattern')
    order by b.issued_at desc,b.id desc limit page_size+1
  ), shown as materialized (
    select id,issued_at from candidates order by issued_at desc,id desc limit page_size
  ), list_rows as (
    select b.id,b.bill_number,b.status,b.created_at_source,b.issued_at,b.customer_name,
      b.customer_phone,b.customer_id,b.payment_mode,b.station_id,b.session_id,
      b.amount_paid,b.amount_due,b.total,
      coalesce((select jsonb_object_agg(key,value) from jsonb_each(
        case when jsonb_typeof(b.raw_data)='object' then b.raw_data else '{}'::jsonb end)
        where (key in ('status','createdAt','issuedAt','customerName','customerPhone','customerId',
          'paymentMode','stationId','sessionId') and jsonb_typeof(value)='string')
          or (key in ('amountPaid','amountDue','total') and jsonb_typeof(value) in ('number','string'))
      ),'{}'::jsonb) as raw_data
    from shown s join public.bills b on b.organization_id=p_org and b.id=s.id
  ), payment_dates as (
    select p.bill_id,p.paid_at,
      jsonb_strip_nulls(jsonb_build_object(
        'billId',case when jsonb_typeof(p.raw_data->'billId')='string' then p.raw_data->'billId' end,
        'createdAt',case when jsonb_typeof(p.raw_data->'createdAt')='string' then p.raw_data->'createdAt' end)) as raw_data,
      p.id
    from public.payments p where p.organization_id=p_org and
      (p.bill_id in (select id from shown) or p.related_checkout_bill_id in (select id from shown))
  )
  select jsonb_build_object(
    'billRows',coalesce((select jsonb_agg(to_jsonb(b) order by issued_at desc,id desc) from list_rows b),'[]'),
    'paymentRows',coalesce((select jsonb_agg(to_jsonb(p)-'id' order by paid_at,id) from payment_dates p),'[]'),
    'hasMore',(select count(*)>page_size from candidates)
  ) into projection;
  fingerprint:=encode(sha256(convert_to(projection::text,'UTF8')),'hex');
  return jsonb_build_object('digest',fingerprint,'projection',case when fingerprint=p_digest then null else projection end);
end;
$$;

create function public.read_peer_bill_detail(p_org text, p_bill_id text, p_digest text)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare
  projection jsonb;
  fingerprint text;
begin
  if auth.uid() is null or public.current_user_has_org_access(p_org) is not true then
    raise exception 'Venue access required' using errcode='42501';
  end if;
  if p_bill_id is null or p_bill_id='' then raise exception 'Bill ID is required'; end if;

  -- A missing or deleted bill produces empty arrays so a client can clear its preview.
  with shown as materialized (
    select b.* from public.bills b where b.organization_id=p_org and b.id=p_bill_id
  ), pay as materialized (select x.* from public.payments x where organization_id=p_org and
      (bill_id in (select id from shown) or related_checkout_bill_id in (select id from shown)))
    select jsonb_build_object(
      'billRows', coalesce((select jsonb_agg(to_jsonb(b) order by issued_at desc,id desc) from shown b),'[]'),
      'relatedBillRows', coalesce((select jsonb_agg(to_jsonb(x) order by id) from public.bills x where organization_id=p_org and
        id not in (select id from shown) and id in (select replacement_of_bill_id from shown union select replaced_by_bill_id from shown union select bill_id from pay)),'[]'),
      'lineRows', coalesce((select jsonb_agg(to_jsonb(x) order by created_at,bill_id,id) from public.bill_lines x where organization_id=p_org and bill_id in (select id from shown)),'[]'),
      'billDiscountRows', coalesce((select jsonb_agg(to_jsonb(x) order by created_at,bill_id,id) from public.bill_discounts x where organization_id=p_org and bill_id in (select id from shown)),'[]'),
      'lineDiscountRows', coalesce((select jsonb_agg(to_jsonb(x) order by created_at,bill_id,id) from public.bill_line_discounts x where organization_id=p_org and bill_id in (select id from shown)),'[]'),
      'paymentRows', coalesce((select jsonb_agg(to_jsonb(x) order by paid_at,id) from pay x),'[]')
    ) into projection;
  fingerprint:=encode(sha256(convert_to(projection::text,'UTF8')),'hex');
  return jsonb_build_object('digest',fingerprint,'projection',case when fingerprint=p_digest then null else projection end);
end;
$$;

revoke all on function public.read_peer_register_list(text,jsonb,text), public.read_peer_bill_detail(text,text,text) from public,anon;
grant execute on function public.read_peer_register_list(text,jsonb,text), public.read_peer_bill_detail(text,text,text) to authenticated;
commit;
