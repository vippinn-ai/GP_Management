-- Apply as one transaction. The legacy adapters preserve their existing OIDs and ACLs.
begin;
alter table public.inventory_items add column if not exists catalog_revision bigint not null default 0;
alter table public.inventory_items add column if not exists catalog_row_version bigint not null default 0;
-- Application reads remain protected by RLS. Business mutations use the existing
-- SECURITY DEFINER RPCs; browser roles must not be able to assign ownership or revision.
revoke insert, update, delete, truncate on public.inventory_items, public.sale_variants, public.inventory_categories
  from public, anon, authenticated;
alter table public.inventory_items add column if not exists catalog_edit_owned boolean not null default false;
alter table public.inventory_categories add column if not exists catalog_edit_owned boolean not null default false;

create or replace function public.f07_catalog_revision()
returns trigger language plpgsql set search_path = public as $$
begin
  new.catalog_row_version := old.catalog_row_version + 1;
  if new.raw_data ?| array['catalogUpdatedAt','catalogRowVersion','catalogRevision','expectedStockQty'] then
    new.raw_data := new.raw_data - array['catalogUpdatedAt','catalogRowVersion','catalogRevision','expectedStockQty'];
  end if;
  if row(new.name,new.category,new.price,new.low_stock_threshold,new.unit,new.is_reusable,new.barcode,
      new.active,new.archived_at,new.archived_by_user_id,new.archive_reason,new.sell_base_item,new.cigarette_pack)
    is distinct from row(old.name,old.category,old.price,old.low_stock_threshold,old.unit,old.is_reusable,old.barcode,
      old.active,old.archived_at,old.archived_by_user_id,old.archive_reason,old.sell_base_item,old.cigarette_pack)
    or coalesce(new.raw_data->'saleVariants','[]'::jsonb) is distinct from coalesce(old.raw_data->'saleVariants','[]'::jsonb)
  then
    new.catalog_revision := old.catalog_revision + 1;
  end if;
  return new;
end;
$$;
create or replace trigger inventory_catalog_revision before update on public.inventory_items
for each row execute function public.f07_catalog_revision();

create or replace function public.f07_keep_catalog_category()
returns trigger language plpgsql set search_path = public as $$
begin
  if old.catalog_edit_owned and exists(select 1 from public.organizations where id=old.organization_id) then
    perform public.raise_operational_rpc_error('inventory_catalog_changed','Refresh inventory categories before saving.', '{}'::jsonb);
  end if;
  return old;
end;
$$;
create or replace trigger inventory_keep_catalog_category before delete on public.inventory_categories
for each row execute function public.f07_keep_catalog_category();

-- Checkout snapshots preserve prices and units. The financial adjustment RPC still
-- uses current reusable mode when deriving reversal stock for an adjustable bill.
create or replace function public.f07_check_catalog_stock_policy(org text, iid text, mode_changed boolean, quantity numeric)
returns void language plpgsql set search_path = public as $$
declare reserved numeric;
begin
  if mode_changed or quantity is not null then
    select coalesce(sum(qty),0) into reserved from (
      select l.quantity*coalesce(l.stock_units_per_sale,l.sold_as_pack_of,1) as qty
      from public.session_items l join public.sessions s on s.organization_id=l.organization_id and s.id=l.session_id
      where l.organization_id=org and l.inventory_item_id=iid and (s.status<>'closed' or (s.close_disposition='hopped' and s.closed_bill_id is null))
      union all select l.quantity*coalesce(l.stock_units_per_sale,l.sold_as_pack_of,1)
      from public.customer_tab_items l join public.customer_tabs t on t.organization_id=l.organization_id and t.id=l.customer_tab_id
      where l.organization_id=org and l.inventory_item_id=iid and t.status='open'
    ) reservations;
    if reserved>0 and (mode_changed or quantity<reserved) then
      perform public.raise_operational_rpc_error('inventory_stock_reserved','Open orders reserve this stock.', '{}'::jsonb);
    end if;
  end if;
  if mode_changed and exists(
    select 1 from public.bill_lines l join public.bills b on b.organization_id=l.organization_id and b.id=l.bill_id
    where l.organization_id=org and l.inventory_item_id=iid and b.status in ('issued','pending')
  ) then perform public.raise_operational_rpc_error('inventory_reusable_history','An adjustable bill still uses this inventory mode.', '{}'::jsonb); end if;
