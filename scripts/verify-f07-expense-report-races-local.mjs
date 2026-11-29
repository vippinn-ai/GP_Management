// Called from the isolated one-off expense fixture after both operators are admins.
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

export async function verifyExpenseReportRaces({admin, operator, observer, actor, waitForBlock}) {
  const org = "org-primary";
  const gateKey = 482017;
  for (const client of [admin,operator,observer]) await client.query("set statement_timeout='12s'");
  await admin.query(`create function pause_fixture_report() returns trigger language plpgsql as $$
    begin
      if new.business_date::text = current_setting('f07.pause_report_date', true) then
        perform pg_advisory_xact_lock(${gateKey});
      end if;
      return new;
    end; $$;
    create trigger pause_fixture_report before insert on analytics_daily_summary
      for each row execute function pause_fixture_report();`);
  const report = (client,date) => client.query("select load_analytics_summary($1,$2,$2,$2,$2) r",[org,date]).then(r=>r.rows[0].r);
  const dirty = date => admin.query("select count(*)::int n from analytics_dirty_dates where organization_id=$1 and business_date=$2",[org,date]).then(r=>r.rows[0].n);
  const pause = async date => {
    await admin.query("select pg_advisory_lock($1)",[gateKey]);
    await observer.query("select set_config('f07.pause_report_date',$1,false)",[date]);
    const result = report(observer,date);
    // Capture rejection immediately for the legacy duplicate reproduced below.
    result.catch(()=>{});
    await waitForBlock(observer);
    return {result};
  };
  const release = () => admin.query("select pg_advisory_unlock($1)",[gateKey]);
  const amounts = (view,expected) => {
    assert.equal(view.summary.one_time_expenses,expected);
    assert.equal(view.summary.expense_payment_mode_totals.cash,expected);
    assert.equal(view.summary.expense_payment_mode_totals.upi,0);
    assert.deepEqual(view.expense_by_category.map(x => x.amount),expected ? [expected] : []);
  };
  const create = (date,key,amount) => operator.query("select commit_one_off_expense($1) as r",[{
    organization_id:org,user_id:actor,mutation_kind:"createExpense",entity_type:"expense",entity_id:key,mutation_id:key,
    payload:{audit_log_id:"audit-"+key,expense:{title:key,category:"Utilities",paymentMode:"cash",amount,cashAmount:amount,
      upiAmount:0,spentAt:date+"T06:30:00Z"}}}]).then(r=>r.rows[0].r);

  // In the disposable database only, pause an otherwise clean response after
  // reading its daily total. A second connection publishes an entirely new
  // report generation before the first response reads its categories.
  async function cachedReadRace(fn,date,expectCoherent) {
    const definition = (await admin.query("select pg_get_functiondef($1::regprocedure) def",[fn])).rows[0].def;
    const anchor = "  from current_summary, previous_summary, paid_bills;";
    assert.equal(definition.split(anchor).length,2);
    const wait = `if current_setting('f07.pause_cached_read',true) = 'yes' then perform pg_advisory_xact_lock(${gateKey}); end if;`;
    await admin.query(definition.replace(anchor,anchor+"\n  "+wait));
    await create(date,date+"-early",3);
    amounts(await report(operator,date),3);
    assert.equal(await dirty(date),0);
    await admin.query("select pg_advisory_lock($1)",[gateKey]);
    await observer.query("select set_config('f07.pause_cached_read','yes',false)");
    const inProgress = report(observer,date);
    await waitForBlock(observer);
    await create(date,date+"-changed",5);
    amounts(await report(operator,date),8);
    await release();
    const result = await inProgress;
    assert.equal(result.summary.one_time_expenses,3);
    assert.deepEqual(result.expense_by_category.map(x=>x.amount),[expectCoherent ? 3 : 8]);
    await observer.query("select set_config('f07.pause_cached_read','no',false)");
    await admin.query(definition);
  }

  // Both arrive before either has cached the day. The old reader fails after
  // the other reader commits its copy of the unique daily summary row.
  const baselineDate = "2025-07-11";
  const baseline = await pause(baselineDate);
  amounts(await report(operator,baselineDate),0);
  await release();
  await assert.rejects(baseline.result,error=>error.code==="23505" && error.constraint==="analytics_daily_summary_pkey");

  await cachedReadRace("load_analytics_summary(text,date,date,date,date)","2025-07-16",false);

  const migration = await readFile(new URL("../supabase/f07-analytics-refresh-concurrency.sql",import.meta.url),"utf8");
  await admin.query(migration);
  await admin.query(migration);
  const grants = (await admin.query(`select provolatile,prosecdef,
    has_function_privilege('anon',oid,'execute') anon,has_function_privilege('authenticated',oid,'execute') member
    from pg_proc where oid='f07_read_cached_analytics(text,date,date,date,date)'::regprocedure`)).rows[0];
  assert.deepEqual(grants,{provolatile:"s",prosecdef:false,anon:false,member:false});
  await cachedReadRace("f07_read_cached_analytics(text,date,date,date,date)","2025-07-17",true);
  const concurrentDate = "2025-07-12";
  const first = await pause(concurrentDate);
  const second = report(operator,concurrentDate);
  await waitForBlock(operator);
  await release();
  amounts(await first.result,0);
  amounts(await second,0);

  // A real expense commits after the statement producing the daily total
  // started, while the reader is paused inside the daily insert trigger.
  for (const [date, initial] of [["2025-07-13",0],["2025-07-14",3]]) {
    if (initial) await create(date,date+"-initial",initial);
    assert.equal(await dirty(date),initial ? 1 : 0);
    const held = await pause(date);
    await create(date,date+"-late",5);
    await release();
    amounts(await held.result,initial);
    assert.equal(await dirty(date),1);
    amounts(await report(operator,date),initial+5);
    assert.equal(await dirty(date),0);
  }

  // If another transaction already owns an uncommitted dirty-row update,
  // the reader must finish without waiting or deleting that marker.
  const date = "2025-07-15";
  await create(date,"initial-locked",2);
  const held = await pause(date);
  await operator.query("begin");
  await create(date,"uncommitted",4);
  await release();
  amounts(await held.result,2);
  await operator.query("commit");
  assert.equal(await dirty(date),1);
  amounts(await report(observer,date),6);
  assert.equal(await dirty(date),0);
  console.log(JSON.stringify({analyticsRefreshConcurrency:true,oldDuplicateReproduced:true,serializedReaders:true,
    missingDirtyMarkerPreserved:true,newerDirtyMarkerPreserved:true,lockedDirtyMarkerPreserved:true,dailyAndCategoriesCoherent:true,oldCacheHitSpliceReproduced:true,cacheHitsUseOneSnapshot:true}));
}
