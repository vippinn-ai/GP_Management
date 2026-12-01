-- Preflight any ambiguous historical rows before attempting installation:
-- select organization_id,session_id,id from public.session_combo_applications
-- where raw_data->>'applicationKind'='consumables' or included_minutes<=0;
-- Investigate ambiguous historical rows. Do not infer package kind from today's recipe.
-- Install before enabling the session food picker. Historical session packages
-- retain the existing game billing contract. The dedicated writer sets both
-- markers; existing session RPCs cannot insert a food-marked snapshot.
begin;
alter table public.session_combo_applications
  add column if not exists food_package boolean not null default false;
do $constraint$
begin
  if not exists(select 1 from pg_trigger where tgrelid='public.session_combo_applications'::regclass
      and tgname='check_session_combo_definition' and tgtype=5 and tgdeferrable and tginitdeferred
      and tgenabled='O' and tgqual is null and tgfoid='public.f07_check_combo_application()'::regprocedure)
    or has_table_privilege('authenticated','public.session_combo_applications','INSERT,UPDATE,DELETE,TRUNCATE')
    or has_table_privilege('anon','public.session_combo_applications','INSERT,UPDATE,DELETE,TRUNCATE') then
    raise exception 'Unrecognized F04 application validation trigger or write grants';
  end if;
  if not exists(select 1 from pg_constraint where conrelid='public.session_combo_applications'::regclass and conname='session_food_package_kind') then
    alter table public.session_combo_applications add constraint session_food_package_kind
      check (food_package = coalesce(raw_data->>'applicationKind' = 'consumables',false)
        and (not food_package or included_minutes=0));
  end if;
end;
$constraint$;

-- Apply narrow substitutions to the installed functions, preserving other
-- checkout upgrades and rejecting an unfamiliar contract.
do $upgrade$
declare
  target regprocedure;
  original text;
  revised text;
  needle text;
  replacement text;
begin
  for target,needle,replacement in select * from (values
    ('public.f07_check_combo_application()'::regprocedure,$old$if not (definition.definition_owned or definition.availability_owned) then return null; end if;$old$,$new$if not (definition.definition_owned or definition.availability_owned)
    and not coalesce((to_jsonb(new)->>'food_package')::boolean,false) then return null; end if;$new$),
    ('public.f07_check_combo_application()'::regprocedure,$old$if definition.type<>'game' or ((recipe->'stationIds') ? station) is not true$old$,$new$if (new.food_package and (definition.type<>'consumables' or definition.included_minutes<>0))
      or (not new.food_package and (definition.type<>'game' or ((recipe->'stationIds') ? station) is not true))$new$),
    ('public.calculate_financial_session_charge_v2(text,text,timestamptz,timestamptz)'::regprocedure,$old$coalesce(sum(included_minutes), 0), count(*)$old$,$new$coalesce(sum(included_minutes), 0), count(*) filter (where not food_package)$new$),
    ('public.commit_checkout_bill_v2(jsonb)'::regprocedure,$old$and id = line->>'comboApplicationId'
              and session_id = any(v_source_session_ids)$old$,$new$and id = line->>'comboApplicationId' and not food_package
              and session_id = any(v_source_session_ids)$new$),
    ('public.commit_checkout_bill_v2(jsonb)'::regprocedure,$old$and line->>'comboApplicationId' = combo.id) <> 1$old$,$new$and line->>'comboApplicationId' = combo.id) <> (case when combo.food_package then 0 else 1 end)$new$)
  ) patches(target,needle,replacement) loop
    select replace(pg_get_functiondef(target),chr(13),'') into strict original;
    if strpos(original,replacement)>0 then continue; end if;
    if (length(original)-length(replace(original,needle,'')))/length(needle)<>1 then
      raise exception 'Unrecognized F04 prerequisite in %',target;
    end if;
    revised:=replace(original,needle,replacement);
    execute revised;
  end loop;
end;
$upgrade$;

