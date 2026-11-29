-- Preserve the existing analytics calculations, permissions and forced backfill API.
begin;
do $upgrade$
declare
  target oid := 'public.refresh_analytics_for_business_dates(text,date[])'::regprocedure;
  body text;
  original text;
  definition text;
  category_start integer;
  category_insert integer;
  category_end integer;
  category_sql text;
  installed constant text := 'e9f1a8c71bfee99d622a8e8f7c3ef3a8';
begin
  select replace(prosrc, chr(13), ''), replace(pg_get_functiondef(oid), chr(13), '')
    into strict original, definition from pg_proc where oid = target and prosecdef;
  if md5(original) = installed then return; end if;
  if md5(original) <> '3db0a7f6af1eb72a8a195a5e15e98a7f' then raise exception 'Unrecognized analytics refresh implementation'; end if;

  -- Reuse the installed category aggregation, but execute it in the same statement
  -- as the daily total. Both now see exactly the same set of expense source rows.
  category_start := strpos(original, '  with expense_rows as (');
  category_insert := strpos(original, '  insert into public.analytics_daily_expense_categories (');
  category_end := category_insert - 1 + strpos(substring(original from category_insert), '  having sum(amount) > 0;') + length('  having sum(amount) > 0');
  category_sql := substring(original from category_insert for category_end - category_insert);
  body := overlay(original placing '' from category_start for category_end - category_start + 1);
  body := replace(body, '  expense_summary as (',
    '  write_expense_categories as (' || chr(10) || category_sql || chr(10) || '  ),' || chr(10) || '  expense_summary as (');

  body := replace(body, '  v_refreshed integer;', E'  v_refreshed integer;\n  dirty_locations tid[];\n  dirty_transactions xid[];');
  body := replace(body, '  delete from public.analytics_daily_summary', $capture$  -- Only cache rebuilds acquire this lock. Manual backfills still rebuild the requested days.
  perform pg_advisory_xact_lock(hashtextextended('f07-analytics-refresh:' || p_organization_id, 8));

  -- Record visible row versions before reading any source data. These tokens
  -- live only within this transaction; an UPDATE always makes a new tuple.
  select array_agg(d.ctid order by d.business_date), array_agg(d.xmin order by d.business_date)
    into dirty_locations, dirty_transactions from public.analytics_dirty_dates d
    where d.organization_id = p_organization_id and d.business_date = any(v_dates);

  delete from public.analytics_daily_summary$capture$);

  body := replace(body, $old$  delete from public.analytics_dirty_dates
  where organization_id = p_organization_id
    and business_date = any(v_dates);$old$, $clear$  -- An expense/checkout can insert or replace a marker while this refresh
  -- runs. Consume only the original visible versions. A locked marker
  -- remains available to a subsequent reader whether the writer commits or rolls back.
  with consume as materialized (
    select d.organization_id, d.business_date from public.analytics_dirty_dates d
    join unnest(dirty_locations, dirty_transactions) as observed(location, transaction_id)
      on d.ctid = observed.location and d.xmin = observed.transaction_id
    where d.organization_id = p_organization_id and d.business_date = any(v_dates)
    order by d.business_date for update of d skip locked
  )
  delete from public.analytics_dirty_dates d using consume c
  where d.organization_id = c.organization_id and d.business_date = c.business_date;$clear$);

  if md5(body) <> installed then raise exception 'Analytics refresh upgrade does not match qualified body (%)',md5(body); end if;
  execute replace(definition, original, body);
end;
$upgrade$;
-- After any refresh, calculate the response from one MVCC statement snapshot.
-- Cache hits do not need a lock; the private STABLE helper reads all cached
-- components at the same point even if another connection commits a rebuild.
do $cache$
declare
  target oid := 'public.load_analytics_summary(text,date,date,date,date)'::regprocedure;
  helper oid := to_regprocedure('public.f07_read_cached_analytics(text,date,date,date,date)');
  original text;
  definition text;
  suffix text;
  helper_body text;
  caller_body text;
  local_declarations text;
  installed_caller constant text := 'a6d6ed4d1871db44fdf5a72b479a7cd3';
  installed_helper constant text := 'ce35b0fdac4f4fa5056dbd7671dc0091';
begin
  select replace(prosrc, chr(13), ''), replace(pg_get_functiondef(oid), chr(13), '') into strict original, definition
    from pg_proc where oid = target and prosecdef and provolatile = 'v';
  if md5(original) = installed_caller and exists (select 1 from pg_proc where oid = helper
      and md5(prosrc) = installed_helper and not prosecdef and provolatile = 's') then return; end if;
  if md5(original) <> '5e6aad9aec06a27bbbba0b7a46d306dd' or helper is not null then
    raise exception 'Unrecognized analytics summary implementation';
  end if;
  suffix := substring(original from strpos(original, '  with current_summary as ('));
  local_declarations := substring(original from strpos(original,'  v_today date :=') for
    strpos(original,'begin')-strpos(original,'  v_today date :='));
  helper_body := E'\ndeclare\n' || local_declarations || E'begin\n' || suffix;
  caller_body := replace(replace(original, local_declarations, ''), suffix,
    E'  return public.f07_read_cached_analytics(p_organization_id, v_from, v_to, v_previous_from, v_previous_to);\nend;\n');
  if md5(helper_body) <> installed_helper or md5(caller_body) <> installed_caller then
    raise exception 'Unexpected partition of analytics result body';
  end if;
  execute format('create function public.f07_read_cached_analytics(p_organization_id text, v_from date, v_to date,
    v_previous_from date, v_previous_to date) returns jsonb language plpgsql stable security invoker set search_path = pg_catalog, public as %L', helper_body);
  execute replace(definition, original, caller_body);
end;
$cache$;
revoke all on function public.f07_read_cached_analytics(text,date,date,date,date) from public, anon, authenticated;
commit;
