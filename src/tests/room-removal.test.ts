import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { ACPPlatformSessionManager, type ProviderCommand } from "../adapters/acp.js";
import { AccessDeniedError, RoomRole, SessionStatus, ValidationError, WorkspaceRole } from "../platform/models.js";
import { InMemoryPlatformStore } from "../platform/store.js";
import { ActionPolicy, PrincipalType } from "../platform/security.js";
import { SQLiteActionPolicy, SQLitePlatformStore } from "../platform/sqlite.js";
import { LocalRoomClient } from "../sdk/local-room-client.js";

function setup(store:InMemoryPlatformStore) {
  const workspace=store.createWorkspace("Fixture","alice");
  const room=store.createRoom(workspace.workspaceId,"alice","Selected");
  const other=store.createRoom(workspace.workspaceId,"alice","Other");
  for(const actor of ["bob","carol"]){
    store.addWorkspaceMember(workspace.workspaceId,"alice",actor,WorkspaceRole.EDITOR);
    store.addRoomMember(room.roomId,"alice",actor,RoomRole.EDITOR);
    store.addRoomMember(other.roomId,"alice",actor,RoomRole.EDITOR);
  }
  return {workspace,room,other};
}
function ready(store:InMemoryPlatformStore,roomId:string,actor:string) {
  const session=store.createAgentSession(roomId,actor,"local","Fixture");
  store.updateAgentSessionStatus(session.sessionId,actor,SessionStatus.CONNECTING);
  store.updateAgentSessionStatus(session.sessionId,actor,SessionStatus.READY);
  store.setAgentMessaging(session.sessionId,actor,true);
  return session.sessionId;
}
function action(roomId:string, principalType:PrincipalType, principalId:string,actorUserId="bob") {
  return {roomId,actorUserId,principalType,principalId,resourceType:"fixture",resourceId:"scope",operation:"read"};
}

test("room removal revokes only selected actor/room grants, consent and old authority; private history stays private",()=>{
  const store=new InMemoryPlatformStore();
  const policy=new ActionPolicy(store);
  const {workspace,room,other}=setup(store);
  const target=ready(store,room.roomId,"bob"),otherTarget=ready(store,other.roomId,"bob"),peer=ready(store,room.roomId,"carol");
  const userAction=action(room.roomId,PrincipalType.USER,"bob");
  const targetAction=action(room.roomId,PrincipalType.SESSION,target);
  const otherAction=action(other.roomId,PrincipalType.SESSION,otherTarget);
  const peerAction=action(room.roomId,PrincipalType.SESSION,peer,"carol");
  for(const scope of [userAction,targetAction,otherAction,peerAction])policy.grantActionPermission({...scope,actorUserId:"alice"});
  const oldFence=policy.capturePermissionFence(targetAction);
  const oldHandoff=store.captureHandoffAuthorityRevision(target,peer);
  store.sendAgentMessage(target,peer,"bob","fixture shared history");
  assert.throws(()=>store.removeRoomMember(room.roomId,"bob","carol"),AccessDeniedError);
  assert.throws(()=>store.removeRoomMember(room.roomId,"alice","alice"),ValidationError);
  const removal=store.removeRoomMember(" "+room.roomId+" "," alice "," bob ");
  assert.equal(removal.removed,true);
  assert.deepEqual(removal.affectedSessionIds,[target]);
  assert.equal(store.isRoomMember(room.roomId,"bob"),false);
  assert.equal(store.isRoomMember(other.roomId,"bob"),true);
  assert.ok(store.listWorkspacesForUser("bob").some(w=>w.workspaceId===workspace.workspaceId));
  assert.equal(store.getAgentSession(target,"bob").messagingEnabled,false);
  assert.equal(store.getAgentSession(otherTarget,"bob").messagingEnabled,true);
  assert.equal(store.getAgentSession(peer,"carol").messagingEnabled,true);
  assert.throws(()=>policy.authorizeAction(userAction),AccessDeniedError);
  assert.equal(policy.authorizeAction(otherAction).allowed,true);
  assert.equal(policy.authorizeAction(peerAction).allowed,true);
  assert.equal(store.listAgentMessages(target,"bob").length,1);
  assert.throws(()=>store.listAgentMessages(target,"alice"),AccessDeniedError);
  assert.equal(store.removeRoomMember(room.roomId,"alice","bob").removed,false);
  const events=policy.listAuditEvents(room.roomId,"alice").filter(e=>e.eventType==="room.member_removed");
  assert.equal(events.length,1);
  assert.deepEqual(events[0],removal.auditEvent);
  assert.deepEqual(events[0].details,{member_user_id:"bob"});
  assert.equal(events[0].actorUserId,"alice");
  assert.equal(events[0].createdAt,removal.revokedAt);
  assert.throws(()=>policy.listAuditEvents(room.roomId,"bob"),AccessDeniedError);
  assert.throws(()=>policy.listAuditEvents(room.roomId,"carol"),AccessDeniedError);
  assert.equal(policy.listAuditEvents(other.roomId,"alice").filter(e=>e.eventType==="room.member_removed").length,0);
  store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
  assert.equal(policy.authorizeAction(userAction).allowed,false);
  assert.equal(policy.authorizeAction(targetAction).allowed,false);
  assert.notEqual(store.captureHandoffAuthorityRevision(target,peer),oldHandoff);
  policy.grantActionPermission({...targetAction,actorUserId:"alice"});
  assert.notEqual(policy.capturePermissionFence(targetAction),oldFence);
});

