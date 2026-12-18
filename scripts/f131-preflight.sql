-- Read-only metadata. No records, user identifiers or credentials.
with required(signature, catalog) as (values
 ('commit_checkout_bill_v2(jsonb)',false),('commit_financial_adjustment_v2(jsonb)',false),
 ('commit_session_rejection(jsonb)',false),('commit_customer_tab_rejection(jsonb)',false),
 ('commit_game_hop(jsonb)',false),('commit_inventory_item_creation(jsonb)',true),
 ('commit_inventory_item_edit(jsonb)',true),('commit_inventory_item_availability(jsonb)',true),
 ('commit_inventory_stock_movement(jsonb)',true),('commit_combo_definition(jsonb)',true),
 ('commit_combo_availability(jsonb)',true),('commit_tax_inventory_change(jsonb,text,text,bigint)',true)
), checks as (
 select signature, coalesce(p.prosecdef and has_function_privilege('authenticated',p.oid,'execute')
   and not has_function_privilege('anon',p.oid,'execute')
   and (not catalog or array_length(string_to_array(p.prosrc,
     'public.current_user_org_role(org) is distinct from ''admin'''),1)=2),false) ok
 from required left join pg_proc p on p.oid=to_regprocedure('public.'||signature)
)
select count(*) filter(where ok) compatible,
  array_agg(signature order by signature) filter(where not ok) inspect_before_install,
  (select count(*) from pg_trigger where tgname like 'f13\_%' escape '\') previous_triggers,
  (select count(*) from information_schema.columns where table_schema='public' and table_name in
    ('sessions','customer_tabs') and column_name='order_owner') owner_columns,
  (select count(*) from pg_proc where pronamespace='public'::regnamespace and proname in
    ('f131_order_guard','f131_check_actor','transfer_order','read_order_receipt','read_floor_versions','update_customer_profile')) existing_functions
from checks;
