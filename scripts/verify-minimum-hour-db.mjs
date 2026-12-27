// MINIMUM_HOUR_DEPS points to a disposable installation of @electric-sql/pglite@0.6.1.
// No external connection string. Every run uses a fresh in-memory database.
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
const require = createRequire(resolve(process.env.MINIMUM_HOUR_DEPS ?? ".", "package.json"));
const { PGlite } = require("@electric-sql/pglite");
const { pgcrypto } = require("@electric-sql/pglite/contrib/pgcrypto");
const db = new PGlite({ extensions: { pgcrypto } });
const org = "org-primary",
  owner = uuid(),
  other = uuid();
const sql = async (q, p) => (await db.query(q, p)).rows;
const actor = (client, id) => client.query("select set_config('request.jwt.claim.sub',$1,false)", [id]);
const rpc = async (name, cmd, client = db) =>
  (await client.query("select public." + name + "($1) result", [cmd])).rows[0].result;
try {
  await db.exec(`create role authenticated; create role anon; create role service_role;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
    $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create publication supabase_realtime;`);
  for (const file of [
    "schema",
    "phase1-normalized-schema",
    "phase4-start-session-rpc",
    "phase4-customer-tab-rpcs",
    "phase4-session-item-rpcs",
    "phase10-financial-v2-rpcs",
    "f07-game-hop",
    "f07-session-rejection",
    "f07-customer-tab-rejection",
    "f131-order-ownership"
  ])
    await db.exec(await readFile(new URL("../supabase/" + file + ".sql", import.meta.url), "utf8"));
  await sql("insert into organizations(id,name) values ($1,'Local')", [org]);
  for (const id of [owner, other]) {
    await sql("insert into auth.users values ($1)", [id]);
    await sql(
      "insert into profiles(id,username,auth_email,name,role,active) values ($1,$2,$2,$2,'receptionist',true)",
      [id, id]
    );
  }
  await actor(db, owner);
  // Reproduce the F04 calculator prerequisite without installing unrelated combo RPCs.
  await db.exec(`alter table session_combo_applications add column food_package boolean not null default false;
    do $$ begin execute replace(pg_get_functiondef('public.calculate_financial_session_charge_v2(text,text,timestamptz,timestamptz)'::regprocedure),
      'coalesce(sum(included_minutes), 0), count(*)','coalesce(sum(included_minutes), 0), count(*) filter (where not food_package)'); end $$;`);
  for (const file of [
    "phase4-pause-resume-session-rpcs",
    "phase11-operational-maintenance-rpcs",
    "migrations/20261129100959_f03_ltp_hop_guard",
    "migrations/20261201074254_frame_breaks"
  ]) {
    await db.exec(await readFile(new URL("../supabase/" + file + ".sql", import.meta.url), "utf8"));
  }
  const migration = await readFile(
    new URL("../supabase/migrations/20261227150000_minimum_gaming_hour.sql", import.meta.url),
    "utf8"
  );
  await db.exec(migration);
  await db.exec(migration);
  await sql(
    "insert into sessions(organization_id,id,mode,started_at,pricing_snapshot) values ($1,'legacy','timed',now(),$2::jsonb)",
    [org, JSON.stringify([{ hourlyRate: 600 }])]
  );
  const [old] = await sql(
    "select calculate_financial_session_charge_v2($1,'legacy',now(),now()+interval '10 minutes') result",
    [org]
  );
  assert.equal(old.result.charge, 100);
  for (const rate of [300, 600]) {
    const id = "game-" + rate;
    await sql("insert into stations(organization_id,id,name,mode,active) values ($1,$2,$2,'timed',true)", [org, id]);
    const startedAt = "2026-12-01T18:25:00Z";
    const start = (rule) =>
      rpc("start_session", {
        organization_id: org,
        mutation_id: uuid(),
        mutation_kind: "startSession",
        user_id: owner,
        entity_type: "session",
        entity_id: id,
        payload: {
          session: {
            id,
            stationId: id,
            startedAt,
            mode: "timed",
            pricingSnapshot: [{ stationId: id, startMinute: 0, endMinute: 0, hourlyRate: rate, ...rule }],
            items: [],
            pauseLogIds: []
          }
        }
      });
    await assert.rejects(start({}), /Refresh the till|invalid_payload/);
    await start({ minimumMinutes: 60 });
    const charge = async (minutes) =>
      (
        await sql(
          `select calculate_financial_session_charge_v2($1,$2,$3::timestamptz,
      $3::timestamptz + $4::numeric * interval '1 minute') result`,
          [org, id, startedAt, minutes]
        )
      )[0].result;
    for (const min of [0, 10, 59.99, 60, 60.5, 61, 90]) {
      const result = await charge(min);
      assert.equal(result.billed_minutes, Math.max(min, 60));
      assert.ok(Math.abs(result.charge - (Math.max(min, 60) * rate) / 60) < 1e-7);
    }
    await sql(
      "insert into session_pause_logs(organization_id,id,session_id,paused_at,resumed_at) values ($1,$2,$2,$3::timestamptz+interval '30 min',$3::timestamptz+interval '50 min')",
      [org, id, startedAt]
    );
    assert.equal((await charge(75)).charge, rate);
    assert.equal((await charge(95)).charge, rate * 1.25);
    await sql(
      "insert into session_combo_applications(organization_id,session_id,id,combo_name,food_package) values ($1,$2,'food','Food',true)",
      [org, id]
    );
    assert.equal((await charge(10)).charge, rate);
    await sql(
      "insert into session_combo_applications(organization_id,session_id,id,combo_name,included_minutes) values ($1,$2,'game','Game',30)",
      [org, id]
    );
    assert.equal((await charge(10)).charge, 0);
    assert.equal((await charge(60)).charge, rate / 6);
  }
  async function checkoutCommand(sessionId) {
    const {
      rows: [session]
    } = await db.query(
      "select started_at::text as start, (started_at + interval '10 minutes')::text as end from sessions where id=$1",
      [sessionId]
    );
    const billId = "bill-" + sessionId;
    const bill = {
      id: billId,
      billNumber: "LOCAL-" + sessionId,
      sessionId,
      stationId: sessionId,
      status: "issued",
      paymentMode: "cash",
      receiptType: "digital",
      amountPaid: 10,
      amountDue: 0,
      subtotal: 10,
      total: 10,
      totalDiscountAmount: 0,
      billDiscountAmount: 0,
      roundOffEnabled: false,
      roundOffAmount: 0,
      lines: [
        {
          id: "line-session-" + sessionId,
          type: "session_charge",
          description: "QA Floor session (10 min)",
          linkedSessionId: sessionId,
          quantity: 1,
          unitPrice: 10,
          subtotal: 10,
          discountAmount: 0,
          total: 10
        }
      ]
    };
    return {
      organization_id: org,
      mutation_id: "checkout-" + sessionId,
      mutation_kind: "commitCheckoutBill",
      entity_type: "session",
      entity_id: sessionId,
      payload: {
        mode: "session",
        primary_bill: bill,
        bill_updates: [bill],
        source_session_ids: [sessionId],
        session_updates: [
          {
            id: sessionId,
            status: "closed",
            closeDisposition: "billed",
            closedBillId: billId,
            startedAt: session.start,
            endedAt: session.end
          }
        ],
        payments: [{ id: "payment-" + sessionId, billId, mode: "cash", amount: 10 }],
        audit_logs: [
          {
            id: "issued-" + sessionId,
            action: "bill_issued",
            entityType: "bill",
            entityId: billId,
            message: "Bill issued"
          },
          {
            id: "timing-" + sessionId,
            action: "session_checkout_details_updated",
            entityType: "session",
            entityId: sessionId,
            message: "End time set during checkout"
          }
        ]
      }
    };
  }

  for (const outcome of ["won", "lost", "group", "frame"]) {
    const sid = "snooker-" + outcome;
    for (const rate of [600, 300]) {
      const id = rate === 600 ? sid : "pool-" + outcome;
      await sql("insert into stations(organization_id,id,name,mode,active) values ($1,$2,$2,'timed',true)", [org, id]);
      const startedAt =
        outcome === "frame"
          ? new Date(Date.now() - 600000).toISOString()
          : rate === 600
            ? "2026-12-01T18:25:00Z"
            : "2026-12-01T18:35:00Z";
      const start = (rule) =>
        rpc("start_session", {
          organization_id: org,
          mutation_id: uuid(),
          mutation_kind: "startSession",
          user_id: owner,
          entity_type: "session",
          entity_id: id,
          payload: {
            session: {
              id,
              stationId: id,
              startedAt,
              mode: "timed",
              playMode: rate === 600 && ["won", "lost"].includes(outcome) ? "solo" : "group",
              ltpEligible: rate === 600,
              ...(rate === 300 && outcome !== "frame" ? { continuedFromSessionIds: [sid] } : {}),
              pricingSnapshot: [{ stationId: id, startMinute: 0, endMinute: 0, hourlyRate: rate, ...rule }],
              items: [],
              pauseLogIds: []
            }
          }
        });
      await assert.rejects(start({}), /Refresh the till|invalid_payload/);
      await start({ minimumMinutes: 60 });
      const cmd = await checkoutCommand(id);
      const { primary_bill: bill, payments } = cmd.payload;
      bill.stationId = id;
      function setCharge(n, label) {
        Object.assign(bill, { subtotal: n, total: n, amountPaid: n });
        Object.assign(bill.lines[0], {
          description: id + " session (" + label + ")",
          unitPrice: n,
          subtotal: n,
          total: n
        });
        payments[0].amount = n;
      }

      if (outcome === "frame") {
        setCharge(rate / 6, "10 min");
        const run = () => rpc("commit_checkout_bill_v2", cmd);
        try {
          await run();
          throw Error("Should have rejected");
        } catch (e) {
          console.log("stale client:", e.message, e.detail);
          assert.equal(JSON.parse(e.detail).code, "session_charge_mismatch");
        }
        cmd.mutation_id = uuid();
        setCharge(rate, "1 hr");

        async function frame(action, fields = {}) {
          const [row] = await sql("select updated_at::text as revision from sessions where id=$1", [id]);
          return rpc("commit_session_frame", {
            organization_id: org,
            mutation_kind: "frameSession",
            mutation_id: uuid(),
            user_id: owner,
            entity_type: "session",
            entity_id: id,
            payload: {
              sessionId: id,
              at: new Date(Date.parse(startedAt) + 600000).toISOString(),
              expectedRevision: row.revision,
              frameId: "frame-" + id,
              participantsConfirmed: true,
              action,
              ...fields
            }
          });
        }
        try {
          await frame("begin");
          throw Error("frame unexpected success");
        } catch (e) {
          console.log("missing flag", e.message, e.detail);
          assert.equal(JSON.parse(e.detail).code, "frame_not_enabled");
        }
        await sql(`update stations set raw_data=jsonb_build_object('frameBreakEnabled',true) where id=$1`, [id]);
        await frame("begin");
        try {
          await run();
          throw Error("pending frame unexpected success");
        } catch (e) {
          console.log("pending", e.message, e.detail);
          assert.equal(JSON.parse(e.detail).code, "frame_pending");
        }
        await frame("save", { loser: "B", durationMinutes: 10 });
        const [saved] = await sql("select frame_state->'frames'->0 as frame from sessions where id=$1", [id]);
        assert.equal(saved.frame.amount, rate / 6);
        cmd.mutation_id = uuid();
        const paid = await run();
        assert.equal(paid.canonical_bill.total, rate);
        continue;
      }
      if (rate === 600) {
        const [row] = await sql("select updated_at::text as revision from sessions where id=$1", [sid]);
        await rpc("commit_game_hop", {
          organization_id: org,
          mutation_kind: "hopSession",
          mutation_id: uuid(),
          entity_type: "session",
          entity_id: id,
          payload: {
            effective_ended_at: "2026-12-01T18:35:00Z",
            expected_revision: row.revision,
            audit_log_id: uuid(),
            ...(outcome === "group" ? {} : { ltp_outcome: outcome })
          }
        });
        continue;
      }
      setCharge(rate, "1 hr");
      const hop = await checkoutCommand(sid);
      const source = hop.payload.session_updates[0];
      source.closedBillId = bill.id;
      const winner = outcome === "won";
      if (outcome !== "group") {
        source.ltpOutcome = outcome;
        source.ltpDiscountApplied = winner;
      }
      cmd.payload.session_updates.push(source);
      cmd.payload.source_session_ids.push(sid);
      cmd.payload.audit_logs.push({
        id: uuid(),
        entityType: "session",
        entityId: sid,
        action: "session_hop_billed",
        message: "Included in combined bill"
      });
      const line = hop.payload.primary_bill.lines[0];
      Object.assign(line, {
        description: sid + " session (1 hr)",
        unitPrice: 600,
        subtotal: 600,
        discountAmount: winner ? 600 : 0,
        total: winner ? 0 : 600
      });
      bill.lines.push(line);
      Object.assign(bill, {
        subtotal: 900,
        total: winner ? 300 : 900,
        amountPaid: winner ? 300 : 900,
        totalDiscountAmount: winner ? 600 : 0
      });
      payments[0].amount = bill.total;
      if (winner)
        bill.lineDiscounts = [
          {
            id: uuid(),
            scope: "line",
            targetId: line.id,
            type: "amount",
            amount: 600,
            value: 600,
            reason: "LTP win - game charge waived"
          }
        ];
      const run = () => rpc("commit_checkout_bill_v2", cmd);
      const result = await run();
      assert.equal(result.canonical_bill.total, winner ? 300 : 900);
      assert.equal((await run()).event_id, result.event_id);
    }
  }
  console.log(
    "Minimum hour calculator, frame guards, stale quote rejection, hop, LTP, checkout and replay checks passed"
  );
} finally {
  await db.close();
}
