-- Run in shared staging only. Exercises a historical row that predates payment-mode reporting.
begin;
set local lock_timeout='2s';
set local statement_timeout='12s';
create temp table expense_proof(metrics jsonb) on commit drop;
do $$
declare
  org text:='org-primary'; id_prefix text:='f07-expense-historical-proof-'||gen_random_uuid(); staff uuid;
  observed public.expenses%rowtype; cmd jsonb; ack jsonb; replay jsonb; reused jsonb; snapshot_digest text; snapshot_version bigint;
begin
  select version, md5(data::text) into strict snapshot_version,snapshot_digest from app_state where id='primary';
  select m.user_id into strict staff from organization_members m join profiles p on p.id=m.user_id
    where m.organization_id=org and m.active and p.active and m.role='admin' order by m.user_id limit 1;
  insert into expenses(organization_id,id,title,amount,spent_at,raw_data) values(org,id_prefix,'One-off legacy rehearsal',7.25,'2024-01-01T12:00:00+05:30','{}') returning * into observed;
  perform set_config('request.jwt.claim.sub',staff::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',staff,'role','authenticated')::text,true);
  execute 'set local role authenticated';
  cmd:=jsonb_build_object('organization_id',org,'mutation_id',id_prefix||'-delete','mutation_kind','deleteExpense','entity_type','expense','entity_id',id_prefix,'user_id',staff,
      'payload',jsonb_build_object('audit_log_id',id_prefix||'-audit','expected_revision',observed.updated_at));
  ack:=commit_one_off_expense(cmd);
  replay:=commit_one_off_expense(cmd);
  if ack->>'event_id' is null or ack->'expense' is distinct from 'null'::jsonb or replay->>'idempotent' is distinct from 'true' or (ack-'idempotent') is distinct from (replay-'idempotent') then raise exception 'Invalid historical deletion or replay'; end if;
  reused:=jsonb_set(cmd,'{mutation_id}',to_jsonb(id_prefix||'-new-command'));
  begin
    perform commit_one_off_expense(reused);
    raise exception 'Second independent delete unexpectedly succeeded';
  exception when raise_exception then
    if sqlerrm not ilike '%changed%' and sqlerrm not ilike '%removed%' then raise; end if;
  end;
  execute 'reset role';
  if exists(select 1 from expenses where organization_id=org and id=id_prefix)
    or (select count(*) from audit_logs where organization_id=org and entity_id=id_prefix)<>1
    or (select count(*) from operational_events where organization_id=org and entity_id=id_prefix)<>1
    or (select count(*) from operational_mutations where organization_id=org and entity_id=id_prefix)<>1
    or not exists(select 1 from app_state where id='primary' and version=snapshot_version and md5(data::text)=snapshot_digest)
  then raise exception 'Historical deletion effects did not reconcile'; end if;
  insert into expense_proof values(jsonb_build_object('same_receipt',true,'second_delete_refused',true,'audit_rows',1,'history_date',observed.spent_at,'payment_mode',observed.payment_mode,'snapshot_version',snapshot_version));
end;$$;
select metrics from expense_proof;
rollback;
