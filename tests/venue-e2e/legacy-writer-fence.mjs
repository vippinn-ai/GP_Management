// PGLITE_MODULE may be the absolute path to an isolated @electric-sql/pglite ESM entry.
// Use PGlite 0.6.1. This script creates only an in-memory PostgreSQL database.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const { PGlite } = await import(process.env.PGLITE_MODULE || "@electric-sql/pglite");
const pg = new PGlite();
const fence = await readFile(new URL("../../venue/cutover/fence.sql", import.meta.url), "utf8");
const release = await readFile(new URL("../../venue/cutover/release.sql", import.meta.url), "utf8");
const tables = ["organizations", "bills", "payments", "stock_movements", "app_state", "sessions", "customer_tabs"];
const activate = async (sql, org = "fixture", rollback = false) =>
  pg.transaction(async (tx) => {
    await tx.query(
      "select set_config('bp_venue.expected_db',current_database(),true), set_config('bp_venue.expected_org',$1,true)",
      [org]
    );
    if (rollback) await tx.exec("set local bp_venue.rollback_verified='yes'");
    await tx.exec(sql);
  });
try {
  for (const table of tables)
    await pg.exec(
      `CREATE TABLE public.${table}(id text PRIMARY KEY, amount int); INSERT INTO public.${table} VALUES('fixture',85000)`
    );
  await pg.exec(
    "CREATE FUNCTION public.synthetic_checkout() RETURNS void LANGUAGE SQL AS $$INSERT INTO public.bills VALUES('new-bill',100)$$"
  );
  await assert.rejects(activate(fence, "incorrect"), /single-organization/);
  await pg.exec("INSERT INTO public.organizations VALUES('second-tenant',0)");
  await assert.rejects(activate(fence), /single-organization/);
  await pg.exec("DELETE FROM public.organizations WHERE id='second-tenant'");
  assert.equal((await pg.query("SELECT to_regnamespace('bp_venue_cutover') AS n")).rows[0].n, null);
  await activate(fence);
  const triggers = await pg.query(
    "SELECT tgrelid::regclass::text AS name,tgenabled FROM pg_trigger WHERE tgname='bp_venue_writer_fence'"
  );
  assert.equal(triggers.rows.length, tables.length);
  assert.ok(triggers.rows.every((t) => t.tgenabled === "A"));
  for (const table of tables) {
    for (const statement of [
      `INSERT INTO ${table} VALUES('x',5)`,
      `UPDATE ${table} SET amount=10`,
      `DELETE FROM ${table}`,
      `TRUNCATE ${table}`
    ]) {
      await assert.rejects(pg.exec(statement), (err) => err.code === "55000");
    }
    assert.deepEqual((await pg.query(`SELECT * FROM ${table}`)).rows, [{ id: "fixture", amount: 85000 }]);
  }
  await assert.rejects(pg.exec("SELECT synthetic_checkout()"), (err) => err.code === "55000");
  await assert.rejects(activate(release), /rollback declaration/);
  await assert.rejects(activate(release, "incorrect", true), /rollback declaration/);
  await assert.rejects(pg.exec("SELECT synthetic_checkout()"), (err) => err.code === "55000");
  await activate(release, "fixture", true);
  await pg.exec("SELECT synthetic_checkout()");
  assert.equal((await pg.query("SELECT count(*)::int AS n FROM bills")).rows[0].n, 2);
  assert.equal(
    (await pg.query("SELECT count(*)::int AS n FROM pg_trigger WHERE tgname='bp_venue_writer_fence'")).rows[0].n,
    0
  );
  console.log(
    "PASS single-org admission, 28 normal DML statements across seven tables fenced, checkout RPC fenced, reads available, wrong release refused, verified release restored writer"
  );
} finally {
  await pg.close();
}
