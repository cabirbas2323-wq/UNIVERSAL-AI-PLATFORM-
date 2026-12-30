/** Actual normal + legacy group browser UIs, local Workerd, encrypted RTC.
 * One synthetic owner-channel bufferedAmount guard and delayed encryption
 * exercise partial/in-flight failure. No WAN, live service or user profile. */
import assert from "node:assert/strict";
import {isAbsolute} from "node:path";
import {pathToFileURL} from "node:url";
import {createLocalWorkerFixture} from "./cloudflare-local-runtime-smoke.mjs";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1")throw Error("Explicit isolated loopback fixture required.");
const {chromium}=await import(pathToFileURL(mod).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,acpManager,mcpManager}=await import("../dist/server.js");
const server=app.listen(0,"127.0.0.1");await new Promise((r,j)=>{server.once("listening",r);server.once("error",j);});
const local="http://127.0.0.1:"+server.address().port;
let browser,fixture,phase="boot";const contexts=[],errors=[],posts=[];
const guestCount=(guest,value)=>guest.getByText(value,{exact:true}).count();
try{
 fixture=await createLocalWorkerFixture(local);
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe,args:["--use-fake-device-for-media-stream","--allow-loopback-in-peer-connection"]});
 async function page(path,owner=false,legacy=false){
   const c=await browser.newContext({permissions:["microphone"],serviceWorkers:"block",viewport:{width:legacy?320:1280,height:900}});contexts.push(c);
   if(owner)await c.addInitScript(()=>{
     const Native=RTCPeerConnection,channels=[],getAmount=Object.getOwnPropertyDescriptor(RTCDataChannel.prototype,"bufferedAmount").get;
     let fault=-1;
     window.RTCPeerConnection=class extends Native{
       createDataChannel(...args){
         const channel=super.createDataChannel(...args),index=channels.push(channel)-1;
         Object.defineProperty(channel,"bufferedAmount",{get(){return fault===index?1024*1024:getAmount.call(channel);}});
         return channel;
       }
     };
     window.__fixtureBackpressure=index=>{fault=index;};
     // Hold an actual WebCrypto encrypt operation before it can reach the
     // RTCDataChannel. Release after owner terminal close to test stale UI.
     const native=SubtleCrypto.prototype.encrypt;
     let hold=false;const pending=[];
     SubtleCrypto.prototype.encrypt=function(...args){
       if(!hold)return native.call(this,...args);
       return new Promise((resolve,reject)=>pending.push(()=>native.call(this,...args).then(resolve,reject)));
     };
     window.__fixtureHoldEncrypt=()=>{hold=true;};
     window.__fixturePendingEncrypt=()=>pending.length;
     window.__fixtureReleaseEncrypt=()=>{hold=false;for(const run of pending.splice(0))run();};
   });
   await c.route("**/*",async route=>{
     const q=route.request(),url=new URL(q.url());if(url.origin===local)return route.continue();
     if(url.origin!==fixture.origin||!url.pathname.startsWith("/v1/signaling/")){errors.push("external request");return route.abort();}
     const headers=await q.allHeaders(),body=q.postData();
     assert.notEqual(headers.authorization,"Bearer "+fixture.operator);
     if(q.method()==="POST")posts.push({path:url.pathname,body});
     const res=await fixture.worker.dispatchFetch(q.url(),{method:q.method(),headers,...(body?{body}:{})});
     return route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:Buffer.from(await res.arrayBuffer())});
   });
   const p=await c.newPage();p.on("pageerror",()=>errors.push("page error"));p.setDefaultTimeout(20_000);await p.goto(local+path);return p;
 }
 for(const legacy of [false,true]){
   const mode=legacy?"legacy":"normal";phase=mode+" connect";
   const owner=await page(legacy?"/peer-group":"/messages-group",true,legacy);
   const a=await page("/messages"),b=await page("/messages");
   let accept=true;const dialogs=[];
   owner.on("dialog",d=>{dialogs.push(d.message());return accept?d.accept():d.dismiss();});
   if(legacy)await owner.fill("#origin",fixture.origin);
   for(const [i,guest] of [a,b].entries()){
     let code;
     if(legacy){
       await owner.fill("#provision",await fixture.issueGrant());await owner.click("#invite");
       const field=owner.locator("#invite-misafir-"+(i+1));await field.waitFor({state:"visible"});code=await field.inputValue();
     }else{
       await owner.click("#create");if(i===0){await owner.fill("#label","Synthetic partial draft");await owner.fill("#origin",fixture.origin);}
       await owner.fill("#token",await fixture.issueGrant());await owner.click("#start");
       await owner.locator("#code").waitFor({state:"visible"});code=await owner.inputValue("#code");await owner.keyboard.press("Escape");
     }
     await guest.click("#join");await guest.fill("#origin",fixture.origin);await guest.fill("#guest-code",code);await guest.click("#start");
     await guest.waitForFunction(()=>document.querySelector("#connection").textContent==="P2P bağlı",null,{timeout:30_000});
     await owner.waitForSelector("#select-misafir-"+(i+1)+":enabled");
   }
   const first=owner.locator("#select-misafir-1"),second=owner.locator("#select-misafir-2");
   const selectBoth=async()=>{if(!await first.isChecked())await first.check();if(!await second.isChecked())await second.check();};
   const warning=legacy?owner.locator("#status"):owner.locator("#targets");
   const results=legacy?owner.locator("#send-results"):owner.locator("#directory");
   const retained=async value=>{
     await owner.waitForFunction(({value,legacy})=>document.querySelector("#message").value===value&&
       document.querySelector("#send").disabled&&!(document.querySelector("#select-misafir-1")?.checked)&&!(document.querySelector("#select-misafir-2")?.checked)&&
       document.querySelector(legacy?"#status":"#targets").textContent.includes("Taslak korundu"),{value,legacy});
     assert.match(await warning.innerText(),/tekrar ulaşabilir/);
     assert.match(await results.innerText(),/Yerel taşıma kabul etti · teslim doğrulanmadı/);
     assert.match(await results.innerText(),/Gönderim hatası · sonuç doğrulanmadı/);
     if(legacy){
       assert.match(await results.innerText(),/Misafir 1: Gönderim hatası/);assert.match(await results.innerText(),/Misafir 2: Yerel taşıma kabul etti/);
     }else{
       assert.match(await first.locator("xpath=../..").innerText(),/Gönderim hatası/);assert.match(await second.locator("xpath=../..").innerText(),/Yerel taşıma kabul etti/);
     }
   };
   const partial="partial fixture "+mode;
   phase=mode+" partial transport";
   await selectBoth();await owner.fill("#message",partial);await owner.evaluate(()=>window.__fixtureBackpressure(0));await owner.click("#send");
   await b.getByText(partial,{exact:true}).waitFor();await retained(partial);
   assert.equal(await guestCount(a,partial),0);assert.equal(await guestCount(b,partial),1);
   // Programmatic form submit while send disabled cannot replay the draft.
   await owner.evaluate(legacy=>document.querySelector(legacy?"#message-form":"#composer").requestSubmit(),legacy);
   await owner.evaluate(()=>window.__fixtureBackpressure(-1));
   accept=false;await second.click();assert.equal(await second.isChecked(),false);assert.ok(await owner.locator("#send").isDisabled());
   assert.match(dialogs.at(-1),/tekrar ulaşabilir/);assert.equal(await owner.inputValue("#message"),partial);
   accept=true;await first.click();assert.ok(await first.isChecked());assert.equal(await second.isChecked(),false);
   assert.match(dialogs.at(-1),/tekrar ulaşabilir/);assert.equal(await owner.inputValue("#message"),partial);
   await owner.click("#send");await a.getByText(partial,{exact:true}).waitFor();
   await owner.waitForFunction(()=>document.querySelector("#message").value==="");
   assert.equal(await guestCount(a,partial),1);assert.equal(await guestCount(b,partial),1);
   assert.equal(await second.isChecked(),false);
   phase=mode+" full acceptance";
   const complete="full acceptance fixture "+mode;await selectBoth();await owner.fill("#message",complete);await owner.click("#send");
   await Promise.all([a,b].map(g=>g.getByText(complete,{exact:true}).waitFor()));
   await owner.waitForFunction(()=>document.querySelector("#message").value==="");
   assert.equal(await first.isChecked(),legacy);assert.equal(await second.isChecked(),legacy);
   assert.equal(await guestCount(a,complete),1);assert.equal(await guestCount(b,complete),1);
   phase=mode+" missing local receipt, actual delivery";
   const unknown="unknown receipt fixture "+mode;
   await selectBoth();await owner.fill("#message",unknown);
   // Synthetic one-shot receipt loss *after* two real encrypted sends.
   await owner.evaluate(async()=>{
     const {BrowserOwnerPeerGroup}=await import("/peer-sdk/peer-owner-group.js"),native=BrowserOwnerPeerGroup.prototype.send;
     BrowserOwnerPeerGroup.prototype.send=async function(...args){
       BrowserOwnerPeerGroup.prototype.send=native;
       const rows=await native.apply(this,args);return rows.filter(row=>row.memberId!=="misafir-1");
     };
   });
   await owner.click("#send");
   await Promise.all([a,b].map(g=>g.getByText(unknown,{exact:true}).waitFor()));
   await owner.waitForFunction(({value,legacy})=>document.querySelector("#message").value===value&&
       document.querySelector("#send").disabled&&!document.querySelector("#select-misafir-1").checked&&!document.querySelector("#select-misafir-2").checked&&
       document.querySelector(legacy?"#status":"#targets").textContent.includes("Taslak korundu"),{value:unknown,legacy});
   assert.match(await results.innerText(),/Gönderim sonucu belirsiz/);assert.match(await warning.innerText(),/tekrar ulaşabilir/);
   assert.equal(await guestCount(a,unknown),1);assert.equal(await guestCount(b,unknown),1);
   // User abandons the preserved text explicitly without retransmitting.
   await first.click();assert.match(dialogs.at(-1),/tekrar ulaşabilir/);await owner.fill("#message","");
   assert.ok(await owner.locator("#send").isDisabled());
   phase=mode+" terminal original recipient";
   const removed="terminal draft fixture "+mode;
   await selectBoth();await owner.fill("#message",removed);await owner.evaluate(()=>window.__fixtureBackpressure(0));await owner.click("#send");
   await b.getByText(removed,{exact:true}).waitFor();await retained(removed);
   await owner.locator("#remove-misafir-1").click();await first.waitFor({state:"detached"});
   assert.equal(await owner.inputValue("#message"),"");assert.ok(await owner.locator("#send").isDisabled());
   await a.waitForFunction(()=>document.querySelector("#connection").textContent==="Oda kapandı");
   phase=mode+" terminal owner in-flight";
   const abandoned="abandoned pending fixture "+mode;
   await second.check();await owner.fill("#message",abandoned);await owner.evaluate(()=>window.__fixtureHoldEncrypt());
   await owner.click("#send");await owner.waitForFunction(()=>window.__fixturePendingEncrypt()>0);
   await owner.click(legacy?"#close":"#leave");
   await owner.evaluate(()=>window.__fixtureReleaseEncrypt());
   await b.waitForFunction(()=>document.querySelector("#connection").textContent==="Oda kapandı");
   await owner.waitForFunction(legacy=>!document.querySelector(legacy?"#invite":"#create").disabled,legacy);
   assert.equal(await owner.inputValue("#message"),"");assert.ok(await owner.locator("#send").isDisabled());
   assert.doesNotMatch(await owner.locator(legacy?"#transcript":"#log").innerText(),/fixture/);
   assert.equal(await guestCount(b,abandoned),0);
   console.log("PASS "+mode+" actual two-peer loopback: synthetic real channel backpressure causes one failure, exact draft retained with all recipients cleared, duplicate warning/cancel, explicit one-peer resend, complete local acceptance clears draft, real receive with synthetic missing receipt remains unknown, terminal original-peer and owner in-flight closure never resurrect text");
   // Free prior synthetic Chromium contexts before exercising another view.
   await Promise.all([owner,a,b].map(p=>p.context().close()));
 }
 for(const value of [fixture.operator,"partial fixture","full acceptance fixture","terminal draft fixture","unknown receipt fixture","abandoned pending fixture"])assert.ok(!JSON.stringify(posts).includes(value));
 assert.deepEqual(errors,[]);
 console.log("PASS normal and 320px legacy group UI, actual Chromium/WebRTC + local Workerd; no signaling application payload or automatic retry");
}catch(error){console.error("Failed phase:",phase);throw error;}
finally{await Promise.allSettled(contexts.map(c=>c.close()));await browser?.close();await fixture?.dispose();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(r=>server.close(r));}
