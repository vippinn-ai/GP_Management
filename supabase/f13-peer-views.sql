-- One read-only MVCC snapshot per visible floor or register check.
begin;
create or replace function public.read_peer_view(p_org text, p_view text, p_query jsonb, p_digest text)
returns jsonb language plpgsql stable security invoker set search_path = pg_catalog, public as $$
declare
  projection jsonb;
  fingerprint text;
  page_size integer;
begin
  if auth.uid() is null or public.current_user_has_org_access(p_org) is not true then
    raise exception 'Venue access required' using errcode = '42501';
  end if;
  if p_view = 'floor' then
    if jsonb_array_length(p_query->'sessions') > 500 or jsonb_array_length(p_query->'tabs') > 500 then
      raise exception 'Floor exceeds the supported live projection size';
    end if;
    with s as materialized (
      select t.* from public.sessions t where organization_id = p_org and
        (status <> 'closed' or (close_disposition = 'hopped' and closed_bill_id is null) or id in (select jsonb_array_elements_text(p_query->'sessions')))
    ), t as materialized (
      select a.* from public.customer_tabs a where organization_id = p_org and (status = 'open' or id in (select jsonb_array_elements_text(p_query->'tabs')))
    )
    select jsonb_build_object(
      'sessions', coalesce((select jsonb_agg(to_jsonb(s) order by started_at desc, id desc) from s),'[]'),
      'customerTabs', coalesce((select jsonb_agg(to_jsonb(t) order by opened_at desc,id desc) from t),'[]'),
      'sessionItems', coalesce((select jsonb_agg(to_jsonb(x) order by added_at,session_id,id) from public.session_items x where organization_id=p_org and session_id in (select id from s)),'[]'),
      'sessionPauseLogs', coalesce((select jsonb_agg(to_jsonb(x) order by paused_at,session_id,id) from public.session_pause_logs x where organization_id=p_org and session_id in (select id from s)),'[]'),
      'sessionComboApplications', coalesce((select jsonb_agg(to_jsonb(x) order by applied_at,session_id,id) from public.session_combo_applications x where organization_id=p_org and session_id in (select id from s)),'[]'),
      'customerTabItems', coalesce((select jsonb_agg(to_jsonb(x) order by added_at,customer_tab_id,id) from public.customer_tab_items x where organization_id=p_org and customer_tab_id in (select id from t)),'[]'),
      'customerTabComboApplications', coalesce((select jsonb_agg(to_jsonb(x) order by applied_at,customer_tab_id,id) from public.customer_tab_combo_applications x where organization_id=p_org and customer_tab_id in (select id from t)),'[]')
    ) into projection;
  elsif p_view = 'register' then
    page_size := (p_query->>'limit')::integer;
    if page_size is null or page_size not between 1 and 5000 then raise exception 'Unsupported visible register size'; end if;
    with page as materialized (
      select b.* from public.bills b where organization_id=p_org and issued_at is not null
        and (p_query->>'status' is null or status=p_query->>'status')
        and (p_query->>'paymentMode' is null or payment_mode=p_query->>'paymentMode')
        and (not coalesce((p_query->>'customerTabOnly')::boolean,false) or station_id is null)
        and (p_query->>'stationId' is null or station_id=p_query->>'stationId')
        and (p_query->>'fromIso' is null or issued_at >= (p_query->>'fromIso')::timestamptz)
        and (p_query->>'toIsoExclusive' is null or issued_at < (p_query->>'toIsoExclusive')::timestamptz)
        and (p_query->>'pattern' is null or bill_number ilike p_query->>'pattern' or customer_name ilike p_query->>'pattern' or customer_phone ilike p_query->>'pattern')
      order by issued_at desc,id desc limit page_size+1
    ), shown as materialized (select * from page order by issued_at desc,id desc limit page_size),
    pay as materialized (select x.* from public.payments x where organization_id=p_org and
      (bill_id in (select id from shown) or related_checkout_bill_id in (select id from shown)))
    select jsonb_build_object(
      'billRows', coalesce((select jsonb_agg(to_jsonb(b) order by issued_at desc,id desc) from page b),'[]'),
      'relatedBillRows', coalesce((select jsonb_agg(to_jsonb(x) order by id) from public.bills x where organization_id=p_org and
        id not in (select id from shown) and id in (select replacement_of_bill_id from shown union select replaced_by_bill_id from shown union select bill_id from pay)),'[]'),
      'lineRows', coalesce((select jsonb_agg(to_jsonb(x) order by created_at,bill_id,id) from public.bill_lines x where organization_id=p_org and bill_id in (select id from shown)),'[]'),
      'billDiscountRows', coalesce((select jsonb_agg(to_jsonb(x) order by created_at,bill_id,id) from public.bill_discounts x where organization_id=p_org and bill_id in (select id from shown)),'[]'),
      'lineDiscountRows', coalesce((select jsonb_agg(to_jsonb(x) order by created_at,bill_id,id) from public.bill_line_discounts x where organization_id=p_org and bill_id in (select id from shown)),'[]'),
      'paymentRows', coalesce((select jsonb_agg(to_jsonb(x) order by paid_at,id) from pay x),'[]')
    ) into projection;
  else raise exception 'Unknown peer view';
  end if;
  fingerprint := encode(sha256(convert_to(projection::text,'UTF8')),'hex');
  return jsonb_build_object('digest',fingerprint,'projection',case when fingerprint=p_digest then null else projection end);
end;
$$;
revoke all on function public.read_peer_view(text,text,jsonb,text) from public, anon;
grant execute on function public.read_peer_view(text,text,jsonb,text) to authenticated;
commit;
