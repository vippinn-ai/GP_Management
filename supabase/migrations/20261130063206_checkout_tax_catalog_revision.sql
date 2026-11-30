-- Invoked by the owner of commit_checkout_bill_v2, after successful replay
-- detection and before any new sale can commit. Legacy snapshots, settlement,
-- sync and historical imports never enter this check.
create or replace function public.assert_checkout_tax_catalog(p_org text, snapshot jsonb)
returns void language plpgsql security invoker set search_path = '' as $guard$
declare
  current_revision bigint;
begin
  if snapshot->>'version' is distinct from '2' then return; end if;

  -- Concurrent cashiers share the lock. The admin save takes it exclusively,
  -- also covering a venue's first configuration when no revision row exists.
  perform pg_advisory_xact_lock_shared(hashtextextended('tax-catalog:' || p_org, 0));
  select coalesce(max(revision), 0) into current_revision
    from public.tax_catalog_revisions where organization_id = p_org;
  if snapshot->'catalogRevision' is distinct from to_jsonb(current_revision) then
    perform public.raise_operational_rpc_error('tax_catalog_changed',
      'Tax categories changed. Review the refreshed category discounts and issue the bill again.',
      jsonb_build_object('current_revision', current_revision));
  end if;
end;
$guard$;
revoke all on function public.assert_checkout_tax_catalog(text,jsonb) from public, anon, authenticated, service_role;

-- Keep the existing signature, grants, canonical replay and legacy allocation.
do $upgrade$
declare
  target oid := 'public.commit_checkout_bill_v2(jsonb)'::regprocedure;
  original text;
  definition text;
  marker constant text := '  -- Lock source sessions, tabs, existing bills, and inventory in one stable order.';
  revision_check constant text := $call$  if v_bill#>>'{sectionPricing,version}' = '2' then
    perform public.assert_checkout_tax_catalog(v_organization_id, v_bill->'sectionPricing');
  end if;

$call$;
begin
  select replace(prosrc, chr(13), ''), replace(pg_get_functiondef(oid), chr(13), '')
    into strict original, definition from pg_proc where oid = target and prosecdef and provolatile = 'v';
  if position(revision_check || marker in original) > 0 then return; end if;
  if md5(original) <> '25752b28089a2eb88b319e75891872b2' or position(marker in original) = 0 then
    raise exception 'Unrecognized checkout implementation; inspect before adding tax catalog validation';
  end if;
  execute replace(definition, original, replace(original, marker, revision_check || marker));
end;
$upgrade$;
