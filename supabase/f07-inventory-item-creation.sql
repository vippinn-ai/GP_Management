-- Requires the F07 catalog edit migration and its guarded legacy entry points.
begin;

-- Sparse catalog recovery queries positive row versions. Apply the default to
-- future legacy and normalized INSERTs without rewriting historical records.
alter table public.inventory_items alter column catalog_row_version set default 1;

-- Refuse an unknown compatibility guard rather than replacing independent changes.
do $guard$
begin
  if (select md5(replace(prosrc,chr(13),'')) from pg_proc
      where oid='public.f07_guard_legacy_catalog(text,jsonb,jsonb,text,boolean)'::regprocedure)
      not in ('bfed606af651d93f38fba1a316d30e0a','31f06c78d694b2a566b7cd7fd62f5bb7') then
    raise exception 'Unexpected legacy catalog guard definition';
  end if;
end;
$guard$;

create or replace function public.f07_guard_legacy_catalog(p_org text, p_items jsonb, p_deletes jsonb, p_actor text, p_admin boolean)
returns void language plpgsql set search_path = public as $$
declare
  current_item public.inventory_items%rowtype;
  incoming jsonb;
  proposed_id text;
begin
  -- SELECT FOR UPDATE cannot lock an absent PK. Serialize proposed IDs with
  -- normalized creation before deciding who owns each legacy full-row upsert.
  for proposed_id in
    select value->>'id' from jsonb_array_elements(p_items) where nullif(value->>'id','') is not null
    union select value from jsonb_array_elements_text(p_deletes) where nullif(value,'') is not null
    order by 1
  loop
    perform pg_advisory_xact_lock(hashtextextended(p_org||chr(31)||proposed_id,1));
  end loop;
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

alter table public.audit_logs add column if not exists inventory_creation_mutation_id text;
create or replace function public.f07_keep_inventory_creation_audit()
returns trigger language plpgsql set search_path=public as $$
begin
  if tg_op='DELETE' and not exists(select 1 from public.organizations where id=old.organization_id) then return old; end if;
  perform public.raise_operational_rpc_error('inventory_creation_history_conflict','An inventory creation audit cannot be overwritten.', '{}'::jsonb);
  return null;
end;
$$;
revoke all on function public.f07_keep_inventory_creation_audit() from public,anon,authenticated;
create or replace trigger keep_inventory_creation_audit before update or delete on public.audit_logs
  for each row when(old.inventory_creation_mutation_id is not null) execute function public.f07_keep_inventory_creation_audit();

