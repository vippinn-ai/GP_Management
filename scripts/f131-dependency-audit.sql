-- Staging metadata only. Conservative name graph, including DML triggers and overloads.
with recursive roots(name) as (select unnest(array['commit_combo_availability','commit_combo_definition','commit_inventory_item_creation','commit_inventory_item_availability','commit_inventory_stock_movement','commit_inventory_item_edit','commit_session_frame','pause_session','resume_session','edit_pause_log','delete_pause_log','record_session_audit','add_session_item','remove_session_item','commit_game_hop','commit_session_rejection','apply_session_consumables_combo','repeat_session_combo','open_customer_tab','link_customer_tab_continuation','apply_customer_tab_combo','add_customer_tab_item','update_customer_tab_item_quantity','remove_customer_tab_item','commit_customer_tab_rejection','save_live_session_details','save_live_customer_tab_details','start_session','commit_checkout_bill_v2','commit_financial_adjustment_v2','get_financial_mutation_result','commit_tax_inventory_change','transfer_order','read_floor_versions','read_order_receipt','update_customer_profile'])),
f as materialized (select oid,proname::text name, lower(prosrc) body from pg_proc where pronamespace='public'::regnamespace and prokind='f'),
edges as (
 select distinct f.name src,g.name dst from f cross join lateral regexp_matches(f.body,'\m([a-z_][a-z_0-9]*)\s*\(','g') m join f g on g.name=m[1]
 union
 select distinct f.name,g.name from f cross join lateral regexp_matches(f.body,'\m(?:insert\s+into|update|delete\s+from)\s+(?:public\.)?([a-z_][a-z_0-9]*)','g') m
 join pg_class c on c.relname=m[1] and c.relnamespace='public'::regnamespace
 join pg_trigger t on t.tgrelid=c.oid and t.tgenabled<>'D' join f g on g.oid=t.tgfoid
), paths(root,node) as (
 select name,name collate "C" from roots union select root,dst from paths join edges on src=node
)
select (select count(*) from roots) roots,count(distinct node) reachable,
array_agg(distinct node) filter(where f.oid is null) missing,
array_agg(distinct root||' -> '||node) filter(where body ~ '\mapp_state\M') shared,
array_agg(distinct node) filter(where body ~ '\mexecute\M') dynamic_sql,
(select array_agg(distinct name) from f where body ~ '\mapp_state\M') all_references
from paths left join f on node=f.name;
