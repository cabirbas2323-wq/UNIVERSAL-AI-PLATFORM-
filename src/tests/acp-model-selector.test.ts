import assert from "node:assert/strict";
import test from "node:test";
import {projectAcpModelSelector,safeAcpModelSelectorId} from "../adapters/acp-model-selector.js";
import {ACPPlatformSessionManager} from "../adapters/acp.js";
import {InMemoryPlatformStore} from "../platform/store.js";
import {RoomRole,WorkspaceRole} from "../platform/models.js";
import {mkdtempSync,rmSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const model=(id:unknown="gemini-3.5-pro")=>({id:"model",name:"Model",category:"model",type:"select",currentValue:id,options:[{value:id,name:"test"}]});
test("ACP selector is one semantic current value, not model display name or arbitrary provider config",()=>{
 assert.equal(projectAcpModelSelector([model()]),"gemini-3.5-pro");
 assert.equal(projectAcpModelSelector([{...model("auto"),options:[{group:"default",name:"Group",options:[{value:"auto",name:"Auto"}]}]}]),"auto");
 for(const bad of [undefined,{models:{currentModelId:"legacy"}},[],[model(),{...model(),id:"second"}],
  [{...model(),category:"mode"}],[{...model(),type:"boolean"}],[{...model(),options:[{value:"different",name:"Other"}]}],
  [{...model(),options:[{value:"gemini-3.5-pro",name:"A"},{value:"gemini-3.5-pro",name:"B"}]}],
  [{...model(),options:[{group:"one",name:"A",options:[{value:"gemini-3.5-pro",name:"A"}]},{value:"different",name:"B"}]}],
  [{...model(),options:Array.from({length:257},(_,i)=>({value:"model-"+i,name:"M"}))}],
  [model("/private/path")],[model("https://example.invalid")],[model("sk-test-secret")],[model("uapg1_"+ "A".repeat(43))],[model("A".repeat(43))],
  [model("a\nmodel")], [model({bad:true})], [model(),{id:"model",category:"mode"}]])assert.equal(projectAcpModelSelector(bad),null);
 assert.equal(safeAcpModelSelectorId("gpt-5.6-terra"),true);
});

test("real fake ACP stdio setup/read/update ordering, privacy, stop/load and revoked/regranted room authority",async()=>{
 const root=mkdtempSync(join(tmpdir(),"uap-model-projection-"));const store=new InMemoryPlatformStore();
 const ws=store.createWorkspace("Synthetic","alice");
 store.addWorkspaceMember(ws.workspaceId,"alice","bob",WorkspaceRole.EDITOR);const room=store.createRoom(ws.workspaceId,"bob","Room");
 store.addRoomMember(room.roomId,"bob","alice",RoomRole.EDITOR);
 const manager=new ACPPlatformSessionManager(store,{workspaceRoot:root,providerCommands:{gemini:{providerId:"gemini",executable:process.execPath,
 args:[fileURLToPath(new URL("./fixtures/fake-acp-model-selector.mjs",import.meta.url))],installHint:"fixture"}},startupTimeoutMs:5000,promptTimeoutMs:5000});
 try{
  const base={roomId:room.roomId,actorUserId:"alice",provider:"gemini",label:"Synthetic selector"};
  const initial=await manager.startSession(base),id=initial.session.sessionId;
  assert.equal(manager.modelSelector(id,"alice"),"same-batch-model");
  const methods=()=>readFileSync(join(initial.workingDirectory,"model-fixture-methods.log"),"utf8");
  assert.equal(methods(),"initialize\nsession/new\n");
  assert.throws(()=>manager.modelSelector(id,"bob"));
  await manager.prompt(id,"alice","valid");assert.equal(manager.modelSelector(id,"alice"),"updated-model");
  await manager.prompt(id,"alice","wrong");assert.equal(manager.modelSelector(id,"alice"),"updated-model");
  await manager.prompt(id,"alice","duplicate-json");assert.equal(manager.modelSelector(id,"alice"),null);
  await manager.prompt(id,"alice","valid");await manager.prompt(id,"alice","invalid");assert.equal(manager.modelSelector(id,"alice"),null);
  await manager.prompt(id,"alice","valid");await manager.prompt(id,"alice","late");assert.equal(manager.modelSelector(id,"alice"),null);
  await manager.prompt(id,"alice","secret");assert.equal(manager.modelSelector(id,"alice"),null);
  await manager.prompt(id,"alice","valid");await manager.prompt(id,"alice","legacy");assert.equal(manager.modelSelector(id,"alice"),null);
  await manager.prompt(id,"alice","valid");assert.equal(manager.modelSelector(id,"alice"),"updated-model");
  assert.doesNotMatch(JSON.stringify(manager.listSessionEvents(id,"alice")),/configOptions|synthetic-private-config|synthetic-confidential-description|private synthetic display name|legacy-private-model|legacy-private-description/);
  await manager.stopSession(id,"alice");assert.equal(manager.modelSelector(id,"alice"),null);
  const resumed=await manager.startSession({...base,resumeFromSessionId:id}),next=resumed.session.sessionId;
  assert.equal(manager.modelSelector(next,"alice"),"restored-model");
  store.addRoomMember(room.roomId,"bob","alice",RoomRole.VIEWER);
  assert.throws(()=>manager.modelSelector(next,"alice"));
  store.addRoomMember(room.roomId,"bob","alice",RoomRole.EDITOR);
  assert.equal(manager.modelSelector(next,"alice"),null);
  await manager.prompt(next,"alice","valid");assert.equal(manager.modelSelector(next,"alice"),null);
  assert.doesNotMatch(methods(),/session\/options|set_config_option|set_model/);
 }finally{await manager.stopAll();rmSync(root,{recursive:true,force:true});}
});
