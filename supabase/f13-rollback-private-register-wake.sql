begin;
set local lock_timeout = '150ms';
drop trigger f13_private_register_wake on public.operational_events;
drop function public.f13_publish_register_wake();
drop policy f13_register_wake_read on realtime.messages;
commit;
