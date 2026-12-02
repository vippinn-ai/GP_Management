-- Diagnostic tool. Run on verified staging during a separately identified checkout.
-- Samples active PostgREST waits for ~19 seconds. No domain writes or query text in results.
begin;
create or replace function pg_temp.f13_sample_waits(n integer)
returns table(sample_utc timestamptz, backend_pid integer, operation text, state_age_ms integer, wait_kind text, wait_name text, blocker_count integer)
language plpgsql as $$
begin
 for tick in 1..n loop
  perform pg_stat_clear_snapshot();
  return query select clock_timestamp(), a.pid,
   case when a.query ilike '%commit_checkout_bill_v2%' then 'checkout'
        when a.query ilike '%read_peer_register_list%' then 'register'
        when a.query ilike '%read_peer_bill_detail%' then 'receipt'
        when a.query ilike '%read_peer_view%' then 'floor'
        else 'other' end,
   round(extract(epoch from clock_timestamp()-a.query_start)*1000)::int,
   coalesce(a.wait_event_type,'running'),coalesce(a.wait_event,''),case when a.wait_event_type='Lock' then cardinality(pg_blocking_pids(a.pid)) else 0 end
   from pg_stat_activity a where a.pid<>pg_backend_pid() and a.datname=current_database() and a.state='active' and a.backend_type='client backend' and a.application_name ilike 'PostgREST%';
  perform pg_sleep(0.2);
 end loop;
end;
$$;
select operation,wait_kind,wait_name,blocker_count,count(*) samples,min(sample_utc) first_sample,max(sample_utc) last_sample,max(state_age_ms) max_age_ms from pg_temp.f13_sample_waits(95) group by operation,wait_kind,wait_name,blocker_count order by operation,samples desc;
rollback;

