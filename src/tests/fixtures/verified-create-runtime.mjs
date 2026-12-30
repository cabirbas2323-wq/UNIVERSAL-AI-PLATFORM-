// Owned test runtime. The private IPC channel requests ordinary clean shutdown
// in a cross-platform way; no new HTTP handler or external provider.
import "../../server.ts";
process.on("message",message=>{
  if(message?.kind==="shutdown"&&process.connected){
    process.disconnect();
    process.emit("SIGTERM","SIGTERM");
  }
});
