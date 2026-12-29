import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import { RoomRole, WorkspaceRole } from "../platform/models.js";
import type { RoomRepositoryAddResult, RoomRepositoryList, RoomRepositoryRemoveResult } from "../sdk/index.js";

process.env.NODE_ENV="test";
const { app, store }=await import("../server.js");

test("real HTTP room repository catalog shares only deliberate metadata and authorizes owner changes, exact retry and stale delete",async()=>{
 const server=app.listen(0,"127.0.0.1");await once(server,"listening");
 const address=server.address();if(!address||typeof address==="string")throw new Error("Fixture server failed to bind");const base=`http://127.0.0.1:${address.port}/api/rooms/`;
 const request=(roomId:string,actor:string,method="GET",body?:unknown,tail="")=>fetch(base+roomId+"/repositories"+tail,{method,headers:{"content-type":"application/json","x-actor-user-id":actor},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
 try{
  const ws=store.createWorkspace("Catalog HTTP fixture","admin");
  for(const [actor,role] of [["creator",WorkspaceRole.EDITOR],["reader",WorkspaceRole.VIEWER],["other-member",WorkspaceRole.EDITOR]] as const)store.addWorkspaceMember(ws.workspaceId,"admin",actor,role);
  const room=store.createRoom(ws.workspaceId,"creator","Shared repository room"),other=store.createRoom(ws.workspaceId,"admin","Other room");
  store.addRoomMember(room.roomId,"creator","admin",RoomRole.EDITOR);store.addRoomMember(room.roomId,"creator","reader",RoomRole.VIEWER);store.addRoomMember(other.roomId,"admin","other-member",RoomRole.EDITOR);
  const input={url:"https://github.com/Synthetic-Owner/Private-Label",kind:"fork"};
  const result=await request(room.roomId,"creator","POST",input);assert.equal(result.status,201);assert.equal(result.headers.get("cache-control"),"no-store");const {link,created}=await result.json() as RoomRepositoryAddResult;
  assert.equal(created,true);assert.deepEqual(link,{linkId:link.linkId,roomId:room.roomId,url:"https://github.com/synthetic-owner/private-label",kind:"fork",createdAt:link.createdAt,verified:false});
  assert.match(link.linkId,/^[0-9a-f-]{36}$/);assert.equal(new Date(link.createdAt).toISOString(),link.createdAt);
  const duplicate=await request(room.roomId,"creator","POST",{url:link.url,kind:"fork"});assert.equal(duplicate.status,200);assert.deepEqual(await duplicate.json(),{link,created:false});
  assert.equal((await request(room.roomId,"creator","POST",{url:link.url,kind:"repo"})).status,409);
  for(const actor of ["creator","admin","reader"]){const read=await request(room.roomId,actor);assert.equal(read.status,200);assert.equal(read.headers.get("cache-control"),"no-store");assert.deepEqual((await read.json() as RoomRepositoryList).links,[link]);}
  for(const actor of ["admin","reader","outsider","other-member"]){assert.equal((await request(room.roomId,actor,"POST",input)).status,403);assert.equal((await request(room.roomId,actor,"DELETE",undefined,"/"+link.linkId)).status,403);}
  for(const actor of ["outsider","other-member"]){const denied=await request(room.roomId,actor);assert.equal(denied.status,403);assert.doesNotMatch(await denied.text(),/private-label|synthetic-owner/);}
  for(const bad of [{...input,url:"https://user:synthetic-private-token@github.com/a/b"},{...input,url:"https://github.com/a/b?token=synthetic-private-token"},{...input,credential:"synthetic-private-token"},{...input,verified:true},{...input,roomId:other.roomId}] ){
   const response=await request(room.roomId,"creator","POST",bad);assert.equal(response.status,400);assert.doesNotMatch(await response.text(),/synthetic-private-token/);
  }
  assert.equal((await request(room.roomId,"creator","GET",undefined,"?room="+other.roomId)).status,400);
  assert.equal((await request(room.roomId,"creator","DELETE",{credential:"synthetic-private-token"},"/"+link.linkId)).status,400);
  const otherResult=await request(other.roomId,"admin","POST",{url:link.url,kind:"repo"});assert.equal(otherResult.status,201);const otherLink=(await otherResult.json() as RoomRepositoryAddResult).link;
  const cross=await request(room.roomId,"creator","DELETE",undefined,"/"+otherLink.linkId);assert.deepEqual(await cross.json(),{removed:false,linkId:otherLink.linkId});assert.deepEqual((await (await request(other.roomId,"other-member")).json() as RoomRepositoryList).links,[otherLink]);
  // The room owner no longer has current workspace write authority.
  store.addWorkspaceMember(ws.workspaceId,"admin","creator",WorkspaceRole.VIEWER);
  assert.equal((await request(room.roomId,"creator","POST",input)).status,403);assert.equal((await request(room.roomId,"creator","DELETE",undefined,"/"+link.linkId)).status,403);
  assert.deepEqual((await (await request(room.roomId,"creator")).json() as RoomRepositoryList).links,[link]);store.addWorkspaceMember(ws.workspaceId,"admin","creator",WorkspaceRole.EDITOR);
  store.addRoomMember(room.roomId,"creator","admin",RoomRole.VIEWER);assert.deepEqual((await (await request(room.roomId,"admin")).json() as RoomRepositoryList).links,[link]);assert.equal((await request(room.roomId,"admin","DELETE",undefined,"/"+link.linkId)).status,403);
  store.removeRoomMember(room.roomId,"creator","reader");assert.equal((await request(room.roomId,"reader")).status,403);
  const removed=await request(room.roomId,"creator","DELETE",undefined,"/"+link.linkId);assert.equal(removed.status,200);assert.equal(removed.headers.get("cache-control"),"no-store");assert.deepEqual(await removed.json() as RoomRepositoryRemoveResult,{removed:true,linkId:link.linkId});
  const readded=await request(room.roomId,"creator","POST",input);assert.equal(readded.status,201);const newLink=(await readded.json() as RoomRepositoryAddResult).link;assert.notEqual(newLink.linkId,link.linkId);
  assert.deepEqual(await (await request(room.roomId,"creator","DELETE",undefined,"/"+link.linkId)).json(),{removed:false,linkId:link.linkId});
  assert.deepEqual((await (await request(room.roomId,"creator")).json() as RoomRepositoryList).links,[newLink]);
  assert.equal((await request(room.roomId,"creator","DELETE",undefined,"/not-an-id")).status,400);
  assert.equal((await request(other.roomId,"admin")).status,200);
  assert.equal(store.listRoomRepositories(room.roomId,"creator").length,1);
 }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
