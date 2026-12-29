/** Entry point: node dist/mcp-host/stdio.js (all configuration in local env).
 * Stdout is reserved for JSON-RPC. No local server startup or provider login. */
import { readHostBridgeConfig, HostMetadataBridge } from "./metadata.js";
import { McpHostSession, MAX_WIRE_LINE_BYTES, MAX_WIRE_OUTPUT_BYTES, MAX_WIRE_LINES, protocolError } from "./session.js";
import { parseStrictJson } from "./strict-json.js";

async function main():Promise<void>{
  if(process.argv.length!==2)throw Error("Unexpected arguments.");
  const bridge=new HostMetadataBridge(readHostBridgeConfig(process.env));
  // Process-private configuration; no subprocess ever inherits this token.
  delete process.env.UAP_MCP_HOST_BEARER;
  const emit=async(message:Record<string,unknown>)=>{
    const line=JSON.stringify(message)+"\n";
    if(Buffer.byteLength(line)>MAX_WIRE_OUTPUT_BYTES||bridge.containsSecret(line)){
      process.stdin.destroy();throw Error("Invalid response.");
    }
    // Bounded output backpressure. The input loop awaits immediate writes;
    // at most one independent metadata completion may also be queued.
    await new Promise<void>((resolve,reject)=>{
      const timer=setTimeout(()=>{
        settle(Error("Output unavailable."));
        process.stdin.destroy();process.stdout.destroy();
      },5000);
      let completed=false;
      const settle=(error?:Error|null)=>{
        if(completed)return;completed=true;clearTimeout(timer);
        if(error){process.stdin.destroy();reject(Error("Output unavailable."));}else resolve();
      };
      process.stdout.write(line,settle);
    });
  };
  const session=new McpHostSession(bridge,emit);
  const end=()=>{session.retire();process.stdin.destroy();};
  process.once("SIGINT",end);process.once("SIGTERM",end);process.stdout.on("error",end);
  let pending=Buffer.alloc(0),count=0;
  try{
    outer:for await(const raw of process.stdin){
      if(session.closed)break;
      const chunk=Buffer.isBuffer(raw)?raw:Buffer.from(raw);
      let offset=0;
      while(offset<chunk.length){
        const newline=chunk.indexOf(10,offset);
        const tail=chunk.subarray(offset,newline<0?chunk.length:newline);
        if(pending.length+tail.length>MAX_WIRE_LINE_BYTES){
          session.retire();await emit(protocolError(null,"oversized"));break outer;
        }
        pending=Buffer.concat([pending,tail],pending.length+tail.length);
        if(newline<0)break;
        if(++count>MAX_WIRE_LINES){session.retire();await emit(protocolError(null,"limit"));break outer;}
        const line=pending;pending=Buffer.alloc(0);offset=newline+1;
        let message:unknown;
        try{message=parseStrictJson(new TextDecoder("utf-8",{fatal:true}).decode(line));}
        catch {await emit(protocolError(null,"parse"));continue;}
        await session.receive(message);
        if(session.closed)break outer;
      }
    }
  }catch{
    if(!session.closed)throw Error("Bridge stdio unavailable.");
  }finally{
    // EOF/interrupt or wire failure aborts active HTTP and suppresses late
    // results. A partial, non-newline-terminated request is not dispatched.
    await session.close();
    process.stdin.destroy();
    process.removeListener("SIGINT",end);process.removeListener("SIGTERM",end);process.stdout.removeListener("error",end);
  }
}

try{await main();}catch{
  // Fixed diagnostic: no URL, command line, config value, raw response,
  // secret, actor ID, room ID or exception stack.
  process.stderr.write("UAP read-only MCP host stopped. Check explicit local configuration and trusted stdio connection.\n");
  process.exitCode=1;
}
