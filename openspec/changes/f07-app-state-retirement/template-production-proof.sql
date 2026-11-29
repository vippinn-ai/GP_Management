-- Entire command and fixture lifecycle is rolled back, including audits and events.
begin isolation level repeatable read;
set local lock_timeout='2s';
set local statement_timeout='20s';
create temporary table template_proof(result jsonb) on commit drop;
create function pg_temp.recurring_total(period_start date, period_end date)
returns numeric language sql as $$
  with months as (select month::date first_day,(month+interval '1 month')::date next_month
    from generate_series(date_trunc('month',period_start),date_trunc('month',period_end),interval '1 month') month)
  select round(coalesce(sum((case when o.id is null then (v->>'amount')::numeric
    when o.raw_data->'amount'='null'::jsonb or o.amount is null then null
    else coalesce(nullif(o.raw_data->>'amount','')::numeric,o.amount) end)
    * (least(period_end,next_month-1)-greatest(period_start,first_day)+1)/(next_month-first_day)),0),2)
  from months cross join public.expense_templates t cross join lateral public.f07_expense_template_value(t) v
  left join public.expense_template_overrides o on o.organization_id=t.organization_id and o.template_id=t.id
    and o.month_key=to_char(first_day,'YYYY-MM')
  where t.organization_id='org-primary' and (v->>'active')::boolean and v->>'startMonth'<=to_char(first_day,'YYYY-MM')
$$;
do $proof$
declare
  org text:='org-primary'; tid text:='f07-prod-recurring-proof-'||gen_random_uuid(); actor uuid;
  y int:=extract(year from timezone('Asia/Kolkata',now())); jan date:=make_date(y,1,1); nov date:=make_date(y,11,1);
  cmd jsonb; fields jsonb; envelope jsonb; receipts jsonb[]:='{}'; commands jsonb[]:='{}'; r jsonb;
  baseline numeric[]; totals numeric[]; result_rows jsonb:='[]'; jan_delta int[]:=array[0,150,300]; nov_delta int[]:=array[310,310,620]; i int;
begin
  select m.user_id into strict actor from organization_members m join profiles p on p.id=m.user_id
    where m.organization_id=org and m.role='admin' and m.active and p.active order by m.user_id limit 1;
  baseline:=array[pg_temp.recurring_total(jan,jan+14),pg_temp.recurring_total(nov,nov+29)];
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
  envelope:=jsonb_build_object('organization_id',org,'entity_type','expense_template','entity_id',tid,'user_id',actor);
  fields:=jsonb_build_object('title','F07 transaction-only verification','category','Rent','frequency','monthly','amount',310,'active',true,'startMonth',to_char(nov,'YYYY-MM'));
  for i in 1..3 loop
    cmd:=envelope||jsonb_build_object('mutation_id',tid||'-'||i,'mutation_kind',(array['createExpenseTemplate','backfillExpenseTemplate','editExpenseTemplate'])[i],
      'payload',jsonb_build_object('audit_log_id',tid||'-audit-'||i)||case i
        when 1 then jsonb_build_object('template',fields)
        when 2 then jsonb_build_object('expected_revision',r#>>'{template,remoteRevision}','january_month',to_char(jan,'YYYY-MM'))
        else jsonb_build_object('expected_revision',r#>>'{template,remoteRevision}','template',fields||jsonb_build_object('amount',620,'startMonth',to_char(jan,'YYYY-MM'))) end);
    execute 'set local role authenticated';
    r:=public.commit_recurring_expense_template(cmd);
    execute 'reset role';
    commands:=array_append(commands,cmd); receipts:=array_append(receipts,r);
    totals:=array[pg_temp.recurring_total(jan,jan+14),pg_temp.recurring_total(nov,nov+29)];
    if totals<>array[baseline[1]+jan_delta[i],baseline[2]+nov_delta[i]] then raise exception 'Prorated totals mismatch at step %',i; end if;
    result_rows:=result_rows||jsonb_build_array(jsonb_build_object('operation',cmd->>'mutation_kind','january_1_to_15',totals[1],'november',totals[2],'server_ms',r->'server_duration_ms'));
  end loop;
  execute 'set local role authenticated';
  for i in 1..3 loop
    if public.commit_recurring_expense_template(commands[i]) is distinct from (receipts[i]||'{"idempotent":true}'::jsonb)
    then raise exception 'Retry mismatch'; end if;
  end loop;
  execute 'reset role';
  if (select count(*) from public.operational_mutations where entity_id=tid and status='committed')<>3
    or (select count(*) from public.audit_logs where entity_id=tid)<>3
    or (select count(*) from public.operational_events where entity_id=tid)<>3 then raise exception 'Operation count mismatch'; end if;
  insert into template_proof values(jsonb_build_object('january_baseline',baseline[1],'november_baseline',baseline[2],'steps',result_rows,'original_receipts_replayed',3));
end;$proof$;
select result from template_proof;
rollback;
