with fixtures as (select 'org-primary'::text org, 'QA F13_FIXTURE_TAG '||s guest,'F13_FIXTURE_TAG-sku-'||s sku from unnest(array['a','b']) s)
select x.sku, i.stock_qty,i.active,t.status as tab_status,t.close_disposition,b.bill_number,b.status as bill_status,b.total,b.amount_paid,b.amount_due,
(select count(*) from public.audit_logs a join public.financial_mutations f on f.organization_id=a.organization_id and f.actor_user_id::text=a.user_id where a.organization_id=x.org and a.entity_id=b.id and a.action='bill_issued' and f.entity_id=t.id and f.status='committed') as actor_matched_issued_audits,
(select count(*) from public.payments p where p.organization_id=x.org and p.bill_id=b.id and p.amount=7 and p.mode='cash') as cash_payments,
(select count(*) from public.payments p where p.organization_id=x.org and p.bill_id=b.id) as all_payments,
(select count(*) from public.bill_lines l where l.organization_id=x.org and l.bill_id=b.id and l.inventory_item_id=x.sku and l.quantity=1 and l.unit_price=7) as expected_lines,
(select count(*) from public.stock_movements m where m.organization_id=x.org and m.related_bill_id=b.id and m.item_id=x.sku and m.type='sale' and m.quantity=-1) as expected_movements,
(select count(*) from public.stock_movements m where m.organization_id=x.org and m.related_bill_id=b.id) as all_bill_movements,
(select count(*) from public.bills z where z.organization_id=x.org and z.customer_name=x.guest) as own_bills,
(select count(*) from public.customer_tabs z where z.organization_id=x.org and z.customer_name=x.guest) as own_tabs,
(select count(*) from public.financial_mutations f where f.organization_id=x.org and f.entity_id=t.id and f.status='committed') as ledger,
(select count(*) from public.operational_events e join public.financial_mutations f on f.organization_id=e.organization_id and e.metadata->>'mutation_id'=f.mutation_id where f.organization_id=x.org and f.entity_id=t.id and f.status='committed') as financial_events
from fixtures x left join public.inventory_items i on i.organization_id=x.org and i.id=x.sku
left join public.customer_tabs t on t.organization_id=x.org and t.customer_name=x.guest
left join public.bills b on b.organization_id=x.org and b.id=t.closed_bill_id order by x.sku;
