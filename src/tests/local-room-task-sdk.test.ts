import assert from "node:assert/strict";
import { once } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { test } from "node:test";
import { LocalRoomClient, LocalRoomClientError, type RoomTask } from "../sdk/index.js";
import { RoomRole, WorkspaceRole } from "../platform/models.js";

const roomId = "room_fixture";
const createdAt = "2026-01-01T00:00:00.000Z";
const token = "A".repeat(43);
const fingerprint = createHash("sha256").update(token).digest("hex").toUpperCase();
const baseTask: RoomTask = { roomId, taskId: randomUUID(), title: "Check", createdAt, updatedAt: createdAt, completed: false, revision: 1 };

test("task SDK rejects scope, malformed and credential input before I/O, including accessors and hidden fields", async () => {
  let requests = 0;
  const server = createServer((_, res) => { requests++; res.end(); });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const client = new LocalRoomClient({ baseUrl: "http://127.0.0.1:" + address.port, auth: { mode: "bearer", token } });
  try {
    const getter = { get title(): string { throw new Error("must not run"); } };
    const proxy = new Proxy({}, { ownKeys() { throw new Error("must not run"); } });
    for (const input of [
      { title: "X", actorId: "victim" }, { title: "x\n" }, { title: " " }, { title: "x".repeat(201) },
      { title: token.toLowerCase() }, { title: fingerprint }, getter, proxy,
      Object.defineProperty({ title: "x" }, "secret", { value: true, enumerable: false }), { title: "X", [Symbol()]: 1 },
    ]) await assert.rejects(client.createRoomTask(roomId, input as {title:string}), { code: "input" });
    for (const id of ["..", "a/b", "a\\b", " room", "\u202e", "x".repeat(129), token.toLowerCase()])
      await assert.rejects(client.listRoomTasks(id), { code: "input" });
    for (const input of [
      {expectedRevision:1}, {expectedRevision:0, completed:true}, {expectedRevision:1, completed:1},
      { expectedRevision: 1, title: undefined }, { expectedRevision: 1, title: "x", actorId:"other" },
      { expectedRevision: 1, title: fingerprint },
    ]) await assert.rejects(client.updateRoomTask(roomId, baseTask.taskId, input as never), { code: "input" });
    await assert.rejects(client.updateRoomTask(roomId, baseTask.taskId.toUpperCase(), {expectedRevision:1,completed:true}), {code:"input"});
    assert.equal(requests, 0);
  } finally { await new Promise<void>((resolve,reject) => server.close(e => e ? reject(e) : resolve())); }
});

