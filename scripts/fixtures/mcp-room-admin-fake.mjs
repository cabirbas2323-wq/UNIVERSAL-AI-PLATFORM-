/** Synthetic test-only MCP stdio fixture. No tool call is authorized here. */
import { createInterface } from "node:readline";
import { existsSync, writeFileSync } from "node:fs";
const [trigger, called] = process.argv.slice(2);
if (!trigger || !called) throw Error("Disposable fixture paths required.");
let revision = 1;
const send = message => process.stdout.write(JSON.stringify(message)+"\n");
const reply = (id,result)=>send({jsonrpc:"2.0",id,result});
const observer = setInterval(()=>{
  if (revision===1&&existsSync(trigger)) {
    revision=2;send({jsonrpc:"2.0",method:"notifications/tools/list_changed"});
  }
},20);
const input=createInterface({input:process.stdin,crlfDelay:Infinity});
input.on("close",()=>clearInterval(observer));
input.on("line",line=>{
  const message=JSON.parse(line);
  if(message.method==="initialize"&&message.id!==undefined) reply(message.id,{
    protocolVersion:"2025-11-25",capabilities:{tools:{listChanged:true}},
    serverInfo:{name:"PRIVATE_SERVER_INFO_FIXTURE",version:"1.0.0"},
  });
  else if(message.method==="tools/list"&&message.id!==undefined) reply(message.id,{
    tools:[
      {name:"read_fixture",description:"PRIVATE_DESCRIPTION_FIXTURE",
        inputSchema:{type:"object",properties:{PRIVATE_SCHEMA_FIXTURE:{type:"string"}}}},
      {name:"inspect_fixture",description:"PRIVATE_DESCRIPTION_FIXTURE_2",inputSchema:{type:"object"}},
      {name:"unsafe\u202etool",inputSchema:{type:"object"}},
      ...(revision===2?[{name:"new_fixture",inputSchema:{type:"object"}}]:[]),
    ],
  });
  else if(message.method==="tools/call"&&message.id!==undefined){
    writeFileSync(called,"Unexpected synthetic tool invocation");
    send({jsonrpc:"2.0",id:message.id,error:{code:-32601,message:"Fixture tool execution forbidden."}});
  }
});