test("removal synchronously blocks old live ACP even if a trusted store caller re-adds before cleanup",async()=>{
  const directory=mkdtempSync(join(tmpdir(),"uap-room-remove-runtime-"));
  const store=new InMemoryPlatformStore();
  const {room}=setup(store);
  const manager=new ACPPlatformSessionManager(store,{
    workspaceRoot:directory,providerCommands:{gemini:{providerId:"gemini",executable:process.execPath,
      args:[fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs",import.meta.url)), "--load-session"],installHint:"fixture"}},
  });
  try{
    const live=await manager.startSession({roomId:room.roomId,actorUserId:"bob",provider:"gemini",label:"Fixture"});
    const config=store.createAgentSession(room.roomId,"bob","gemini","Old config");
    store.removeRoomMember(room.roomId,"alice","bob");
    assert.equal(store.getAgentSession(config.sessionId,"bob").status,SessionStatus.STOPPED);
    assert.equal(store.getAgentSession(live.session.sessionId,"bob").status,SessionStatus.READY);
    store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
    await assert.rejects(manager.prompt(live.session.sessionId,"bob","old live"),/stopping/);
    await assert.rejects(manager.startExistingSession(config.sessionId,"bob"),{statusCode:409});
    await assert.rejects(manager.setSessionStatus(config.sessionId,"bob",SessionStatus.CONNECTING),{statusCode:409});
    assert.equal((await manager.stopSession(live.session.sessionId,"alice")).status,SessionStatus.STOPPED);
    assert.equal((await manager.stopSession(config.sessionId,"alice")).status,SessionStatus.STOPPED);
  }finally{await manager.stopAll();rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});

test("SQLite room removal transaction rolls back membership, consent and grants together and persists scoped revocation",async()=>{
  const directory=mkdtempSync(join(tmpdir(),"uap-room-removal-"));
  const path=join(directory,"state.sqlite");
  let store=new SQLitePlatformStore(path);
  try {
    let policy=new SQLiteActionPolicy(store,store.database);
    const {room,other}=setup(store);
    const target=ready(store,room.roomId,"bob");
    const oldConfig=store.createAgentSession(room.roomId,"bob","gemini","Old unstarted config").sessionId;
    const untouchedConfig=store.createAgentSession(other.roomId,"bob","gemini","Other config").sessionId;
    const otherTarget=ready(store,other.roomId,"bob");
    const selected=action(room.roomId,PrincipalType.SESSION,target);
    const userAction=action(room.roomId,PrincipalType.USER,"bob");
    const otherAction=action(other.roomId,PrincipalType.SESSION,otherTarget);
    for(const scope of [selected,userAction,otherAction])policy.grantActionPermission({...scope,actorUserId:"alice"});
    const before=policy.capturePermissionFence(selected);
    store.database.exec("CREATE TRIGGER fixture_remove_fail BEFORE UPDATE OF revoked_at ON permission_grants BEGIN SELECT RAISE(ABORT,'fixture rollback'); END");
    assert.throws(()=>store.removeRoomMember(room.roomId,"alice","bob"),/fixture rollback/);
    store.database.exec("DROP TRIGGER fixture_remove_fail");
    assert.equal(store.isRoomMember(room.roomId,"bob"),true);
    assert.equal(store.getAgentSession(target,"bob").messagingEnabled,true);
    assert.equal(store.getAgentSession(oldConfig,"bob").status,SessionStatus.CREATED);
    assert.equal(policy.capturePermissionFence(selected),before);
    assert.equal(store.database.prepare("SELECT COUNT(*) AS count FROM room_members WHERE room_id=? AND user_id=?").get(room.roomId,"bob")!.count,1);
    assert.equal(policy.listAuditEvents(room.roomId,"alice").filter(e=>e.eventType==="room.member_removed").length,0);
    assert.equal(store.database.prepare("SELECT COUNT(*) AS count FROM audit_events WHERE event_type='room.member_removed'").get()!.count,0);
    // Even failure in the last audit INSERT rolls back earlier membership,
    // config and grant writes, and never publishes the observer event.
    store.database.exec("CREATE TRIGGER fixture_audit_fail BEFORE INSERT ON audit_events WHEN NEW.event_type='room.member_removed' BEGIN SELECT RAISE(ABORT,'fixture audit rollback'); END");
    assert.throws(()=>store.removeRoomMember(room.roomId,"alice","bob"),/fixture audit rollback/);
    store.database.exec("DROP TRIGGER fixture_audit_fail");
    assert.equal(store.isRoomMember(room.roomId,"bob"),true);
    assert.equal(store.getAgentSession(oldConfig,"bob").status,SessionStatus.CREATED);
    assert.equal(store.getAgentSession(target,"bob").messagingEnabled,true);
    assert.equal(policy.capturePermissionFence(selected),before);
    assert.equal(policy.listAuditEvents(room.roomId,"alice").filter(e=>e.eventType==="room.member_removed").length,0);
    assert.equal(store.database.prepare("SELECT COUNT(*) AS count FROM audit_events WHERE event_type='room.member_removed'").get()!.count,0);
    const removed=store.removeRoomMember(room.roomId,"alice","bob");
    assert.equal(removed.removed,true);
    assert.ok(removed.auditEvent);
    assert.equal(store.removeRoomMember(room.roomId,"alice","bob").auditEvent,null);
    assert.deepEqual(policy.listAuditEvents(room.roomId,"alice").filter(e=>e.eventType==="room.member_removed"),[removed.auditEvent]);
    assert.equal(store.getAgentSession(oldConfig,"bob").status,SessionStatus.STOPPED);
    assert.equal(store.getAgentSession(target,"bob").status,SessionStatus.READY);
    assert.equal(store.getAgentSession(untouchedConfig,"bob").status,SessionStatus.CREATED);
    assert.equal(store.database.prepare("SELECT COUNT(*) AS count FROM room_members WHERE room_id=? AND user_id=?").get(room.roomId,"bob")!.count,0);
    assert.equal(policy.listActionPermissionGrants(room.roomId,"alice").filter(g=>g.revokedAt!==null).length,2);
    // Another policy mutation must not overwrite durable revokedAt with stale memory.
    policy.authorizeAction(otherAction);
    const row=store.database.prepare("SELECT * FROM audit_events WHERE event_type='room.member_removed'").all();
    assert.equal(row.length,1);
    assert.deepEqual(JSON.parse(String(row[0].details_json)),{member_user_id:"bob"});
    assert.equal(row[0].event_id,removed.auditEvent.eventId);
    store.close();store=new SQLitePlatformStore(path);policy=new SQLiteActionPolicy(store,store.database);
    assert.deepEqual(policy.listAuditEvents(room.roomId,"alice").filter(e=>e.eventType==="room.member_removed"),[removed.auditEvent]);
    assert.throws(()=>policy.listAuditEvents(room.roomId,"bob"),AccessDeniedError);
    assert.equal(policy.listAuditEvents(other.roomId,"alice").filter(e=>e.eventType==="room.member_removed").length,0);
    assert.equal(store.isRoomMember(room.roomId,"bob"),false);
    assert.equal(store.isRoomMember(other.roomId,"bob"),true);
    assert.equal(store.getAgentSession(target,"bob").messagingEnabled,false);
    assert.equal(policy.listActionPermissionGrants(room.roomId,"alice").filter(g=>g.revokedAt!==null).length,2);
    assert.equal(policy.listActionPermissionGrants(other.roomId,"alice")[0].revokedAt,null);
    store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
    assert.equal(policy.authorizeAction(userAction).allowed,false);
    assert.equal(store.getAgentSession(oldConfig,"bob").status,SessionStatus.STOPPED);
    assert.equal(store.getAgentSession(untouchedConfig,"bob").status,SessionStatus.CREATED);
    const restartedManager=new ACPPlatformSessionManager(store);
    // Simulate crash after membership commit but before any runtime cleanup:
    // old unstarted ID is terminal after reopening and membership re-add.
    await assert.rejects(restartedManager.startExistingSession(oldConfig,"bob"),{statusCode:409});
    await restartedManager.stopAll();
    // Recovery marks old READY sessions failed; reinstatement still cannot revive grants.
    store.updateAgentSessionStatus(target,"bob",SessionStatus.CONNECTING);
    store.updateAgentSessionStatus(target,"bob",SessionStatus.READY);
    assert.equal(policy.authorizeAction(selected).allowed,false);
  }finally{store.close();rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});

test("loopback DELETE scopes removal and cleanup, blocks re-add while unresolved, explicit retry targets old sessions only",async(t)=>{
  const directory=mkdtempSync(join(tmpdir(),"uap-room-remove-http-"));
  const prior=process.env.UAP_WORKSPACE_ROOT;
  process.env.NODE_ENV="test";process.env.UAP_WORKSPACE_ROOT=directory;
  const {app,store,policy,acpManager,mcpManager}=await import("../server.js");
  const resolver=acpManager as unknown as {profileForProvider(id:string):ProviderCommand};
  t.mock.method(resolver,"profileForProvider",()=>({providerId:"gemini",executable:process.execPath,args:[fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs",import.meta.url)),"--load-session"],installHint:"fixture"}));
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address&&typeof address!=="string");
  const baseUrl=`http://127.0.0.1:${address.port}`;
  const client=(actorId:string)=>new LocalRoomClient({baseUrl,auth:{mode:"development",actorId},timeoutMs:15000});
  try{
    const {room,other,workspace}=setup(store);
    const alice=client("alice"),bob=client("bob");
    const selected=await bob.startAcpSession(room.roomId,"gemini","Selected");
    const otherSession=await bob.startAcpSession(other.roomId,"gemini","Other");
    const ownerSession=await alice.startAcpSession(room.roomId,"gemini","Owner");
    const oldResume=await bob.startAcpSession(room.roomId,"gemini","Resume source");
    await bob.stopAcpSession(oldResume.sessionId);
    assert.equal(acpManager.canResume(store.getAgentSession(oldResume.sessionId,"bob"),"bob"),true);
    const actionScope=action(room.roomId,PrincipalType.SESSION,selected.sessionId);
    policy.grantActionPermission({...actionScope,actorUserId:"alice"});
    const oldFence=policy.capturePermissionFence(actionScope);
    const mcp=await mcpManager.registerServer(room.roomId,"alice",{
      name:"Synthetic delayed result",command:process.execPath,
      args:[fileURLToPath(new URL("./fixtures/fake-mcp-server.mjs",import.meta.url))],
    });
    const mcpScope={roomId:room.roomId,actorUserId:"alice",principalType:PrincipalType.SESSION,
      principalId:selected.sessionId,resourceType:"mcp_tool",resourceId:mcp.serverId+":echo",operation:"call"};
    policy.grantActionPermission(mcpScope);
    const actionKey="removal-result-"+randomUUID();
    const delayedResult=fetch(baseUrl+`/api/rooms/${room.roomId}/mcp/servers/${mcp.serverId}/tools/echo/call`,{
      method:"POST",headers:{"Content-Type":"application/json","X-Actor-User-Id":"bob"},
      body:JSON.stringify({sessionId:selected.sessionId,arguments:{text:"delayed-private-result"},idempotencyKey:actionKey}),
      signal:AbortSignal.timeout(8000),
    });
    void delayedResult.catch(()=>{});
    for(let attempt=0;attempt<200&&!existsSync(join(mcp.workingDirectory,"delayed-result.started"));attempt++)await delay(10);
    assert.ok(existsSync(join(mcp.workingDirectory,"delayed-result.started")));
    store.setAgentMessaging(selected.sessionId,"bob",true);
    store.setAgentMessaging(ownerSession.sessionId,"alice",true);
    const offer=await fetch(baseUrl+`/api/sessions/${ownerSession.sessionId}/handoffs`,{
      method:"POST",headers:{"Content-Type":"application/json","X-Actor-User-Id":"alice"},
      body:JSON.stringify({recipientSessionId:selected.sessionId,body:"fixture"}),
    });
    assert.equal(offer.status,201);
    const prompt=bob.promptAcpSession(selected.sessionId,{text:"hold-cancel",clientRequestId:randomUUID(),timeoutMs:10000});
    void prompt.catch(()=>{});
    for(let attempt=0;attempt<120 && !await bob.activeAcpPrompt(selected.sessionId);attempt++)await delay(10);
    assert.ok(await bob.activeAcpPrompt(selected.sessionId));
    await assert.rejects(bob.removeRoomMember(room.roomId,"carol"),{code:"http",status:403});
    await assert.rejects(alice.removeRoomMember(room.roomId,"alice"),{code:"http",status:400});
    const noncanonical=await fetch(baseUrl+`/api/rooms/${room.roomId}/members/%20bob%20`,{
      method:"DELETE",headers:{"X-Actor-User-Id":"alice"},
    });
    assert.equal(noncanonical.status,400);
    assert.equal(store.isRoomMember(room.roomId,"bob"),true);
    const oldStop=acpManager.stopSession.bind(acpManager);
    const calls:string[]=[];let failOnce=true;
    const stopMock=t.mock.method(acpManager,"stopSession",async(id:string,actor:string)=>{
      calls.push(id);
      if(id===selected.sessionId&&failOnce){failOnce=false;throw Error("synthetic cleanup failure");}
      return oldStop(id,actor);
    });
    const first=await alice.removeRoomMember(room.roomId,"bob");
    assert.deepEqual(first,{roomId:room.roomId,actorId:"bob",observedRole:null,status:"cleanup_unverified"});
    // Membership committed despite unresolved process cleanup. Audit must say
    // only member removed, not "all processes stopped"/task results.
    const auditResponse=await fetch(baseUrl+`/api/rooms/${room.roomId}/audit`,{headers:{"X-Actor-User-Id":"alice"}});
    assert.equal(auditResponse.status,200);
    const auditBody=await auditResponse.json();
    const removalEvents=auditBody.events.filter((event:{eventType:string})=>event.eventType==="room.member_removed");
    assert.equal(removalEvents.length,1);
    assert.deepEqual(removalEvents[0].details,{member_user_id:"bob"});
    assert.equal(removalEvents[0].actorUserId,"alice");
    assert.ok((await alice.readRoomAudit(room.roomId)).events.some(e=>e.category==="room.member_removed"));
    await assert.rejects(bob.readRoomAudit(room.roomId),{code:"http",status:403});
    assert.equal((await alice.readRoomAudit(other.roomId)).events.filter(e=>e.category==="room.member_removed").length,0);
    assert.equal(store.isRoomMember(room.roomId,"bob"),false);
    assert.equal(store.getAgentSession(selected.sessionId,"bob").messagingEnabled,false);
    assert.equal(acpManager.canResume(store.getAgentSession(oldResume.sessionId,"bob"),"bob"),false);
    assert.deepEqual((await alice.listHandoffs(ownerSession.sessionId)).tasks,[]);
    await assert.rejects(alice.setMembershipRole({kind:"room",id:room.roomId},"bob","editor"),{code:"http",status:409});
    await assert.rejects(bob.promptAcpSession(selected.sessionId,{text:"unavailable",clientRequestId:randomUUID()}),{code:"http",status:403});
    assert.deepEqual(new Set(calls),new Set([selected.sessionId,oldResume.sessionId]));
    calls.length=0;
    assert.equal((await alice.removeRoomMember(room.roomId,"bob")).status,"verified");
    await assert.rejects(prompt);
    assert.deepEqual(new Set(calls),new Set([selected.sessionId,oldResume.sessionId]));
    calls.length=0;
    assert.equal((await alice.removeRoomMember(room.roomId,"bob")).status,"verified");
    assert.equal(policy.listAuditEvents(room.roomId,"alice").filter(e=>e.eventType==="room.member_removed").length,1);
    assert.ok(calls.every(id=>id===selected.sessionId||id===oldResume.sessionId));
    stopMock.mock.restore();
    assert.equal(store.getAgentSession(selected.sessionId,"bob").status,SessionStatus.STOPPED);
    assert.equal((await alice.setMembershipRole({kind:"room",id:room.roomId},"bob","editor")).status,"verified");
    assert.equal(acpManager.canResume(store.getAgentSession(oldResume.sessionId,"bob"),"bob"),false);
    assert.throws(()=>policy.capturePermissionFence(actionScope));
    assert.ok(oldFence);
    // Re-add cannot disclose delayed pre-removal tool output or make the
    // earlier action successful. The tool ran before the authorization loss.
    writeFileSync(join(mcp.workingDirectory,"delayed-result.release"),"release");
    const blocked=await delayedResult;
    assert.equal(blocked.status,403);
    const blockedText=await blocked.text();
    assert.doesNotMatch(blockedText,/private fixture result/);
    assert.equal(policy.exportSnapshot().actions.find(a=>a.idempotencyKey===actionKey)?.status,"unverified");
    assert.ok(policy.listActionPermissionGrants(room.roomId,"alice").find(g=>g.resourceId===mcpScope.resourceId)?.revokedAt);
    await mcpManager.removeServer(room.roomId,mcp.serverId,"alice");
    assert.equal((await bob.promptAcpSession(otherSession.sessionId,{text:"other room intact",clientRequestId:randomUUID()})).response,"fake reply: other room intact");
    assert.equal((await alice.promptAcpSession(ownerSession.sessionId,{text:"owner intact",clientRequestId:randomUUID()})).response,"fake reply: owner intact");
    assert.ok(store.listWorkspacesForUser("bob").some(w=>w.workspaceId===workspace.workspaceId));
  }finally{
    await acpManager.stopAll();await mcpManager.stopAll();
    await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    if(prior===undefined)delete process.env.UAP_WORKSPACE_ROOT;else process.env.UAP_WORKSPACE_ROOT=prior;
    rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  }
});
