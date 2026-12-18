-- Read-only receipt lookup for ambiguous legacy and current closes.
begin;
create or replace function public.read_order_receipt(p_org text,p_id text,p_kind text,p_entity text,p_audit text)
returns boolean language sql stable security definer set search_path=pg_catalog,public as $$
  select auth.uid() is not null and public.current_user_has_org_access(p_org)
    and exists(select 1 from public.operational_events e
      join public.audit_logs a on a.organization_id=e.organization_id and a.id=p_audit
      where e.organization_id=p_org and e.metadata ? 'mutation_id' and e.metadata->>'mutation_id'=p_id
        and e.metadata->>'mutation_kind'=p_kind and e.created_by=auth.uid()::text
        and e.entity_id=p_entity and a.entity_id=p_entity and a.entity_type=e.entity_type
        and a.user_id=auth.uid()::text and (e.metadata#>'{changed_rows,audit_logs}') ? p_audit
        and ((p_kind='rejectSession' and e.entity_type='session' and a.action='session_rejected')
          or (p_kind='rejectCustomerTab' and e.entity_type='customer_tab' and a.action='customer_tab_rejected')
          or (p_kind='hopSession' and e.entity_type='session' and a.action='session_hopped')));
$$;
revoke all on function public.read_order_receipt(text,text,text,text,text) from public,anon;
grant execute on function public.read_order_receipt(text,text,text,text,text) to authenticated;

-- Avoid scanning closed history on every visible terminal's fallback read.
create index if not exists f131_live_games on public.sessions (organization_id,id)
  where status<>'closed' or (close_disposition='hopped' and closed_bill_id is null);
create index if not exists f131_open_tabs on public.customer_tabs (organization_id,id)
  where status='open';

-- A tiny comparison read for active work, including recoverable hops.
create or replace function public.read_floor_versions(p_org text)
returns jsonb language sql stable security invoker set search_path=pg_catalog,public as $$
  select jsonb_build_object(
    'sessions',coalesce((select jsonb_object_agg(id,updated_at) from public.sessions where organization_id=p_org
      and (status<>'closed' or (close_disposition='hopped' and closed_bill_id is null))),'{}'::jsonb),
    'tabs',coalesce((select jsonb_object_agg(id,updated_at) from public.customer_tabs
      where organization_id=p_org and status='open'),'{}'::jsonb))
  where public.current_user_has_org_access(p_org);
$$;
revoke all on function public.read_floor_versions(text) from public,anon;
grant execute on function public.read_floor_versions(text) to authenticated;
commit;
