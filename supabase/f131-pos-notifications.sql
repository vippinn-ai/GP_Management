-- Install after f131-order-recovery. Store a bounded, commit-ordered history per venue.
-- Single-row lock is taken when the transaction publishes its operational event.
create schema if not exists f131_private;
revoke all on schema f131_private from public, anon, authenticated;
create table f131_private.pos_changes (
  organization_id text primary key references public.organizations(id) on delete cascade,
  recent text[] not null
);
alter table f131_private.pos_changes enable row level security;
revoke all on f131_private.pos_changes from public, anon, authenticated;
create function f131_private.note_pos_change() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
begin
  insert into f131_private.pos_changes as c(organization_id,recent)
    values(new.organization_id,array[new.id::text])
    on conflict (organization_id) do update set recent=array_prepend(new.id::text,c.recent[1:15]);
  return new;
end $$;
revoke all on function f131_private.note_pos_change() from public,anon,authenticated;
create trigger f131_pos_change after insert on public.operational_events
for each row when (new.event_type like 'financial_%' or new.entity_type in ('inventory_item','combo','bill','bill_group')
  or (new.metadata->'changed_rows') ?| array['bills','payments','inventory_items','stock_movements','combos'])
execute function f131_private.note_pos_change();

create function public.read_pos_versions(p_org text) returns jsonb
language sql stable security definer set search_path=pg_catalog as $$
  select public.read_floor_versions(p_org) || jsonb_build_object('recent',coalesce(
    (select recent from f131_private.pos_changes where organization_id=p_org),array[]::text[]))
  where auth.uid() is not null and public.current_user_has_org_access(p_org)
    and exists(select from public.profiles where id=auth.uid() and active);
$$;
revoke all on function public.read_pos_versions(text) from public,anon;
grant execute on function public.read_pos_versions(text) to authenticated;
