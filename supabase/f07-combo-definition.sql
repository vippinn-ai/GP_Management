-- Run after the F07 inventory catalog compatibility adapters.
begin;
alter table public.combos add column if not exists definition_revision bigint not null default 0;
alter table public.combos alter column definition_revision set default 1;
alter table public.combos add column if not exists definition_owned boolean not null default false;
alter table public.audit_logs add column if not exists combo_definition_mutation_id text;

revoke insert,update,delete,truncate on public.combos,public.combo_fixed_items,public.combo_station_targets,
  public.combo_choice_groups,public.combo_choice_options,public.session_combo_applications,public.customer_tab_combo_applications
  from public,anon,authenticated;

create or replace function public.f07_advance_combo_revision()
returns trigger language plpgsql set search_path=public as $$
begin
  new.definition_revision:=old.definition_revision+1;
  new.raw_data:=new.raw_data-'definitionRevision';
  return new;
end;
$$;
create or replace trigger advance_combo_revision before update on public.combos for each row execute function public.f07_advance_combo_revision();

create or replace function public.f07_keep_combo_audit()
returns trigger language plpgsql set search_path=public as $$
begin
  if tg_op='DELETE' and not exists(select 1 from public.organizations where id=old.organization_id) then return old; end if;
  perform public.raise_operational_rpc_error('combo_audit_conflict','The original combo audit cannot be overwritten.', '{}'::jsonb);
  return null;
end;
$$;
create or replace trigger keep_combo_audit before update or delete on public.audit_logs for each row
when(old.combo_definition_mutation_id is not null) execute function public.f07_keep_combo_audit();

create or replace function public.f07_guard_legacy_combos(org text, combos_json jsonb, deletes jsonb, claimed_actor text)
returns void language plpgsql set search_path=public as $$
declare cid text; prior public.combos%rowtype; incoming jsonb;
begin
  for cid in select value->>'id' from jsonb_array_elements(combos_json) where value ? 'id'
    union select value from jsonb_array_elements_text(deletes) order by 1
  loop
    perform pg_advisory_xact_lock(hashtextextended(org||chr(31)||cid,2));
    select * into prior from public.combos where organization_id=org and id=cid for update;
    if found and prior.definition_owned then
      select value into incoming from jsonb_array_elements(combos_json) where value->>'id'=cid;
      if claimed_actor is distinct from auth.uid()::text or public.current_user_org_role(org) is distinct from 'admin'
        or deletes ? cid or incoming->'definitionRevision' is distinct from to_jsonb(prior.definition_revision) then
        perform public.raise_operational_rpc_error('combo_definition_changed','Refresh the combo before saving.', '{}'::jsonb);
      end if;
    end if;
  end loop;
end;
$$;
revoke all on function public.f07_guard_legacy_combos(text,jsonb,jsonb,text) from public,anon,authenticated;
do $adapter$
declare
  target oid:='public.commit_admin_data_change(jsonb)'::regprocedure;
  body text; definition text;
  old_guard text:='  perform public.f07_guard_legacy_catalog(v_organization_id,v_inventory_items,v_inventory_item_ids_to_delete,payload->>''user_id'',true);';
  combo_guard text:='  perform public.f07_guard_legacy_combos(v_organization_id,v_combos,v_combo_ids_to_delete,payload->>''user_id'');';
  anchor text:=E'  delete from public.combo_choice_options\n';
begin
  select replace(prosrc,chr(13),''),replace(pg_get_functiondef(oid),chr(13),'') into strict body,definition from pg_proc where oid=target and prosecdef;
  if strpos(body,old_guard)=0 or md5(replace(replace(body,combo_guard||chr(10),''),old_guard||chr(10),'')) not in
    ('bdb7a830e937eec62dc7314b51dc8476','f8c3f655399ab8ae7c2ecdc05b19bbe2') then raise exception 'Unrecognized legacy admin RPC'; end if;
  if strpos(body,combo_guard)=0 then execute replace(definition,anchor,combo_guard||chr(10)||anchor); end if;
