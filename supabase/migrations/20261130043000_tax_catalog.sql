-- Tax collection is disabled. Component rates in this catalog are proposals only.
create table if not exists public.tax_catalog_revisions (
  organization_id text not null references public.organizations(id),
  revision bigint not null check (revision > 0),
  categories jsonb not null,
  assignments jsonb not null,
  changed_by uuid not null,
  changed_at timestamptz not null default now(),
  inventory_command_id text,
  primary key (organization_id, revision),
  unique (organization_id, inventory_command_id)
);
alter table public.tax_catalog_revisions add column if not exists inventory_command_payload jsonb;
alter table public.tax_catalog_revisions add column if not exists inventory_command_receipt jsonb;
alter table public.tax_catalog_revisions enable row level security;
revoke all on public.tax_catalog_revisions from public, anon, authenticated, service_role;

create or replace function public.read_tax_catalog(p_org text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  if not public.current_user_has_org_access(p_org) then
    raise exception 'Active venue membership required' using errcode='42501';
  end if;
  select jsonb_build_object('revision', revision, 'categories', categories, 'assignments', assignments,
    'changedAt', changed_at, 'changedBy', changed_by) into result
  from public.tax_catalog_revisions where organization_id=p_org order by revision desc limit 1;
  return coalesce(result, jsonb_build_object('revision',0,'assignments','{}'::jsonb,'categories',
    '[{"id":"food","name":"Food","retired":false,"components":[]},{"id":"alcohol","name":"Alcohol","retired":false,"components":[]},{"id":"games","name":"Games","retired":false,"components":[]},{"id":"other","name":"Other","retired":false,"components":[]}]'::jsonb));
end $$;

create or replace function public.save_tax_catalog(p_org text,p_revision bigint,p_categories jsonb,p_assignments jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare prior jsonb; category jsonb; component jsonb;
begin
  if public.current_user_org_role(p_org) is distinct from 'admin' then
    raise exception 'Administrator access required' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('tax-catalog:'||p_org,0));
  prior := public.read_tax_catalog(p_org);
  if (prior->>'revision')::bigint is distinct from p_revision then
    raise exception 'Tax settings changed on another till. Reload the latest settings and reapply your edit.';
  end if;
  if jsonb_typeof(p_categories) is distinct from 'array' or jsonb_typeof(p_assignments) is distinct from 'object'
    or jsonb_array_length(p_categories) not between 4 and 100 then raise exception 'Invalid tax categories'; end if;
  for category in select value from jsonb_array_elements(p_categories) loop
    if jsonb_typeof(category) is distinct from 'object' or category - array['id','name','components','retired'] <> '{}'
      or category->>'id' in ('constructor','prototype','__proto__')
      or coalesce(category->>'id','') !~ '^[a-z][a-z0-9-]{0,79}$'
      or jsonb_typeof(category->'name') is distinct from 'string'
      or length(trim(category->>'name')) not between 1 and 40
      or (category->>'name') ~ '[[:cntrl:]]'
      or jsonb_typeof(category->'retired') is distinct from 'boolean'
      or jsonb_typeof(category->'components') is distinct from 'array' or jsonb_array_length(category->'components')>8
      then raise exception 'Invalid tax category'; end if;
    for component in select value from jsonb_array_elements(category->'components') loop
      if jsonb_typeof(component) is distinct from 'object' or component - array['name','percent'] <> '{}'
        or jsonb_typeof(component->'name') is distinct from 'string' or length(trim(component->>'name')) not between 1 and 24
        or (component->>'name') ~ '[[:cntrl:]]' or jsonb_typeof(component->'percent') is distinct from 'number'
        or (component->>'percent')::numeric not between 0 and 100 or round((component->>'percent')::numeric,2)<>(component->>'percent')::numeric
        then raise exception 'Invalid draft tax component'; end if;
    end loop;
    if exists (select 1 from jsonb_array_elements(category->'components') group by lower(trim(value->>'name')) having count(*)>1)
      then raise exception 'Duplicate component names'; end if;
  end loop;
  if exists(select 1 from jsonb_array_elements(p_categories) group by value->>'id' having count(*)>1)
    or exists(select 1 from jsonb_array_elements(p_categories) group by lower(trim(value->>'name')) having count(*)>1)
    or exists(select 1 from jsonb_array_elements(prior->'categories') old where not exists(
      select 1 from jsonb_array_elements(p_categories) c where c->>'id'=old->>'id'
        and (old->>'id' not in ('food','alcohol','games','other') or ((c->>'retired')::boolean=false and c->>'name'=old->>'name'))))
    then raise exception 'Keep unique categories and retain the four standard categories'; end if;
  if exists(select 1 from jsonb_each_text(p_assignments) a where
    not exists(select 1 from jsonb_array_elements(p_categories) c where c->>'id'=a.value and (c->>'retired')::boolean=false)
    or not exists(select 1 from public.inventory_items i where i.organization_id=p_org and i.id=a.key))
    then raise exception 'Assign existing items to active venue tax categories'; end if;
  if prior->'categories'=p_categories and prior->'assignments'=p_assignments then return prior; end if;
  insert into public.tax_catalog_revisions(organization_id,revision,categories,assignments,changed_by)
  values (p_org,p_revision+1,p_categories,p_assignments,auth.uid());
  return public.read_tax_catalog(p_org);
end $$;

revoke all on function public.read_tax_catalog(text), public.save_tax_catalog(text,bigint,jsonb,jsonb) from public,anon;
grant execute on function public.read_tax_catalog(text), public.save_tax_catalog(text,bigint,jsonb,jsonb) to authenticated;

-- Preserve the existing item writers and idempotency. The stock/catalog change and
-- its explicit assignment commit or roll back together, including legacy till builds.
create or replace function public.commit_tax_inventory_change(payload jsonb, p_item text,p_category text,p_revision bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare org text:=payload->>'organization_id'; command text:=payload->>'mutation_id'; result jsonb;
  catalog jsonb; replay public.tax_catalog_revisions%rowtype; next_assignments jsonb;
begin
  if public.current_user_org_role(org) is distinct from 'admin' then raise exception 'Administrator access required' using errcode='42501'; end if;
  if nullif(command,'') is null or nullif(p_item,'') is null or p_category is null then raise exception 'Incomplete item assignment'; end if;
  perform pg_advisory_xact_lock(hashtextextended('tax-catalog:'||org,0));
  select * into replay from public.tax_catalog_revisions where organization_id=org and inventory_command_id=command;
  if found then
    if replay.changed_by is distinct from auth.uid() or p_item is distinct from
       (case when payload->>'mutation_kind'='commitAdminDataChange' then payload#>>'{payload,auditLogs,0,entityId}' else payload->>'entity_id' end)
      or (replay.assignments->>p_item) is distinct from p_category
      or replay.revision is distinct from p_revision+1 or replay.inventory_command_payload is distinct from payload
      or replay.inventory_command_receipt is null then
      raise exception 'Inventory assignment retry does not match the original command';
    end if;
    return replay.inventory_command_receipt || jsonb_build_object('idempotent',true);
  end if;
  case payload->>'mutation_kind'
    when 'createInventoryItem' then
      if p_item is distinct from payload->>'entity_id' then raise exception 'Inventory item mismatch'; end if;
      result := public.commit_inventory_item_creation(payload);
    when 'editInventoryItem' then
      if p_item is distinct from payload->>'entity_id' then raise exception 'Inventory item mismatch'; end if;
      result := public.commit_inventory_item_edit(payload);
    when 'commitAdminDataChange' then
      if jsonb_array_length(payload#>'{payload,inventoryItems}') > 1
        or (jsonb_array_length(payload#>'{payload,inventoryItems}') = 1 and p_item is distinct from payload#>>'{payload,inventoryItems,0,id}')
        or p_item is distinct from payload#>>'{payload,auditLogs,0,entityId}' then raise exception 'Inventory item mismatch'; end if;
      result := public.commit_admin_data_change(payload);
    else raise exception 'Unsupported inventory command';
  end case;
  if not exists(select 1 from public.inventory_items i where i.organization_id=org and i.id=p_item) then raise exception 'Inventory item was not saved in this venue'; end if;
  catalog := public.read_tax_catalog(org);
  if (catalog->>'revision')::bigint is distinct from p_revision then raise exception 'Tax settings changed. Reopen the inventory item.'; end if;
  if not exists(select 1 from jsonb_array_elements(catalog->'categories') c where c->>'id'=p_category and not (c->>'retired')::boolean)
    then raise exception 'Choose an active tax category'; end if;
  next_assignments := (catalog->'assignments') || jsonb_build_object(p_item,p_category);
  insert into public.tax_catalog_revisions(organization_id,revision,categories,assignments,changed_by,inventory_command_id,inventory_command_payload,inventory_command_receipt)
  values (org,p_revision+1,catalog->'categories',next_assignments,auth.uid(),command,payload,result);
  return result;
end $$;
revoke all on function public.commit_tax_inventory_change(jsonb,text,text,bigint) from public,anon;
grant execute on function public.commit_tax_inventory_change(jsonb,text,text,bigint) to authenticated;
