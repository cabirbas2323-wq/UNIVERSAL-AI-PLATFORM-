import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { RoomRole, WorkspaceRole } from "../platform/models.js";
import type { RoomTask, RoomTaskList } from "../platform/room-task-contract.js";

process.env.NODE_ENV="test";
const {app,store}=await import("../server.js");

test("HTTP room tasks are human-only local metadata with strict shape, room and workspace scope, revisions and no provider side effect",async()=>{
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();if(typeof address==="string"||!address)throw Error("Fixture listener failed.");
  const base="http://127.0.0.1:"+address.port+"/api/rooms/";
  const call=(roomId:string,actor:string,method="GET",body?:unknown,tail="")=>fetch(base+encodeURIComponent(roomId)+"/tasks"+tail,{
    method,headers:{"x-actor-user-id":actor,"content-type":"application/json"},
    body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
  try {
    const ws=store.createWorkspace("Task HTTP","admin"),room=store.createRoom(ws.workspaceId,"admin","Main"),other=store.createRoom(ws.workspaceId,"admin","Other");
    const r=room.roomId;
    for(const [user,role] of [["editor",WorkspaceRole.EDITOR],["viewer",WorkspaceRole.VIEWER],["nonmember",WorkspaceRole.EDITOR]] as const)
      store.addWorkspaceMember(ws.workspaceId,"admin",user,role);
    store.addRoomMember(r,"admin","editor",RoomRole.EDITOR);store.addRoomMember(r,"admin","viewer",RoomRole.VIEWER);
    const made=await call(r,"editor","POST",{title:"  Check title  "});assert.equal(made.status,201);assert.equal(made.headers.get("cache-control"),"no-store");
    const data=await made.json() as {task:RoomTask};assert.deepEqual(Object.keys(data),["task"]);
    const task=data.task;assert.deepEqual(Object.keys(task).sort(),["completed","createdAt","revision","roomId","taskId","title","updatedAt"]);
    assert.equal(task.title,"Check title");assert.equal(task.revision,1);assert.equal(task.roomId,r);assert.equal(task.completed,false);
    for(const user of ["admin","editor","viewer"]){
      const read=await call(r,user);assert.equal(read.status,200);assert.equal(read.headers.get("cache-control"),"no-store");
      assert.deepEqual(await read.json() as RoomTaskList,{roomId:r,tasks:[task]});
    }
    for(const user of ["viewer","nonmember","outsider"]){
      assert.equal((await call(r,user,"POST",{title:"Denied"})).status,403);
      assert.equal((await call(r,user,"PATCH",{expectedRevision:1,completed:true},"/"+task.taskId)).status,403);
      if(user!=="viewer")assert.equal((await call(r,user)).status,403);
    }
    const malformed=[{title:"x",actorUserId:"synthetic-private-marker"},{title:"x",roomId:other.roomId},{title:"x",taskId:randomUUID()},
        {title:"x",completed:false},{title:"x\n"},{"title":null},{}];
    for(const body of malformed){const response=await call(r,"admin","POST",body);assert.equal(response.status,400);assert.doesNotMatch(await response.text(),/synthetic-private-marker/);}
    for(const body of [{expectedRevision:1,completed:1},{expectedRevision:1},{expectedRevision:"1",completed:true},
      {expectedRevision:1,completed:true,actorUserId:"synthetic-private-marker"},{completed:true}, {expectedRevision:1,title:""}]){
      const response=await call(r,"admin","PATCH",body,"/"+task.taskId);assert.equal(response.status,400);assert.doesNotMatch(await response.text(),/synthetic-private-marker/);
    }
    for(const method of ["GET","POST","PATCH"] as const){
      const response=await call(r,"admin",method,method==="GET"?undefined:method==="POST"?{title:"x"}:{expectedRevision:1,completed:true},
        (method==="PATCH"?"/"+task.taskId:"")+"?roomId="+other.roomId);
      assert.equal(response.status,400);
    }
    const update=await call(r,"admin","PATCH",{expectedRevision:1,completed:true},"/"+task.taskId);assert.equal(update.status,200);
    const saved=(await update.json() as {task:RoomTask}).task;assert.equal(saved.completed,true);assert.equal(saved.revision,2);
    assert.equal((await call(r,"editor","PATCH",{expectedRevision:1,completed:true},"/"+task.taskId)).status,409);
    assert.deepEqual((await (await call(r,"editor","PATCH",{expectedRevision:2,completed:true},"/"+task.taskId)).json()),{task:saved});
    const foreign=(await (await call(other.roomId,"admin","POST",{title:"synthetic-private-foreign"})).json() as {task:RoomTask}).task;
    const cross=await call(r,"admin","PATCH",{expectedRevision:1,completed:true},"/"+foreign.taskId);
    const absent=await call(r,"admin","PATCH",{expectedRevision:1,completed:true},"/"+randomUUID());
    assert.equal(cross.status,404);assert.equal(absent.status,404);assert.deepEqual(await cross.json(),await absent.json());
    assert.equal((await call(r,"admin","PATCH",{expectedRevision:1,completed:true},"/invalid-id")).status,400);
    assert.equal((await call(r,"admin","DELETE",undefined,"/"+task.taskId)).status,404);
    assert.deepEqual(await (await call(other.roomId,"admin")).json(),{roomId:other.roomId,tasks:[foreign]});
    assert.doesNotMatch(JSON.stringify(await (await call(r,"viewer")).json()),/synthetic-private-foreign/);
    store.addWorkspaceMember(ws.workspaceId,"admin","editor",WorkspaceRole.VIEWER);
    assert.equal((await call(r,"editor")).status,200);assert.equal((await call(r,"editor","PATCH",{expectedRevision:2,completed:false},"/"+task.taskId)).status,403);
    store.removeRoomMember(r,"admin","editor");assert.equal((await call(r,"editor")).status,403);
    assert.deepEqual(await (await call(r,"admin")).json(),{roomId:r,tasks:[saved]});
    assert.equal(store.listRoomSessions(r,"admin").length,0);
  } finally {await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});