end;
$$;
revoke all on function public.f07_check_catalog_stock_policy(text,text,boolean,numeric) from public, anon, authenticated;

-- These RPCs submit whole item objects. Serialize them with the new single-item command
-- even before first adoption. Financial v2 updates only the stock columns and needs no adapter.
create or replace function public.f07_guard_legacy_catalog(p_org text, p_items jsonb, p_deletes jsonb, p_actor text, p_admin boolean)
returns void language plpgsql set search_path = public as $$
declare
  current_item public.inventory_items%rowtype;
  incoming jsonb;
begin
  for current_item in select i.* from public.inventory_items i where i.organization_id=p_org and
    (i.id in (select value->>'id' from jsonb_array_elements(p_items))
     or i.id in (select value from jsonb_array_elements_text(p_deletes))) order by i.id for update
  loop
    if current_item.catalog_edit_owned then
      select value into incoming from jsonb_array_elements(p_items) where value->>'id'=current_item.id;
      if not p_admin or p_actor is distinct from auth.uid()::text or public.current_user_org_role(p_org) is distinct from 'admin'
        or incoming is null or p_deletes ? current_item.id
        or incoming->'catalogRevision' is distinct from to_jsonb(current_item.catalog_revision)
        or incoming->'expectedStockQty' is distinct from to_jsonb(current_item.stock_qty)
      then
        perform public.raise_operational_rpc_error('inventory_catalog_changed','Refresh inventory on a current terminal before saving.', '{}'::jsonb);
      end if;
      perform public.f07_check_catalog_stock_policy(p_org,current_item.id,
        current_item.is_reusable <> coalesce((incoming->>'isReusable')::boolean,false),
        case when current_item.stock_qty is distinct from (incoming->>'stockQty')::numeric then (incoming->>'stockQty')::numeric end);
    end if;
  end loop;
end;
$$;
revoke all on function public.f07_guard_legacy_catalog(text,jsonb,jsonb,text,boolean) from public, anon, authenticated;

do $guard$
declare
  adapter record;
  definition text;
  body text;
begin
  for adapter in select * from (values
    ('commit_admin_data_change(jsonb)', array['bdb7a830e937eec62dc7314b51dc8476','f8c3f655399ab8ae7c2ecdc05b19bbe2'],
     '  v_next_app_state_data := v_app_state_data;',
     '  perform public.f07_guard_legacy_catalog(v_organization_id,v_inventory_items,v_inventory_item_ids_to_delete,payload->>''user_id'',true);'),
    ('commit_checkout_bill(jsonb)', array['7980cf2b6a4986220fd733c6dd61dd97'],
     '  insert into public.inventory_items (',
     '  perform public.f07_guard_legacy_catalog(v_organization_id,v_inventory_items,''[]''::jsonb,null,false);'),
    ('commit_financial_adjustment(jsonb)', array['6ea18dae7b925b357000a041448b7622'],
     '  insert into public.inventory_items (',
     '  perform public.f07_guard_legacy_catalog(v_organization_id,v_inventory_items,''[]''::jsonb,null,false);')
  ) a(signature, hashes, anchor, guard_call)
  loop
    select replace(prosrc,chr(13),''),replace(pg_get_functiondef(oid),chr(13),'') into strict body,definition
    from pg_proc where oid=('public.'||adapter.signature)::regprocedure and prosecdef;
    if body like '%'||adapter.guard_call||'%' and
        md5(replace(body,adapter.guard_call||chr(10),''))=any(adapter.hashes) then continue; end if;
    if not (md5(body)=any(adapter.hashes)) or
        (length(body)-length(replace(body,adapter.anchor,'')))<>length(adapter.anchor) then
      raise exception 'Unexpected installed legacy function %',adapter.signature;
    end if;
    execute replace(definition,adapter.anchor,adapter.guard_call||chr(10)||adapter.anchor);
  end loop;
