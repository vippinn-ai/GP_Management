// Read-only staging comparison. Keep customer identities and amounts out of logs.
import assert from "node:assert/strict";
import {isDeepStrictEqual} from "node:util";
import {createServer} from "vite";
import {login} from "./f131-actors.mjs";
const vite=await createServer({configFile:false,envDir:false,server:{middlewareMode:true,hmr:false}});
try {
  const mod=await vite.ssrLoadModule("/src/dataGateway/normalizedCustomerSearch.ts");
  const {client}=await login("O");
  const {data:org,error}=await client.from("organizations").select("id").eq("active",true).order("created_at").limit(1).single();
  assert.ok(!error && org.id==="org-primary");
  const rpc="read_customer_profile_history";
  const other=await client.rpc(rpc,{p_org:"unrelated-venue"});
  assert.ok(other.error && !other.data);
  const {client:cashier}=await login("B");
  const denied=await cashier.rpc(rpc,{p_org:org.id});
  console.log("Wrong org and cashier",other.error.code,denied.error?.code);
  assert.ok(denied.error && !denied.data);
  const start=Date.now();
  const res=await client.rpc(rpc,{p_org:org.id});
  if(res.error)throw Error("Profile read "+res.error.code);
  console.log("Snapshot ms, bytes",Date.now()-start,Buffer.byteLength(JSON.stringify(res.data)));
  const current=mod.mapProfileSnapshot(res.data,org.id);
  const prior=await mod.loadNormalizedCustomerHistoryData(org.id,client);
  const unequal=(a,b)=>a.filter((v,i)=>!isDeepStrictEqual(v,b[i])).length;
  const people=unequal(prior.customers,current.customers);
  if(people) console.log("Field discrepancies",prior.customers.flatMap((x,i)=>{
    const y=current.customers[i];
    return isDeepStrictEqual(x,y)?[]:[Object.keys(x).filter(k=>x[k]!==y?.[k]).map(k=>[k,typeof x[k],typeof y?.[k],/At$/.test(k)&&Date.parse(x[k])===Date.parse(y?.[k])])];
  }).slice(0,6));
  const bills=current.bills.filter((b,i)=>Object.keys(b).some(k=>prior.bills[i]?.[k]!==b[k])).length;
  const visits=current.bills.filter(b=>prior.billVisitAt[b.id]!==current.billVisitAt[b.id]).length;
  console.log("Customers, bills",prior.customers.length,prior.bills.length,"Differences", {people,bills,visits});
  assert.equal(current.customers.length,prior.customers.length);
  assert.equal(current.bills.length,prior.bills.length);
  assert.equal(people+bills+visits,0);
} finally { await vite.close(); }
