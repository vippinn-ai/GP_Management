-- Run only on staging or a disposable fixture. All test edits roll back.
begin;
do $test$
declare
  org constant text := 'org-primary';
  cashier uuid;
  admin_id uuid;
  initial jsonb;
  saved jsonb;
  candidate jsonb;
  detail text;
  original_count bigint;
begin
  select m.user_id into strict cashier from public.organization_members m
    join public.profiles p on p.id=m.user_id and p.active
    where m.organization_id=org and m.active and m.role='receptionist' limit 1;
  select m.user_id into strict admin_id from public.organization_members m
    join public.profiles p on p.id=m.user_id and p.active
    where m.organization_id=org and m.active and m.role='admin' limit 1;
  select count(*) into original_count from public.tax_catalog_revisions where organization_id=org;
  if has_function_privilege('anon','public.read_tax_catalog(text)','EXECUTE')
     or has_table_privilege('authenticated','public.tax_catalog_revisions','INSERT')
     or has_function_privilege('authenticated','public.assert_checkout_tax_catalog(text,jsonb)','EXECUTE') then
    raise exception 'Unexpected catalog privileges';
  end if;
  perform set_config('request.jwt.claim.sub',cashier::text,true);
  initial := public.read_tax_catalog(org);
  if initial->'revision' is null or jsonb_array_length(initial->'categories')<4 then raise exception 'Missing catalog'; end if;
  begin
    perform public.save_tax_catalog(org,(initial->>'revision')::bigint,initial->'categories',initial->'assignments');
    raise exception 'Receptionist save unexpectedly succeeded';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub',admin_id::text,true);
  candidate := (initial->'categories') || jsonb_build_array(jsonb_build_object(
    'id','fixture-' || txid_current()::text,'name','Proof ' || txid_current()::text,
    'retired',false,'components','[]'::jsonb));
  saved := public.save_tax_catalog(org,(initial->>'revision')::bigint,candidate,initial->'assignments');
  if (saved->>'revision')::bigint <> (initial->>'revision')::bigint+1 or saved->'categories' <> candidate then
    raise exception 'Admin save did not persist new revision';
  end if;
  begin
    perform public.save_tax_catalog(org,(initial->>'revision')::bigint,candidate,initial->'assignments');
    raise exception 'Stale admin compare-and-swap unexpectedly succeeded';
  exception when raise_exception then
    if sqlerrm not like 'Tax settings changed%' then raise; end if;
  end;
  perform public.assert_checkout_tax_catalog(org, jsonb_build_object('version',2,'catalogRevision',saved->'revision'));
  perform public.assert_checkout_tax_catalog(org, '{"version":1}');
  begin
    perform public.assert_checkout_tax_catalog(org,jsonb_build_object('version',2,'catalogRevision',initial->'revision'));
    raise exception 'Stale checkout unexpectedly succeeded';
  exception when raise_exception then
    get stacked diagnostics detail=pg_exception_detail;
    if coalesce(detail,'')='' or detail::jsonb->>'code' is distinct from 'tax_catalog_changed' then raise; end if;
  end;
  if (select count(*) from public.tax_catalog_revisions where organization_id=org) <> original_count+1 then
    raise exception 'Unexpected revision count after conflicts';
  end if;
end;
$test$;
rollback;
