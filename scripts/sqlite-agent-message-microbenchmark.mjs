/** Synthetic local agent-message append benchmark. No remote connection,
 * real user data or model process. Compare separately built exact baseline. */
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
const cases=[{name:"small",rooms:1,sessions:2,history:10},{name:"wide",rooms:25,sessions:50,history:250}];
const warmups=5, measured=60, repeats=5;
assert.ok(process.argv[2]==="--baseline-dir"&&isAbsolute(process.argv[3]));
const baseline=resolve(process.argv[3]),candidate=fileURLToPath(new URL("../dist",import.meta.url));
assert.notEqual(baseline,candidate);
const roots={baseline,candidate};
const variants=Object.fromEntries(await Promise.all(Object.entries(roots).map(async ([name,root])=>[name,{
  ...await import(pathToFileURL(join(root,"platform/sqlite.js")).href),
  ...await import(pathToFileURL(join(root,"platform/models.js")).href),
}])));
const dir=mkdtempSync(join(tmpdir(),"uap-sqlite-agent-message-"));
const percentile=(times,p)=>[...times].sort((a,b)=>a-b)[Math.ceil(times.length*p)-1];
const count=db=>Number(db.prepare("SELECT total_changes() AS n").get().n);
const precision=x=>Number(x.toFixed(3));
const pairs=[];
const owner="owner-fixture", editor="editor-fixture";
function activate(store,states,sessions){
  for(let i=0;i<sessions;i++){
    const user=i%2===0?owner:editor,id="session-"+i;
    store.updateAgentSessionStatus(id,user,states.CONNECTING);
    store.updateAgentSessionStatus(id,user,states.READY);
    store.setAgentMessaging(id,user,true);
  }
}
function send(store, spec, index, tag){
  const pair=(Math.imul(index,17)+3)%spec.rooms;
  const n=2*pair, sender=index%2===0?n:n+1,recipient=sender===n?n+1:n;
  return store.sendAgentMessage("session-"+sender,"session-"+recipient,sender%2===0?owner:editor,
    "fixture-"+tag+"-"+String(index).padStart(4,"0")+"-ö-"+("x".repeat(120+index%11)));
}
function stableMessage(m){
  assert.match(m.messageId,/^msg_[a-f0-9]{32}$/);
  assert.ok(Number.isFinite(Date.parse(m.createdAt)));
  return {roomId:m.roomId,senderSessionId:m.senderSessionId,recipientSessionId:m.recipientSessionId,body:m.body};
}
function stable(store){
  const s=store.exportSnapshot();
  return {workspaces:s.workspaces,workspaceMembers:s.workspaceMembers,rooms:s.rooms,roomProfiles:s.roomProfiles,
    roomRepositories:s.roomRepositories,roomMembers:s.roomMembers,
    sessions:s.sessions.map(({updatedAt,...fixed})=>fixed),
    messages:s.messages.map(stableMessage).sort((a,b)=>a.body.localeCompare(b.body)),
    templateInstantiationRetries:s.templateInstantiationRetries};
}
function rows(store){
  return store.database.prepare("SELECT message_id AS messageId,room_id AS roomId,sender_session_id AS senderSessionId,recipient_session_id AS recipientSessionId,body,created_at AS createdAt FROM agent_messages ORDER BY message_id").all().map(x=>({...x}));
}
try{
  for(const spec of cases){
    const seedPath=join(dir,spec.name+"-seed.sqlite");
    const {SQLitePlatformStore,SessionStatus,WorkspaceRole,RoomRole}=variants.baseline;
    const seed=new SQLitePlatformStore(seedPath);
    try {
      const ws=seed.createWorkspace("Synthetic",owner,{workspaceId:"ws-fixture"});
      seed.addWorkspaceMember(ws.workspaceId,owner,editor,WorkspaceRole.EDITOR);
      for(let i=0;i<spec.rooms;i++){
        const r=seed.createRoom(ws.workspaceId,owner,"Fixture "+i,{roomId:"room-"+i});
        seed.addRoomMember(r.roomId,owner,editor,RoomRole.EDITOR);
        seed.createAgentSession(r.roomId,owner,"local","Fixture A",{sessionId:"session-"+(2*i)});
        seed.createAgentSession(r.roomId,editor,"local","Fixture B",{sessionId:"session-"+(2*i+1)});
      }
      activate(seed,SessionStatus,spec.sessions);
      for(let i=0;i<spec.history;i++)send(seed,spec,i,"seed");
      seed.database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    }finally{seed.close()}
    for(let repetition=1;repetition<=repeats;repetition++){
      const order=repetition%2?["baseline","candidate"]:["candidate","baseline"];
      const pair={...spec,repetition,order};
      for(const variant of order){
        const path=join(dir,spec.name+"-"+repetition+"-"+variant+".sqlite");
        copyFileSync(seedPath,path);
        const {SQLitePlatformStore,SessionStatus}=variants[variant];
        const store=new SQLitePlatformStore(path);
        let expected;
        try{
          activate(store,SessionStatus,spec.sessions);
          for(let i=0;i<warmups;i++)send(store,spec,i,"warmup");
          const before=stable(store);
          store.database.exec("PRAGMA wal_autocheckpoint=0; PRAGMA wal_checkpoint(TRUNCATE)");
          const pageSize=Number(store.database.prepare("PRAGMA page_size").get().page_size);
          const beforeWal=statSync(path+"-wal").size, beforeChanges=count(store.database);
          const durations=[], messages=[];
          const cpu=process.cpuUsage(), start=performance.now();
          for(let i=0;i<measured;i++){
            const t=performance.now(); messages.push(send(store,spec,i,"measured")); durations.push(performance.now()-t);
          }
          const elapsed=performance.now()-start, used=process.cpuUsage(cpu);
          const afterWal=statSync(path+"-wal").size, afterChanges=count(store.database);
          assert.equal(beforeWal,0);
          assert.equal((afterWal-32)%(pageSize+24),0);
          const frameCount=(afterWal-32)/(pageSize+24);
          const saved=rows(store);
          assert.equal(saved.length,spec.history+warmups+measured);
          for(const message of messages)assert.deepEqual(saved.find(row=>row.messageId===message.messageId),message);
          assert.deepEqual(saved,store.exportSnapshot().messages.slice().sort((a,b)=>a.messageId.localeCompare(b.messageId)));
          expected=stable(store);
          assert.deepEqual({...expected,messages:before.messages},before);
          assert.deepEqual(store.database.prepare("PRAGMA foreign_key_check").all(),[]);
          assert.equal(store.database.prepare("PRAGMA integrity_check").get().integrity_check,"ok");
          assert.throws(()=>store.listAgentMessages("session-0","unapproved"),{statusCode:403});
          const payload=JSON.stringify(expected), hash=createHash("sha256").update(payload).digest("hex");
          pair[variant]={messageCount:saved.length,hash,changedRows:afterChanges-beforeChanges,
            walBytes:afterWal-beforeWal,walFrames:frameCount,pageSize,
            p50:precision(percentile(durations,.5)),p95:precision(percentile(durations,.95)),
            totalMs:precision(durations.reduce((a,b)=>a+b,0)),wallMs:precision(elapsed),
            cpuMs:precision((used.user+used.system)/1000),durations};
          store.database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
        }finally{store.close()}
        const reopened=new SQLitePlatformStore(path);
        try{
          const after=stable(reopened);
          assert.deepEqual(after.messages,expected.messages);
          assert.deepEqual(after.sessions.map(s=>[s.status,s.messagingEnabled]),Array.from({length:spec.sessions},()=>[SessionStatus.FAILED,false]));
          assert.deepEqual({...after,sessions:expected.sessions},expected);
          assert.throws(()=>reopened.sendAgentMessage("session-0","session-1",owner,"not live"),{statusCode:403});
        }finally{reopened.close()}
      }
      assert.equal(pair.baseline.hash,pair.candidate.hash);
      assert.equal(pair.baseline.messageCount,pair.candidate.messageCount);
      pairs.push(pair);
    }
  }
  console.log(JSON.stringify({node:process.version,scope:"synthetic local agent-to-agent appends; no model/network",warmups,measured,repeats,pairs},null,2));
}finally{rmSync(dir,{recursive:true,force:true})}
