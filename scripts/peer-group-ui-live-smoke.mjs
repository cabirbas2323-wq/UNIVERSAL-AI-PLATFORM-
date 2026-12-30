/** Real local Chromium UI + encrypted WebRTC + native local workerd.
 * Explicit fixture only. No real DNS, TLS, account, WAN, TURN or external fetch.
 * Playwright intercepts the synthetic HTTPS origin and dispatches into workerd. */
import assert from "node:assert/strict";
import {isAbsolute} from "node:path";
import {pathToFileURL} from "node:url";
import {createLocalWorkerFixture} from "./cloudflare-local-runtime-smoke.mjs";
const modulePath=process.env.PLAYWRIGHT_MODULE,executablePath=process.env.CHROMIUM_EXECUTABLE_PATH;
if(!modulePath||!isAbsolute(modulePath)||!executablePath||!isAbsolute(executablePath)||process.env.UAP_RTC_LOOPBACK!=="1")throw Error("Trusted absolute paths and isolated loopback opt-in required.");
const {chromium}=await import(pathToFileURL(modulePath).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,acpManager,mcpManager}=await import("../dist/server.js");
const server=app.listen(0,"127.0.0.1");
await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject);});
const local="http://127.0.0.1:"+server.address().port;
let browser,fixture;const contexts=[],posts=[],errors=[];
try{
 fixture=await createLocalWorkerFixture(local);
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath,args:["--use-fake-device-for-media-stream","--allow-loopback-in-peer-connection"]});
 async function newPage(path){
  const context=await browser.newContext({permissions:["microphone"],viewport:{width:320,height:900}});contexts.push(context);
  const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",async route=>{
    const req=route.request(),url=req.url();
    if(url.startsWith(local+"/"))return route.continue();
    if(!url.startsWith(fixture.origin+"/v1/signaling/"))return route.abort();
    const method=req.method(),headers=await req.allHeaders();
    const body=req.postData();
    if(method==="POST")posts.push({path:new URL(url).pathname,body});
    const resp=await fixture.worker.dispatchFetch(url,{method,headers,...(body?{body}:{})});
    await route.fulfill({status:resp.status,headers:Object.fromEntries(resp.headers),body:Buffer.from(await resp.arrayBuffer())});
  });
  await page.goto(local+path);return page;
 }
 const owner=await newPage("/peer-group"),a=await newPage("/peer-room"),b=await newPage("/peer-room");
 assert.equal(await owner.evaluate(()=>document.documentElement.scrollWidth),320);
 assert.ok(await owner.locator("#send").isDisabled());
 await owner.locator("#origin").fill(fixture.origin);
 const invites=[];
 for(const [i,guest] of [a,b].entries()){
   await owner.locator("#provision").fill(await fixture.issueGrant());
   await owner.locator("#invite").click();
   const code=owner.locator("#invite-misafir-"+(i+1));
   await code.waitFor({state:"visible",timeout:20000});
   const raw=await code.inputValue();invites.push(JSON.parse(raw));
   assert.equal(await owner.locator("#provision").inputValue(),"");
   await guest.locator('input[value="guest"]').check();
   await guest.locator("#origin").fill(fixture.origin);await guest.locator("#guest-invite").fill(raw);
   await guest.locator("#connect").click();
   await guest.waitForFunction(()=>document.querySelector("#status").textContent==="Şifreli oturum hazır",null,{timeout:20000});
   await owner.locator("#select-misafir-"+(i+1)).waitFor({state:"visible",timeout:20000});
   assert.equal(await owner.locator("#invite-misafir-"+(i+1)).count(),0);
 }
 assert.notEqual(invites[0].invite.connectionId,invites[1].invite.connectionId);
 assert.deepEqual(await owner.evaluate(()=>[...document.querySelectorAll("input,textarea")].filter(el=>!el.labels?.length).map(el=>el.id)),[]);
 // Selected second only; guest one must never receive it.
 await owner.locator("#select-misafir-2").check();
 await owner.locator("#message").fill("private-to-second");
 await owner.locator("#send").click();
 await b.waitForFunction(()=>document.querySelector("#transcript").textContent.includes("private-to-second"));
 assert.ok(!(await a.locator("#transcript").textContent()).includes("private-to-second"));
 await owner.locator("#select-misafir-1").check();
 await owner.locator("#message").fill("selected-both");
 await owner.locator("#send").click();
 await Promise.all([a,b].map(p=>p.waitForFunction(()=>document.querySelector("#transcript").textContent.includes("selected-both"))));
 await b.locator("#message").fill("<img src=x> guest-private");
 await b.locator("#send").click();
 await owner.waitForFunction(()=>document.querySelector("#transcript").textContent.includes("guest-private"));
 assert.equal(await owner.locator("#transcript img").count(),0);
 assert.ok(!(await a.locator("#transcript").textContent()).includes("guest-private"));
 await owner.locator("#remove-misafir-2").click();
 await b.waitForFunction(()=>document.querySelector("#status").textContent.includes("kapandı"),null,{timeout:20000});
 assert.ok(!(await owner.locator("#transcript").textContent()).includes("guest-private"));
 assert.equal(await owner.locator("#select-misafir-2").count(),0);
 await owner.locator("#close").click();
 await a.waitForFunction(()=>document.querySelector("#status").textContent.includes("kapandı"),null,{timeout:20000});
 assert.equal(await owner.locator("#members").textContent(),"");assert.equal(await owner.locator("#transcript").textContent(),"");
 assert.equal(await owner.locator("#origin").inputValue(),"");
 assert.deepEqual(errors,[]);
 const published=posts.filter(p=>p.path.endsWith("/publish")).map(p=>JSON.parse(p.body).description);
 assert.equal(published.length,4);
 for(const d of published){
  const ips=[...d.sdp.matchAll(/^a=candidate:\S+ \d+ \S+ \d+ (\S+) /gm)].map(m=>m[1]);
  assert.ok(ips.length&&ips.every(ip=>ip==="127.0.0.1"||ip==="::1"||/^[a-f0-9-]+\.local$/i.test(ip)));
 }
 const wire=JSON.stringify(posts);
 for(const value of ["private-to-second","selected-both","guest-private",fixture.operator,...invites.map(i=>i.invite.invitation)])assert.ok(!wire.includes(value));
 console.log("PASS actual 320px group UI + two real browser guest pages, two independent WebRTC/WebCrypto pairs, explicit recipient selection, private inbound rendered as text, revoke and close, local workerd; signaling body contains no messages");
}finally{
 await Promise.allSettled(contexts.map(c=>c.close()));await browser?.close();await fixture?.dispose();
 await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
