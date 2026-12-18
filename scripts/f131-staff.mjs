// Disposable QA accounts. Their staging-only credentials never enter Git or logs.
import {login,env} from "./f131-actors.mjs";
import {randomBytes} from "node:crypto";
import {writeFileSync,readFileSync,unlinkSync} from "node:fs";
import assert from "node:assert/strict";
const run=process.argv[3];
assert.match(run,/^f131-qa-[0-9-]+$/);
const file="/private/tmp/"+run+".json";
const admin=await login("A");
const create=process.argv[4]==="setup";
const accounts=create?["C","D"].map(k=>({k,username:"qa_f131_"+k.toLowerCase()+"_"+randomBytes(4).toString("hex"),password:randomBytes(24).toString("hex")})):JSON.parse(readFileSync(file));
if(create)writeFileSync(file,JSON.stringify(accounts),{mode:0o600,flag:"wx"});
for(const entry of accounts){
  assert.match(entry.username,/^qa_f131_[cd]_[a-f0-9]{8}$/);
  if(create){
    const r=await admin.client.functions.invoke("admin-create-user",{body:{name:"F131 temporary "+entry.k,role:"receptionist",username:entry.username,password:entry.password}});
    assert.ok(!r.error && r.data.ok,"Could not create temporary staging receptionist");
    env["E2E_USER_"+entry.k]=entry.username;env["E2E_PASSWORD_"+entry.k]=entry.password;
    await login(entry.k);
  }else{
    const {data,error}=await admin.client.from("profiles").select("id,role,active").eq("username",entry.username).maybeSingle();
    assert.ok(!error);
    if(!data?.active)continue;
    assert.equal(data.role,"receptionist");
    const r=await admin.client.functions.invoke("admin-toggle-user-active",{body:{userId:data.id}});
    assert.ok(!r.error);
    assert.equal((await admin.client.from("profiles").select("active").eq("id",data.id).single()).data.active,false);
  }
}
if(!create)unlinkSync(file);
console.log(create?"Two test logins verified":"Temporary users retired");
