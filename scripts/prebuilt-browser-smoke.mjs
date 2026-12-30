/** Actual disposable staged prebuilt + normal browser UI. The installed
 * dependency tree is copied only to the same-platform test release, not
 * distributed. No real accounts, provider process, network or OS installer. */
import assert from "node:assert/strict";
import {createHash,randomBytes} from "node:crypto";
import {spawn,spawnSync} from "node:child_process";
import {mkdtempSync,mkdirSync,existsSync,readFileSync,rmSync} from "node:fs";
import {once} from "node:events";
import {tmpdir} from "node:os";
import {isAbsolute,join} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {copyPortableFixtureTree} from "./portable-fixture-copy.mjs";
const root=fileURLToPath(new URL("../",import.meta.url)),mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH,output=process.env.UAP_PREBUILT_BROWSER_OUTPUT;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1"||(output&&!isAbsolute(output)))throw Error("Explicit isolated loopback fixture required.");
const {chromium}=await import(pathToFileURL(mod).href);
const scratch=mkdtempSync(join(tmpdir(),"uap-prebuilt-user-flow-")),release=join(scratch,"Yerel Önizleme");
const home=join(scratch,"home");mkdirSync(home);
const actor="preview_fixture_owner",token=randomBytes(32).toString("base64url"),fingerprint=createHash("sha256").update(token).digest("hex");
const env={PATH:process.env.PATH,HOME:home,USERPROFILE:home,SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATHEXT:process.env.PATHEXT,TMPDIR:scratch,TEMP:scratch,TMP:scratch,NODE_ENV:"development",HOST:"127.0.0.1",PORT:"0"};
let child,browser,ended;
try{
 const stage=spawnSync(process.execPath,[join(root,"scripts","stage-local-preview.mjs"),"--output",release],{cwd:scratch,env,encoding:"utf8",timeout:180000});
 assert.equal(stage.status,0,"explicit stage succeeds");assert.equal(existsSync(join(release,"src")),false);assert.equal(existsSync(join(release,"node_modules")),false);
 const digest=/PREVIEW_MANIFEST_SHA256=([a-f0-9]{64})/.exec(stage.stdout)?.[1];assert.ok(digest);
 copyPortableFixtureTree(join(root,"node_modules"),join(release,"node_modules"));
 const verify=spawnSync(process.execPath,[join(release,"scripts","stage-local-preview.mjs"),"--verify",release,"--expect-manifest-sha256",digest],{cwd:scratch,env,encoding:"utf8",timeout:180000});
 assert.equal(verify.status,0,"exact manifest verified");
 const privateDir=join(scratch,"private-profile");
 child=spawn(process.execPath,[join(release,"scripts","launch-local.mjs"),"--memory","--port","0"],{cwd:scratch,env:{...env,UAP_LOCAL_AUTH_JSON:JSON.stringify([{actorId:actor,sha256:fingerprint}]),UAP_DB_PATH:join(privateDir,"db.sqlite"),UAP_WORKSPACE_ROOT:join(privateDir,"workspaces")},stdio:["ignore","pipe","pipe"]});
 let stdout="",stderr="";child.stdout.on("data",v=>stdout+=String(v));child.stderr.on("data",v=>stderr+=String(v));ended=once(child,"exit");
 let port;for(let i=0;i<240&&!port;i++){port=/listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(stdout)?.[1];if(!port)await new Promise(r=>setTimeout(r,50));}
 assert.ok(port,"actual prebuilt allocated port");
 const origin="http://127.0.0.1:"+port;
 assert.equal((await fetch(origin+"/api/identity")).status,401);
 assert.equal((await fetch(origin+"/api/identity",{headers:{Authorization:"Bearer "+token}})).status,200);
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 const context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:"block"});
 const errors=[];await context.route("**/*",async route=>{const q=route.request(),u=new URL(q.url());if(u.origin!==origin){errors.push("external request");return route.abort();}if((u.pathname.endsWith("/note")&&(q.method()==="GET"||q.method()==="PATCH"))||u.pathname.includes("/references"))assert.equal((await q.allHeaders())["x-uap-expected-actor"],actor);return route.continue();});
 const page=await context.newPage();page.setDefaultTimeout(20000);page.on("pageerror",()=>errors.push("page error"));await page.goto(origin+"/#settings");
 await page.locator("#auth-mode").selectOption("bearer");await page.locator("#token").fill(token);await page.locator("#connect").click();
 await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
 assert.equal(await page.locator("#token").inputValue(),"");
 await page.locator("#workspace-name").fill("Prebuilt sentetik alan");await page.locator("#create-workspace").click();
 await page.waitForFunction(()=>document.querySelector("#workspace").selectedOptions[0]?.textContent.includes("Prebuilt sentetik alan")&&document.querySelector("#status").textContent.includes("İşlem tamamlandı"));
 await page.locator("#room-name").fill("Prebuilt sentetik oda");await page.locator("#create-room").click();
 await page.waitForFunction(()=>document.querySelector("#room").selectedOptions[0]?.textContent.includes("Prebuilt sentetik oda")&&document.querySelector("#status").textContent.includes("İşlem tamamlandı"));
 await page.locator("#rooms-page").click();await page.getByRole("button",{name:"Prebuilt sentetik oda yönetimi",exact:true}).click();await page.getByRole("main",{name:"Oda yönetimi"}).waitFor();
 await page.getByRole("button",{name:"Görevler ve plan",exact:true}).click();
 const tasks=page.locator("dialog.room-tasks-dialog");await tasks.locator("#room-task-feedback").getByText(/Oda görevleri doğrulandı/).waitFor();
 await tasks.locator("#room-task-create-title").fill("İlk yerel sentetik görev");await tasks.getByRole("button",{name:"Görev oluştur",exact:true}).click();await tasks.locator("#room-task-feedback").getByText(/güncel odada doğrulandı/).waitFor();await tasks.getByRole("button",{name:"Kapat",exact:true}).click();
 await page.getByRole("button",{name:"Özel oda notunu aç",exact:true}).click();const note=page.locator("dialog.private-room-note-dialog");
 await note.locator("#private-room-note-status").getByText(/Güncel özel not doğrulandı/).waitFor();await note.locator("#private-room-note-text").fill("Yalnız yerel sentetik not");await note.getByRole("button",{name:"Özel notu kaydet",exact:true}).click();await note.locator("#private-room-note-status").getByText(/kaydedildi ve güncel kayıt doğrulandı/).waitFor();await note.getByRole("button",{name:"Kapat",exact:true}).click();
 // Use the exact three-dot management menu specified by the user.
 await page.locator('summary[aria-label="Oda işlemleri"]').click();
 await page.locator('details.menu[open] .popup').getByRole("button",{name:"Kaynak bağlantıları",exact:true}).click();
 const references=page.locator("dialog.room-reference-admin");
 await references.getByRole("status").getByText("0 bağlantı kaydı doğrulandı.",{exact:true}).waitFor();
 await references.getByLabel("Kaynak başlığı").fill("<b>Salt metin</b>");
 await references.getByLabel("HTTPS kaynak adresi").fill("https://DOCS.example.com/Guide");
 await references.getByRole("button",{name:"Bağlantıyı incele"}).click();
 await references.getByRole("button",{name:"Odayla paylaşmayı onayla"}).click();
 await references.getByRole("status").getByText(/eklendi ve yeniden okumayla doğrulandı/).waitFor();
 assert.equal(await references.getByText("<b>Salt metin</b>",{exact:true}).count(),1);
 assert.equal(await references.locator(".repository-link-row b,.repository-link-row a").count(),0);
 if(output)await page.screenshot({path:join(output,"prebuilt-reference-actual-ui.png")});
 await references.getByRole("button",{name:"Kapat",exact:true}).click();
 // Inspect actual HTTP state, not labels alone. No provider starts.
 const api=async(path)=>{const r=await fetch(origin+path,{headers:{Authorization:"Bearer "+token,...(path.includes("/references")?{"x-uap-expected-actor":actor}:{})}});assert.equal(r.status,200);return r.json();};
 const workspace=(await api("/api/workspaces")).workspaces.find(w=>w.name==="Prebuilt sentetik alan");assert.ok(workspace);
 const room=(await api("/api/workspaces/"+workspace.workspaceId+"/rooms")).rooms.find(r=>r.name==="Prebuilt sentetik oda");assert.ok(room);
 assert.equal((await api("/api/rooms/"+room.roomId+"/tasks")).tasks[0].title,"İlk yerel sentetik görev");
 assert.equal((await api("/api/rooms/"+room.roomId+"/note")).text,"Yalnız yerel sentetik not");
 const actualRef=(await api("/api/rooms/"+room.roomId+"/references")).links;
 assert.equal(actualRef.length,1);assert.equal(actualRef[0].title,"<b>Salt metin</b>");
 assert.equal(actualRef[0].url,"https://docs.example.com/Guide");assert.equal(actualRef[0].verified,false);
 assert.deepEqual((await api("/api/rooms/"+room.roomId+"/sessions")).sessions,[]);
 assert.doesNotMatch(await page.locator("body").innerText(),new RegExp(token));assert.deepEqual(errors,[]);
 if(output)await page.screenshot({path:join(output,"prebuilt-room-actual-ui.png")});
 await context.close();child.kill("SIGTERM");const force=setTimeout(()=>child.kill("SIGKILL"),5000);
 let result;try{result=await ended;}finally{clearTimeout(force);}
 if(process.platform!=="win32")assert.deepEqual(result,[0,null]);assert.ok(!stdout.includes(token)&&!stderr.includes(token)&&!stdout.includes(fingerprint)&&!stderr.includes(fingerprint));
 assert.equal(existsSync(join(privateDir,"db.sqlite")),false);
 await assert.rejects(fetch(origin+"/api/identity",{signal:AbortSignal.timeout(1000)}));
 console.log("PASS staged manifest verified; actual prebuilt Bearer UI login, workspace/room creation, manual task, private note and three-dot reference catalog; independent HTTP readback, no provider launch, no external traffic, memory-only and shutdown");
}finally{
 if(browser)await browser.close();
 if(child&&child.exitCode===null&&child.signalCode===null){child.kill("SIGKILL");await ended;}
 rmSync(scratch,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
