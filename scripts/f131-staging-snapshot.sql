-- Staging only. Run in the same transaction as the four candidates.
set local lock_timeout='3s';
create schema f131_recovery;
revoke all on schema f131_recovery from public,anon,authenticated,service_role;
create table f131_recovery.routines as
select oid::regprocedure::text signature,pg_get_functiondef(oid) definition
from pg_proc where pronamespace='public'::regnamespace and proname in
 ('commit_inventory_item_creation','commit_inventory_item_edit','commit_inventory_item_availability',
 'commit_inventory_stock_movement','commit_combo_definition','commit_combo_availability','commit_tax_inventory_change');
create table f131_recovery.grants_before as
select table_name,grantee,privilege_type,is_grantable from information_schema.table_privileges
where table_schema='public' and grantee in ('PUBLIC','anon','authenticated')
and privilege_type in ('INSERT','UPDATE','DELETE','TRUNCATE') and table_name in
 ('organization_members','profiles','operational_events','audit_logs','bills','payments','bill_lines',
 'bill_discounts','bill_line_discounts','stock_movements','customers','inventory_items','combos','combo_station_targets',
 'combo_fixed_items','combo_choice_groups','combo_choice_options','operational_mutations','sessions','customer_tabs',
 'session_pause_logs','session_items','session_combo_applications','customer_tab_items','customer_tab_combo_applications');
create table f131_recovery.prior_triggers as
select tgname,pg_get_triggerdef(oid) definition from pg_trigger where tgname like 'f13\_%' escape '\';
revoke all on all tables in schema f131_recovery from public,anon,authenticated,service_role;
do $$
begin
 if (select count(*) from f131_recovery.routines)<>7 or (select count(*) from f131_recovery.prior_triggers)<>10
 or exists(select from pg_trigger where tgname like 'f131%')
 or exists(select from information_schema.columns where table_schema='public' and table_name in ('sessions','customer_tabs') and column_name='order_owner')
 then raise exception 'Unexpected staging baseline'; end if;
end $$;
