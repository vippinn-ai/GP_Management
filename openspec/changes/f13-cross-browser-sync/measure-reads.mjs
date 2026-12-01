import { readFileSync, writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { assertStagingSupabaseEnvironment, parseEnvFile } from "../../../scripts/playwright-staging-env.mjs";

const env = parseEnvFile("../../../.env.staging"), qa = parseEnvFile("../../../.env.e2e.local");
assertStagingSupabaseEnvironment(env, true);
const api = createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_ANON_KEY, { auth:{persistSession:false,autoRefreshToken:false} });
const email = await api.functions.invoke("resolve-login-email",{body:{username:qa.E2E_USER_A}});
if (email.error || !email.data?.email) throw Error("Staging login lookup failed");
const login = await api.auth.signInWithPassword({email:email.data.email,password:qa.E2E_PASSWORD_A});
if(login.error) throw Error("Staging login failed");
const observations=[];
for(const concurrency of [2,5,6]){
  const digests = Array(concurrency).fill(null);
  for(let round=0; round<3; round++){
    await Promise.all(digests.map(async (digest,i)=>{
      const view = i%2 ? "register" : "floor", started=performance.now();
      const {error,data} = await api.rpc("read_peer_view",{p_org:"org-primary",p_view:view,p_query:view==="floor"?{sessions:[],tabs:[]}:{limit:30},p_digest:digest});
      if(error || !data?.digest) throw Error("Staging projection failed: " + (error?.code ?? "invalid_result"));
      digests[i]=data.digest;
      observations.push({concurrency, round,view,elapsed:Math.round(performance.now()-started),bytes:Buffer.byteLength(JSON.stringify(data)),changed:data.projection!==null});
    }));
  }
}
const output=process.argv[2];
if(!/^test-artifacts\/f13-release\/[a-z0-9-]+\/reads\.json$/.test(output))throw Error("Expected a fresh evidence path");
writeFileSync(output,JSON.stringify(observations,null,2),{flag:"wx"});
for(const concurrency of [2,5,6]){const group=observations.filter(r=>r.concurrency===concurrency); console.log({concurrency,requests:group.length,maxMs:Math.max(...group.map(r=>r.elapsed)),maxBytes:Math.max(...group.map(r=>r.bytes)),unchangedBytes:group.find(r=>!r.changed)?.bytes});}
