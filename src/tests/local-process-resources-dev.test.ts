import assert from "node:assert/strict";
import test from "node:test";
import {once} from "node:events";

test("UAP process resources are unavailable even to claimed owner in insecure development identity",async()=>{
 process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
 const {app,acpManager,mcpManager}=await import("../server.js");
 const server=app.listen(0,"127.0.0.1");await once(server,"listening");
 const addr=server.address();assert.ok(addr&&typeof addr!=="string");
 try{
  const response=await fetch("http://127.0.0.1:"+addr.port+"/api/local-process/resources",{
    headers:{"x-actor-user-id":"user_owner","x-uap-expected-actor":"user_owner"},signal:AbortSignal.timeout(5000)});
  assert.equal(response.status,403);assert.equal(response.headers.get("cache-control"),"no-store");
  assert.doesNotMatch(await response.text(),/rssBytes|cpuTotalSeconds|uptimeSeconds/);
 }finally{
  await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));
 }
});