end;
$guard$;

create or replace function public.commit_inventory_item_edit(payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  started timestamptz := clock_timestamp();
  org text := nullif(payload->>'organization_id','');
  mid text := nullif(payload->>'mutation_id','');
  iid text := nullif(payload->>'entity_id','');
  cmd jsonb := payload->'payload';
  it jsonb := cmd->'item';
  stock jsonb := cmd->'stock';
  variants jsonb := coalesce(it->'saleVariants','[]'::jsonb);
  pack jsonb := it->'cigarettePack';
  aid text := nullif(cmd->>'audit_log_id','');
  actor uuid := auth.uid();
  fingerprint text := md5(cmd::text);
  ledger public.operational_mutations%rowtype;
  current_item public.inventory_items%rowtype;
  category_added boolean;
  eid text := 'event-'||gen_random_uuid()::text;
  at_time timestamptz;
  changed jsonb;
  receipt jsonb;
  duration numeric;
begin
  if jsonb_typeof(payload) is distinct from 'object' or jsonb_typeof(cmd) is distinct from 'object'
    or org is null or mid is null or iid is null or aid is null
    or payload->>'mutation_kind' is distinct from 'editInventoryItem' or payload->>'entity_type' is distinct from 'inventory_item'
    or payload - array['organization_id','mutation_id','mutation_kind','entity_type','entity_id','payload'] <> '{}'
    or cmd - array['expected_revision','audit_log_id','item','stock'] <> '{}'
    or jsonb_typeof(cmd->'expected_revision') is distinct from 'number' or cmd->>'expected_revision' !~ '^[0-9]+$'
    or jsonb_typeof(cmd->'audit_log_id') is distinct from 'string'
    or jsonb_typeof(it) is distinct from 'object'
    or it - array['name','category','price','lowStockThreshold','isReusable','sellBaseItem','barcode','cigarettePack','saleVariants'] <> '{}'
    or jsonb_typeof(it->'name') is distinct from 'string' or nullif(trim(it->>'name'),'') is null
    or jsonb_typeof(it->'category') is distinct from 'string' or nullif(trim(it->>'category'),'') is null
    or jsonb_typeof(it->'price') is distinct from 'number' or it->>'price' !~ '^[0-9]+(\.[0-9]{1,2})?$'
    or jsonb_typeof(it->'lowStockThreshold') is distinct from 'number' or it->>'lowStockThreshold' !~ '^[0-9]+$'
    or jsonb_typeof(it->'isReusable') is distinct from 'boolean' or jsonb_typeof(it->'sellBaseItem') is distinct from 'boolean'
    or (it ? 'barcode' and jsonb_typeof(it->'barcode') <> 'string')
    or jsonb_typeof(variants) is distinct from 'array'
    or (stock is not null and (jsonb_typeof(stock) <> 'object' or stock - array['expected','quantity'] <> '{}'
      or jsonb_typeof(stock->'expected') is distinct from 'number' or jsonb_typeof(stock->'quantity') is distinct from 'number'
      or stock->>'quantity' !~ '^[0-9]+$'))
    or (pack is not null and (it->>'category' <> 'Cigarettes' or jsonb_typeof(pack) <> 'object' or pack - array['size','packPrice'] <> '{}'
      or jsonb_typeof(pack->'size') is distinct from 'number' or pack->>'size' !~ '^[1-9][0-9]*$'
      or jsonb_typeof(pack->'packPrice') is distinct from 'number' or pack->>'packPrice' !~ '^[0-9]+(\.[0-9]{1,2})?$'))
  then perform public.raise_operational_rpc_error('invalid_payload','Invalid inventory edit.', '{}'::jsonb); end if;
  if exists(select 1 from jsonb_array_elements(variants) v where jsonb_typeof(v) <> 'object'
    or v - array['id','name','price','stockUnitsPerSale','active','barcode'] <> '{}'
    or jsonb_typeof(v->'id') is distinct from 'string' or nullif(trim(v->>'id'),'') is null
    or jsonb_typeof(v->'name') is distinct from 'string' or nullif(trim(v->>'name'),'') is null
    or jsonb_typeof(v->'price') is distinct from 'number' or v->>'price' !~ '^[0-9]+(\.[0-9]{1,2})?$'
    or jsonb_typeof(v->'stockUnitsPerSale') is distinct from 'number' or v->>'stockUnitsPerSale' !~ '^[1-9][0-9]*$'
    or jsonb_typeof(v->'active') is distinct from 'boolean' or (v ? 'barcode' and jsonb_typeof(v->'barcode')<>'string'))
    or exists(select 1 from jsonb_array_elements(variants) v group by v->>'id' having count(*)>1)
    or ((it->'isReusable'='true' or it->>'category'='Cigarettes') and (variants <> '[]' or it->'sellBaseItem'<>'true'))
  then perform public.raise_operational_rpc_error('invalid_payload','Invalid inventory variant settings.', '{}'::jsonb); end if;
  if actor is null or public.current_user_has_org_access(org) is not true or public.current_user_org_role(org) is distinct from 'admin'
  then perform public.raise_operational_rpc_error('organization_access_denied','Inventory editing requires an administrator.', '{}'::jsonb); end if;
  perform pg_advisory_xact_lock(hashtextextended(org||chr(31)||mid,0));
  select * into ledger from public.operational_mutations where organization_id=org and mutation_id=mid for update;
  if found then
    if row(ledger.mutation_kind,ledger.entity_type,ledger.entity_id,ledger.actor_id,ledger.request_fingerprint,ledger.status)
      is distinct from row('editInventoryItem'::text,'inventory_item'::text,iid,actor,fingerprint,'committed'::text)
    then perform public.raise_operational_rpc_error('mutation_identity_mismatch','Command ID belongs to a different request.', '{}'::jsonb); end if;
    return ledger.canonical_result || jsonb_build_object('idempotent',true);
  end if;
  if exists(select 1 from public.operational_events where organization_id=org and metadata ? 'mutation_id' and metadata->>'mutation_id'=mid)
  then perform public.raise_operational_rpc_error('mutation_identity_mismatch','Command ID already used.', '{}'::jsonb); end if;
  insert into public.operational_mutations(organization_id,mutation_id,mutation_kind,entity_type,entity_id,actor_id,request_fingerprint,status)
    values(org,mid,'editInventoryItem','inventory_item',iid,actor,fingerprint,'processing');
  select * into current_item from public.inventory_items where organization_id=org and id=iid for update;
  if not found or not current_item.active or to_jsonb(current_item.catalog_revision)<>cmd->'expected_revision'
  then perform public.raise_operational_rpc_error('inventory_catalog_changed','Inventory details changed. Refresh before editing.', '{}'::jsonb); end if;
  if stock is not null and current_item.stock_qty<>(stock->>'expected')::numeric
  then perform public.raise_operational_rpc_error('inventory_stock_changed','Stock changed. Refresh before changing quantity.', '{}'::jsonb); end if;
  perform public.f07_check_catalog_stock_policy(org,iid,current_item.is_reusable<>(it->>'isReusable')::boolean,(stock->>'quantity')::numeric);
  at_time := clock_timestamp();
  insert into public.inventory_categories(organization_id,id,name,catalog_edit_owned)
    values(org,'category-'||md5(it->>'category'),it->>'category',true) on conflict(organization_id,name) do nothing;
  category_added := found;
  update public.inventory_items set name=it->>'name',category=it->>'category',price=(it->>'price')::numeric,
    low_stock_threshold=(it->>'lowStockThreshold')::numeric,unit='piece',is_reusable=(it->>'isReusable')::boolean,
    sell_base_item=(it->>'sellBaseItem')::boolean,barcode=nullif(it->>'barcode',''),cigarette_pack=pack,
    stock_qty=coalesce((stock->>'quantity')::numeric,stock_qty),catalog_edit_owned=true,catalog_revision=catalog_revision+1,
    raw_data=(raw_data-array['barcode','cigarettePack','expectedStockQty','saleVariants']) || it ||
      jsonb_build_object('unit','piece','id',iid,'stockQty',coalesce((stock->>'quantity')::numeric,stock_qty),'saleVariants',variants),
    updated_at=at_time where organization_id=org and id=iid;
  delete from public.sale_variants where organization_id=org and inventory_item_id=iid
    and id not in (select v->>'id' from jsonb_array_elements(variants) v);
  insert into public.sale_variants(organization_id,inventory_item_id,id,name,price,stock_units_per_sale,barcode,active,raw_data,updated_at)
    select org,iid,v->>'id',v->>'name',(v->>'price')::numeric,(v->>'stockUnitsPerSale')::numeric,
      nullif(v->>'barcode',''),(v->>'active')::boolean,v,at_time from jsonb_array_elements(variants) v
    on conflict(organization_id,inventory_item_id,id) do update set name=excluded.name,price=excluded.price,
      stock_units_per_sale=excluded.stock_units_per_sale,barcode=excluded.barcode,active=excluded.active,raw_data=excluded.raw_data,updated_at=excluded.updated_at;
  insert into public.audit_logs(organization_id,id,action,entity_type,entity_id,message,audit_at,user_id,raw_data)
    values(org,aid,'inventory_updated','inventory_item',iid,'Updated '||(it->>'name')||'.',at_time,actor::text,
      jsonb_build_object('id',aid,'action','inventory_updated','entityType','inventory_item','entityId',iid,'message','Updated '||(it->>'name')||'.',
        'createdAt',at_time,'userId',actor::text)) on conflict(organization_id,id) do nothing;
  if not found then perform public.raise_operational_rpc_error('audit_id_conflict','Audit ID already used.', '{}'::jsonb); end if;
  changed := jsonb_build_object('inventory_items',jsonb_build_array(iid),'sale_variants',jsonb_build_array(iid),
    'audit_logs',jsonb_build_array(aid),'operational_events',jsonb_build_array(eid));
  if category_added then changed := changed || jsonb_build_object('inventory_categories',jsonb_build_array(it->>'category')); end if;
  duration := round((extract(epoch from clock_timestamp()-started)*1000)::numeric,3);
  insert into public.operational_events(id,organization_id,event_type,entity_type,entity_id,created_by,metadata)
    values(eid,org,'inventory_item_edited','inventory_item',iid,actor::text,
      jsonb_build_object('mutation_id',mid,'mutation_kind','editInventoryItem','changed_rows',changed,'server_duration_ms',duration));
  receipt := jsonb_build_object('organization_id',org,'mutation_id',mid,'mutation_kind','editInventoryItem','entity_type','inventory_item',
    'entity_id',iid,'event_id',eid,'server_time',at_time,'server_duration_ms',duration,'changed_rows',changed,'idempotent',false);
  update public.operational_mutations set status='committed',canonical_result=receipt,updated_at=clock_timestamp() where organization_id=org and mutation_id=mid;
  return receipt;
end;
$$;
revoke all on function public.commit_inventory_item_edit(jsonb) from public,anon;
grant execute on function public.commit_inventory_item_edit(jsonb) to authenticated;
commit;
