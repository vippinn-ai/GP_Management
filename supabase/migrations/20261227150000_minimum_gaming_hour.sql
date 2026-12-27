-- Install only with the matching till release. Do not rewrite historical session snapshots.
begin;
do $migration$
declare
  target regprocedure;
  original text;
  needle text;
  addition text;
begin
  for target, needle, addition in select * from (values
    ('public.start_session(jsonb)'::regprocedure, '  insert into public.sessions (',
$start$  -- minimum-hour-v1: reject stale clients instead of quoting a different price.
  if coalesce(nullif(v_session->>'mode', ''), 'timed') = 'timed' and (
    jsonb_typeof(v_session->'pricingSnapshot') is distinct from 'array'
    or jsonb_array_length(v_session->'pricingSnapshot') = 0
    or exists (select from jsonb_array_elements(v_session->'pricingSnapshot') r
               where r->'minimumMinutes' is distinct from '60'::jsonb)
  ) then
    perform public.raise_operational_rpc_error('invalid_payload',
      'Refresh the till and check hourly pricing before starting this game.', '{}'::jsonb);
  end if;

$start$),
    ('public.calculate_financial_session_charge_v2(text,text,timestamptz,timestamptz)'::regprocedure,
     '  v_extra_minutes := greatest(v_billed_minutes - v_included_minutes, 0);',
$charge$  -- minimum-hour-v1: pauses already subtracted. Gaming packages retain actual overtime.
  if v_session.mode = 'timed' and v_combo_count = 0
     and v_session.pricing_snapshot #> '{0,minimumMinutes}' = '60'::jsonb then
    v_billed_minutes := greatest(v_billed_minutes, 60);
  end if;

$charge$)
  ) patches(target,needle,addition) loop
    original := replace(pg_get_functiondef(target), chr(13), '');
    if target = 'public.calculate_financial_session_charge_v2(text,text,timestamptz,timestamptz)'::regprocedure
      and strpos(original, 'count(*) filter (where not food_package)') = 0 then
      raise exception 'Missing F04 gaming package distinction';
    end if;
    if strpos(original, addition || needle) > 0 then continue; end if;
    if strpos(original, 'minimum-hour-v1') > 0 or
       (length(original) - length(replace(original, needle, ''))) / length(needle) <> 1 then
      raise exception 'Unexpected minimum-hour prerequisite in %', target;
    end if;
    execute replace(original, needle, addition || needle);
  end loop;
end
$migration$;
commit;
