-- Preserve the existing admin profile edit across normalized records.
begin;
create or replace function public.update_customer_profile(payload jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  org text := payload->>'organization_id';
  cid text := payload->>'customer_id';
  actor uuid := auth.uid();
  cmd text := nullif(payload->>'mutation_id','');
  new_name text := nullif(trim(payload->>'name'),'');
  new_phone text := nullif(trim(payload->>'phone'),'');
  normalized_phone text := regexp_replace(regexp_replace(coalesce(new_phone,''),'[^0-9+]','','g'),'(?<!^)\+','','g');
  audit text := gen_random_uuid()::text;
  customer public.customers%rowtype;
  prior public.operational_mutations%rowtype;
  sessions_changed jsonb;
  tabs_changed jsonb;
  bills_changed jsonb;
  result jsonb;
begin
  if actor is null or public.current_user_org_role(org) is distinct from 'admin' or
     not exists(select 1 from public.profiles where id=actor and active) then
    raise exception 'Administrator required' using errcode='42501'; end if;
  if cid is null or cmd is null or new_name is null or not (payload ?& array['previous_name','previous_phone','phone']) then
    raise exception 'Incomplete customer change'; end if;
  perform pg_advisory_xact_lock(hashtextextended(org||chr(31)||cmd,0));
  select * into prior from public.operational_mutations where organization_id=org and mutation_id=cmd;
  if found then
    if prior.actor_id<>actor or prior.mutation_kind<>'updateCustomerProfile' or prior.request_fingerprint<>md5(payload::text) or prior.status<>'committed'
      then raise exception 'Customer command mismatch'; end if;
    return prior.canonical_result;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(org||':profile:'||coalesce(nullif(normalized_phone,''),lower(new_name)),0));
  select * into customer from public.customers where organization_id=org and id=cid for update;
  if not found or customer.name is distinct from payload->>'previous_name' or coalesce(customer.phone,'') is distinct from payload->>'previous_phone'
    then raise exception 'Customer changed. Reopen the current profile.'; end if;
  if exists(select 1 from public.customers c where c.organization_id=org and c.id<>cid
    and regexp_replace(regexp_replace(coalesce(c.phone,''),'[^0-9+]','','g'),'(?<!^)\+','','g')=normalized_phone
    and (normalized_phone<>'' or lower(regexp_replace(trim(c.name),'\s+',' ','g'))=lower(regexp_replace(new_name,'\s+',' ','g'))))
    then raise exception 'Another customer already has these details'; end if;
  update public.customers set name=new_name,phone=new_phone,
    raw_data=raw_data||jsonb_build_object('name',new_name,'phone',new_phone)
    where organization_id=org and id=cid;
  with changed as (update public.sessions set customer_name=new_name,customer_phone=new_phone,
    raw_data=raw_data||jsonb_build_object('customerName',new_name,'customerPhone',new_phone)
    where organization_id=org and customer_id=cid returning id)
    select coalesce(jsonb_agg(id),'[]') into sessions_changed from changed;
  with changed as (update public.customer_tabs set customer_name=new_name,customer_phone=new_phone,
    raw_data=raw_data||jsonb_build_object('customerName',new_name,'customerPhone',new_phone)
    where organization_id=org and customer_id=cid returning id)
    select coalesce(jsonb_agg(id),'[]') into tabs_changed from changed;
  with changed as (update public.bills set customer_name=new_name,customer_phone=new_phone,
    raw_data=raw_data||jsonb_build_object('customerName',new_name,'customerPhone',new_phone)
    where organization_id=org and customer_id=cid returning id)
    select coalesce(jsonb_agg(id),'[]') into bills_changed from changed;
  insert into public.audit_logs(organization_id,id,action,entity_type,entity_id,user_id,audit_at,message)
    values(org,audit,'customer_profile_updated','customer',cid,actor::text,clock_timestamp(),
      format('Customer updated from %s (%s) to %s (%s)',customer.name,customer.phone,new_name,new_phone));
  insert into public.operational_events(organization_id,event_type,entity_type,entity_id,created_by,metadata)
    values(org,'customer_profile_updated','customer',cid,actor::text,jsonb_build_object('mutation_id',cmd,
      'changed_rows',jsonb_build_object('customers',jsonb_build_array(cid),'sessions',sessions_changed,
        'customer_tabs',tabs_changed,'bills',bills_changed,'audit_logs',jsonb_build_array(audit))));
  result := jsonb_build_object('organization_id',org,'customer_id',cid,'mutation_id',cmd);
  insert into public.operational_mutations(organization_id,mutation_id,mutation_kind,entity_type,entity_id,actor_id,request_fingerprint,status,canonical_result)
    values(org,cmd,'updateCustomerProfile','customer',cid,actor,md5(payload::text),'committed',result);
  return result;
end $$;
revoke all on function public.update_customer_profile(jsonb) from public,anon;
grant execute on function public.update_customer_profile(jsonb) to authenticated;
commit;