create or replace function public.apply_session_consumables_combo(payload jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  v_organization_id text := nullif(payload->>'organization_id', '');
  v_mutation_id text := nullif(payload->>'mutation_id', '');
  v_mutation_kind text := nullif(payload->>'mutation_kind', '');
  v_user_id text := nullif(payload->>'user_id', '');
  v_session_id text := nullif(payload #>> '{payload,sessionId}', '');
  v_combo_application jsonb := coalesce(payload #> '{payload,comboApplication}', '{}'::jsonb);
  v_items jsonb := coalesce(payload #> '{payload,items}', '[]'::jsonb);
  v_stock_movements jsonb := coalesce(payload #> '{payload,stockMovements}', '[]'::jsonb);
  v_audit_log jsonb := coalesce(payload #> '{payload,auditLog}', '{}'::jsonb);
  v_combo_application_id text := nullif(v_combo_application->>'id', '');
  v_session_status text;
  v_required_stock jsonb := '[]'::jsonb;
  v_required record;
  v_item_name text;
  v_item_stock numeric;
  v_session_reserved numeric := 0;
  v_tab_reserved numeric := 0;
  v_available numeric := 0;
  v_session_item_ids jsonb := '[]'::jsonb;
  v_stock_movement_ids jsonb := '[]'::jsonb;
  v_event_id text;
  v_audit_log_id text := nullif(v_audit_log->>'id', '');

  prior public.operational_events%rowtype;
  before_revision timestamptz;
  after_revision timestamptz;
  request_digest text := encode(sha256(convert_to((payload->'payload')::text,'UTF8')),'hex');
  receipt jsonb;
begin
  if auth.uid() is null or auth.uid()::text is distinct from v_user_id
    or public.current_user_has_org_access(v_organization_id) is not true
    or coalesce(public.current_user_org_role(v_organization_id)::text,'') not in ('admin','manager','receptionist') then
    perform public.raise_operational_rpc_error('organization_access_denied','This session is unavailable.', '{}'::jsonb);
  end if;
  if v_mutation_kind is distinct from 'applySessionConsumablesCombo' or v_mutation_id is null
    or payload->>'entity_type' is distinct from 'session' or payload->>'entity_id' is distinct from v_session_id
    or v_session_id is null or v_combo_application_id is null or v_audit_log_id is null
    or v_combo_application->>'applicationKind' is distinct from 'consumables'
    or v_combo_application->'includedMinutes' is distinct from '0'::jsonb
    or jsonb_typeof(v_items) is distinct from 'array' or jsonb_array_length(v_items)=0
    or jsonb_typeof(v_stock_movements) is distinct from 'array'
    or v_audit_log->>'userId' is distinct from v_user_id or v_audit_log->>'entityId' is distinct from v_session_id
    or v_audit_log->>'action' is distinct from 'session_consumables_combo_applied'
    or v_audit_log->>'entityType' is distinct from 'session' then
    perform public.raise_operational_rpc_error('invalid_payload','Review the food combo and try again.', '{}'::jsonb);
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_organization_id||chr(31)||v_mutation_id,0));
  select * into prior from public.operational_events where organization_id=v_organization_id and metadata->>'mutation_id'=v_mutation_id;
  if found then
    if prior.event_type is distinct from 'apply_session_consumables_combo' or prior.created_by is distinct from v_user_id
      or prior.entity_id is distinct from v_session_id or prior.metadata->>'request_digest' is distinct from request_digest then
      perform public.raise_operational_rpc_error('mutation_identity_mismatch','This command ID belongs to another application.', '{}'::jsonb);
    end if;
    return prior.metadata->'receipt' || jsonb_build_object('idempotent',true);
  end if;
  if exists(select 1 from public.operational_mutations where organization_id=v_organization_id and mutation_id=v_mutation_id) then
    perform public.raise_operational_rpc_error('mutation_identity_mismatch','This command ID is already in use.', '{}'::jsonb);
  end if;
  select status,updated_at into v_session_status,before_revision from public.sessions
    where organization_id=v_organization_id and id=v_session_id and mode='timed' for update;
  if not found or v_session_status not in ('active','paused') then
    perform public.raise_operational_rpc_error('session_not_open','This game is no longer open.', '{}'::jsonb);
  end if;
  if before_revision is distinct from (payload#>>'{payload,expectedRevision}')::timestamptz then
    perform public.raise_operational_rpc_error('session_revision_conflict','Refresh the session before applying the combo.', '{}'::jsonb);
  end if;
  if exists(select 1 from jsonb_array_elements(v_items) item where nullif(item->>'id','') is null
      or item->>'comboApplicationId' is distinct from v_combo_application_id
      or item->>'comboId' is distinct from v_combo_application->>'comboId'
      or item ? 'soldAsPackOf' or item->'unitPrice' is distinct from '0'::jsonb)
    or exists(select 1 from jsonb_array_elements(v_stock_movements) movement where nullif(movement->>'id','') is null
      or movement->>'type' is distinct from 'session_reservation' or movement->>'userId' is distinct from v_user_id
      or movement ? 'relatedBillId') then
    perform public.raise_operational_rpc_error('invalid_payload','The reservation rows do not match the package.', '{}'::jsonb);
  end if;
  select coalesce(
    jsonb_agg(
      jsonb_build_object('item_id', required.item_id, 'required_quantity', required.required_quantity)
      order by required.item_id
    ),
    '[]'::jsonb
  )
  into v_required_stock
  from (
    select
      item->>'inventoryItemId' as item_id,
      sum(
        coalesce(nullif(item->>'quantity', '')::numeric, 0) *
        coalesce(
          nullif(item->>'stockUnitsPerSale', '')::numeric,
          nullif(item->>'soldAsPackOf', '')::numeric,
          1
        )
      ) as required_quantity
    from jsonb_array_elements(v_items) as item
    where nullif(item->>'inventoryItemId', '') is not null
    group by item->>'inventoryItemId'
  ) required;

  for v_required in
    select item_id, required_quantity
    from jsonb_to_recordset(v_required_stock) as stock(item_id text, required_quantity numeric)
    order by item_id
  loop
    select inventory_items.name, inventory_items.stock_qty
    into v_item_name, v_item_stock
    from public.inventory_items
    where inventory_items.organization_id = v_organization_id
      and inventory_items.id = v_required.item_id
    for update;

    if v_item_name is null then
      perform public.raise_operational_rpc_error(
        'inventory_item_missing',
        'An inventory item used by this combo no longer exists.',
        jsonb_build_object('item_id', v_required.item_id)
      );
    end if;

    select coalesce(
      sum(session_items.quantity * coalesce(session_items.stock_units_per_sale, session_items.sold_as_pack_of, 1)),
      0
    )
    into v_session_reserved
    from public.session_items
    join public.sessions
      on sessions.organization_id = session_items.organization_id
     and sessions.id = session_items.session_id
    where session_items.organization_id = v_organization_id
      and session_items.inventory_item_id = v_required.item_id
      and sessions.status <> 'closed';

    select coalesce(
      sum(customer_tab_items.quantity * coalesce(customer_tab_items.stock_units_per_sale, customer_tab_items.sold_as_pack_of, 1)),
      0
    )
    into v_tab_reserved
    from public.customer_tab_items
    join public.customer_tabs
      on customer_tabs.organization_id = customer_tab_items.organization_id
     and customer_tabs.id = customer_tab_items.customer_tab_id
    where customer_tab_items.organization_id = v_organization_id
      and customer_tab_items.inventory_item_id = v_required.item_id
      and customer_tabs.status = 'open';

    v_available := greatest(0, v_item_stock - v_session_reserved - v_tab_reserved);

    if v_required.required_quantity > v_available then
      perform public.raise_operational_rpc_error(
        'insufficient_stock',
        v_item_name || ' no longer has enough available stock.',
        jsonb_build_object(
          'item_id', v_required.item_id,
          'item_name', v_item_name,
          'required_quantity', v_required.required_quantity,
          'available_quantity', v_available
        )
      );
    end if;
  end loop;


  if (select coalesce(jsonb_agg(row_key order by row_key),'[]'::jsonb) from (
        select jsonb_build_array(item->>'inventoryItemId',-(item->>'quantity')::numeric * (item->>'stockUnitsPerSale')::numeric) row_key
        from jsonb_array_elements(v_items) item join public.inventory_items i
          on i.organization_id=v_organization_id and i.id=item->>'inventoryItemId' where not i.is_reusable) needed)
    is distinct from (select coalesce(jsonb_agg(row_key order by row_key),'[]'::jsonb) from (
        select jsonb_build_array(m->>'itemId',(m->>'quantity')::numeric) row_key from jsonb_array_elements(v_stock_movements) m) supplied) then
    perform public.raise_operational_rpc_error('invalid_payload','Stock movements do not match the reserved quantities.', '{}'::jsonb);
  end if;
  insert into public.session_combo_applications (
    organization_id,
    session_id,
    id,
    combo_id,
    food_package,
    combo_name,
    price,
    included_minutes,
    applied_at,
    fixed_items,
    choices,
    raw_data
  )
  values (
    v_organization_id,
    v_session_id,
    v_combo_application_id,
    nullif(v_combo_application->>'comboId', ''),
    true,
    coalesce(nullif(v_combo_application->>'comboName', ''), 'Combo'),
    coalesce(nullif(v_combo_application->>'price', '')::numeric, 0),
    coalesce(nullif(v_combo_application->>'includedMinutes', '')::integer, 0),
    nullif(v_combo_application->>'appliedAt', '')::timestamptz,
    coalesce(v_combo_application->'fixedItems', '[]'::jsonb),
    coalesce(v_combo_application->'choices', '[]'::jsonb),
    v_combo_application
  );

  insert into public.session_items (
    organization_id,
    session_id,
    id,
    inventory_item_id,
    name,
    quantity,
    unit_price,
    added_at,
    sold_as_pack_of,
    sale_variant_id,
    stock_units_per_sale,
    combo_application_id,
    combo_id,
    raw_data
  )
  select
    v_organization_id,
    v_session_id,
    item->>'id',
    nullif(item->>'inventoryItemId', ''),
    coalesce(nullif(item->>'name', ''), 'Combo item'),
    coalesce(nullif(item->>'quantity', '')::numeric, 0),
    coalesce(nullif(item->>'unitPrice', '')::numeric, 0),
    nullif(item->>'addedAt', '')::timestamptz,
    nullif(item->>'soldAsPackOf', '')::numeric,
    nullif(item->>'saleVariantId', ''),
    nullif(item->>'stockUnitsPerSale', '')::numeric,
    nullif(item->>'comboApplicationId', ''),
    nullif(item->>'comboId', ''),
    item
  from jsonb_array_elements(v_items) as item
  where item ? 'id';

  select coalesce(jsonb_agg(item->>'id' order by item->>'id'), '[]'::jsonb)
  into v_session_item_ids
  from jsonb_array_elements(v_items) as item
  where item ? 'id';

  insert into public.stock_movements (
    organization_id,
    id,
    item_id,
    type,
    quantity,
    reason,
    movement_at,
    user_id,
    related_bill_id,
    raw_data
  )
  select
    v_organization_id,
    movement->>'id',
    nullif(movement->>'itemId', ''),
    coalesce(nullif(movement->>'type', ''), 'session_reservation'),
    coalesce(nullif(movement->>'quantity', '')::numeric, 0),
    nullif(movement->>'reason', ''),
    nullif(movement->>'createdAt', '')::timestamptz,
    nullif(movement->>'userId', ''),
    nullif(movement->>'relatedBillId', ''),
    movement
  from jsonb_array_elements(v_stock_movements) as movement
  where movement ? 'id';

  select coalesce(jsonb_agg(movement->>'id' order by movement->>'id'), '[]'::jsonb)
  into v_stock_movement_ids
  from jsonb_array_elements(v_stock_movements) as movement
  where movement ? 'id';

  update public.sessions
  set
    raw_data = jsonb_set(
      jsonb_set(
        coalesce(sessions.raw_data, '{}'::jsonb),
        '{comboApplications}',
        coalesce(sessions.raw_data->'comboApplications', '[]'::jsonb) || jsonb_build_array(v_combo_application),
        true
      ),
      '{items}',
      coalesce(sessions.raw_data->'items', '[]'::jsonb) || v_items,
      true
    ),
    updated_at = timezone('utc', now())
  where sessions.organization_id = v_organization_id
    and sessions.id = v_session_id returning updated_at into strict after_revision;

  if v_audit_log_id is not null then
    insert into public.audit_logs (
      organization_id,
      id,
      action,
      entity_type,
      entity_id,
      message,
      audit_at,
      user_id,
      raw_data
    )
    values (
      v_organization_id,
      v_audit_log_id,
      'session_consumables_combo_applied',
      nullif(v_audit_log->>'entityType', ''),
      nullif(v_audit_log->>'entityId', ''),
      nullif(v_audit_log->>'message', ''),
      nullif(v_audit_log->>'createdAt', '')::timestamptz,
      nullif(v_audit_log->>'userId', ''),
      v_audit_log
    );
  end if;


  if after_revision<=before_revision then
    perform public.raise_operational_rpc_error('session_revision_conflict','Refresh the session before retrying.', '{}'::jsonb);
  end if;
  v_event_id:=gen_random_uuid()::text;
  receipt:=jsonb_build_object('mutation_kind',v_mutation_kind,'mutation_id',v_mutation_id,'organization_id',v_organization_id,
    'entity_type','session','entity_id',v_session_id,'event_id',v_event_id,'actor_id',v_user_id,
    'combo_application_id',v_combo_application_id,'server_time',clock_timestamp(),
    'session_revision_before',before_revision,'session_revision_after',after_revision,'changed_rows',
    jsonb_build_object('sessions',jsonb_build_array(v_session_id),'session_combo_applications',jsonb_build_array(v_combo_application_id),
      'session_items',v_session_item_ids,'stock_movements',v_stock_movement_ids,'audit_logs',jsonb_build_array(v_audit_log_id),
      'operational_events',jsonb_build_array(v_event_id)));
  insert into public.operational_events(organization_id,id,event_type,entity_type,entity_id,created_by,metadata)
    values(v_organization_id,v_event_id,'apply_session_consumables_combo','session',v_session_id,v_user_id,
      jsonb_build_object('mutation_id',v_mutation_id,'mutation_kind',v_mutation_kind,'combo_application_id',v_combo_application_id,
        'request_digest',request_digest,'changed_rows',receipt->'changed_rows','receipt',receipt));
  return receipt;
end;
$$;
revoke all on function public.apply_session_consumables_combo(jsonb) from public,anon,service_role;
grant execute on function public.apply_session_consumables_combo(jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
