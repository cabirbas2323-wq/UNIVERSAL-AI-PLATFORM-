/** Local-only actual browser P2P + workerd persistence inspection.
 * The Miniflare resourcePersistencePath option is documented in its installed
 * README. This script uses only ordinary read-only SQLite queries on the newly
 * created disposable directory, no worker debug route or unsafe storage API.
 * Absence of known markers is not forensic erasure or WAN/cloud assurance. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, lstat, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { createLocalWorkerFixture } from "./cloudflare-local-runtime-smoke.mjs";

const modulePath=process.env.PLAYWRIGHT_MODULE, executablePath=process.env.CHROMIUM_EXECUTABLE_PATH;
if(process.env.UAP_SIGNALING_STORAGE_AUDIT!=="1"||process.env.UAP_RTC_LOOPBACK!=="1"||
  !modulePath||!isAbsolute(modulePath)||!executablePath||!isAbsolute(executablePath))
  throw new Error("Explicit isolated signaling privacy fixture and trusted absolute runtime paths required");
const directory=await mkdtemp(join(tmpdir(),"uap-signaling-privacy-"));
const text="UAP-DISPOSABLE-PRIVATE-MESSAGE-MARKER-712";
const reply="UAP-DISPOSABLE-PRIVATE-REPLY-MARKER-712";
const filename="UAP-DISPOSABLE-PRIVATE-FILE-712.bin";
const sentinel=Buffer.from("UAP-DISPOSABLE-PRIVATE-BYTE-MARKER-712");
const payload=Buffer.alloc(24001);
for(let i=0;i<payload.length;i++)payload[i]=(i*73+(i>>>4))&255;
sentinel.copy(payload);sentinel.copy(payload,payload.length-sentinel.length);
const digest=createHash("sha256").update(payload).digest("hex");
const forbidden=[text,reply,filename,digest,sentinel].flatMap(value=>{
  const b=Buffer.from(value);return [b,Buffer.from(b.toString("hex")),Buffer.from(b.toString("base64")),
    Buffer.from(b.toString("base64url")),Buffer.from(b.toString("utf8"),"utf16le")];
}).concat([payload,Buffer.from(payload.toString("base64")),Buffer.from(payload.toString("hex"))]);

function assertPrivateAbsent(buffer) {
  assert.ok(forbidden.every(marker=>!buffer.includes(marker)),"Known synthetic private marker found (no raw value reported)");
}
async function sqlitePaths(dir) {
  const result=[];
  for(const item of await readdir(dir,{withFileTypes:true})){
    const path=join(dir,item.name), status=await lstat(path);
    if(status.isSymbolicLink())throw Error("Unexpected link inside disposable storage");
    if(status.isDirectory())result.push(...await sqlitePaths(path));
    else if(status.isFile()&&status.size>=16){
      const file=await open(path,"r");
      let header;
      try{header=Buffer.alloc(16);await file.read(header,0,16,0);}finally{await file.close();}
      if(header.equals(Buffer.from("SQLite format 3\0")))result.push(path);
    }
  }
  return result;
}
const audits=[];
async function audit(stage, expectSdp) {
  const databases=await sqlitePaths(directory);
  assert.ok(databases.length>0&&databases.length<=8,"Actual local fixture SQLite database(s) required");
  const knownKeys=new Set(), knownFields=new Set();
  const ordinaryKeys=new Set(["signaling-mailboxes-v1","signaling-create-grants-v1"]);
  const rowsByTable=[];
  let rows=0;
  for(const path of databases) {
    const size=(await lstat(path)).size;
    assert.ok(size<=16*1024*1024,"Bounded isolated fixture database");
    const db=new DatabaseSync(path,{readOnly:true});
    try {
      const schema=db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all();
      assert.ok(schema.length<=16,"Bounded isolated fixture tables");
      for(const {name} of schema){
        assert.ok(typeof name==="string"&&/^[A-Za-z0-9_]+$/.test(name),"Unexpected local SQLite table name");
        const statement=db.prepare('SELECT * FROM "'+name+'" LIMIT 257');
        statement.setReadBigInts(true);
        const values=statement.all();
        assert.ok(values.length<=256,"Bounded isolated fixture rows");
        rowsByTable.push({table:name,count:values.length});rows+=values.length;
        for(const row of values)for(const [column,value] of Object.entries(row)) {
          const buffer=value instanceof Uint8Array?Buffer.from(value):typeof value==="string"?Buffer.from(value):null;
          if(!buffer)continue;
          assertPrivateAbsent(buffer);
          const ascii=buffer.toString("utf8");
          // Exact source-owned signaling KV keys. No assumption about SQLite
          // table name, codec layout, row order or hidden implementation API.
          if(ordinaryKeys.has(ascii))knownKeys.add(ascii);
          for(const field of ["schemaVersion","rooms","ownerHash","guestHash","offer","answer","sdp","a=ice-ufrag:","grants","audit"])
            if(buffer.includes(Buffer.from(field))||buffer.includes(Buffer.from(field,"utf16le")))knownFields.add(field);
          if(column==="key" && ascii.startsWith("signaling-"))assert.ok(ordinaryKeys.has(ascii),"Unexpected application signaling key");
        }
      }
    } finally {db.close();}
  }
  assert.ok(rows>0&&knownKeys.has("signaling-create-grants-v1"),"Positive control: persisted grant ledger");
  if(expectSdp)for(const field of ["rooms","offer","sdp","a=ice-ufrag:"]){
    assert.ok(knownKeys.has("signaling-mailboxes-v1")&&knownFields.has(field),"Positive control: actual persisted SDP mailbox");
  }
  if(!expectSdp)assert.ok(!knownFields.has("a=ice-ufrag:"),"Mailbox SDP should already be retired by successful connection");
  const record={stage,databases:databases.length,rows,tables:rowsByTable,
    ordinaryKeys:[...knownKeys].sort(),ordinaryFields:[...knownFields].sort(),knownSyntheticMarkersFound:false};
  audits.push(record);console.log(JSON.stringify(record));
}
let fixture,browser,server,acpManager,mcpManager;
const contexts=[],requests=[],errors=[],outside=[];
try{
  const {chromium}=await import(pathToFileURL(modulePath).href);
  process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
  const local=await import("../dist/server.js");
  ({acpManager,mcpManager}=local);
  server=local.app.listen(0,"127.0.0.1");
  await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject);});
  const origin="http://127.0.0.1:"+server.address().port;
  fixture=await createLocalWorkerFixture(origin,{resourcePersistencePath:directory});
  browser=await chromium.launch({headless:true,executablePath,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",
    args:["--use-fake-device-for-media-stream","--allow-loopback-in-peer-connection","--disable-background-networking",
      "--disable-component-update","--disable-sync","--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"]});
  async function pageFor(path) {
    const context=await browser.newContext({serviceWorkers:"block",acceptDownloads:true,permissions:["microphone"]});
    contexts.push(context);
    await context.route("**/*",async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin===origin){assert.equal(req.method(),"GET","No browser message/file POST to the local app");return route.continue();}
      if(url.origin!==fixture.origin){outside.push("unexpected-origin");return route.abort();}
      const name=url.pathname.slice("/v1/signaling/".length);
      assert.ok(["create","join","publish","poll","close"].includes(name));
      const method=req.method(),headers=await req.allHeaders(),body=req.postData()||"";
      assert.ok(!JSON.stringify(headers).includes(fixture.operator),"Operator secret must not enter UI");
      assertPrivateAbsent(Buffer.from(JSON.stringify(headers)+"\n"+body));
      if(method==="POST"){
        const json=JSON.parse(body);
        assert.deepEqual(Object.keys(json).sort(),name==="create"?[]:name==="publish"?["connectionId","description"]:["connectionId"]);
        if(name==="publish")assert.deepEqual(Object.keys(json.description).sort(),["sdp","type"]);
      }else assert.equal(method,"OPTIONS");
      const projected={};
      for(const field of ["origin","authorization","content-type","access-control-request-method","access-control-request-headers"])
        if(headers[field]!==undefined)projected[field]=headers[field];
      const response=await fixture.worker.dispatchFetch(req.url(),{method,headers:projected,...(method==="POST"?{body}:{})});
      const bytes=Buffer.from(await response.arrayBuffer());
      assertPrivateAbsent(bytes);
      requests.push({name,method,status:response.status});
      if(name==="publish"&&method==="POST"&&response.status===200&&JSON.parse(body).description.type==="offer")
        await audit("actual-offer-persisted-before-browser-receives-response",true);
      await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:bytes});
    });
    await context.addInitScript(()=>{
      const trace={frames:0};Object.defineProperty(window,"__privacyTrace",{value:trace});
      const send=RTCDataChannel.prototype.send;
      RTCDataChannel.prototype.send=function(data){
        try{if(typeof data==="string"&&JSON.parse(data).type==="frame")trace.frames++;}catch{}
        return send.call(this,data);
      };
    });
    const p=await context.newPage();p.setDefaultTimeout(30000);
    p.on("pageerror",e=>errors.push(e.name));
    p.on("dialog",d=>d.accept());
    await p.goto(origin+path);
    return p;
  }
  const closeCount=()=>requests.filter(r=>r.name==="close"&&r.status===200).length;
  async function waitClose(previous){
    for(let i=0;i<100&&closeCount()<=previous;i++)await new Promise(r=>setTimeout(r,100));
    assert.ok(closeCount()>previous,"Actual worker close response required before inspection");
  }
  const owner=await pageFor("/messages"),guest=await pageFor("/messages");
  await owner.click("#create");await owner.fill("#label","Sentetik gizlilik");
  await owner.fill("#origin",fixture.origin);await owner.fill("#token",await fixture.issueGrant());await owner.click("#start");
  await owner.locator("#code").waitFor({state:"visible"});const invite=await owner.inputValue("#code");
  await guest.click("#join");await guest.fill("#origin",fixture.origin);await guest.fill("#guest-code",invite);await guest.click("#start");
  for(const p of [owner,guest])await p.waitForFunction(()=>document.querySelector("#connection").textContent==="P2P bağlı");
  const peerFrames=await owner.evaluate(()=>window.__privacyTrace.frames);
  for(const [from,to,marker] of [[owner,guest,text],[guest,owner,reply]]){
    await from.fill("#message",marker);await from.click("#send");await to.getByText(marker,{exact:true}).waitFor();
  }
  assert.ok((await owner.evaluate(()=>window.__privacyTrace.frames))>peerFrames,"Actual encrypted RTC frame sent");
  await waitClose(0);await audit("text-active-after-exact-reception",false);
  const beforeFile=closeCount();await owner.click("#leave");await guest.waitForFunction(()=>document.querySelector("#connection").textContent==="Oda kapandı");
  await audit("text-closed",false);
  const from=await pageFor("/file-pair"),to=await pageFor("/file-pair");
  await to.getByRole("radio",{name:"Alıcı"}).check();
  for(const p of [from,to])await p.getByLabel("HTTPS sinyal servisi (origin)").fill(fixture.origin);
  await from.getByLabel("Tek oda için kısa ömürlü create kodu").fill(await fixture.issueGrant());
  await from.getByLabel("Gönderilecek tek dosya (en çok 1 MiB)").setInputFiles({name:filename,mimeType:"application/octet-stream",buffer:payload});
  await from.getByRole("button",{name:"Yeni dosya eşi aç"}).click();
  await from.waitForFunction(()=>!!document.querySelector("#owner-invite").value);
  const fileInvite=await from.locator("#owner-invite").inputValue();
  await to.getByLabel("Göndericinin özel daveti").fill(fileInvite);await to.getByRole("button",{name:"Dosya davetine katıl"}).click();
  for(const p of [from,to])await p.waitForFunction(()=>document.querySelector("#pair-status").textContent.includes("Yeni doğrulanmış dosya eşi hazır"));
  await to.getByRole("button",{name:"Dosya aktarımını başlat"}).click();await from.getByRole("button",{name:"Dosya aktarımını başlat"}).click();
  await to.getByRole("article",{name:"Gelen dosya teklifi"}).waitFor();
  assert.equal(await to.locator("#offer-name").textContent(),filename);assert.equal(await to.locator("#offer-hash").textContent(),digest);
  await waitClose(beforeFile);await audit("file-active-offer-before-consent",false);
  await to.getByRole("button",{name:"Bu dosyayı al"}).click();
  await to.getByRole("button",{name:"Doğrulanan dosyayı indir"}).waitFor({state:"visible"});
  await from.waitForFunction(()=>document.querySelector("#transfer-status").textContent.includes("Alıcı SHA-256 özetini doğruladı"));
  const waiting=to.waitForEvent("download");
  await to.getByRole("button",{name:"Doğrulanan dosyayı indir"}).click();const download=await waiting;
  const chunks=[];for await(const chunk of await download.createReadStream())chunks.push(chunk);
  const actual=Buffer.concat(chunks);assert.ok(actual.equals(payload),"Exact synthetic payload received");assert.equal(download.suggestedFilename(),filename);
  assert.equal(createHash("sha256").update(actual).digest("hex"),digest);
  await audit("file-active-after-exact-download",false);
  await from.getByRole("button",{name:"Dosya eşini kapat ve temizle"}).click();
  await to.waitForFunction(()=>document.querySelector("#status").textContent.includes("Dosya eşi kapandı"));
  await audit("file-closed",false);
  assert.deepEqual(errors,[]);assert.deepEqual(outside,[]);
  await fixture.dispose();fixture=undefined;
  await audit("after-worker-dispose",false);
  console.log(JSON.stringify({passed:true,localWorkerdSqlite:true,realChromiumRtc:true,textMarkersDelivered:2,
    fileBytesExact:actual.length,digestExact:true,ordinarySignalRequests:requests.length,stageAudits:audits.length,
    knownPrivateMarkersInRequestsResponsesOrCurrentRows:false,externalRequests:0,rawDatabaseRetained:false,
    physicalWanOrLiveCloudflare:false,forensicErasureClaim:false}));
}finally{
  for(const c of contexts)await c.close().catch(()=>{});
  await browser?.close().catch(()=>{});
  await fixture?.dispose().catch(()=>{});
  if(acpManager&&mcpManager)await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);
  if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}
  await rm(directory,{recursive:true,force:true});
}
