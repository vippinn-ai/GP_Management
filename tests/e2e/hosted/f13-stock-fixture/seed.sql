do $seed$
declare suffix text; tag constant text := 'F13_FIXTURE_TAG'; venue constant text:='org-primary';
begin
  if tag !~ '^f13-stock-diag-[a-z0-9][a-z0-9-]{6,50}$' then raise exception 'Unexpanded fixture tag'; end if;
  if exists (select 1 from public.customer_tabs where organization_id=venue and customer_name in('QA '||tag||' a','QA '||tag||' b'))
    or exists (select 1 from public.bills where organization_id=venue and customer_name in('QA '||tag||' a','QA '||tag||' b'))
    or exists (select 1 from public.inventory_items where organization_id=venue and (id in(tag||'-sku-a',tag||'-sku-b') or name in('QA '||tag||' SKU a','QA '||tag||' SKU b'))) then
    raise exception 'Fixture identity already exists; reconcile read-only'; end if;
  foreach suffix in array array['a','b'] loop
    insert into public.inventory_items(organization_id,id,name,category,price,stock_qty) values(venue,tag||'-sku-'||suffix,'QA '||tag||' SKU '||suffix,'Beverages',7,1);
  end loop;
end $seed$;
