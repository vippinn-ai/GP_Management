import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// Independent transactional acceptance, called by the local-only PostgreSQL harness.
export async function verifyF02({ admin, operator, observer, actor, secondActor, mustFail, checkoutCommand, waitForBlock }) {
  const org = "org-primary";
  const migration = await readFile(new URL("../supabase/migrations/20261201074254_frame_breaks.sql", import.meta.url), "utf8");
  await admin.query(await readFile(new URL("../supabase/phase4-pause-resume-session-rpcs.sql", import.meta.url), "utf8"));
  await admin.query(await readFile(new URL("../supabase/phase11-operational-maintenance-rpcs.sql", import.meta.url), "utf8"));
  // Reproduce hosted ACLs, including a column privilege that table REVOKE alone misses.
  await admin.query("grant all privileges on sessions,session_pause_logs to anon,authenticated");
  await admin.query("grant insert(raw_data),update(raw_data) on sessions to authenticated");
  await admin.query("grant insert(paused_at),update(paused_at) on session_pause_logs to public");
  assert.equal((await admin.query("select has_table_privilege('authenticated','sessions','UPDATE') allowed")).rows[0].allowed,true);
  await admin.query(migration);
  await admin.query(migration);
  for(const table of ["sessions","session_pause_logs"]) for(const role of ["anon","authenticated"]) {
    const acl=(await admin.query(`select has_table_privilege($1,$2,'SELECT') readable,
      has_table_privilege($1,$2,'INSERT,UPDATE,DELETE,TRUNCATE') writable,
      has_any_column_privilege($1,$2,'INSERT,UPDATE') column_writable`,[role,table])).rows[0];
    assert.deepEqual(acl,{readable:true,writable:false,column_writable:false});
  }
  for(const sql of ["insert into sessions(organization_id,id,frame_state) values('org-primary','forged','{}')",
    "insert into session_pause_logs(organization_id,id) values('org-primary','frame-pause-forged')",
    "update sessions set frame_state='{}' where id='forged'", "update session_pause_logs set resumed_at=now() where id='frame-pause-forged'",
    "delete from sessions where id='forged'","delete from session_pause_logs where id='frame-pause-forged'",
    "truncate sessions cascade","truncate session_pause_logs cascade"])
    await assert.rejects(operator.query(sql),/permission denied/);
  // The isolated schema harness omits the hosted Data API read grants.
  await admin.query("grant select on sessions to authenticated");
  const grants = (await admin.query(`select has_function_privilege('anon','commit_session_frame(jsonb)','execute') anon,
    has_function_privilege('service_role','commit_session_frame(jsonb)','execute') service,
    has_function_privilege('authenticated','commit_session_frame(jsonb)','execute') authenticated,
    has_table_privilege('authenticated','sessions','UPDATE') direct_update`)).rows[0];
  assert.deepEqual(grants,{anon:false,service:false,authenticated:true,direct_update:false});
  await admin.query(`insert into stations(organization_id,id,name,raw_data) values($1,'qa-floor','Snooker','{"frameBreakEnabled":true}')`,[org]);
  let sid = "f02-basic";
  const at = new Date().toISOString();
  async function fixture(id=sid, extra={}) {
    await admin.query(`insert into sessions(organization_id,id,mode,status,station_id,station_name_snapshot,started_at,pricing_snapshot,play_mode)
      values($1,$2,'timed','active','qa-floor','QA Floor',$3::timestamptz-interval '10 minutes',
      '[{"startMinute":0,"endMinute":0,"hourlyRate":60}]',$4)`,[org,id,at,extra.playMode??"group"]);
  }
  await fixture();
  const cmd = async (key, action="begin", fields={}) => {
    const row=(await admin.query("select updated_at::text revision from sessions where organization_id=$1 and id=$2",[org,sid])).rows[0];
    return {organization_id:org,user_id:actor,mutation_id:key,mutation_kind:"frameSession",entity_type:"session",entity_id:sid,
      payload:{sessionId:sid,expectedRevision:row.revision,action,at,frameId:"frame-"+sid,participantsConfirmed:true,...fields}};
  };
  const apply = async (command,client=operator)=>(await client.query("select commit_session_frame($1) receipt",[command])).rows[0].receipt;
  const row = async ()=>(await admin.query("select *,updated_at::text revision from sessions where organization_id=$1 and id=$2",[org,sid])).rows[0];
  const pauses = async ()=>(await admin.query("select id,paused_at,resumed_at,raw_data from session_pause_logs where organization_id=$1 and session_id=$2 order by id",[org,sid])).rows;
  const charge = async ()=>(await admin.query("select calculate_financial_session_charge_v2($1,$2,started_at,$3) amount from sessions where organization_id=$1 and id=$2",[org,sid,at])).rows[0].amount;
  const baselineCharge=await charge();
  const first=await cmd("f02-begin");
  await mustFail(apply({...first,user_id:secondActor}),"organization_access_denied");
  await mustFail(apply({...first,organization_id:"other-org"}),"organization_access_denied");
  await mustFail(apply({...first,payload:{...first.payload,participantsConfirmed:false}}),"frame_pending");
  const receipt=await apply(first);
  assert.equal((await apply(first)).event_id,receipt.event_id);
  await mustFail(apply({...first,payload:{...first.payload,frameId:"other-frame"}}),"mutation_identity_mismatch");
  await mustFail(apply({...first,user_id:secondActor},observer),"mutation_identity_mismatch");
  await mustFail(apply({...first,mutation_id:"f02-stale"}),"session_revision_conflict");
  let saved=await row();
  assert.equal(saved.status,"paused");
  assert.equal(saved.frame_state.pending.measuredMinutes,10);
  assert.equal(saved.frame_state.pending.hourlyRate,60);
  assert.equal(saved.frame_state.pending.amount,10);
  assert.equal((await pauses()).length,1);
  assert.deepEqual(await charge(),baselineCharge);
  const pauseState=await pauses();
  const editFramePause = (key,patch={}) => ({organization_id:org,user_id:actor,mutation_id:key,mutation_kind:"editPauseLog",
    entity_type:"session",entity_id:sid,payload:{sessionId:sid,pauseLog:{id:"frame-pause-frame-"+sid,pausedAt:at,...patch},
      auditLog:{id:"audit-"+key,entityType:"session",entityId:sid,action:"pause_log_edited"}}});
  const deletePause = (key,pauseId) => ({organization_id:org,user_id:actor,mutation_id:key,mutation_kind:"deletePauseLog",
    entity_type:"session",entity_id:sid,payload:{sessionId:sid,pauseLogId:pauseId,
      auditLog:{id:"audit-"+key,entityType:"session",entityId:sid,action:"pause_log_deleted"}}});
  await mustFail(operator.query("select delete_pause_log($1)",[deletePause("f02-delete-frame-pause","frame-pause-frame-"+sid)]),"frame_pause_protected");
  await mustFail(operator.query("select edit_pause_log($1)",[editFramePause("f02-edit-frame-paused-at",{pausedAt:new Date(Date.parse(at)+1000).toISOString()})]),"frame_pause_protected");
  // Closing the open pause through Edit must not bypass the still-pending frame.
  await mustFail(operator.query("select edit_pause_log($1)",[editFramePause("f02-edit-frame-resumed-at",{resumedAt:new Date(Date.parse(at)+1000).toISOString()})]),"frame_pause_protected");
  assert.deepEqual(await pauses(),pauseState);
  const resumePayload = key => ({organization_id:org,user_id:actor,entity_type:"session",entity_id:sid,mutation_id:key,mutation_kind:"resumeSession",
    payload:{sessionId:sid,pauseLogId:"frame-pause-frame-"+sid,resumedAt:at,auditLog:{id:"audit-"+key,userId:actor,createdAt:at}}});
  await mustFail(operator.query("select resume_session($1)",[resumePayload("f02-pending-resume")]),"frame_pending");
  assert.deepEqual(await pauses(),pauseState);
  const checkout = await checkoutCommand(sid);
  checkout.payload.primary_bill.receiptPricingDisclosureVersion = 1;
  await mustFail(operator.query("select commit_checkout_bill_v2($1)",[checkout]),"frame_pending");
  assert.equal((await row()).status,"paused");
  assert.equal((await admin.query("select count(*)::int n from bills where id=$1",[checkout.payload.primary_bill.id])).rows[0].n,0);
  // Cancelling the dialog performs no command: a separate connection sees the pending frame intact.
  assert.equal((await observer.query("select frame_state from sessions where id=$1",[sid])).rows[0].frame_state.pending.id,"frame-"+sid);
  for(const fields of [{loser:"",durationMinutes:1},{loser:"B",durationMinutes:0},{loser:"B",durationMinutes:-1},{loser:"B",durationMinutes:10081},{loser:"B\nC",durationMinutes:1}])
    await mustFail(apply(await cmd("f02-invalid-"+JSON.stringify(fields),"save",fields)),"invalid_payload");
  const save=await cmd("f02-save","save",{loser:"B",durationMinutes:1.25});
  const saveReceipt=await apply(save);
  assert.equal((await row()).frame_state.frames[0].amount,1.25);
  assert.equal((await row()).frame_state.awaitingResume,true);
  assert.deepEqual(await pauses(),pauseState);
  assert.deepEqual(await charge(),baselineCharge);
  await apply(await cmd("f02-correct","save",{loser:"C",durationMinutes:2.75}));
  assert.equal((await row()).frame_state.frames[0].amount,2.75);
  assert.deepEqual(await charge(),baselineCharge);
  await apply(await cmd("f02-remove","remove"));
  assert.equal((await row()).frame_state.frames[0].removed,true);
  assert.deepEqual(await charge(),baselineCharge);
  // Even an altered/removed allocation must not change the venue's actual ten-minute bill.
  const issued=(await operator.query("select commit_checkout_bill_v2($1) receipt",[checkout])).rows[0].receipt;
  assert.ok(issued);
  const storedBill = (await admin.query("select total, raw_data->>'receiptPricingDisclosureVersion' as disclosure from bills where id=$1", [checkout.payload.primary_bill.id])).rows[0];
  assert.deepEqual(storedBill, {total:"10.00", disclosure:"1"});
  assert.equal((await row()).frame_state.frames.length,1);
  assert.equal((await apply(save)).event_id,saveReceipt.event_id);
  await mustFail(apply({...save,mutation_id:"f02-after-close"}),"session_not_open");
  // Saved-break resume starts next actual frame; ordinary pauses do not reset it.
  sid="f02-resume"; await fixture();
  await apply(await cmd("f02-resume-begin"));
  await apply(await cmd("f02-resume-save","save",{loser:"B",durationMinutes:10}));
  // Stale Resume referencing a previous closed pause must not leave the frame pause open.
  await admin.query(`insert into session_pause_logs(organization_id,id,session_id,paused_at,resumed_at)
    values($1,'stale-resume-pause',$2,$3::timestamptz-interval '8 minutes',$3::timestamptz-interval '7 minutes')`,[org,sid,at]);
  await mustFail(operator.query("select resume_session($1)",[{...resumePayload("f02-stale-resume-target"),payload:{...resumePayload("unused").payload,pauseLogId:"stale-resume-pause"}}]),"invalid_pause_state");
  assert.equal((await row()).status,"paused");
  await operator.query("select resume_session($1)",[resumePayload("f02-resume-now")]);
  saved=await row();
  assert.equal(saved.status,"active");
  assert.equal(Date.parse(saved.frame_state.currentStartedAt),Date.parse(at));
  assert.equal(saved.frame_state.awaitingResume,false);
  const boundary=saved.frame_state.currentStartedAt;
  await operator.query("select pause_session($1)",[{organization_id:org,user_id:actor,mutation_id:"f02-ordinary-pause",mutation_kind:"pauseSession",payload:{sessionId:sid,pauseLog:{id:"ordinary",sessionId:sid,pausedAt:at},auditLog:{id:"ordinary-audit",createdAt:at,userId:actor}}}]);
  await operator.query("select resume_session($1)",[{...resumePayload("f02-ordinary-resume"),payload:{...resumePayload("unused").payload,pauseLogId:"ordinary"}}]);
  assert.equal((await row()).frame_state.currentStartedAt,boundary);
  await mustFail(operator.query("select edit_pause_log($1)",[editFramePause("f02-edit-closed-frame-pause",{resumedAt:new Date(Date.parse(at)+1000).toISOString()})]),"frame_pause_protected");
  await operator.query("select delete_pause_log($1)",[deletePause("f02-delete-ordinary-pause","ordinary")]);
  assert.equal((await pauses()).some(pause=>pause.id==="ordinary"),false);
  assert.equal((await row()).frame_state.currentStartedAt,boundary);
  // Two simultaneous frame breaks serialize, rejecting the stale second intent.
  sid="f02-race"; await fixture();
  const winner=await cmd("f02-race-winner"), contender=await cmd("f02-race-contender");
  contender.user_id=secondActor; contender.payload.frameId="frame-contender";
  await operator.query("begin"); await apply(winner);
  const losing=mustFail(apply(contender,observer),"session_revision_conflict");
  await waitForBlock(observer); await operator.query("commit"); await losing;
  assert.equal((await pauses()).length,1);
  // A save and a competing checkout serialize on the same session lock.
  sid="f02-save-checkout"; await fixture();
  await apply(await cmd("f02-save-checkout-begin"));
  const racedSave=await cmd("f02-save-checkout-save","save",{loser:"D",durationMinutes:37.5});
  const racedCheckout=await checkoutCommand(sid);
  await operator.query("begin"); await apply(racedSave);
  const closing=observer.query("select commit_checkout_bill_v2($1) receipt",[racedCheckout]);
  await waitForBlock(observer); await operator.query("commit"); assert.ok((await closing).rows[0].receipt);
  assert.equal((await row()).frame_state.frames[0].durationMinutes,37.5);
  await mustFail(apply({...racedSave,mutation_id:"f02-late-correction"}),"session_not_open");
  // A checkout that wins the lock prevents any subsequently submitted break.
  sid="f02-checkout-wins"; await fixture();
  const lateBreak=await cmd("f02-late-break"); lateBreak.user_id=secondActor;
  await operator.query("begin");
  await operator.query("select commit_checkout_bill_v2($1)",[await checkoutCommand(sid)]);
  const blockedBreak=mustFail(apply(lateBreak,observer),"session_not_open");
  await waitForBlock(observer); await operator.query("commit"); await blockedBreak;
  assert.equal((await pauses()).length,0);
  // Actual elapsed minutes preserve seconds and subtract ordinary breaks exactly.
  sid="f02-fractional"; await fixture();
  await admin.query("update sessions set started_at=$1::timestamptz-interval '10 minutes 30 seconds' where id=$2",[at,sid]);
  await admin.query(`insert into session_pause_logs(organization_id,id,session_id,paused_at,resumed_at)
    values($1,'fractional-pause',$2,$3::timestamptz-interval '5 minutes 30 seconds',$3::timestamptz-interval '5 minutes 15 seconds')`,[org,sid,at]);
  await apply(await cmd("f02-fractional-begin"));
  assert.equal((await row()).frame_state.pending.measuredMinutes,10.25);
  assert.equal((await row()).frame_state.pending.amount,10.25);
  await assert.rejects(operator.query("update sessions set frame_state=null where id=$1",[sid]),/permission denied/);
  // Group-only admission and station capability are independent of station names/LTP.
  sid="f02-solo"; await fixture(sid,{playMode:"solo"});
  await mustFail(apply(await cmd("f02-solo-begin")),"session_not_open");
  sid="f02-disabled"; await fixture();
  await admin.query("update stations set raw_data='{}' where id='qa-floor'");
  await mustFail(apply(await cmd("f02-disabled-begin")),"frame_not_enabled");
  assert.equal((await pauses()).length,0);
  console.log(JSON.stringify({f02:true,postgres:(await admin.query("show server_version")).rows[0].server_version,
    migrationReentry:true,privileges:true,hostedAclHardening:true,columnGrantBypassRemoved:true,directDmlAndTruncateDenied:true,tenantActor:true,replayAndIdentity:true,exactMinutes:true,cancelPersistence:true,
    pendingResumeAndCheckoutRollback:true,correctionRemovalBillingInvariant:true,actualCheckout:true,resumeBoundary:true,
    ordinaryPausePreserved:true,concurrentBreak:true,saveCheckoutRace:true,checkoutBreakRace:true,measuredFractionalMinutes:true,framePauseEditingBlocked:true,staleResumeTargetRejected:true,ordinaryPauseDeletionPreserved:true,groupAndStationEligibility:true},null,2));
}
