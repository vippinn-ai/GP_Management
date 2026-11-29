-- The hosted v2 RPC already returns the saved bill on both issue and replay.
-- Upgrade only its allocation step, retaining its identity, owner and ACL.
do $upgrade$
declare
  target oid := 'public.commit_checkout_bill_v2(jsonb)'::regprocedure;
  original text;
  definition text;
  body text;
  installed constant text := '25752b28089a2eb88b319e75891872b2';
begin
  select replace(prosrc, chr(13), ''), replace(pg_get_functiondef(oid), chr(13), '')
    into strict original, definition
    from pg_proc where oid = target and prosecdef and provolatile = 'v';
  if md5(original) = installed then return; end if;
  if md5(original) <> 'ab81c5eafc90b58b8fcb4220a9fe11fe' then
    raise exception 'Unrecognized checkout implementation; inspect installed financial changes before upgrading';
  end if;
  body := replace(original, '      and (id = v_bill_id or bill_number = v_bill_number)',
    '      and id = v_bill_id');
  body := replace(body, '''duplicate_bill_number'',', '''duplicate_bill_id'',');
  body := replace(body, 'The bill ID or number already exists.', 'The bill ID already exists.');
  body := replace(body, '  -- Persist financial rows', $allocate$  -- Source validation and idempotent replay have completed. Only final issue
  -- shares the venue/day lock. Rollback releases the number together with the sale.
  declare
    day_prefix text := 'BILL-' || to_char(timezone('Asia/Kolkata', v_started_at) - interval '7 hours', 'YYYYMMDD') || '-';
    next_suffix text;
  begin
    perform pg_advisory_xact_lock(hashtextextended('checkout-number:' || v_organization_id || ':' || day_prefix, 1));
    -- Include replaced, refunded and voided invoices; don't fill historical gaps.
    select (coalesce(max(substring(bill_number from ('^' || day_prefix || '([0-9]+)$'))::numeric), 0) + 1)::text
      into next_suffix from public.bills
      where organization_id = v_organization_id and bill_number like day_prefix || '%';
    v_bill_number := day_prefix || lpad(next_suffix, greatest(3, length(next_suffix)), '0');
    v_bill := jsonb_set(v_bill, '{billNumber}', to_jsonb(v_bill_number));
    select jsonb_agg(case when row.value->>'id' = v_bill_id then v_bill else row.value end order by row.ordinal)
      into v_bills from jsonb_array_elements(v_bills) with ordinality as row(value, ordinal);

    -- In the validated sale/replacement message only replace the final bill
    -- reference; item names, pack quantities and the replaced invoice survive.
    select coalesce(jsonb_agg(case when movement.value->>'relatedBillId' = v_bill_id and movement.value ? 'reason' then
      jsonb_set(movement.value, '{reason}', to_jsonb(regexp_replace(movement.value->>'reason',
        '^(.* (in|to) )BILL-[0-9]{8}-[0-9]+( \(.*\))?$', '\1' || v_bill_number || '\3')))
      else movement.value end order by movement.ordinal), '[]'::jsonb)
      into v_stock_movements from jsonb_array_elements(v_stock_movements) with ordinality as movement(value, ordinal);
  end;

  -- Persist financial rows$allocate$);
  if md5(body) <> installed then raise exception 'Unexpected checkout implementation after allocation upgrade (%)', md5(body); end if;
  execute replace(definition, original, body);
end;
$upgrade$;
