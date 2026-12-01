-- F13. Apply atomically. A busy table or an unfamiliar policy stops the change.
begin;
set local lock_timeout = '150ms';
set local statement_timeout = '4s';
set local search_path = pg_catalog, public, pg_temp;
lock table only public.bills, only public.payments in access exclusive mode nowait;
do $$
declare
  target text;
  existing jsonb;
  original jsonb;
  split jsonb;
  predicate text;
  select_predicate constant text := '(organization_id IN ( SELECT m.organization_id FROM organization_members m WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND m.active)))';
begin
  -- The original helper ignores profile/organization activity and matches the
  -- actor's active membership. Preserve that exact contract and its visibility.
  if not exists (
    select from pg_proc where oid='public.current_user_has_org_access(text)'::regprocedure
      and prosecdef and proconfig=array['search_path=public'] and provolatile='v'
      and md5(regexp_replace(prosrc,'[[:space:]]+','','g'))='8182df4e7faf7699b4bb4dca3e8c68d1'
  ) or not has_function_privilege('authenticated','public.current_user_has_org_access(text)','EXECUTE')
    or not has_function_privilege('authenticated','auth.uid()','EXECUTE')
    or not has_schema_privilege('authenticated','auth','USAGE')
    or not has_schema_privilege('authenticated','public','USAGE')
    or not has_table_privilege('authenticated','public.organization_members','SELECT')
    or exists (select from pg_roles where rolname='authenticated' and (rolsuper or rolbypassrls))
    or exists (select from pg_class where oid in ('public.bills'::regclass,'public.payments'::regclass,
      'public.organization_members'::regclass) and (not relrowsecurity or pg_has_role('authenticated',relowner,'USAGE')))
    or (select count(*) from pg_policies where schemaname='public' and tablename='organization_members')<>1
    or not exists (select from pg_policies where schemaname='public' and tablename='organization_members'
      and roles='{authenticated}' and permissive='PERMISSIVE' and cmd='ALL' and policyname='normalized_org_access'
      and qual='( SELECT current_user_has_org_access(organization_members.organization_id) AS current_user_has_org_access)'
      and qual=with_check)
    then raise exception 'F13 membership access prerequisites differ'; end if;
  foreach target in array array['bills', 'payments'] loop
    predicate := format('( SELECT current_user_has_org_access(%s.organization_id) AS current_user_has_org_access)',target);
    original := jsonb_build_object('normalized_org_access',jsonb_build_array('ALL',predicate,predicate));
    split := jsonb_build_object(
      'org_select_visible',jsonb_build_array('SELECT',select_predicate,null),
      'org_insert_original',jsonb_build_array('INSERT',null,predicate),
      'org_update_original',jsonb_build_array('UPDATE',predicate,predicate),
      'org_delete_original',jsonb_build_array('DELETE',predicate,null)
    );
    -- Keep the complete inventory, including unexpected roles or restrictive policies.
    select jsonb_object_agg(policyname,
      case when roles = '{authenticated}' and permissive = 'PERMISSIVE' then
        jsonb_build_array(cmd,regexp_replace(qual,'[[:space:]]+',' ','g'),
          regexp_replace(with_check,'[[:space:]]+',' ','g'))
      else 'false'::jsonb end) into existing
      from pg_policies where schemaname = 'public' and tablename = target;
    if existing=split then continue; end if;
    if existing is distinct from original then raise exception 'Unexpected policies on public.%',target; end if;
    execute format('drop policy normalized_org_access on public.%I',target);
    execute format('create policy org_select_visible on public.%I for select to authenticated using
      (organization_id in (select m.organization_id from public.organization_members m
       where m.user_id=(select auth.uid()) and m.active))',target);
    execute format('create policy org_insert_original on public.%I for insert to authenticated
      with check ((select public.current_user_has_org_access(organization_id)))',target);
    execute format('create policy org_update_original on public.%I for update to authenticated
      using ((select public.current_user_has_org_access(organization_id)))
      with check ((select public.current_user_has_org_access(organization_id)))',target);
    execute format('create policy org_delete_original on public.%I for delete to authenticated
      using ((select public.current_user_has_org_access(organization_id)))',target);
  end loop;
end;
$$;
commit;
