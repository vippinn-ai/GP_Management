-- Candidate only. Narrow the change to dedicated catalog RPCs. Keep legacy
-- admin writes, tax configuration, refunds and settings administrator-only.
begin;
do $$
declare
  signature text;
  original text;
  gate text := 'public.current_user_org_role(org) is distinct from ''admin''';
  replacement text;
  fn regprocedure;
begin
  foreach signature in array array[
    'commit_inventory_item_creation(jsonb)','commit_inventory_item_edit(jsonb)',
    'commit_inventory_item_availability(jsonb)','commit_inventory_stock_movement(jsonb)',
    'commit_combo_definition(jsonb)','commit_combo_availability(jsonb)',
    'commit_tax_inventory_change(jsonb,text,text,bigint)'] loop
    fn := ('public.'||signature)::regprocedure;
    select pg_get_functiondef(oid) into strict original from pg_proc where oid=fn and prosecdef;
    replacement := 'coalesce(public.current_user_org_role(org)::text,'''') not in (''admin'',''manager'')';
    if signature like 'commit_tax_inventory_change%' then
      replacement := '('||replacement||' or (public.current_user_org_role(org) = ''manager'' and coalesce(payload->>''mutation_kind'','''') not in (''createInventoryItem'',''editInventoryItem'')))';
    end if;
    if strpos(original,replacement)>0 and strpos(original,gate)=0 then continue; end if;
    if length(original)-length(replace(original,gate,''))<>length(gate) then
      raise exception 'Unexpected catalog permission in %',signature;
    end if;
    execute replace(original,gate,replacement);
  end loop;
end $$;
commit;
