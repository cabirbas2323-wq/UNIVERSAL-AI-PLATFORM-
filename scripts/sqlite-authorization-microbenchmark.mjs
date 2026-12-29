/** Synthetic standalone authorization audit benchmark. No real account,
 * network, or user database. Requires separately built trusted baseline:
 * node scripts/sqlite-authorization-microbenchmark.mjs --baseline-dir /absolute/repo/dist
 */
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

const here = dirname(fileURLToPath(import.meta.url));
assert.equal(process.argv[2], "--baseline-dir");
assert.ok(process.argv[3] && isAbsolute(process.argv[3]) && process.argv.length === 4,
  "Provide an absolute trusted separately built baseline dist directory");
const roots = { baseline: resolve(process.argv[3]), candidate: resolve(here, "../dist") };
assert.notEqual(roots.baseline, roots.candidate, "Baseline must be a separate build");
const variants = Object.fromEntries(await Promise.all(Object.entries(roots).map(async ([name, root]) => [name, {
  ...await import(pathToFileURL(join(root,"platform/sqlite.js"))),
  ...await import(pathToFileURL(join(root,"platform/security.js"))),
}])));
const directory = mkdtempSync(join(tmpdir(), "uap-bench-auth-"));
const sizes = [10, 100, 500];
const warmups = 5, measured = 30, repeats = 3;
const percentile = (values, q) => [...values].sort((a,b)=>a-b)[Math.ceil(values.length*q)-1];
const normalized = event => {
  const {eventId, createdAt, ...stable} = event;
  return stable;
};
const rows = [];
try {
  for (const history of sizes) {
    const seed = join(directory, "seed-"+history+".sqlite");
    const { SQLitePlatformStore, SQLiteActionPolicy, ActionStatus, PermissionEffect, PrincipalType } = variants.candidate;
    const seedStore = new SQLitePlatformStore(seed);
    const seedPolicy = new SQLiteActionPolicy(seedStore, seedStore.database);
    const workspace = seedStore.createWorkspace("Synthetic", "alice", {workspaceId:"ws_synthetic"});
    const room = seedStore.createRoom(workspace.workspaceId,"alice","Room",{roomId:"room_synthetic"});
    const request = {roomId:room.roomId, actorUserId:"alice", principalType:PrincipalType.USER, principalId:"alice", resourceType:"repository",resourceId:"fixture",operation:"read"};
    const denied = {...request, resourceId:"denied"};
    seedPolicy.grantActionPermission({...request, effect:PermissionEffect.ALLOW});
    seedPolicy.grantActionPermission({...denied, effect:PermissionEffect.DENY});
    const action = seedPolicy.beginActionOnce({...request,idempotencyKey:"seed"}).action;
    seedPolicy.finishAction({actionId:action.actionId,actorUserId:"alice",status:ActionStatus.SUCCEEDED,evidenceRef:"fixture:confirmed"});
    const setup = seedPolicy.exportSnapshot();
    for(let i=setup.auditEvents.length;i<history;i++) seedPolicy.authorizeAction(i%2===0?request:denied);
    assert.equal(seedPolicy.exportSnapshot().auditEvents.length,history);
    assert.equal(setup.grants.length,2);
    assert.equal(setup.actions.length,1);
    seedStore.close();
    for(let repeat=0;repeat<repeats;repeat++) {
      const order = (repeat + sizes.indexOf(history))%2===0?["baseline","candidate"]:["candidate","baseline"];
      let reference;
      for (const name of order) {
        const file = join(directory, [history,repeat,name].join("-")+".sqlite");
        copyFileSync(seed,file);
        const { SQLitePlatformStore, SQLiteActionPolicy } = variants[name];
        const store = new SQLitePlatformStore(file);
        try {
          const policy = new SQLiteActionPolicy(store,store.database);
          assert.equal(policy.exportSnapshot().auditEvents.length,history);
          const durations = [], decisions=[];
          for (let i=0;i<warmups+measured;i++) {
            const input = i%2===0?request:denied;
            const start=performance.now();
            const result=policy.authorizeAction(input);
            const duration=performance.now()-start;
            assert.equal(result.allowed,i%2===0);
            assert.equal(result.reason,i%2===0?"matching_allow_grant":"explicit_deny");
            decisions.push(result);
            if(i>=warmups)durations.push(duration);
          }
          const final = policy.exportSnapshot();
          const count=Number(store.database.prepare("SELECT COUNT(*) AS n FROM audit_events").get().n);
          assert.equal(count,history+warmups+measured);
          assert.equal(final.auditEvents.length,count);
          assert.deepEqual(final.grants,setup.grants);
          assert.deepEqual(final.actions,setup.actions);
          const created = final.auditEvents.slice(history);
          for(let i=0;i<created.length;i++) {
            assert.equal(created[i].eventId,decisions[i].auditEventId);
            assert.ok(Number.isFinite(Date.parse(created[i].createdAt)));
          }
          const payload=created.map(normalized);
          if(reference)assert.deepEqual(payload,reference); else reference=payload;
          const deterministicMeasuredDml = name==="candidate"?measured:
            Array.from({length:measured},(_,j)=>setup.grants.length+setup.actions.length+history+warmups+j+1).reduce((a,b)=>a+b,0);
          rows.push({history,repeat:repeat+1,variant:name,p50_ms:percentile(durations,.5),p95_ms:percentile(durations,.95),total_ms:durations.reduce((a,b)=>a+b,0),dml_per_30:deterministicMeasuredDml,audit_count:count,durations});
        } finally {store.close()}
      }
    }
  }
  console.log(JSON.stringify({node:process.version,warmups,measured,repeats,grants:2,actions:1,rows},null,2));
} finally {rmSync(directory,{recursive:true,force:true})}
