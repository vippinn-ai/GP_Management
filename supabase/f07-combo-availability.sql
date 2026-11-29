-- Requires f07-combo-definition.sql. Keep the existing application trigger,
-- including its shared row lock, for both legacy and server-owned definitions.
begin;
alter table public.combos add column if not exists availability_owned boolean not null default false;
do $adapter$
declare
  target oid:='public.f07_check_combo_application()'::regprocedure;
  body text;
  definition text;
  legacy oid:='public.f07_guard_legacy_combos(text,jsonb,jsonb,text)'::regprocedure;
  old_condition text:='if found and prior.definition_owned then';
  new_condition text:='if found and (prior.definition_owned or prior.availability_owned) then';
begin
  select replace(prosrc,chr(13),''),replace(pg_get_functiondef(oid),chr(13),'')
    into strict body,definition from pg_proc where oid=target and prosecdef;
  if md5(body) not in ('4fa7b566c5a297430e92ed2fb882cab7', '228d6dc519cea0f4e393a328f5790574', '97cf4090ea88cba62fa727f7847b53f5') then raise exception 'Unrecognized F07 application gate'; end if;
  select replace(prosrc,chr(13),''),replace(pg_get_functiondef(oid),chr(13),'')
    into strict body,definition from pg_proc where oid=legacy;
  if md5(replace(body,new_condition,old_condition)) <> 'ff17554cb48de9c1466bfa7463553623' then raise exception 'Unrecognized F07 legacy combo guard'; end if;
  if strpos(body,old_condition)>0 then execute replace(definition,old_condition,new_condition); end if;
end;
$adapter$;

