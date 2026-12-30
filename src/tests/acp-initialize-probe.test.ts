import assert from "node:assert/strict";
import test from "node:test";
import {spawn} from "node:child_process";
import {probeAcpInitializeChild} from "../adapters/acp.js";
const child=(code:string)=>spawn(process.execPath,["-e",code],{stdio:["pipe","pipe","pipe"],
  env:{PATH:process.env.PATH??"",...(process.platform==="win32"?{SYSTEMROOT:process.env.SYSTEMROOT??""}:{})},shell:false,windowsHide:true});
const readPrefix=`
const rl=require("readline").createInterface({input:process.stdin});
rl.once("line",line=>{
const req=JSON.parse(line);
if(req.method!=="initialize"||req.params.protocolVersion!==1||Object.keys(req.params.clientCapabilities).length)process.exit(9);
`;
const reply=`process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:req.id,result:{protocolVersion:1,agentInfo:{name:"PRIVATE"}}})+"\\n");`;
const end=`});`;
test("initialize-only protocol helper accepts one matching v1 handshake and closes disposable synthetic process",async()=>{
  const c=child(readPrefix+reply+end);
  assert.equal(await probeAcpInitializeChild(c,2000),"protocol_v1");
  assert.ok(c.exitCode!==null||c.signalCode!==null);
});
test("initialize-only rejects unsolicited provider RPC, duplicate decoded keys, wrong version and malformed UTF-8",async()=>{
  for(const code of [
    `process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:99,method:"fs/read_text_file",params:{path:"PRIVATE"}})+"\\n");`,
    `process.stdout.write('{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"protocol\\\\u0056ersion":1}}\\n');`,
    `process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:req.id,result:{protocolVersion:2}})+"\\n");`,
    `process.stdout.write(Buffer.from([0xff,0x0a]));`,
    `process.stdout.write("x".repeat(66*1024));`,
  ]){
    const c=child(readPrefix+code+end);
    assert.equal(await probeAcpInitializeChild(c,2000),"protocol_invalid");
    assert.ok(c.exitCode!==null||c.signalCode!==null);
  }
});
test("initialize refusal and timeout are fixed nonready outcomes; synthetic children are closed",async()=>{
  const reject=child(readPrefix+`process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:req.id,error:{code:-32000,message:"PRIVATE denied"}})+"\\n");`+end);
  assert.equal(await probeAcpInitializeChild(reject,2000),"initialize_rejected");
  const timeout=child(readPrefix+`setInterval(()=>{},1000);`+end);
  assert.equal(await probeAcpInitializeChild(timeout,100),"timeout");
  assert.ok(timeout.exitCode!==null||timeout.signalCode!==null);
});