test("task SDK validates exact GET/POST/PATCH and readback, refuses ambiguous mutation guesses", async () => {
  let mode = "good", current: RoomTask[] = [], posts = 0, patches = 0, gets = 0;
  const server = createServer(async (req, res) => {
    res.setHeader("content-type","application/json");
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    const json = (value: unknown, status = 200) => { res.statusCode = status; res.end(JSON.stringify(value)); };
    if (req.method === "GET") {
      gets++; assert.equal(req.url, "/api/rooms/" + roomId + "/tasks");
      const row = baseTask;
      if (mode === "duplicate-key-get") { res.end('{"roomId":"room_fixture","tasks":[],"\\u0074asks":[]}'); return; }
      if (mode === "wrong-envelope") return json({ roomId: "other", tasks: [] });
      if (mode === "foreign-row") return json({ roomId, tasks: [{ ...row, roomId: "other" }] });
      if (mode === "duplicate") return json({ roomId, tasks: [row, row] });
      if (mode === "too-many") return json({ roomId, tasks: Array.from({length:101},()=>({...row,taskId: randomUUID()})) });
      if (mode === "fingerprint") return json({ roomId, tasks: [{ ...row, title: fingerprint }] });
      if (mode === "unsafe-id") return json({ roomId, tasks: [{ ...row, taskId: "not-uuid" }] });
      if (mode === "date") return json({ roomId, tasks: [{ ...row, updatedAt: "2025-01-01T00:00:00.000Z" }] });
      if (mode === "extra") return json({ roomId, tasks: [{ ...row, actorId:"private" }] });
      if (mode === "wrong-revision-get") return json({ roomId, tasks: [{ ...row, revision: 0 }] });
      if (mode === "wrong-get-status") return json({ roomId, tasks: [] }, 201);
      return json({ roomId, tasks: current });
    }
    if (req.method === "POST") {
      posts++; assert.equal(req.url, "/api/rooms/" + roomId + "/tasks");
      assert.deepEqual(body, { title: "Check" });
      if (mode === "reuse") return json({ task: current[0] }, 201);
      current = [{ ...baseTask, taskId: randomUUID() }];
      if (mode === "dropped") { res.destroy(); return; }
      if (mode === "private-error") return json({ error:token },403);
      if (mode === "duplicate-post") { res.statusCode=201;res.end('{"task":null,"\\u0074ask":'+JSON.stringify(current[0])+'}');return; }
      if (mode === "wrong-post-status") return json({ task: current[0] }, 200);
      if (mode === "bad-created-revision") return json({ task: { ...current[0], revision: 2 } }, 201);
      if (mode === "bad-created-title") return json({ task: { ...current[0], title: "Other" } }, 201);
      if (mode === "missing-readback") { const receipt=current[0]; current=[]; return json({task:receipt},201); }
      return json({ task: current[0] }, 201);
    }
    assert.equal(req.method,"PATCH"); patches++; assert.equal(req.url,"/api/rooms/"+roomId+"/tasks/"+current[0].taskId);
    assert.deepEqual(body, { expectedRevision: current[0].revision, completed:true });
    const prev = current[0];
    if (mode === "server-conflict") return json({},409);
    const changed = !prev.completed;
    const next = {...prev,completed:true,revision:prev.revision+Number(changed)};
    current=[next];
    if (mode === "wrong-revision-patch") return json({task:{...next,revision:next.revision+1}});
    if (mode === "wrong-title-patch") return json({task:{...next,title:"Other"}});
    if (mode === "wrong-task-id") return json({task:{...next,taskId:randomUUID()}});
    if (mode === "readback-different") { current=[{...next,title:"after",revision:next.revision+1}]; return json({task:next}); }
    if (mode === "wrong-createdAt") return json({task:{...next,createdAt:"2025-01-01T00:00:00.000Z"}});
    return json({task:next});
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address&&typeof address!=="string");
  const client=new LocalRoomClient({baseUrl:"http://127.0.0.1:"+address.port,auth:{mode:"bearer",token}});
  try {
    for(const m of ["duplicate-key-get","wrong-envelope","foreign-row","duplicate","too-many","fingerprint","unsafe-id","date","extra","wrong-revision-get","wrong-get-status"]){
      mode=m; await assert.rejects(client.listRoomTasks(roomId),{code:"response"});
    }
    mode="good";const receipt=await client.createRoomTask(roomId,{title:" Check "});assert.equal(receipt.status,"verified");assert.deepEqual(receipt.task,current[0]);
    mode="reuse";assert.equal((await client.createRoomTask(roomId,{title:"Check"})).status,"unknown");
    for(const m of ["dropped","duplicate-post","wrong-post-status","bad-created-revision","bad-created-title","missing-readback"]){
      mode=m; const before=posts, priorGets=gets;
      assert.deepEqual(await client.createRoomTask(roomId,{title:"Check"}),{roomId,status:"unknown",task:null});
      assert.equal(posts,before+1);
      assert.equal(gets,priorGets+(m==="missing-readback"?2:1),"no GET to guess ambiguous POST");
    }
    mode="private-error";await assert.rejects(client.createRoomTask(roomId,{title:"Check"}),e=>e instanceof LocalRoomClientError&&e.code==="http"&&e.status===403&&!e.message.includes(token));
    mode="good";current=[baseTask];const before=patches;
    await assert.rejects(client.updateRoomTask(roomId,randomUUID(),{expectedRevision:1,completed:true}),{code:"task_missing"});
    await assert.rejects(client.updateRoomTask(roomId,baseTask.taskId,{expectedRevision:2,completed:true}),{code:"task_conflict"});
    assert.equal(patches,before);
    mode="server-conflict";await assert.rejects(client.updateRoomTask(roomId,baseTask.taskId,{expectedRevision:1,completed:true}),{code:"http",status:409});
    for (const m of ["wrong-revision-patch","wrong-title-patch","wrong-task-id","wrong-createdAt","readback-different"]){
      mode=m; current=[baseTask];const p=patches;
      assert.equal((await client.updateRoomTask(roomId,baseTask.taskId,{expectedRevision:1,completed:true})).status,"unknown");
      assert.equal(patches,p+1);
    }
    mode="good"; current=[baseTask];
    const updated=await client.updateRoomTask(roomId,baseTask.taskId,{expectedRevision:1,completed:true});assert.equal(updated.status,"verified");assert.equal(updated.task?.revision,2);
    assert.deepEqual(await client.updateRoomTask(roomId,baseTask.taskId,{expectedRevision:2,completed:true}),updated);
  } finally {await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});

test("task SDK real local server: no AI needed; owner/editor write while viewer reads and room ACL holds",async()=>{
  process.env.NODE_ENV="test";
  const {app,store}=await import("../server.js");
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address&&typeof address!=="string");
  const client=(actorId:string)=>new LocalRoomClient({baseUrl:"http://127.0.0.1:"+address.port,auth:{mode:"development",actorId}});
  try {
    const ws=store.createWorkspace("SDK room tasks","task-owner"), room=store.createRoom(ws.workspaceId,"task-owner","Task room"), other=store.createRoom(ws.workspaceId,"task-owner","Other");
    for(const [id,role] of [["task-editor",WorkspaceRole.EDITOR],["task-viewer",WorkspaceRole.VIEWER]] as const)
      store.addWorkspaceMember(ws.workspaceId,"task-owner",id,role);
    store.addRoomMember(room.roomId,"task-owner","task-editor",RoomRole.EDITOR);store.addRoomMember(room.roomId,"task-owner","task-viewer",RoomRole.VIEWER);
    const owner=client("task-owner"),editor=client("task-editor"),viewer=client("task-viewer"),outsider=client("task-outsider");
    const created=await editor.createRoomTask(room.roomId,{title:" Real task "});assert.equal(created.status,"verified");assert.ok(created.task);
    assert.deepEqual(await viewer.listRoomTasks(room.roomId),[created.task]);
    await assert.rejects(viewer.createRoomTask(room.roomId,{title:"Denied"}),{code:"http",status:403});
    await assert.rejects(viewer.updateRoomTask(room.roomId,created.task.taskId,{expectedRevision:1,completed:true}),{code:"http",status:403});
    await assert.rejects(outsider.listRoomTasks(room.roomId),{code:"http",status:403});
    const updated=await owner.updateRoomTask(room.roomId,created.task.taskId,{expectedRevision:1,title:"Changed",completed:true});
    assert.equal(updated.status,"verified");assert.equal(updated.task?.revision,2);assert.equal(updated.task?.title,"Changed");
    await assert.rejects(editor.updateRoomTask(room.roomId,created.task.taskId,{expectedRevision:1,completed:false}),{code:"task_conflict"});
    const foreign=await owner.createRoomTask(other.roomId,{title:"Other private"});assert.ok(foreign.task);
    await assert.rejects(owner.updateRoomTask(room.roomId,foreign.task.taskId,{expectedRevision:1,completed:true}),{code:"task_missing"});
    store.addWorkspaceMember(ws.workspaceId,"task-owner","task-editor",WorkspaceRole.VIEWER);
    await assert.rejects(editor.updateRoomTask(room.roomId,created.task.taskId,{expectedRevision:2,completed:false}),{code:"http",status:403});
    assert.deepEqual(await editor.listRoomTasks(room.roomId),[updated.task]);assert.equal(store.listRoomSessions(room.roomId,"task-owner").length,0);
  } finally {await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});
