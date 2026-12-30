import assert from "node:assert/strict";
import { test, after } from "node:test";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import express, {type Request,type Response,type NextFunction} from "express";
import { registerStructuralContextRoutes } from "../environment/context-api.js";
import { CoordinateFrame, CoordinateSpace } from "../environment/coordinates.js";
import type { ObservationRequest } from "../environment/models.js";
import { AccessDeniedError, PlatformError } from "../platform/models.js";

process.env.NODE_ENV="test";
const {app,store,policy,mcpManager}=await import("../server.js");
const server=app.listen(0,"127.0.0.1");
await new Promise<void>((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject);});
const addr=server.address();
if(!addr || typeof addr==="string")throw new Error("listener failed");
const base="http://127.0.0.1:"+addr.port;
after(async()=>{
  await mcpManager.stopAll();
  await new Promise<void>((resolve,reject)=>server.close(err=>err?reject(err):resolve()));
});
class Element {
  value=""; textContent=""; disabled=false; children:Element[]=[]; listeners=new Map<string,()=>unknown>();
  constructor(readonly select=false){}
  addEventListener(event:string,fn:()=>unknown){this.listeners.set(event,fn);}
  replaceChildren(...children:Element[]){this.children=children;if(this.select)this.value="";}
  add(child:Element){this.children.push(child);if(this.children.length===1)this.value=child.value;}
  append(child:Element){this.children.push(child);}
  querySelectorAll(_:string){return [];}
  async fire(event:string){await this.listeners.get(event)?.();}
}
class Option extends Element{ constructor(label:string,value:string){super();this.textContent=label;this.value=value;} }
async function dashboard(actor:string, customFetch?:(url:string,options:RequestInit)=>ReturnType<typeof fetch>) {
  const elements=new Map<string,Element>();
  const get=(id:string)=>{
    if(!elements.has(id))elements.set(id,new Element([
      "workspace","room","session","recipient","provider","catalog-template","auth-mode","mcp-catalog-server","context-adapter",
    ].includes(id)));
    return elements.get(id)!;
  };
  get("actor").value=actor;
  get("auth-mode").value="dev";
  const calls:Array<{url:string;method:string;body:unknown;headers:Headers}>=[];
  const js=await(await fetch(base+"/ui/dashboard.js")).text();
  runInNewContext(js,{document:{getElementById:get,createElement:()=>new Element()},Option,
    fetch:(url:string,options:RequestInit)=>{
      calls.push({url,method:String(options.method),body:options.body?JSON.parse(String(options.body)):null,headers:new Headers(options.headers)});
      return customFetch?customFetch(url,options):fetch(base+url,options);
    }});
  await get("connect").fire("click");
  return {get,calls};
}
test("manual MCP/context panel has labelled controls, live statuses, keyboard-accessible text output",async()=>{
  const html=await(await fetch(base+"/",{headers:{accept:"text/html"}})).text();
  for(const id of ["mcp-catalog-server","mcp-catalog-input","context-adapter","context-environment","context-elements"])assert.match(html,new RegExp('<label for="'+id+'">'));
  assert.match(html,/id="mcp-catalog-status"[^>]*role="status"/);
  assert.match(html,/id="context-status"[^>]*role="status"/);
  assert.match(html,/id="context-output"[^>]*tabindex="0"/);
  assert.match(html,/<a class="skip-link" href="#main-content">/);
  assert.match(html,/<main id="main-content" tabindex="-1">/);
  for (const match of html.matchAll(/<(?:input|textarea|select)[^>]*\bid="([^"]+)"/g)) {
    assert.ok(html.includes('<label for="' + match[1] + '">'),"visible control label: " + match[1]);
  }
  for (const match of html.matchAll(/aria-describedby="([^"]+)"/g)) {
    for (const id of match[1].split(/\s+/)) assert.ok(html.includes('id="'+id+'"'),"description target: "+id);
  }
});
test("peer preview is an explicit local navigation link, not automatic connection, and static palette has accessible contrast",async()=>{
  const html=await(await fetch(base+"/",{headers:{accept:"text/html"}})).text();
  assert.match(html,/<a class="peer-link" href="\/peer-room" aria-describedby="peer-preview-hint">Deneysel iki cihaz mesajlaşması · ayrı sekme<\/a>/);
  assert.match(html,/Cloudflare dağıtımı yok/);
  assert.match(html,/kendiliğinden bağlantı kurmaz/);
  assert.doesNotMatch(html,/<(?:iframe|object|embed)[^>]*peer-room/i);
  const js=await(await fetch(base+"/ui/dashboard.js")).text();
  assert.doesNotMatch(js,/["']\/peer-room["']|RTCPeerConnection/);
  assert.match(js,/link\.target = "_blank"/);
  assert.match(js,/noopener noreferrer/);
  assert.match(js,/\$\("messages-link"\)\.addEventListener\("click"/);
  assert.match(js,/Çalışan AI veya oda süreçleri sunucuda sürebilir/);
  const css=await(await fetch(base+"/ui/dashboard.css")).text();
  assert.match(css,/\.peer-preview\s*\{[^}]*background:\s*#e0e7ff;[^}]*color:\s*#1e3a8a/);
  assert.match(css,/pre:focus-visible\s*\{[^}]*#93c5fd/);
  assert.match(css,/input::placeholder, textarea::placeholder\s*\{[^}]*#475569/);
  function luminance(hex:string){
    const [r,g,b]=[0,2,4].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4);
    return 0.2126*r+0.7152*g+0.0722*b;
  }
  const contrast=(a:string,b:string)=>{const pair=[luminance(a),luminance(b)].sort((a,b)=>a-b);return(pair[1]+0.05)/(pair[0]+0.05);};
  for(const [fore,back,min] of [
    ["1e3a8a","e0e7ff",4.5],["475569","ffffff",4.5],
    ["64748b","ffffff",3],["1d4ed8","ffffff",3],["93c5fd","172033",3],
  ] as const)assert.ok(contrast(fore,back)>=min,fore+"/"+back);
  const page=await fetch(base+"/peer-room");
  assert.equal(page.status,200);
  assert.match(page.headers.get("content-type")||"",/text\/html/);
});
test("dashboard lists actual registered MCP server, selects exact ID, reads recommendation only and clears room results",async()=>{
  const actor="mcp_ui_catalog_owner";
  const ws=store.createWorkspace("MCP UI",actor);
  const room=store.createRoom(ws.workspaceId,actor,"First");
  const other=store.createRoom(ws.workspaceId,actor,"Second");
  const fixture=fileURLToPath(new URL("./fixtures/fake-mcp-server.mjs",import.meta.url));
  const registered=await mcpManager.registerServer(room.roomId,actor,{name:"Catalog fixture",command:process.execPath,args:[fixture]});
  try {
    const {get,calls}=await dashboard(actor);
    get("room").value=room.roomId;
    await get("room").fire("change");
    assert.equal(calls.filter(c=>c.url.includes("/mcp/servers")).length,0);
    await get("mcp-catalog-load").fire("click");
    assert.equal(get("mcp-catalog-server").value,"");
    assert.equal(get("mcp-catalog-recommend").disabled,true);
    assert.ok(get("mcp-catalog-server").children.some(o=>o.value===registered.serverId));
    assert.doesNotMatch(get("mcp-catalog-server").children.map(o=>o.textContent).join(" "),/fake-mcp-server\.mjs/);
    get("mcp-catalog-server").value="not-registered";
    await get("mcp-catalog-server").fire("change");
    await get("mcp-catalog-recommend").fire("click");
    assert.equal(calls.filter(c=>c.url.endsWith("/room-template-recommendations")).length,0);
    get("mcp-catalog-server").value=registered.serverId;
    await get("mcp-catalog-server").fire("change");
    get("mcp-catalog-input").value=JSON.stringify({tools:[{name:"spoof"}]});
    await get("mcp-catalog-recommend").fire("click");
    assert.equal(calls.filter(c=>c.url.endsWith("/room-template-recommendations")).length,0);
    get("mcp-catalog-input").value=JSON.stringify({declarations:[{toolName:"echo",capabilities:["document.read"]}]});
    await get("mcp-catalog-recommend").fire("click");
    assert.match(get("mcp-catalog-output").textContent,/research@1/);
    assert.match(get("mcp-catalog-output").textContent,/Doğrulanmamış/);
    assert.match(get("mcp-catalog-output").textContent,/Sınıflandırılmamış araç sayısı: 2/);
    assert.equal(calls.filter(c=>c.url.endsWith("/room-template-recommendations")).length,1);
    assert.ok(calls.some(c=>c.url.includes(registered.serverId+"/room-template-recommendations")));
    assert.equal(calls.filter(c=>c.url.includes("/tools/")||c.url.endsWith("/instantiate")||c.url.endsWith("/grants")).length,0);
    assert.deepEqual(policy.listActionPermissionGrants(room.roomId,actor),[]);
    assert.deepEqual(store.listRoomSessions(room.roomId,actor),[]);
    assert.equal(store.listRooms(ws.workspaceId,actor).length,2);
    get("room").value=other.roomId;
    await get("room").fire("change");
    assert.equal(get("mcp-catalog-server").value,"");
    assert.equal(get("mcp-catalog-input").value,"");
    assert.match(get("mcp-catalog-output").textContent,/burada gösterilecek/);
  } finally { await mcpManager.removeServer(room.roomId,registered.serverId,actor); }
});
test("dashboard context reset uses integrated owner route, never sends labels/visual/title; non-owner denied",async()=>{
  const {get,calls}=await dashboard("user_owner");
  get("context-adapter").value="chromium-cdp-browser";
  get("context-environment").value="opaque-target";
  get("context-elements").value="node";
  await get("context-reset").fire("click");
  const body=calls.find(c=>c.url==="/api/environment/context/reset")?.body;
  assert.deepEqual(body,{adapterId:"chromium-cdp-browser",environmentId:"opaque-target"});
  assert.match(get("context-output").textContent,/tabanı sıfırlandı/);
  assert.equal(calls.filter(c=>c.url.endsWith("/observe")).length,0);
  const outsider=await dashboard("context_panel_outsider");
  outsider.get("context-adapter").value="chromium-cdp-browser";
  outsider.get("context-environment").value="opaque-target";
  await outsider.get("context-reset").fire("click");
  assert.match(outsider.get("context-status").textContent,/403/);
});

test("manual context observation through actual route helper displays only derived delta/diagnostic fields and blocks stale results",async()=>{
  const contextApp=express();contextApp.use(express.json());
  const observations:ObservationRequest[]=[];
  let defer=false, release:()=>void=()=>{};
  const context=registerStructuralContextRoutes(contextApp,{
    authorizeOwner(req){if(req.header("x-actor-user-id")!=="user_owner")throw new AccessDeniedError("owner only");return "user_owner";},
    resolveAdapter(){return adapter;},
  });
  const adapter={
    descriptor:{adapterId:"chromium-cdp-browser",displayName:"fake",version:"1",supportedSpaces:[CoordinateSpace.VIEWPORT],capabilities:[],metadata:{}},
    async observe(req:ObservationRequest){
      observations.push(req);
      if(defer)await new Promise<void>(resolve=>{release=resolve;});
      return {
        observationId:"obs-"+observations.length,capturedAt:new Date(1_700_000_000_000+observations.length).toISOString(),
        environmentId:req.environmentId,adapterId:"chromium-cdp-browser",
        frames:[new CoordinateFrame({frameId:"viewport",space:CoordinateSpace.VIEWPORT,width:800,height:600})],
        elements:[{elementId:"node",role:"button",visible:true,frameId:"viewport",bounds:{x:observations.length*10,y:0,width:20,height:20},
          label:"SECRET LABEL",attributes:{token:"SECRET ATTRIBUTE"}}],
        events:[],evidence:[],metadata:{elementsTruncated:false,pageTitle:"SECRET TITLE"},
      };
    },
  };
  // Keep a stable adapter across requests.
  contextApp.use((err:unknown,_req:Request,res:Response,_next:NextFunction)=>res.status(err instanceof PlatformError?err.statusCode:500).json({error:"context test error"}));
  const listener=contextApp.listen(0,"127.0.0.1");
  await new Promise<void>((resolve,reject)=>{listener.once("listening",resolve);listener.once("error",reject);});
  const addr=listener.address();
  if(!addr || typeof addr==="string")throw new Error("fake context listener failed");
  const contextBase="http://127.0.0.1:"+addr.port;
  try {
    const {get,calls}=await dashboard("user_owner",(url,options)=>fetch((url.startsWith("/api/environment/context/")?contextBase:base)+url,options));
    get("context-adapter").value="chromium-cdp-browser";get("context-environment").value="opaque-tab";
    get("context-elements").value="node\nnode";
    await get("context-observe").fire("click");
    assert.equal(observations.length,0);
    get("context-elements").value="node";
    await get("context-observe").fire("click");
    assert.match(get("context-output").textContent,/İlk örnek/);
    assert.match(get("context-output").textContent,/inside_frame/);
    await get("context-observe").fire("click");
    assert.match(get("context-output").textContent,/node · changed · bounds/);
    assert.doesNotMatch(get("context-output").textContent,/SECRET|pageTitle|attributes/);
    assert.deepEqual(observations.map(req=>[req.includeLabels,req.includeVisualEvidence,req.includePageTitle]),[[false,false,false],[false,false,false]]);
    assert.equal(calls.filter(c=>c.url.endsWith("/observe")).length,2);
    defer=true;
    const waiting=get("context-observe").fire("click");
    for(let i=0;i<100 && observations.length<3;i++)await new Promise(resolve=>setTimeout(resolve,5));
    assert.equal(observations.length,3);
    await get("disconnect").fire("click");
    release(); await waiting;
    assert.equal(get("context-environment").value,"");
    assert.match(get("context-output").textContent,/burada gösterilecek/);
  } finally {
    release();context.close();
    await new Promise<void>((resolve,reject)=>listener.close(err=>err?reject(err):resolve()));
  }
});
