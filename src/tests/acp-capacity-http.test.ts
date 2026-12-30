import assert from "node:assert/strict";
import {once} from "node:events";
import test from "node:test";
import {RoomRole,WorkspaceRole} from "../platform/models.js";

process.env.NODE_ENV="test";
process.env.UAP_STORAGE="memory";
process.env.UAP_ACP_MAX_SESSIONS="50";
process.env.UAP_ACP_MAX_SESSIONS_PER_ROOM="6";
const {app,store}=await import("../server.js");

test("ACP capacity is an explicit platform-owner-only scoped metadata read, not a provider operation",async()=>{
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");
  const addr=server.address();assert.ok(addr&&typeof addr!=="string");
  const origin="http://127.0.0.1:"+addr.port;
  const get=(room:string,actor:string,query="")=>fetch(origin+"/api/rooms/"+encodeURIComponent(room)+"/acp-capacity"+query,
    {headers:{"x-actor-user-id":actor},signal:AbortSignal.timeout(5000)});
  try{
    store.addWorkspaceMember("ws_default","user_owner","capacity-viewer",WorkspaceRole.VIEWER);
    store.addRoomMember("room_default","user_owner","capacity-viewer",RoomRole.VIEWER);
    const response=await get("room_default","user_owner");
    assert.equal(response.status,200);assert.equal(response.headers.get("cache-control"),"no-store");
    assert.deepEqual(await response.json(),{source:"local-acp-reservations",roomId:"room_default",maxTotal:50,maxPerRoom:6,occupiedTotal:0,occupiedRoom:0,availableForRoom:6,shuttingDown:false});
    assert.equal((await get("room_default","capacity-viewer")).status,403);
    assert.equal((await get("room_default","user_owner","?unrequested=true")).status,400);
    const foreign=store.createWorkspace("Foreign capacity fixture","other-owner");
    const room=store.createRoom(foreign.workspaceId,"other-owner","Foreign room");
    assert.equal((await get(room.roomId,"other-owner")).status,403,"mere room owner must not read total host occupancy");
    assert.equal((await get(room.roomId,"user_owner")).status,403,"host owner must still have room scope");
    assert.equal(store.listRoomSessions("room_default","user_owner").length,0,"read must not create configuration or process");
  }finally{
    server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
});
