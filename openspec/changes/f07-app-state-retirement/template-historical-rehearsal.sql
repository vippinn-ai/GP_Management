-- Rollback-only shared staging check for adopting a sparse historical template.
begin;
set local lock_timeout='2s';
set local statement_timeout='15s';
create temporary table template_rehearsal(result jsonb) on commit drop;
do $proof$
declare
  org text := 'org-primary'; tid text := 'f07-template-rehearsal-' || gen_random_uuid(); actor uuid;
  rev timestamptz; common jsonb; edited jsonb; backfill jsonb; receipt jsonb; back_receipt jsonb;
  before_overrides text; before_ver bigint; before_digest text; y text:=to_char(timezone('Asia/Kolkata',now()),'YYYY');
begin
  select m.user_id into strict actor from organization_members m join profiles p on p.id=m.user_id
    where m.organization_id=org and m.role='admin' and m.active and p.active order by m.user_id limit 1;
  select version,md5(data::text) into strict before_ver,before_digest from app_state where id='primary';
  insert into expense_templates(organization_id,id,title,start_month,amount,active,created_by_user_id,raw_data)
    values(org,tid,'Historical rehearsal',y||'-11',0,false,null,'{"previousImport":"retained"}') returning updated_at into rev;
  insert into expense_template_overrides(organization_id,id,template_id,month_key,amount)
    values(org,tid||'-march',tid,y||'-03',93),(org,tid||'-skip',tid,y||'-04',null);
  select md5(jsonb_agg(to_jsonb(o) order by id)::text) into before_overrides from expense_template_overrides o where organization_id=org and template_id=tid;
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
  execute 'set local role authenticated';
  common:=jsonb_build_object('organization_id',org,'entity_type','expense_template','entity_id',tid,'user_id',actor);
  edited:=common||jsonb_build_object('mutation_id',tid||'-edit','mutation_kind','editExpenseTemplate','payload',jsonb_build_object(
    'audit_log_id',tid||'-audit-edit','expected_revision',rev,'template',jsonb_build_object(
    'title','Historical rehearsal edited','category','Rent','amount',310,'frequency','monthly','startMonth',y||'-11','active',true)));
  receipt:=commit_recurring_expense_template(edited);
  backfill:=common||jsonb_build_object('mutation_id',tid||'-back','mutation_kind','backfillExpenseTemplate','payload',jsonb_build_object(
    'audit_log_id',tid||'-audit-back','expected_revision',receipt#>>'{template,remoteRevision}','january_month',y||'-01'));
  back_receipt:=commit_recurring_expense_template(backfill);
  if commit_recurring_expense_template(edited) is distinct from (receipt||'{"idempotent":true}'::jsonb)
    or commit_recurring_expense_template(backfill) is distinct from (back_receipt||'{"idempotent":true}'::jsonb) then raise exception 'Replay mismatch'; end if;
  execute 'reset role';
  if not exists(select 1 from expense_templates where organization_id=org and id=tid and start_month=y||'-01'
    and amount=310 and active and created_by_user_id is null and raw_data->>'previousImport'='retained')
    or before_overrides is distinct from (select md5(jsonb_agg(to_jsonb(o) order by id)::text) from expense_template_overrides o where organization_id=org and template_id=tid)
    or not exists(select 1 from app_state where id='primary' and version=before_ver and md5(data::text)=before_digest)
    or (select count(*) from audit_logs where organization_id=org and entity_id=tid)<>2
    or (select count(*) from operational_mutations where organization_id=org and entity_id=tid and status='committed')<>2
    then raise exception 'Historical template, override, audit or snapshot mismatch'; end if;
  insert into template_rehearsal values(jsonb_build_object('historical_creator_preserved',true,'overrides_preserved',2,'idempotent_replays',2,'snapshot_version',before_ver));
end;$proof$;
select result from template_rehearsal;
rollback;
