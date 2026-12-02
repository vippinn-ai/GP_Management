do $retire$
declare changed integer;
begin
 update public.inventory_items i set active=false,archived_at=now(),archive_reason='F13 synthetic stock diagnostic completed',raw_data=i.raw_data || jsonb_build_object('active',false)
 where organization_id='org-primary' and ((id='F13_FIXTURE_TAG-sku-a' and name='QA F13_FIXTURE_TAG SKU a') or (id='F13_FIXTURE_TAG-sku-b' and name='QA F13_FIXTURE_TAG SKU b'))
 and active and not is_reusable and price=7 and stock_qty=0 and exists (select 1 from public.stock_movements s where s.organization_id=i.organization_id and s.item_id=i.id and s.type='sale' and s.quantity=-1);
 get diagnostics changed=row_count;
 if changed<>2 then raise exception 'Unexpected retirement count; inspect fixture'; end if;
end $retire$;
