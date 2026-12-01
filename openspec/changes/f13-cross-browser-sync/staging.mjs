import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { parseEnv } from "node:util";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";

const host = "https://gp-management-staging-pages.breakperfectgaminglounge.workers.dev";
const worker = "gp-management-staging-pages";
const stage = "tkbdyzxwwbhkpztgjjxh";
const prod = "rrdwbxvuwrbxefarxnse";
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const env = parseEnv(readFileSync("../../../.env.staging", "utf8"));
assert.equal(new URL(env.VITE_SUPABASE_URL).hostname, stage + ".supabase.co");
assert.equal(JSON.parse(readFileSync("wrangler.jsonc")).name, worker);
const run = process.argv[3];
assert.match(run ?? "", /^[a-z0-9-]{6,80}$/);
const dir = "test-artifacts/f13-release/" + run;
mkdirSync(dir, { recursive: true });
const write = (file, value) => writeFileSync(dir + "/" + file, JSON.stringify(value, null, 2), { flag: "wx" });
async function read(path) {
  const r = await fetch(host + path, {redirect: "error", cache: "no-cache"});
  assert(r.ok, "Staging HTTP " + r.status);
  return Buffer.from(await r.arrayBuffer());
}
const entry = html => {
  const path = html.toString().match(/src="(\/assets\/index-[\w-]+\.js)"/)?.[1];
  assert(path); return path;
};
const live = entry(await read("/"));
const bytes = await read(live);
assert(bytes.includes(stage) && bytes.includes(env.VITE_SUPABASE_ANON_KEY) && !bytes.includes(prod));
const action = process.argv[2];
if (action === "baseline") {
  const flags = Object.fromEntries([...bytes.toString().matchAll(/(VITE_BACKEND_[A-Z0-9_]+):["'](true|false|1|0)["']/g)].map(m => [m[1], m[2]]));
  assert(["true","1"].includes(flags.VITE_BACKEND_FINANCIAL_RPC_V2));
  write("baseline.json", {live, sha: hash(bytes), flags});
} else {
  const baseline = JSON.parse(readFileSync(dir + "/baseline.json"));
  if (action === "build" || action === "rollback-build" || action === "deploy") assert.equal(hash(bytes), baseline.sha, "Staging changed since baseline");
  if (action === "build" || action === "rollback-build") {
    const rollback = action === "rollback-build";
    const changes = execFileSync("git", ["status","--porcelain","--untracked-files=all","--","src","supabase","public","package.json","package-lock.json","index.html","tsconfig.json","vite.config.ts"], {encoding:"utf8"}).trim();
    assert.equal(changes,"","Commit candidate application inputs before recording a release artifact");
    const buildEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("VITE_")));
    Object.assign(buildEnv, { VITE_SUPABASE_URL:env.VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY:env.VITE_SUPABASE_ANON_KEY,
      ...baseline.flags, VITE_BACKEND_NORMALIZED_PEER_RECOVERY:String(!rollback), VITE_BACKEND_NORMALIZED_SESSION_REJECTION:String(!rollback), VITE_SUSPEND_NEW_SESSION_REJECTIONS:String(rollback) });
    execFileSync("node_modules/.bin/tsc", ["-b"], {stdio:"inherit"});
    execFileSync("node_modules/.bin/vite", ["build","--mode","staging","--outDir",rollback ? "test-artifacts/f13-rollback" : "dist"], {env:buildEnv, stdio:"inherit"});
    const out = rollback ? "test-artifacts/f13-rollback" : "dist";
    const path = entry(readFileSync(out + "/index.html"));
    const js = readFileSync(out + path);
    assert(js.includes(stage) && !js.includes(prod) && js.includes("read_peer_view"));
    write(rollback ? "rollback.json" : "candidate.json", { entry:path, sha:hash(js), commit:execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim() });
  } else if (action === "deploy" || action === "verify") {
    const candidate = JSON.parse(readFileSync(dir + "/candidate.json"));
    assert.equal(hash(readFileSync("dist" + candidate.entry)), candidate.sha);
    if (action === "deploy") {
      const remote = execFileSync("git",["ls-remote","origin","refs/heads/codex/f13-sync"],{encoding:"utf8"}).split(/\s+/)[0];
      assert.equal(remote,candidate.commit,"Publish the reviewed feature branch before staging deployment");
      assert.equal(execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim(),candidate.commit);
      const result = execFileSync("node_modules/.bin/wrangler", ["deploy","--config","wrangler.jsonc","--name",worker], {encoding:"utf8"});
      write("deployment.json", { result }); console.log(result.slice(-500));
    } else {
      assert.equal(live,candidate.entry); assert.equal(hash(bytes),candidate.sha);
      write("served.json", {entry:live, sha:hash(bytes)});
    }
  } else throw Error("Unknown staging action");
}
