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
    if existing=original then continue; end if;
    if existing is distinct from split then raise exception 'Unexpected policies on public.%',target; end if;
    execute format('drop policy org_select_visible on public.%I',target);
    execute format('drop policy org_insert_original on public.%I',target);
    execute format('drop policy org_update_original on public.%I',target);
    execute format('drop policy org_delete_original on public.%I',target);
    execute format('create policy normalized_org_access on public.%I for all to authenticated
      using ((select public.current_user_has_org_access(organization_id)))
      with check ((select public.current_user_has_org_access(organization_id)))',target);
  end loop;
end;
$$;
commit;
