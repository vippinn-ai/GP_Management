-- A private, post-commit invalidation. It never carries bill or payment data.
begin;
set local lock_timeout = '150ms';
create policy f13_register_wake_read on realtime.messages
  for select to authenticated
  using (
    -- Realtime's authorization probe sets topic and extension only.
    extension = 'broadcast'
    and topic = (select realtime.topic())
    and starts_with(topic, 'f13-register:')
    and public.current_user_has_org_access(substr(topic, length('f13-register:') + 1))
  );

create function public.f13_publish_register_wake() returns trigger
language plpgsql security definer set search_path = pg_catalog set lock_timeout = '75ms'
as $$
begin
  perform realtime.send(jsonb_build_object('event_id', new.id),
                        'register_dirty', 'f13-register:' || new.organization_id, true);
  return new;
exception when others then
  -- The durable event and financial command remain authoritative if Broadcast is unavailable.
  raise warning 'F13 optional register wake unavailable (SQLSTATE %)', sqlstate;
  return new;
end;
$$;
revoke all on function public.f13_publish_register_wake() from public, anon, authenticated;
create trigger f13_private_register_wake
  after insert on public.operational_events for each row
  when (new.event_type in ('financial_checkout_committed_v2', 'financial_adjustment_committed_v2'))
  execute function public.f13_publish_register_wake();
commit;