create or replace function public.commit_inventory_item_creation(payload jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  started timestamptz:=clock_timestamp();
  org text:=payload->>'organization_id';
  mid text:=payload->>'mutation_id';
  iid text:=payload->>'entity_id';
  cmd jsonb:=payload->'payload';
  audit_id text:=cmd->>'audit_log_id';
  it jsonb:=cmd->'item';
  item_name text:=nullif(btrim(it->>'name'),'');
  category_name text:=nullif(btrim(it->>'category'),'');
  barcode_value text:=nullif(btrim(it->>'barcode'),'');
  variants jsonb:=coalesce(it->'saleVariants','[]'::jsonb);
  pack jsonb:=it->'cigarettePack';
  actor uuid:=auth.uid();
  fingerprint text:=md5(cmd::text);
  prior public.operational_mutations%rowtype;
  category_owned boolean;
  category_added boolean:=false;
  stamp timestamptz;
  eid text:='event-'||gen_random_uuid()::text;
  changed jsonb;
  elapsed numeric;
  receipt jsonb;
begin
  if jsonb_typeof(payload) is distinct from 'object' or jsonb_typeof(cmd) is distinct from 'object'
    or payload-array['organization_id','mutation_id','entity_type','entity_id','mutation_kind','payload']<>'{}'
    or cmd-array['item','audit_log_id']<>'{}'
    or jsonb_typeof(payload->'organization_id') is distinct from 'string' or nullif(trim(org),'') is null
    or jsonb_typeof(payload->'mutation_id') is distinct from 'string' or nullif(trim(mid),'') is null
    or jsonb_typeof(payload->'entity_id') is distinct from 'string' or nullif(trim(iid),'') is null
    or payload->>'mutation_kind' is distinct from 'createInventoryItem' or payload->>'entity_type' is distinct from 'inventory_item'
    or jsonb_typeof(cmd->'audit_log_id') is distinct from 'string' or nullif(trim(audit_id),'') is null
    or jsonb_typeof(it) is distinct from 'object'
    or it-array['name','category','price','stockQty','lowStockThreshold','unit','isReusable','barcode','sellBaseItem','saleVariants','cigarettePack']<>'{}'
    or jsonb_typeof(it->'name') is distinct from 'string' or item_name is null
    or jsonb_typeof(it->'category') is distinct from 'string' or category_name is null or it->>'unit' is distinct from 'piece'
    or jsonb_typeof(it->'price') is distinct from 'number' or it->>'price' !~ '^[0-9]{1,10}(\.[0-9]{1,2})?$'
    or jsonb_typeof(it->'stockQty') is distinct from 'number' or it->>'stockQty' !~ '^[0-9]{1,9}$'
    or jsonb_typeof(it->'lowStockThreshold') is distinct from 'number' or it->>'lowStockThreshold' !~ '^[0-9]{1,9}$'
    or jsonb_typeof(it->'isReusable') is distinct from 'boolean' or jsonb_typeof(it->'sellBaseItem') is distinct from 'boolean'
    or (it ? 'barcode' and jsonb_typeof(it->'barcode')<>'string') or jsonb_typeof(variants) is distinct from 'array'
    or (pack is not null and (category_name<>'Cigarettes' or jsonb_typeof(pack)<>'object' or pack-array['size','packPrice']<>'{}'
      or jsonb_typeof(pack->'size') is distinct from 'number' or pack->>'size' !~ '^[1-9][0-9]*$'
      or jsonb_typeof(pack->'packPrice') is distinct from 'number' or pack->>'packPrice' !~ '^[0-9]+(\.[0-9]{1,2})?$'))
  then perform public.raise_operational_rpc_error('invalid_payload','Invalid new inventory item.', '{}'::jsonb); end if;
  if exists(select 1 from jsonb_array_elements(variants) v where jsonb_typeof(v)<>'object'
      or v-array['id','name','price','stockUnitsPerSale','active','barcode']<>'{}'
      or jsonb_typeof(v->'id') is distinct from 'string' or nullif(trim(v->>'id'),'') is null
      or jsonb_typeof(v->'name') is distinct from 'string' or nullif(trim(v->>'name'),'') is null
      or jsonb_typeof(v->'price') is distinct from 'number' or v->>'price' !~ '^[0-9]{1,10}(\.[0-9]{1,2})?$'
      or jsonb_typeof(v->'stockUnitsPerSale') is distinct from 'number' or v->>'stockUnitsPerSale' !~ '^[1-9][0-9]{0,8}$'
      or jsonb_typeof(v->'active') is distinct from 'boolean' or (v ? 'barcode' and jsonb_typeof(v->'barcode')<>'string'))
    or exists(select 1 from jsonb_array_elements(variants) v group by v->>'id' having count(*)>1)
    or ((it->'isReusable'='true' or category_name='Cigarettes') and (variants<>'[]' or it->'sellBaseItem'<>'true'))
  then perform public.raise_operational_rpc_error('invalid_payload','Invalid new inventory sale variants.', '{}'::jsonb); end if;
  if actor is null or public.current_user_has_org_access(org) is not true or public.current_user_org_role(org) is distinct from 'admin'
  then perform public.raise_operational_rpc_error('organization_access_denied','Only an administrator can create inventory items.', '{}'::jsonb); end if;

  perform pg_advisory_xact_lock(hashtextextended(org||chr(31)||mid,0));
  select * into prior from public.operational_mutations where organization_id=org and mutation_id=mid for update;
  if found then
    if row(prior.mutation_kind,prior.entity_type,prior.entity_id,prior.actor_id,prior.request_fingerprint,prior.status)
      is distinct from row('createInventoryItem'::text,'inventory_item'::text,iid,actor,fingerprint,'committed'::text) then
      perform public.raise_operational_rpc_error('mutation_identity_mismatch','This command ID belongs to a different request.', '{}'::jsonb);
    end if;
    return prior.canonical_result||jsonb_build_object('idempotent',true);
  end if;
  if exists(select 1 from public.operational_events where organization_id=org and metadata ? 'mutation_id' and metadata->>'mutation_id'=mid) then
    perform public.raise_operational_rpc_error('mutation_identity_mismatch','This command ID is already in use.', '{}'::jsonb);
  end if;
  insert into public.operational_mutations(organization_id,mutation_id,mutation_kind,entity_type,entity_id,actor_id,request_fingerprint,status)
    values(org,mid,'createInventoryItem','inventory_item',iid,actor,fingerprint,'processing');
  perform pg_advisory_xact_lock(hashtextextended(org||chr(31)||iid,1));
  stamp:=clock_timestamp();
  select coalesce(jsonb_agg((v-'barcode')||jsonb_strip_nulls(jsonb_build_object(
    'name',btrim(v->>'name'),'barcode',nullif(btrim(v->>'barcode'),''))) order by n),'[]'::jsonb) into variants
    from jsonb_array_elements(variants) with ordinality as entries(v,n);
  it:=(it-'barcode')||jsonb_strip_nulls(jsonb_build_object('id',iid,'name',item_name,'category',category_name,
    'barcode',barcode_value,'active',true,'saleVariants',variants));
  insert into public.inventory_items(organization_id,id,name,category,price,stock_qty,low_stock_threshold,unit,is_reusable,
    barcode,active,sell_base_item,cigarette_pack,raw_data,catalog_edit_owned,catalog_revision,catalog_row_version)
    values(org,iid,item_name,category_name,(it->>'price')::numeric,(it->>'stockQty')::numeric,(it->>'lowStockThreshold')::numeric,
      'piece',(it->>'isReusable')::boolean,barcode_value,true,(it->>'sellBaseItem')::boolean,pack,it,true,1,1)
    on conflict(organization_id,id) do nothing;
  if not found then perform public.raise_operational_rpc_error('inventory_item_exists','This inventory item ID already exists.', '{}'::jsonb); end if;

  -- A concurrent writer can insert or remove a category between statements.
  -- Return inserted names only, and protect each referenced category from a
  -- stale generic client's full-list deletion, including a legacy-created row.
  loop
    select catalog_edit_owned into category_owned from public.inventory_categories
      where organization_id=org and name=category_name for update;
    if found then
      if not category_owned then update public.inventory_categories set catalog_edit_owned=true
        where organization_id=org and name=category_name; end if;
      exit;
    end if;
    insert into public.inventory_categories(organization_id,id,name,catalog_edit_owned)
      values(org,'category-'||md5(category_name),category_name,true) on conflict(organization_id,name) do nothing;
    if found then category_added:=true; exit; end if;
  end loop;
  insert into public.sale_variants(organization_id,inventory_item_id,id,name,price,stock_units_per_sale,barcode,active,raw_data)
    select org,iid,v->>'id',v->>'name',(v->>'price')::numeric,(v->>'stockUnitsPerSale')::numeric,
      v->>'barcode',(v->>'active')::boolean,v from jsonb_array_elements(variants) v;
  insert into public.audit_logs(organization_id,id,action,entity_type,entity_id,message,audit_at,user_id,inventory_creation_mutation_id,raw_data)
    values(org,audit_id,'inventory_created','inventory_item',iid,'Created '||item_name||'.',stamp,actor::text,mid,
      jsonb_build_object('id',audit_id,'action','inventory_created','entityType','inventory_item','entityId',iid,
        'message','Created '||item_name||'.','createdAt',stamp,'userId',actor::text))
    on conflict(organization_id,id) do nothing;
  if not found then perform public.raise_operational_rpc_error('audit_id_conflict','This audit ID is already in use.', '{}'::jsonb); end if;
  changed:=jsonb_build_object('inventory_items',jsonb_build_array(iid),'sale_variants',jsonb_build_array(iid),
    'audit_logs',jsonb_build_array(audit_id),'operational_events',jsonb_build_array(eid));
  if category_added then changed:=changed||jsonb_build_object('inventory_categories',jsonb_build_array(category_name)); end if;
  elapsed:=round((extract(epoch from clock_timestamp()-started)*1000)::numeric,3);
  insert into public.operational_events(organization_id,id,event_type,entity_type,entity_id,created_by,metadata)
    values(org,eid,'inventory_item_created','inventory_item',iid,actor::text,
      jsonb_build_object('mutation_id',mid,'mutation_kind','createInventoryItem','changed_rows',changed,'server_duration_ms',elapsed));
  receipt:=jsonb_build_object('organization_id',org,'mutation_id',mid,'mutation_kind','createInventoryItem','entity_type','inventory_item',
    'entity_id',iid,'event_id',eid,'server_time',stamp,'server_duration_ms',elapsed,'changed_rows',changed,'idempotent',false,
    'active',true,'catalog_revision',1,'catalog_row_version',1);
  update public.operational_mutations set status='committed',canonical_result=receipt,updated_at=clock_timestamp() where organization_id=org and mutation_id=mid;
  return receipt;
end;
$$;
revoke all on function public.commit_inventory_item_creation(jsonb) from public,anon;
grant execute on function public.commit_inventory_item_creation(jsonb) to authenticated;
commit;
