import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {createHash} from "node:crypto";
import {defaultRoomDirectoryName,inspectDefaultRoomFolder} from "../platform/default-room-folder.js";
import {InMemoryPlatformStore} from "../platform/store.js";
import {ACPPlatformSessionManager,type ProviderCommand} from "../adapters/acp.js";

test("exact metadata-only room hint, absent root/folder never created, rejects aliases and non-directory",()=>{
  const scratch=fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(),"uap-folder-")));
  const root=join(scratch,"workspaces"),room="room-fixture";
  const relativeDirectory="room-"+createHash("sha256").update(room).digest("hex").slice(0,24),expected=join(root,relativeDirectory);
  const unknown={roomId:room,relativeDirectory,status:"unverified",absolutePath:null};
  try{
    assert.equal(defaultRoomDirectoryName(room),relativeDirectory);
    assert.deepEqual(inspectDefaultRoomFolder(root,room),unknown);assert.ok(!fs.existsSync(root));
    fs.mkdirSync(root);
    assert.deepEqual(inspectDefaultRoomFolder(root,room),{...unknown,status:"directory_missing",absolutePath:expected});
    assert.ok(!fs.existsSync(expected));
    fs.mkdirSync(expected);
    fs.writeFileSync(join(expected,"private-fixture-secret.txt"),"private synthetic content");
    const result=inspectDefaultRoomFolder(root,room);
    assert.deepEqual(result,{...unknown,status:"directory_present",absolutePath:expected});
    assert.doesNotMatch(JSON.stringify(result),/private-fixture-secret|private synthetic content/);
    fs.rmSync(expected,{recursive:true});fs.writeFileSync(expected,"not a directory");
    assert.deepEqual(inspectDefaultRoomFolder(root,room),unknown);fs.rmSync(expected);
    const inside=join(root,"different-room");const outside=join(scratch,"outside");
    fs.mkdirSync(inside);fs.mkdirSync(outside);
    for(const dest of [inside,outside]){
      fs.symlinkSync(dest,expected,"junction");
      assert.deepEqual(inspectDefaultRoomFolder(root,room),unknown);
      fs.rmSync(expected,{recursive:true});
    }
    const alias=join(scratch,"alias");fs.symlinkSync(root,alias,"junction");
    assert.deepEqual(inspectDefaultRoomFolder(alias,room),unknown);
    const nested=join(root,"nested");fs.mkdirSync(nested);
    assert.deepEqual(inspectDefaultRoomFolder(join(alias,"nested"),room),unknown);
    for(const bad of ["relative", "\\\\server\\share\\root","\\\\?\\C:\\root","/dev/null",root+"\u202e"])assert.deepEqual(inspectDefaultRoomFolder(bad,room),unknown);
  }finally{fs.rmSync(scratch,{recursive:true,force:true});}
});

test("same expected default name and exact path as actual fresh fake ACP runtime, no provider launch during hint",async()=>{
  const scratch=fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(),"uap-folder-acp-")));
  const root=join(scratch,"workspaces");fs.mkdirSync(root);
  const store=new InMemoryPlatformStore(),workspace=store.createWorkspace("Fixture","alice");
  const room=store.createRoom(workspace.workspaceId,"alice","Fixture"),roomId=room.roomId;
  const fakeAgentPath=fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs",import.meta.url));
  const command:ProviderCommand={providerId:"gemini",executable:process.execPath,args:[fakeAgentPath],installHint:"fixture"};
  const manager=new ACPPlatformSessionManager(store,{workspaceRoot:root,startupTimeoutMs:5000,providerCommands:{gemini:command}});
  try{
    const before=inspectDefaultRoomFolder(root,roomId);
    assert.equal(before.status,"directory_missing");assert.ok(before.absolutePath);
    assert.ok(!fs.existsSync(before.absolutePath));assert.equal(store.listRoomSessions(roomId,"alice").length,0);
    const launched=await manager.startSession({roomId,actorUserId:"alice",provider:"gemini",label:"Fixture"});
    assert.equal(launched.workingDirectory,before.absolutePath);
    assert.deepEqual(inspectDefaultRoomFolder(root,roomId),{...before,status:"directory_present"});
    await manager.stopSession(launched.session.sessionId,"alice");
  }finally{await manager.stopAll();fs.rmSync(scratch,{recursive:true,force:true,maxRetries:5});}
});
