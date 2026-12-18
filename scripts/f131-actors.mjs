// Explicit staging-only test. Do not log credentials, tokens or customer records.
import {createClient} from "@supabase/supabase-js";
import {assertLiveCredentials,parseEnvFile,assertStagingSupabaseEnvironment,STAGING_PROJECT_REF} from "./playwright-staging-env.mjs";
import {join} from "node:path";
import assert from "node:assert/strict";
const dir=process.argv[2],config=parseEnvFile(join(dir,".env.staging")),env=parseEnvFile(join(dir,".env.e2e.local"));
assertStagingSupabaseEnvironment(config,true);
assertLiveCredentials(env);
const url='https://'+STAGING_PROJECT_REF+'.supabase.co';
assert.ok(config.VITE_SUPABASE_URL.replace(/\/$/,'')===url);
async function login(key){
  const client=createClient(url,config.VITE_SUPABASE_ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
  const lookup=await client.functions.invoke("resolve-login-email",{body:{username:env["E2E_USER_"+key]}});
  if(!lookup.data?.email) throw Error("Staging test account lookup failed for "+key+" "+lookup.error?.name+" "+lookup.error?.context?.status+" "+lookup.error?.context?.cause?.code);
  const auth=await client.auth.signInWithPassword({email:lookup.data.email,password:env["E2E_PASSWORD_"+key]});
  if(auth.error)throw Error("Staging sign-in failed for "+key);
  return {client,id:auth.data.user.id};
}
const roles=parseEnvFile(join(dir,"test-artifacts/worktrees/lifecycle-v2-role-harness/.env.e2e.roles.local"));
assert.equal(roles.E2E_ROLE_ACCOUNT_STATE,"active");
assert.equal(roles.E2E_CONFIRM_STAGING_MUTATIONS,env.E2E_CONFIRM_STAGING_MUTATIONS);
for(const [key,role] of [["B","RECEPTIONIST"],["M","MANAGER"],["O","OBSERVER_ADMIN"]]){
  env["E2E_USER_"+key]=roles["E2E_"+role+"_USER"];
  env["E2E_PASSWORD_"+key]=roles["E2E_"+role+"_PASSWORD"];
}
export {login,env,roles,url,config};
