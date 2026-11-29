import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
const require=createRequire('/private/tmp/f07-template-pg/package.json');
const {default:EmbeddedPostgres}=await import(pathToFileURL(require.resolve('embedded-postgres')));
const pg=new EmbeddedPostgres({databaseDir:await mkdtemp(join(tmpdir(),'f03-pg-')),port:49000+Math.floor(Math.random()*10000),user:'postgres',password:randomUUID(),persistent:false,postgresFlags:['-c','listen_addresses=localhost','-c','unix_socket_directories=','-c','timezone=UTC'],autoRehydrateSymlinks:true,onLog(){}});
let db,op; const actor=randomUUID(),org='org-primary',checks=[];
const sql=async f=>db.query(await readFile(resolve('supabase',f),'utf8'));
const run=async(c,legacy=false)=>(await op.query(`select ${legacy?'hop_session':'commit_game_hop'}($1) result`,[c])).rows[0].result;
async function seed(id,ltp=true,mode='solo',paused=false){await db.query(`insert into sessions(organization_id,id,started_at,status,ltp_eligible,play_mode,station_id,station_name_snapshot,raw_data) values($1,$2,now()-interval '10 minutes',$3,$4,$5,'qa','QA',jsonb_build_object('id',$2::text,'ltpOutcome','won'))`,[org,id,paused?'paused':'active',ltp,mode]); if(paused)await db.query(`insert into session_pause_logs(organization_id,id,session_id,paused_at) values($1,$2,$3,now()-interval '2 minutes')`,[org,'pause-'+id,id]);}
async function command(id,outcome,legacy=false){const s=(await db.query('select updated_at::text revision from sessions where id=$1',[id])).rows[0];const mutation='hop-'+id;const end=new Date().toISOString();const pause=(await db.query('select id,paused_at from session_pause_logs where session_id=$1',[id])).rows[0];return legacy?{organization_id:org,mutation_id:mutation,mutation_kind:'hopSession',user_id:actor,entity_id:id,payload:{...(pause?{pauseLog:{id:pause.id,sessionId:id,pausedAt:pause.paused_at.toISOString(),resumedAt:end}}:{}),session:{id,status:'closed',closeDisposition:'hopped',endedAt:end,...(outcome===undefined?{}:{ltpOutcome:outcome})},auditLog:{id:'audit-'+mutation,action:'session_hopped',entityType:'session',entityId:id,userId:actor,createdAt:end,message:'Local QA'}}}:{organization_id:org,mutation_id:mutation,mutation_kind:'hopSession',entity_type:'session',entity_id:id,payload:{expected_revision:s.revision,effective_ended_at:end,audit_log_id:'audit-'+mutation,...(outcome===undefined?{}:{ltp_outcome:outcome})}};}
async function digest(){return (await db.query(`select jsonb_build_object('sessions',(select jsonb_agg(to_jsonb(t) order by id) from sessions t),'pauses',(select jsonb_agg(to_jsonb(t) order by id) from session_pause_logs t),'mutations',(select jsonb_agg(to_jsonb(t) order by mutation_id) from operational_mutations t),'events',(select jsonb_agg(to_jsonb(t) order by id) from operational_events t),'audits',(select jsonb_agg(to_jsonb(t) order by id) from audit_logs t),'state',(select jsonb_agg(to_jsonb(t)) from app_state t)) d`)).rows[0].d;}
async function fail(c,code,legacy=false){const before=await digest();await assert.rejects(run(c,legacy),e=>JSON.parse(e.detail).code===code);assert.deepEqual(await digest(),before);}
try{
 await pg.initialise();await pg.start();db=pg.getPgClient();op=pg.getPgClient();await db.connect();await op.connect();
 await db.query(`create role authenticated;create role anon;create role service_role;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;create publication supabase_realtime;`);
 for(const f of ['schema.sql','phase1-normalized-schema.sql','phase4-start-session-rpc.sql','phase4-reject-rpcs.sql','phase4-hop-session-rpc.sql','f07-game-hop.sql'])await sql(f);
 await db.query("insert into organizations(id,name) values($1,'Local F03')",[org]);await db.query('insert into auth.users(id) values($1)',[actor]);await db.query("insert into profiles(id,username,auth_email,name,role) values($1,'f03','f03@example.invalid','F03','manager')",[actor]);
 await op.query('set role authenticated');await op.query("select set_config('request.jwt.claim.sub',$1,false)",[actor]);
 await seed('prechange',false,'group');const old=await command('prechange');const original=await run(old);
 await seed('prechange-legacy',false,'group');const oldLegacy=await command('prechange-legacy',undefined,true),originalLegacy=await run(oldLegacy,true);
 await sql('migrations/20261129100959_f03_ltp_hop_guard.sql');
 const beforeReplay=await digest();assert.equal((await run(old)).event_id,original.event_id);assert.deepEqual(await digest(),beforeReplay);checks.push('pre-change absent-field replay unchanged');assert.equal((await run(oldLegacy,true)).event_id,originalLegacy.event_id);assert.deepEqual(await digest(),beforeReplay);checks.push('pre-change legacy receipt replay unchanged');
 for(const legacy of [false,true]){
  const suffix=legacy?'legacy':'normalized';
  for(const outcome of [undefined,'draw']){const id=suffix+'-'+(outcome||'missing');await seed(id,true,'solo',true);await fail(await command(id,outcome,legacy),'invalid_ltp_result',legacy);checks.push(suffix+' '+(outcome||'missing')+' rejected with full parity');}
  for(const outcome of ['lost','won']){const id=suffix+'-'+outcome;await seed(id,true,'solo',true);const c=await command(id,outcome,legacy),r=await run(c,legacy);const row=(await db.query('select status,ltp_outcome,ltp_discount_applied,raw_data from sessions where id=$1',[id])).rows[0];assert.equal(row.status,'closed');assert.equal(row.ltp_outcome,outcome);assert.equal(row.raw_data.ltpOutcome,outcome);assert.equal(row.ltp_discount_applied,false);const pauses=(await db.query('select resumed_at from session_pause_logs where session_id=$1',[id])).rows;assert.equal(pauses.length,1);assert.equal(pauses[0].resumed_at.toISOString(),legacy?c.payload.session.endedAt:c.payload.effective_ended_at);const before=await digest();assert.equal((await run(c,legacy)).event_id,r.event_id);assert.deepEqual(await digest(),before);const changed=structuredClone(c);if(legacy)changed.payload.session.ltpOutcome=outcome==='won'?'lost':'won';else changed.payload.ltp_outcome=outcome==='won'?'lost':'won';await fail(changed,'mutation_identity_mismatch',legacy);checks.push(suffix+' '+outcome+' persisted once, pause closed, replay pinned');}
  for(const [ltp,mode] of [[true,'group'],[false,'group']]){const id=suffix+'-control-'+ltp;await seed(id,ltp,mode);await run(await command(id,undefined,legacy),legacy);checks.push(id+' supported');}
 }
 await seed('stale');const stale=await command('stale','lost');stale.payload.expected_revision='2000-01-01T00:00:00Z';await fail(stale,'session_changed');checks.push('stale revision unchanged');
 await seed('no-legacy-document');await db.query('alter table app_state rename to unavailable_app_state');await run(await command('no-legacy-document','won'));checks.push('normalized hop without app_state');
 console.log(JSON.stringify({postgres:(await db.query('show server_version')).rows[0].server_version,checks},null,2));
}finally{await op?.end();await db?.end();await pg.stop();}