end;
$adapter$;

-- These are the same base and variant options used by the inventory picker.
create or replace function public.f07_combo_option(org text, option_id text)
returns jsonb language sql stable set search_path=public as $$
  select snapshot from (
    select jsonb_build_object('inventoryItemId',i.id,'name',i.name,'sourceName',i.name,'unitPrice',i.price,'stockUnitsPerSale',1) snapshot
      from public.inventory_items i where i.organization_id=org and i.id=option_id and i.active and i.sell_base_item
    union all
    select jsonb_build_object('inventoryItemId',i.id,'saleVariantId',v.id,'name',v.name,'sourceName',i.name,'unitPrice',v.price,'stockUnitsPerSale',v.stock_units_per_sale)
      from public.sale_variants v join public.inventory_items i on i.organization_id=v.organization_id and i.id=v.inventory_item_id
      where i.organization_id=org and i.id=split_part(option_id,'::variant::',1) and v.id=substr(option_id,length(i.id)+12)
        and option_id=i.id||'::variant::'||v.id and i.active and not i.is_reusable and i.category is distinct from 'Cigarettes' and v.active
  ) options limit 1;
$$;
revoke all on function public.f07_combo_option(text,text) from public,anon,authenticated;

create or replace function public.commit_combo_definition(payload jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  started timestamptz:=clock_timestamp(); org text:=payload->>'organization_id'; mid text:=payload->>'mutation_id'; cid text:=payload->>'entity_id';
  cmd jsonb:=payload->'payload'; d jsonb:=cmd->'combo'; verb text:=cmd->>'action'; aid text:=cmd->>'audit_log_id'; actor uuid:=auth.uid();
  name_value text:=nullif(btrim(d->>'name'),''); prior public.combos%rowtype; previous public.operational_mutations%rowtype;
  fingerprint text:=md5(cmd::text); g jsonb; f jsonb; sid text; selected_option text; rev bigint; stamp timestamptz; raw jsonb;
  msg text; audit_action text; eid text:='event-'||gen_random_uuid()::text; changed jsonb; receipt jsonb; elapsed numeric;
begin
  if jsonb_typeof(payload) is distinct from 'object' or jsonb_typeof(cmd) is distinct from 'object' or jsonb_typeof(d) is distinct from 'object'
    or payload-array['organization_id','mutation_id','entity_type','entity_id','mutation_kind','user_id','payload']<>'{}'
    or cmd-array['action','audit_log_id','expected_revision','combo']<>'{}'
    or payload->>'mutation_kind' is distinct from 'saveComboDefinition' or payload->>'entity_type' is distinct from 'combo'
    or jsonb_typeof(payload->'organization_id') is distinct from 'string' or nullif(trim(org),'') is null
    or jsonb_typeof(payload->'mutation_id') is distinct from 'string' or nullif(trim(mid),'') is null
    or jsonb_typeof(payload->'entity_id') is distinct from 'string' or nullif(trim(cid),'') is null
    or jsonb_typeof(cmd->'audit_log_id') is distinct from 'string' or nullif(trim(aid),'') is null
    or verb is null or verb not in ('create','edit') or (verb='create' and cmd ? 'expected_revision')
    or (verb='edit' and (jsonb_typeof(cmd->'expected_revision') is distinct from 'number' or cmd->>'expected_revision' !~ '^[0-9]+$'))
    or d-array['name','type','active','price','includedMinutes','stationIds','fixedItems','choiceGroups']<>'{}'
    or jsonb_typeof(d->'name') is distinct from 'string' or name_value is null or d->>'type' is null or d->>'type' not in ('game','consumables')
    or jsonb_typeof(d->'active') is distinct from 'boolean' or jsonb_typeof(d->'price') is distinct from 'number' or d->>'price' !~ '^[0-9]{1,10}(\.[0-9]{1,2})?$'
    or jsonb_typeof(d->'includedMinutes') is distinct from 'number' or d->>'includedMinutes' !~ '^[0-9]{1,10}$'
    or jsonb_typeof(d->'stationIds') is distinct from 'array' or jsonb_typeof(d->'fixedItems') is distinct from 'array' or jsonb_typeof(d->'choiceGroups') is distinct from 'array'
  then perform public.raise_operational_rpc_error('invalid_payload','Invalid combo definition.', '{}'::jsonb); end if;
  if (d->>'includedMinutes')::numeric>2147483647
    or (d->>'type'='game' and (d->'stationIds'='[]' or (d->>'includedMinutes')::numeric<1))
    or (d->>'type'='consumables' and (d->'stationIds'<>'[]' or d->'includedMinutes'<>'0' or (d->'fixedItems'='[]' and d->'choiceGroups'='[]')))
    or exists(select 1 from jsonb_array_elements(d->'stationIds') s where jsonb_typeof(s)<>'string' or nullif(btrim(s#>>'{}'),'') is null)
    or exists(select 1 from jsonb_array_elements(d->'stationIds') s group by s having count(*)>1)
    or exists(select 1 from jsonb_array_elements(d->'fixedItems') f1 group by f1->>'id' having count(*)>1)
    or exists(select 1 from jsonb_array_elements(d->'choiceGroups') g1 group by g1->>'id' having count(*)>1)
  then perform public.raise_operational_rpc_error('invalid_payload','Invalid combo type, minutes or child identifiers.', '{}'::jsonb); end if;
  for f in select value from jsonb_array_elements(d->'fixedItems') loop
    if jsonb_typeof(f)<>'object' or f-array['id','sellableOptionId','quantity']<>'{}' or jsonb_typeof(f->'id') is distinct from 'string'
      or nullif(trim(f->>'id'),'') is null or jsonb_typeof(f->'sellableOptionId') is distinct from 'string' or nullif(trim(f->>'sellableOptionId'),'') is null
      or jsonb_typeof(f->'quantity') is distinct from 'number' or f->>'quantity' !~ '^[1-9][0-9]{0,8}$'
    then perform public.raise_operational_rpc_error('invalid_payload','Invalid fixed combo item.', '{}'::jsonb); end if;
  end loop;
  for g in select value from jsonb_array_elements(d->'choiceGroups') loop
    if jsonb_typeof(g)<>'object' or g-array['id','label','requiredQuantity','optionIds']<>'{}' or jsonb_typeof(g->'id') is distinct from 'string'
      or nullif(trim(g->>'id'),'') is null or jsonb_typeof(g->'label') is distinct from 'string' or nullif(trim(g->>'label'),'') is null
      or jsonb_typeof(g->'requiredQuantity') is distinct from 'number' or g->>'requiredQuantity' !~ '^[1-9][0-9]{0,8}$'
      or jsonb_typeof(g->'optionIds') is distinct from 'array' or g->'optionIds'='[]'
    then perform public.raise_operational_rpc_error('invalid_payload','Invalid combo choice group.', '{}'::jsonb); end if;
    if exists(select 1 from jsonb_array_elements(g->'optionIds') s where jsonb_typeof(s)<>'string' or nullif(trim(s#>>'{}'),'') is null)
      or exists(select 1 from jsonb_array_elements(g->'optionIds') s group by s having count(*)>1)
    then perform public.raise_operational_rpc_error('invalid_payload','Invalid choice options.', '{}'::jsonb); end if;
  end loop;
  if actor is null or payload->>'user_id' is distinct from actor::text or public.current_user_has_org_access(org) is not true or public.current_user_org_role(org) is distinct from 'admin'
  then perform public.raise_operational_rpc_error('organization_access_denied','Only an administrator can save combo definitions.', '{}'::jsonb); end if;
  perform pg_advisory_xact_lock(hashtextextended(org||chr(31)||mid,0));
  select * into previous from public.operational_mutations where organization_id=org and mutation_id=mid for update;
  if found then
    if row(previous.mutation_kind,previous.entity_type,previous.entity_id,previous.actor_id,previous.request_fingerprint,previous.status)
      is distinct from row('saveComboDefinition'::text,'combo'::text,cid,actor,fingerprint,'committed'::text)
    then perform public.raise_operational_rpc_error('mutation_identity_mismatch','This command ID belongs to a different request.', '{}'::jsonb); end if;
    return previous.canonical_result||jsonb_build_object('idempotent',true);
  end if;
  if exists(select 1 from public.operational_events where organization_id=org and metadata ? 'mutation_id' and metadata->>'mutation_id'=mid)
  then perform public.raise_operational_rpc_error('mutation_identity_mismatch','This command ID is already in use.', '{}'::jsonb); end if;
  insert into public.operational_mutations(organization_id,mutation_id,mutation_kind,entity_type,entity_id,actor_id,request_fingerprint,status)
    values(org,mid,'saveComboDefinition','combo',cid,actor,fingerprint,'processing');
  perform pg_advisory_xact_lock(hashtextextended(org||chr(31)||cid,2));
  select * into prior from public.combos where organization_id=org and id=cid for update;
  if (verb='create' and found) or (verb='edit' and (not found or to_jsonb(prior.definition_revision)<>cmd->'expected_revision')) then
    perform public.raise_operational_rpc_error('combo_definition_changed','The combo changed. Refresh before saving.', '{}'::jsonb);
  end if;
  for sid in select value from jsonb_array_elements_text(d->'stationIds') loop
    if not exists(select 1 from public.stations where organization_id=org and id=sid and mode='timed')
      and not exists(select 1 from public.combo_station_targets where organization_id=org and combo_id=cid and station_id=sid)
    then perform public.raise_operational_rpc_error('invalid_combo_reference','Select a timed station in this organization.', '{}'::jsonb); end if;
  end loop;
  for selected_option in select value->>'sellableOptionId' from jsonb_array_elements(d->'fixedItems')
    union select o from jsonb_array_elements(d->'choiceGroups') grp cross join lateral jsonb_array_elements_text(grp->'optionIds') o
  loop
    if public.f07_combo_option(org,selected_option) is null and not exists(select 1 from public.combo_fixed_items fi where fi.organization_id=org and fi.combo_id=cid and fi.sellable_option_id=selected_option)
      and not exists(select 1 from public.combo_choice_options opt where opt.organization_id=org and opt.combo_id=cid and opt.option_id=selected_option)
    then perform public.raise_operational_rpc_error('invalid_combo_reference','Select a sellable inventory option in this organization.', '{}'::jsonb); end if;
  end loop;
  stamp:=clock_timestamp();
  raw:=d||jsonb_build_object('id',cid,'name',name_value,'createdAt',coalesce(prior.raw_data->>'createdAt',prior.created_at::text,stamp::text),'updatedAt',stamp);
  if verb='create' then
    insert into public.combos(organization_id,id,name,type,active,price,included_minutes,raw_data,created_at,updated_at,definition_revision,definition_owned)
      values(org,cid,name_value,d->>'type',(d->>'active')::boolean,(d->>'price')::numeric,(d->>'includedMinutes')::int,raw,stamp,stamp,1,true)
      returning definition_revision into rev;
  else
    update public.combos set name=name_value,type=d->>'type',active=(d->>'active')::boolean,price=(d->>'price')::numeric,
      included_minutes=(d->>'includedMinutes')::int,raw_data=raw,updated_at=stamp,definition_owned=true where organization_id=org and id=cid returning definition_revision into rev;
    delete from public.combo_station_targets where organization_id=org and combo_id=cid;
    delete from public.combo_fixed_items where organization_id=org and combo_id=cid;
    delete from public.combo_choice_groups where organization_id=org and combo_id=cid;
  end if;
  insert into public.combo_station_targets(organization_id,combo_id,station_id) select org,cid,value from jsonb_array_elements_text(d->'stationIds');
  insert into public.combo_fixed_items(organization_id,combo_id,id,sellable_option_id,quantity,raw_data)
    select org,cid,value->>'id',value->>'sellableOptionId',(value->>'quantity')::numeric,value from jsonb_array_elements(d->'fixedItems');
  insert into public.combo_choice_groups(organization_id,combo_id,id,label,required_quantity,raw_data)
    select org,cid,value->>'id',value->>'label',(value->>'requiredQuantity')::int,value from jsonb_array_elements(d->'choiceGroups');
  insert into public.combo_choice_options(organization_id,combo_id,choice_group_id,option_id)
    select org,cid,grp->>'id',o from jsonb_array_elements(d->'choiceGroups') grp cross join lateral jsonb_array_elements_text(grp->'optionIds') o;
  msg:=case when verb='create' then 'Created' else 'Updated' end||' combo '||name_value||'.';
  audit_action:=case when verb='create' then 'combo_created' else 'combo_updated' end;
  insert into public.audit_logs(organization_id,id,action,entity_type,entity_id,message,audit_at,user_id,combo_definition_mutation_id,raw_data)
    values(org,aid,audit_action,'combo',cid,msg,stamp,actor::text,mid,jsonb_build_object('id',aid,'action',audit_action,'entityType','combo','entityId',cid,'message',msg,'createdAt',stamp,'userId',actor::text))
    on conflict(organization_id,id) do nothing;
  if not found then perform public.raise_operational_rpc_error('audit_id_conflict','This audit ID is already in use.', '{}'::jsonb); end if;
  changed:=jsonb_build_object('combos',jsonb_build_array(cid),'combo_station_targets',jsonb_build_array(cid),'combo_fixed_items',jsonb_build_array(cid),
    'combo_choice_groups',jsonb_build_array(cid),'combo_choice_options',jsonb_build_array(cid),'audit_logs',jsonb_build_array(aid),'operational_events',jsonb_build_array(eid));
  elapsed:=round((extract(epoch from clock_timestamp()-started)*1000)::numeric,3);
  insert into public.operational_events(organization_id,id,event_type,entity_type,entity_id,created_by,metadata) values(org,eid,'combo_definition_saved','combo',cid,actor::text,
    jsonb_build_object('mutation_id',mid,'mutation_kind','saveComboDefinition','changed_rows',changed,'server_duration_ms',elapsed));
  receipt:=jsonb_build_object('organization_id',org,'mutation_id',mid,'mutation_kind','saveComboDefinition','entity_type','combo','entity_id',cid,'event_id',eid,
    'action',verb,'active',d->'active','definition_revision',rev,'changed_rows',changed,'idempotent',false,'server_duration_ms',elapsed,'server_time',stamp);
  update public.operational_mutations set status='committed',canonical_result=receipt,updated_at=clock_timestamp() where organization_id=org and mutation_id=mid;
  return receipt;
end;
$$;
revoke all on function public.commit_combo_definition(jsonb) from public,anon;
grant execute on function public.commit_combo_definition(jsonb) to authenticated;

-- One transactional gate covers real Start, Repeat and Apply RPCs across
-- deployed versions. Start inserts lines before applications; Repeat/Apply
-- insert applications first. Validate after all writes, before commit.
create or replace function public.f07_check_combo_application()
returns trigger language plpgsql security definer set search_path=public as $$
declare
  definition public.combos%rowtype; grp jsonb; selection jsonb; option_key text; expected jsonb;
  all_selections jsonb; expected_fixed jsonb; actual_fixed jsonb; actual_lines jsonb; expected_lines jsonb; station text;
begin
  select * into definition from public.combos where organization_id=new.organization_id and id=new.combo_id for share;
  if not found then perform public.raise_operational_rpc_error('combo_definition_changed','The combo is unavailable in this organization.', '{}'::jsonb); end if;
  if not definition.definition_owned then return null; end if;
  if not definition.active or new.raw_data->'definitionRevision' is distinct from to_jsonb(definition.definition_revision)
    or new.combo_name<>definition.name or new.price<>definition.price or new.included_minutes<>definition.included_minutes
    or jsonb_typeof(new.fixed_items) is distinct from 'array' or jsonb_typeof(new.choices) is distinct from 'array'
  then perform public.raise_operational_rpc_error('combo_definition_changed','Refresh the combo and its selections before applying.', '{}'::jsonb); end if;
  if tg_table_name='session_combo_applications' then
    select station_id into station from public.sessions where organization_id=new.organization_id and id=new.session_id;
    if definition.type<>'game' or not exists(select 1 from public.combo_station_targets where organization_id=new.organization_id and combo_id=new.combo_id and station_id=station)
    then perform public.raise_operational_rpc_error('combo_definition_changed','This combo is unavailable on the selected station.', '{}'::jsonb); end if;
  elsif definition.type<>'consumables' then
    perform public.raise_operational_rpc_error('combo_definition_changed','This combo is unavailable on a customer tab.', '{}'::jsonb);
  end if;

  select coalesce(jsonb_agg(jsonb_build_array(sellable_option_id,quantity) order by sellable_option_id,quantity),'[]') into expected_fixed
    from public.combo_fixed_items where organization_id=new.organization_id and combo_id=new.combo_id;
  select coalesce(jsonb_agg(jsonb_build_array(k,v->'quantity') order by k,v->'quantity'),'[]') into actual_fixed
    from jsonb_array_elements(new.fixed_items) v cross join lateral
      (select (v->>'inventoryItemId')||coalesce('::variant::'||(v->>'saleVariantId'),'') k) key;
  if actual_fixed<>expected_fixed or jsonb_array_length(new.choices)<>(select count(*) from public.combo_choice_groups where organization_id=new.organization_id and combo_id=new.combo_id)
    or exists(select 1 from jsonb_array_elements(new.choices) ch group by ch->>'groupId' having count(*)>1)
  then perform public.raise_operational_rpc_error('combo_definition_changed','The included items or choice groups have changed.', '{}'::jsonb); end if;
  all_selections:=new.fixed_items;
  for grp in select value from jsonb_array_elements(new.choices) loop
    if jsonb_typeof(grp->'selections') is distinct from 'array' then
      perform public.raise_operational_rpc_error('combo_definition_changed','Review the combo choices before applying.', '{}'::jsonb);
    end if;
    if not exists(select 1 from public.combo_choice_groups cg where cg.organization_id=new.organization_id and cg.combo_id=new.combo_id
      and cg.id=grp->>'groupId' and cg.label=grp->>'groupLabel' and cg.required_quantity=(
        select sum(case when jsonb_typeof(s->'quantity')='number' then (s->>'quantity')::numeric end) from jsonb_array_elements(grp->'selections') s))
      or exists(select 1 from jsonb_array_elements(grp->'selections') s where not exists(select 1 from public.combo_choice_options o
        where o.organization_id=new.organization_id and o.combo_id=new.combo_id and o.choice_group_id=grp->>'groupId'
          and o.option_id=(s->>'inventoryItemId')||coalesce('::variant::'||(s->>'saleVariantId'),'')))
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
revoke all on function public.f07_check_combo_application(),public.f07_keep_combo_audit(),public.f07_advance_combo_revision() from public,anon,authenticated;
drop trigger if exists check_session_combo_definition on public.session_combo_applications;
create constraint trigger check_session_combo_definition after insert on public.session_combo_applications
  deferrable initially deferred for each row execute function public.f07_check_combo_application();
drop trigger if exists check_tab_combo_definition on public.customer_tab_combo_applications;
create constraint trigger check_tab_combo_definition after insert on public.customer_tab_combo_applications
  deferrable initially deferred for each row execute function public.f07_check_combo_application();
notify pgrst, 'reload schema';
commit;
