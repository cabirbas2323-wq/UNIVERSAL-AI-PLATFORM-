/** Synthetic owner-private local message pagination; real SQLite seed/reopen,
 * no user data, network, real agents or measured DB mutation. */
import assert from "node:assert/strict";
import { mkdtempSync, copyFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { performance } from "node:perf_hooks";
const self=fileURLToPath(import.meta.url);
const candidate=fileURLToPath(new URL("../dist",import.meta.url));
const cases={
  small:{rooms:1,sessions:2,historyPerRoom:120,hot:0,shuffled:false,rounds:120},
  wide:{rooms:25,sessions:50,historyPerRoom:500,hot:0,shuffled:false,rounds:16},
  busy:{rooms:25,sessions:50,historyPerRoom:400,hot:7000,shuffled:true,rounds:16},
};
const repetitions=5,warmRounds=4, stamp=1_800_000_000_000;
const owner="fixture-owner",editor="fixture-editor";
const rng=seed=>()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed};
const q=(array,p)=>[...array].sort((a,b)=>a-b)[Math.ceil(array.length*p)-1];
const prec=n=>Number(n.toFixed(3));
async function modules(root){return {...await import(pathToFileURL(join(root,"platform/sqlite.js")).href),...await import(pathToFileURL(join(root,"platform/models.js")).href)}}
async function seed(root,path,name){
  const spec=cases[name],{SQLitePlatformStore,RoomRole,WorkspaceRole}=await modules(root);
  const store=new SQLitePlatformStore(path);
  try{
    const ws=store.createWorkspace("Synthetic",owner,{workspaceId:"ws"});
    store.addWorkspaceMember(ws.workspaceId,owner,editor,WorkspaceRole.EDITOR);
    for(let n=0;n<spec.rooms;n++){
      const room=store.createRoom(ws.workspaceId,owner,"Fixture "+n,{roomId:"room-"+n});
      store.addRoomMember(room.roomId,owner,editor,RoomRole.EDITOR);
      store.createAgentSession(room.roomId,owner,"local","A",{sessionId:"session-"+(n*2)});
      store.createAgentSession(room.roomId,editor,"local","B",{sessionId:"session-"+(n*2+1)});
    }
    // Direct fixture-only seeding avoids measuring the old quadratic append
    // path. Runtime read path is identical to opening a local user's own DB.
    const rows=[], random=rng(0x5eed7234);
    for(let n=0;n<spec.rooms;n++){
      const count=n===0&&spec.hot?spec.hot:spec.historyPerRoom;
      for(let i=0;i<count;i++){
        const seq=rows.length;
        const id="msg_"+random().toString(16).padStart(8,"0")+seq.toString(16).padStart(24,"0");
        const source="session-"+(n*2+i%2),target="session-"+(n*2+1-i%2);
        rows.push([id,"room-"+n,source,target,"fixture-"+n+"-"+i+"-ö-"+("x".repeat(i%17)),new Date(stamp+Math.floor(i/5)).toISOString()]);
      }
    }
    if(spec.shuffled) for(let i=rows.length-1;i>0;i--){const j=random()%(i+1);[rows[i],rows[j]]=[rows[j],rows[i]]}
    store.database.exec("BEGIN IMMEDIATE");
    try{const stmt=store.database.prepare("INSERT INTO agent_messages(message_id,room_id,sender_session_id,recipient_session_id,body,created_at) VALUES (?,?,?,?,?,?)");for(const row of rows)stmt.run(...row);store.database.exec("COMMIT")}
    catch(e){store.database.exec("ROLLBACK");throw e}
    store.database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }finally{store.close()}
}
async function worker(root,path,name,runSeed){
  const spec=cases[name],{SQLitePlatformStore}=await modules(root),store=new SQLitePlatformStore(path);
  try{
    const histories=Array.from({length:spec.sessions},(_,i)=>store.listAgentMessages("session-"+i,i%2===0?owner:editor));
    const rand=rng(runSeed), queries=[];
    // Mix latest, middle and near-start exclusive cursor, limits1/20/100.
    // Every broad round includes every scope; busy additionally exercises the hot pair.
    function make(round){
      const ids=Array.from({length:spec.sessions},(_,i)=>i);
      if(spec.hot)for(let j=0;j<20;j++)ids.push(j%2);
      for(let i=ids.length-1;i>0;i--){const j=rand()%(i+1);[ids[i],ids[j]]=[ids[j],ids[i]]}
      return ids.map((i,j)=>{
        const history=histories[i], mode=(round+j)%3, limit=[1,20,100][(round+j*2)%3];
        const end=mode===0?history.length:mode===1?Math.floor(history.length/2):Math.min(5,history.length-1);
        const start=Math.max(0,end-limit);
        const before=mode===0?undefined:history[end].messageId;
        const page=history.slice(start,end);
        return {i,mode,limit,before,expected:{messages:page,nextBefore:start>0?page[0].messageId:null}};
      });
    }
    for(let r=0;r<warmRounds+spec.rounds;r++)queries.push(make(r));
    const read=query=>store.listAgentMessagePage("session-"+query.i,query.i%2===0?owner:editor,query.limit,query.before);
    for(let r=0;r<warmRounds;r++)for(const query of queries[r])assert.deepEqual(read(query),query.expected);
    global.gc?.();
    const previousChanges=Number(store.database.prepare("SELECT total_changes() AS n").get().n);
    const walBefore=statSync(path+"-wal").size, times=[],latest=[],cursor=[],hot=[];
    const digest=createHash("sha256");let bytes=0,records=0;
    const cpu=process.cpuUsage(),started=performance.now();
    for(let r=warmRounds;r<queries.length;r++)for(const query of queries[r]){
      const t=performance.now(),result=read(query),elapsed=performance.now()-t;
      times.push(elapsed);(query.mode===0?latest:cursor).push(elapsed);
      if(spec.hot&&query.i<2)hot.push(elapsed);
      assert.deepEqual(result,query.expected);
      const json=JSON.stringify(result);digest.update(json+"\n");bytes+=Buffer.byteLength(json);records+=result.messages.length;
    }
    const wallMs=performance.now()-started,c=process.cpuUsage(cpu);
    assert.equal(Number(store.database.prepare("SELECT total_changes() AS n").get().n),previousChanges);
    assert.equal(statSync(path+"-wal").size,walBefore);
    assert.throws(()=>store.listAgentMessagePage("session-0",editor,1),{statusCode:403});
    assert.throws(()=>store.listAgentMessagePage("session-0",owner,1,"foreign-cursor"),{statusCode:400});
    if(spec.rooms>1)assert.throws(()=>store.listAgentMessagePage("session-0",owner,1,histories[2][0].messageId),{statusCode:400});
    const metric=values=>({p50:prec(q(values,.5)),p95:prec(q(values,.95)),total:prec(values.reduce((a,b)=>a+b,0))});
    return {name,...spec,runSeed,queries:times.length,historyLoaded:store.exportSnapshot().messages.length,records,bytes,sha256:digest.digest("hex"),
      all:metric(times),latest:metric(latest),cursor:metric(cursor),hot:hot.length?metric(hot):null,
      wallMs:prec(wallMs),cpuMs:prec((c.user+c.system)/1000),peakRssMiB:prec(process.resourceUsage().maxRSS/1024),sqliteChanges:0,walGrowth:0};
  }finally{store.close()}
}
if(process.argv[2]==="--worker"){
  console.log(JSON.stringify(await worker(process.argv[3],process.argv[4],process.argv[5],Number(process.argv[6]))));
}else{
  assert.ok(process.argv[2]==="--baseline-dir"&&isAbsolute(process.argv[3]));
  const baseline=resolve(process.argv[3]);assert.notEqual(baseline,candidate);
  const dir=mkdtempSync(join(tmpdir(),"uap-page-benchmark-")),pairs=[];
  try{
    for(const name of Object.keys(cases)){
      const seedPath=join(dir,name+".sqlite");await seed(baseline,seedPath,name);
      for(let repetition=1;repetition<=repetitions;repetition++){
        const runSeed=0x5eed1234+repetition,order=repetition%2?["baseline","candidate"]:["candidate","baseline"],pair={name,repetition,order};
        for(const variant of order){
          const path=join(dir,name+"-"+repetition+"-"+variant+".sqlite");copyFileSync(seedPath,path);
          pair[variant]=JSON.parse(execFileSync(process.execPath,["--expose-gc",self,"--worker",variant==="baseline"?baseline:candidate,path,name,String(runSeed)],{encoding:"utf8",timeout:120000}));
        }
        for(const k of ["queries","historyLoaded","records","bytes","sha256","sqliteChanges","walGrowth"])assert.equal(pair.baseline[k],pair.candidate[k],k);
        pairs.push(pair);
      }
    }
    console.log(JSON.stringify({node:process.version,repetitions,warmRounds,pairs},null,2));
  }finally{rmSync(dir,{recursive:true,force:true})}
}