-- Historical JSON used the UI mapper's quantity default, excluded blank IDs
-- and kept array order. These pure functions read only their argument.
create or replace function public.f07_combo_legacy_quantity(v jsonb)
returns numeric language sql immutable set search_path=pg_catalog as $$
  select case when jsonb_typeof(v) in ('number','string')
    and btrim(v#>>'{}') ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)([Ee][+-]?[0-9]+)?$'
    and pg_input_is_valid(btrim(v#>>'{}'),'numeric')
    then greatest(1,trunc((v#>>'{}')::numeric)) else 1 end;
$$;
create or replace function public.f07_combo_legacy_ids(v jsonb)
returns jsonb language sql immutable set search_path=pg_catalog as $$
  select coalesce(jsonb_agg(btrim(x#>>'{}') order by ord),'[]'::jsonb)
    from jsonb_array_elements(case when jsonb_typeof(v)='array' then v else '[]'::jsonb end) with ordinality as elements(x,ord)
    where jsonb_typeof(x)='string' and btrim(x#>>'{}')<>'';
$$;
create or replace function public.f07_combo_legacy_recipe(v jsonb)
returns jsonb language sql immutable set search_path=pg_catalog as $$
  select v||jsonb_build_object('stationIds',public.f07_combo_legacy_ids(v->'stationIds'),
    'fixedItems',coalesce((select jsonb_agg(jsonb_build_object('id',f->>'id','sellableOptionId',
      case when jsonb_typeof(f->'sellableOptionId')='string' and btrim(f->>'sellableOptionId')<>'' then f->>'sellableOptionId' else '' end,
      'quantity',public.f07_combo_legacy_quantity(f->'quantity')) order by ord)
      from jsonb_array_elements(case when jsonb_typeof(v->'fixedItems')='array' then v->'fixedItems' else '[]'::jsonb end) with ordinality as fixed(f,ord)
      where jsonb_typeof(f->'id')='string' and btrim(f->>'id')<>''),'[]'::jsonb),
    'choiceGroups',coalesce((select jsonb_agg(jsonb_build_object('id',g->>'id','label',
      case when jsonb_typeof(g->'label')='string' and btrim(g->>'label')<>'' then g->>'label' else 'Choice group' end,
      'requiredQuantity',public.f07_combo_legacy_quantity(g->'requiredQuantity'),'optionIds',public.f07_combo_legacy_ids(g->'optionIds')) order by ord)
      from jsonb_array_elements(case when jsonb_typeof(v->'choiceGroups')='array' then v->'choiceGroups' else '[]'::jsonb end) with ordinality as groups(g,ord)
      where jsonb_typeof(g->'id')='string' and btrim(g->>'id')<>''),'[]'::jsonb));
$$;
revoke all on function public.f07_combo_legacy_quantity(jsonb),public.f07_combo_legacy_ids(jsonb),public.f07_combo_legacy_recipe(jsonb) from public,anon;
grant execute on function public.f07_combo_legacy_quantity(jsonb),public.f07_combo_legacy_ids(jsonb),public.f07_combo_legacy_recipe(jsonb) to authenticated;

-- The aggregate returns complete child arrays inside each parent row, including
-- archived options and each legacy raw fallback. It shares the parent revision's
-- statement snapshot and avoids PostgREST's per-relationship response row cap.
create or replace function public.read_combo_availability_recipes(p_organization_id text,p_ids text[])
returns setof public.combos language plpgsql stable security invoker set search_path=public as $$
begin
  if auth.uid() is null or public.current_user_has_org_access(p_organization_id) is not true then
    raise exception 'This organization is unavailable.' using errcode='42501', detail='{"code":"organization_access_denied"}';
  end if;
  if p_ids is null or cardinality(p_ids)>100 then
    raise exception 'Request at most 100 combo IDs.' using errcode='22023', detail='{"code":"invalid_payload"}';
  end if;
  return query
    select resolved.* from public.combos c
    cross join lateral jsonb_populate_record(c, jsonb_build_object('raw_data',
      case when c.definition_owned then c.raw_data else public.f07_combo_legacy_recipe(c.raw_data||jsonb_build_object(
        'stationIds', coalesce((select jsonb_agg(st.station_id order by st.station_id) from public.combo_station_targets st
          where st.organization_id=c.organization_id and st.combo_id=c.id),c.raw_data->'stationIds','[]'::jsonb),
        'fixedItems', coalesce((select jsonb_agg(jsonb_build_object('id',f.id,'sellableOptionId',f.sellable_option_id,'quantity',f.quantity) order by f.created_at,f.id)
          from public.combo_fixed_items f where f.organization_id=c.organization_id and f.combo_id=c.id),c.raw_data->'fixedItems','[]'::jsonb),
        'choiceGroups', coalesce((select jsonb_agg(jsonb_build_object('id',g.id,'label',g.label,'requiredQuantity',g.required_quantity,
          'optionIds',coalesce((select jsonb_agg(o.option_id order by o.option_id) from public.combo_choice_options o
            where o.organization_id=g.organization_id and o.combo_id=g.combo_id and o.choice_group_id=g.id),g.raw_data->'optionIds','[]'::jsonb))
          order by g.created_at,g.id) from public.combo_choice_groups g where g.organization_id=c.organization_id and g.combo_id=c.id),c.raw_data->'choiceGroups','[]'::jsonb)
      )) end)) resolved
    where c.organization_id=p_organization_id and c.id=any(p_ids) order by c.id;
end;
$$;
revoke all on function public.read_combo_availability_recipes(text,text[]) from public,anon;
grant execute on function public.read_combo_availability_recipes(text,text[]) to authenticated;

create or replace function public.f07_check_combo_application()
returns trigger language plpgsql security definer set search_path=public as $$
declare
  recipe jsonb; group_definition jsonb; definition public.combos%rowtype; grp jsonb; selection jsonb; option_key text; expected jsonb;
  all_selections jsonb; expected_fixed jsonb; actual_fixed jsonb; actual_lines jsonb; expected_lines jsonb; station text;
begin
  select * into definition from public.combos where organization_id=new.organization_id and id=new.combo_id for share;
  if not found then perform public.raise_operational_rpc_error('combo_definition_changed','The combo is unavailable in this organization.', '{}'::jsonb); end if;
  if not definition.active then perform public.raise_operational_rpc_error('combo_definition_changed','This combo has been archived.', '{}'::jsonb); end if;
  if not (definition.definition_owned or definition.availability_owned) then return null; end if;
  if definition.definition_owned then recipe:=definition.raw_data;
  else select r.raw_data into strict recipe from public.read_combo_availability_recipes(new.organization_id,array[new.combo_id]) r;
  end if;
  if jsonb_typeof(recipe->'fixedItems') is distinct from 'array' or jsonb_typeof(recipe->'choiceGroups') is distinct from 'array'
    or jsonb_typeof(recipe->'stationIds') is distinct from 'array' or new.raw_data->'definitionRevision' is distinct from to_jsonb(definition.definition_revision)
    or new.combo_name<>definition.name or new.price<>definition.price or new.included_minutes<>definition.included_minutes
    or jsonb_typeof(new.fixed_items) is distinct from 'array' or jsonb_typeof(new.choices) is distinct from 'array'
  then perform public.raise_operational_rpc_error('combo_definition_changed','Refresh the combo and its selections before applying.', '{}'::jsonb); end if;
  if tg_table_name='session_combo_applications' then
    select station_id into station from public.sessions where organization_id=new.organization_id and id=new.session_id;
    if definition.type<>'game' or ((recipe->'stationIds') ? station) is not true
    then perform public.raise_operational_rpc_error('combo_definition_changed','This combo is unavailable on the selected station.', '{}'::jsonb); end if;
  elsif definition.type<>'consumables' then
    perform public.raise_operational_rpc_error('combo_definition_changed','This combo is unavailable on a customer tab.', '{}'::jsonb);
  end if;

  select coalesce(jsonb_agg(jsonb_build_array(f->>'sellableOptionId',f->'quantity') order by f->>'sellableOptionId',f->'quantity'),'[]') into expected_fixed
    from jsonb_array_elements(recipe->'fixedItems') f;
  select coalesce(jsonb_agg(jsonb_build_array(k,v->'quantity') order by k,v->'quantity'),'[]') into actual_fixed
    from jsonb_array_elements(new.fixed_items) v cross join lateral
      (select (v->>'inventoryItemId')||coalesce('::variant::'||(v->>'saleVariantId'),'') k) key;
  if actual_fixed<>expected_fixed or jsonb_array_length(new.choices)<>jsonb_array_length(recipe->'choiceGroups')
    or exists(select 1 from jsonb_array_elements(new.choices) ch group by ch->>'groupId' having count(*)>1)
  then perform public.raise_operational_rpc_error('combo_definition_changed','The included items or choice groups have changed.', '{}'::jsonb); end if;
  all_selections:=new.fixed_items;
  for grp in select value from jsonb_array_elements(new.choices) loop
    if jsonb_typeof(grp->'selections') is distinct from 'array' then
      perform public.raise_operational_rpc_error('combo_definition_changed','Review the combo choices before applying.', '{}'::jsonb);
    end if;
    select g into group_definition from jsonb_array_elements(recipe->'choiceGroups') g where g->>'id'=grp->>'groupId';
    if not found or group_definition->>'label' is distinct from grp->>'groupLabel'
      or jsonb_typeof(group_definition->'optionIds') is distinct from 'array'
      or (group_definition->>'requiredQuantity')::numeric is distinct from (
        select sum(case when jsonb_typeof(s->'quantity')='number' then (s->>'quantity')::numeric end) from jsonb_array_elements(grp->'selections') s)
      or exists(select 1 from jsonb_array_elements(grp->'selections') s where not ((group_definition->'optionIds') ?
        ((s->>'inventoryItemId')||coalesce('::variant::'||(s->>'saleVariantId'),''))))
    then perform public.raise_operational_rpc_error('combo_definition_changed','The selected choices no longer match this combo.', '{}'::jsonb); end if;
    all_selections:=all_selections||(grp->'selections');
  end loop;
  for selection in select value from jsonb_array_elements(all_selections) loop
    option_key:=(selection->>'inventoryItemId')||coalesce('::variant::'||(selection->>'saleVariantId'),'');
    expected:=public.f07_combo_option(new.organization_id,option_key);
    if expected is null or selection-'quantity'<>expected or jsonb_typeof(selection->'quantity') is distinct from 'number'
      or selection->>'quantity' !~ '^[1-9][0-9]{0,8}$' then
      perform public.raise_operational_rpc_error('combo_definition_changed','An included inventory option changed. Review the combo.', '{}'::jsonb);
    end if;
  end loop;

  select coalesce(jsonb_agg(snap order by snap),'[]') into expected_lines from (
    select jsonb_build_array(s->>'inventoryItemId',s->>'saleVariantId',s->>'name',s->'quantity',s->'stockUnitsPerSale',0,new.combo_id) snap
    from jsonb_array_elements(all_selections) s) expected_items;
  if tg_table_name='session_combo_applications' then
    select coalesce(jsonb_agg(snap order by snap),'[]') into actual_lines from (
      select jsonb_build_array(inventory_item_id,sale_variant_id,name,quantity,stock_units_per_sale,unit_price,combo_id) snap from public.session_items
      where organization_id=new.organization_id and session_id=new.session_id and combo_application_id=new.id) lines;
  else
    select coalesce(jsonb_agg(snap order by snap),'[]') into actual_lines from (
      select jsonb_build_array(inventory_item_id,sale_variant_id,name,quantity,stock_units_per_sale,unit_price,combo_id) snap from public.customer_tab_items
      where organization_id=new.organization_id and customer_tab_id=new.customer_tab_id and combo_application_id=new.id) lines;
  end if;
  if actual_lines<>expected_lines then perform public.raise_operational_rpc_error('combo_definition_changed','The included sale lines do not match the combo.', '{}'::jsonb); end if;
  return null;
end;
$$;
revoke all on function public.f07_check_combo_application() from public,anon,authenticated;

create or replace function public.commit_combo_availability(payload jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  started timestamptz:=clock_timestamp();
  org text:=payload->>'organization_id';
  mid text:=payload->>'mutation_id';
  cid text:=payload->>'entity_id';
  cmd jsonb:=payload->'payload';
  verb text:=cmd->>'action';
  aid text:=cmd->>'audit_log_id';
  actor uuid:=auth.uid();
  fingerprint text:=md5(cmd::text);
  previous public.operational_mutations%rowtype;
  combo_name text;
  current_revision bigint;
  current_active boolean;
  stamp timestamptz;
  audit_action text;
  msg text;
  eid text:='event-'||gen_random_uuid()::text;
  changed jsonb;
  receipt jsonb;
  elapsed numeric;
begin
  if jsonb_typeof(payload) is distinct from 'object' or jsonb_typeof(cmd) is distinct from 'object'
    or payload-array['organization_id','entity_id','entity_type','mutation_kind','mutation_id','user_id','payload']<>'{}'
    or cmd-array['action','expected_revision','audit_log_id']<>'{}'
    or jsonb_typeof(payload->'organization_id') is distinct from 'string' or nullif(trim(org),'') is null
    or jsonb_typeof(payload->'entity_id') is distinct from 'string' or nullif(trim(cid),'') is null
    or jsonb_typeof(payload->'mutation_id') is distinct from 'string' or nullif(trim(mid),'') is null
    or payload->>'entity_type' is distinct from 'combo' or payload->>'mutation_kind' is distinct from 'setComboAvailability'
    or verb is null or verb not in ('archive','restore')
    or jsonb_typeof(cmd->'audit_log_id') is distinct from 'string' or nullif(trim(aid),'') is null
    or jsonb_typeof(cmd->'expected_revision') is distinct from 'number' or cmd->>'expected_revision' !~ '^[0-9]+$'
  then perform public.raise_operational_rpc_error('invalid_payload','Invalid combo availability command.', '{}'::jsonb); end if;
  if actor is null or payload->>'user_id' is distinct from actor::text or public.current_user_has_org_access(org) is not true
    or public.current_user_org_role(org) is distinct from 'admin'
  then perform public.raise_operational_rpc_error('organization_access_denied','Only the signed-in administrator can change combo availability.', '{}'::jsonb); end if;

  perform pg_advisory_xact_lock(hashtextextended(org||chr(31)||mid,0));
  select * into previous from public.operational_mutations where organization_id=org and mutation_id=mid for update;
  if found then
    if row(previous.mutation_kind,previous.entity_type,previous.entity_id,previous.actor_id,previous.request_fingerprint,previous.status)
      is distinct from row('setComboAvailability'::text,'combo'::text,cid,actor,fingerprint,'committed'::text)
    then perform public.raise_operational_rpc_error('mutation_identity_mismatch','This command ID belongs to another request.', '{}'::jsonb); end if;
    return previous.canonical_result||jsonb_build_object('idempotent',true);
  end if;
  if exists(select 1 from public.operational_events where organization_id=org and metadata ? 'mutation_id' and metadata->>'mutation_id'=mid)
  then perform public.raise_operational_rpc_error('mutation_identity_mismatch','This command ID is already in use.', '{}'::jsonb); end if;

  perform pg_advisory_xact_lock(hashtextextended(org||chr(31)||cid,2));
  select name,definition_revision,active into combo_name,current_revision,current_active
    from public.combos where organization_id=org and id=cid for update;
  if not found or current_active<>(verb='archive') or to_jsonb(current_revision)<>cmd->'expected_revision'
  then perform public.raise_operational_rpc_error('combo_definition_changed','Refresh the combo before changing its availability.', '{}'::jsonb); end if;
  stamp:=clock_timestamp();
  update public.combos set active=(verb='restore'),availability_owned=true,updated_at=stamp,
    raw_data=raw_data||jsonb_build_object('active',verb='restore','updatedAt',stamp)
    where organization_id=org and id=cid returning definition_revision into current_revision;

  audit_action:=case when verb='archive' then 'combo_archived' else 'combo_restored' end;
  msg:=case when verb='archive' then 'Archived' else 'Restored' end||' combo '||combo_name||'.';
  insert into public.audit_logs(organization_id,id,action,entity_type,entity_id,message,audit_at,user_id,combo_definition_mutation_id,raw_data)
    values(org,aid,audit_action,'combo',cid,msg,stamp,actor::text,mid,
      jsonb_build_object('id',aid,'action',audit_action,'entityType','combo','entityId',cid,'message',msg,'createdAt',stamp,'userId',actor::text))
    on conflict(organization_id,id) do nothing;
  if not found then perform public.raise_operational_rpc_error('audit_id_conflict','This audit ID is already in use.', '{}'::jsonb); end if;
  changed:=jsonb_build_object('combos',jsonb_build_array(cid),'audit_logs',jsonb_build_array(aid),'operational_events',jsonb_build_array(eid));
  elapsed:=round((extract(epoch from clock_timestamp()-started)*1000)::numeric,3);
  insert into public.operational_events(organization_id,id,event_type,entity_type,entity_id,created_by,metadata)
    values(org,eid,'combo_availability_changed','combo',cid,actor::text,jsonb_build_object('mutation_id',mid,'mutation_kind','setComboAvailability','changed_rows',changed,'server_duration_ms',elapsed));
  receipt:=jsonb_build_object('organization_id',org,'entity_id',cid,'entity_type','combo','mutation_id',mid,'mutation_kind','setComboAvailability',
    'action',verb,'active',verb='restore','definition_revision',current_revision,'event_id',eid,'idempotent',false,
    'changed_rows',changed,'server_time',stamp,'server_duration_ms',elapsed);
  insert into public.operational_mutations(organization_id,mutation_id,mutation_kind,entity_type,entity_id,actor_id,request_fingerprint,status,canonical_result)
    values(org,mid,'setComboAvailability','combo',cid,actor,fingerprint,'committed',receipt);
  return receipt;
end;
$$;
revoke all on function public.commit_combo_availability(jsonb) from public,anon;
grant execute on function public.commit_combo_availability(jsonb) to authenticated;
notify pgrst, 'reload schema';
commit;
