/** Deterministic local read-only equality and p50/p95 comparison for room overview pages. */
import assert from "node:assert/strict";
import {performance} from "node:perf_hooks";
import {InMemoryPlatformStore} from "../dist/platform/store.js";
import {RoomRole} from "../dist/platform/models.js";
import {listRoomTemplates} from "../dist/platform/room-templates.js";

const PAGE=20,SESSION_COUNT=16,TASK_COUNT=20,OWNER="overview_bench_owner",OTHER="overview_bench_other";
function legacy(store,workspaceId,actor,offset){
 const all=store.listRooms(workspaceId,actor),page=all.slice(offset,offset+PAGE),roles=new Set(Object.values(RoomRole));
 const catalog=new Set(listRoomTemplates().map(t=>`${t.templateId}@${t.version}`));
 return {workspaceId,source:"local-platform-registry",rooms:page.map(({roomId,name,templateId})=>{
   const selfRole=store.requireRoomRole(roomId,actor,roles),sessions=store.listRoomSessions(roomId,actor),checklist=store.roomTaskCounts(roomId,actor);
   return {roomId,name,selfRole,...checklist,templateId,templateInCatalog:templateId===null?null:catalog.has(templateId),sessionCount:sessions.length,
    sessions:sessions.slice(0,10).map(({sessionId,provider,status})=>({sessionId,provider,status})),sessionsTruncated:sessions.length>10};
 }),nextOffset:offset+page.length<all.length?offset+page.length:null};
}
function batchCandidate(store,workspaceId,actor,offset){
 if(typeof store.readRoomOverviewPage==="function"){
   const result=store.readRoomOverviewPage(workspaceId,actor,offset,PAGE);
   const catalog=new Set(listRoomTemplates().map(t=>`${t.templateId}@${t.version}`));
   return {workspaceId,source:"local-platform-registry",rooms:result.rooms.map(({room,selfRole,sessions,taskCount,completedTaskCount})=>({
    roomId:room.roomId,name:room.name,selfRole,taskCount,completedTaskCount,templateId:room.templateId,
    templateInCatalog:room.templateId===null?null:catalog.has(room.templateId),sessionCount:sessions.length,
    sessions:sessions.slice(0,10).map(({sessionId,provider,status})=>({sessionId,provider,status})),sessionsTruncated:sessions.length>10
   })),nextOffset:result.nextOffset};
 }
 const all=store.listRooms(workspaceId,actor),page=all.slice(offset,offset+PAGE),members=new Map(page.map(room=>[room.roomId,{room,selfRole:store.requireRoomRole(room.roomId,actor,new Set(Object.values(RoomRole))),sessions:[],taskCount:0,completedTaskCount:0}]));
 for(const session of store.sessions.values()){const row=members.get(session.roomId);if(row)row.sessions.push(session)}
 for(const task of store.roomTasks.values()){const row=members.get(task.roomId);if(row){row.taskCount++;if(task.completed)row.completedTaskCount++}}
 for(const row of members.values())row.sessions.sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||a.sessionId.localeCompare(b.sessionId));
 const catalog=new Set(listRoomTemplates().map(t=>`${t.templateId}@${t.version}`));
 return {workspaceId,source:"local-platform-registry",rooms:page.map(room=>{const {selfRole,sessions,taskCount,completedTaskCount}=members.get(room.roomId);
   return {roomId:room.roomId,name:room.name,selfRole,taskCount,completedTaskCount,templateId:room.templateId,
    templateInCatalog:room.templateId===null?null:catalog.has(room.templateId),sessionCount:sessions.length,
    sessions:sessions.slice(0,10).map(({sessionId,provider,status})=>({sessionId,provider,status})),sessionsTruncated:sessions.length>10};
 }),nextOffset:offset+page.length<all.length?offset+page.length:null};
}
function percentile(samples,p){return samples[Math.min(samples.length-1,Math.ceil(samples.length*p)-1)];}
function time(fn,reps=70){for(let i=0;i<8;i++)fn();const samples=[];for(let i=0;i<reps;i++){const t=performance.now();fn();samples.push(performance.now()-t)}samples.sort((a,b)=>a-b);return {p50:+percentile(samples,.5).toFixed(3),p95:+percentile(samples,.95).toFixed(3)}}
function makeFixture(roomCount){
 const store=new InMemoryPlatformStore(),workspace=store.createWorkspace(`Benchmark ${roomCount}`,OWNER);
 for(let i=0;i<roomCount;i++){
  const room=store.createRoom(workspace.workspaceId,OWNER,`Room ${String(i).padStart(3,"0")}`);
  for(let s=0;s<SESSION_COUNT;s++)store.createAgentSession(room.roomId,OWNER,s%2?"claude":"codex",`Session ${s}`);
  for(let t=0;t<TASK_COUNT;t++)if(t%3!==0){const task=store.createRoomTask(room.roomId,OWNER,{title:`Synthetic task ${t}`});if(t%2===0)store.updateRoomTask(room.roomId,OWNER,task.taskId,{expectedRevision:task.revision,completed:true});}
 }
 const foreign=store.createWorkspace(`Foreign ${roomCount}`,OTHER),foreignRoom=store.createRoom(foreign.workspaceId,OTHER,"Unrelated room");
 for(let i=0;i<10;i++)store.createAgentSession(foreignRoom.roomId,OTHER,"gemini",`Foreign session ${i}`);
 for(let i=0;i<10;i++)store.createRoomTask(foreignRoom.roomId,OTHER,{title:`Foreign task ${i}`});
 return {store,workspace};
}
for(const roomCount of [1,25,200]){
 const {store,workspace}=makeFixture(roomCount),pages=[...new Set([0,20,Math.max(0,Math.floor((roomCount-1)/PAGE)*PAGE)])];
 const baseline=store.exportSnapshot();
 for(const offset of pages)assert.deepEqual(batchCandidate(store,workspace.workspaceId,OWNER,offset),legacy(store,workspace.workspaceId,OWNER,offset),`${roomCount} room output mismatch at offset ${offset}`);
 const after=store.exportSnapshot();assert.deepEqual(after,baseline,"overview reads must not mutate local records");
 const offsets=pages.map(offset=>({offset,rows:Math.min(PAGE,Math.max(0,roomCount-offset)),nextOffset:offset+PAGE<roomCount?offset+PAGE:null,
  legacyMs:time(()=>legacy(store,workspace.workspaceId,OWNER,offset)),batchMs:time(()=>batchCandidate(store,workspace.workspaceId,OWNER,offset))}));
 console.log(JSON.stringify({rooms:roomCount,sessions:roomCount*SESSION_COUNT,tasks:roomCount*13,foreignSessions:10,foreignTasks:10,pages:offsets}));
}
