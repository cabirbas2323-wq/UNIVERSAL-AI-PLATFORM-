/** Native renderer crash with real encrypted loopback RTC and local Workerd.
 * No mocked connection states, shortened timers, personal profiles or WAN. */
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
const browsers=[],errors=[],posts=[];let fixture,step="boot";
async function launch(){
 const browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe,args:["--allow-loopback-in-peer-connection","--use-fake-device-for-media-stream"]});
 browsers.push(browser);return browser;
}
async function page(browser,path,role){
 const c=await browser.newContext({serviceWorkers:"block",permissions:["microphone"]});
 await c.addInitScript(()=>{
   // Observe native events only; do not override browser state or timers.
   const Native=window.RTCPeerConnection,events=[];
   window.RTCPeerConnection=class extends Native{constructor(...args){
     super(...args);const record=()=>events.push({peer:this.connectionState,ice:this.iceConnectionState,time:Date.now()});
     this.addEventListener("connectionstatechange",record);this.addEventListener("iceconnectionstatechange",record);
   }};
   Object.defineProperty(window,"__fixtureNativeEvents",{value:()=>events.slice()});
 });
 await c.route("**/*",async route=>{
  const q=route.request(),url=new URL(q.url());if(url.origin===local)return route.continue();
  if(url.origin!==fixture.origin||!url.pathname.startsWith("/v1/signaling/")){errors.push("external request");return route.abort();}
  const headers=await q.allHeaders(),body=q.postData();
  assert.notEqual(headers.authorization,"Bearer "+fixture.operator);
  if(q.method()==="POST")posts.push({role,path:url.pathname,body});
  const res=await fixture.worker.dispatchFetch(q.url(),{method:q.method(),headers,...(body?{body}:{})});
  return route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:Buffer.from(await res.arrayBuffer())});
 });
 const p=await c.newPage();p.on("pageerror",()=>errors.push("page error"));p.on("dialog",d=>d.accept());p.setDefaultTimeout(25_000);await p.goto(local+path);return {p,c};
}
const status=(p,state,timeout=25_000)=>p.waitForFunction(state=>document.querySelector("#connection").textContent===state,state,{timeout});
try{
 fixture=await createLocalWorkerFixture(local);
 const guestsBrowser=await launch();
 for(const group of [false,true]){
  const mode=group?"group":"pair";step=mode+" connect";
  const ownerBrowser=await launch(),{p:owner,c:ownerContext}=await page(ownerBrowser,group?"/messages-group":"/messages","owner-"+mode);
  const guests=[];
  for(let i=0;i<(group?2:1);i++){
   const {p:guest}=await page(guestsBrowser,"/messages","guest-"+mode+"-"+i);guests.push(guest);
   await owner.click("#create");if(i===0){await owner.fill("#label","Synthetic renderer-crash "+mode);await owner.fill("#origin",fixture.origin);}
   await owner.fill("#token",await fixture.issueGrant());await owner.click("#start");await owner.locator("#code").waitFor({state:"visible"});
   const code=await owner.inputValue("#code");assert.ok(code);
   if(group)await owner.keyboard.press("Escape");
   await guest.click("#join");await guest.fill("#origin",fixture.origin);await guest.fill("#guest-code",code);await guest.click("#start");
   await status(guest,"P2P bağlı");if(group)await owner.waitForSelector("#select-misafir-"+(i+1)+":enabled");else await status(owner,"P2P bağlı");
   const privateText="native-crash private "+mode+" "+i;
   await guest.fill("#message",privateText);await guest.click("#send");
   await owner.getByText(privateText,{exact:true}).waitFor();
   await guest.getByText(privateText,{exact:true}).waitFor();
   await guest.click("#pin-0");assert.equal(await guest.locator("#pinned").innerText(),privateText);
   await guest.fill("#message","native-crash draft "+mode+" "+i);
  }
  step=mode+" native crash";
  // Page.crash terminates the renderer rather than closing the page normally;
  // unlike page.close/context.close it cannot dispatch a graceful pagehide.
  const cdp=await ownerContext.newCDPSession(owner);
  const crashed=new Promise(resolve=>owner.once("crash",resolve));
  const crashAt=Date.now();
  const ownerCloses=()=>posts.filter(x=>x.role==="owner-"+mode&&x.path.endsWith("/close")).length;
  const before=ownerCloses();
  void cdp.send("Page.crash").catch(()=>{});
  await Promise.race([crashed,new Promise((_,reject)=>setTimeout(()=>reject(Error("Renderer crash event missing")),10_000))]);
  step=mode+" guest terminal";
  const terminal=await Promise.all(guests.map(async(guest,i)=>{
    // Native browser outage detection may precede the application grace.
    await status(guest,"Oda kapandı",60_000);
    const elapsed=Date.now()-crashAt;
    assert.ok(await guest.locator("#send").isDisabled());
    assert.ok(await guest.locator("#message").isDisabled());
    assert.equal(await guest.inputValue("#message"),"");
    assert.equal(await guest.inputValue("#code"),"");
    assert.equal(await guest.locator("#pinned").innerText(),"");
    assert.equal(await guest.locator(".bubble").count(),0);
    assert.equal(await guest.locator("#pin").isHidden(),true);
    const events=await guest.evaluate(()=>window.__fixtureNativeEvents());
    const bad=events.find(e=>e.time>=crashAt&&(["disconnected","failed","closed"].includes(e.peer)||["disconnected","failed","closed"].includes(e.ice)));
    // Data channel close may arrive before ICE state change; if a native
    // outage was published, app terminal status must follow within its grace.
    if(bad)assert.ok(Date.now()-bad.time<=12_000,"native outage exceeded 10s app grace plus fixture scheduling allowance");
    assert.ok(elapsed<=60_000,"guest remains connected after renderer crash");
    return {guest:i+1,elapsedMs:elapsed,nativeOutageMs:bad?bad.time-crashAt:null};
  }));
  assert.equal(ownerCloses(),before,"crashed owner did not send graceful signaling close");
  console.log("PASS native isolated "+mode+" owner renderer crash",JSON.stringify(terminal));
  await ownerBrowser.close();
 }
 for(const value of [fixture.operator,"native-crash private","native-crash draft"])assert.ok(!JSON.stringify(posts).includes(value));
 assert.deepEqual(errors,[]);
 console.log("PASS no graceful owner-close request, no signaling application payload, and terminal guest draft/pin/history cleared");
}catch(error){console.error("Failed phase:",step);throw error;}
finally{await Promise.allSettled(browsers.map(b=>b.close()));await fixture?.dispose();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(r=>server.close(r));}
