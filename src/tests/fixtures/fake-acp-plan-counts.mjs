/** Synthetic stdio provider, only local fixture data. */
import {createInterface} from "node:readline";
import {appendFileSync} from "node:fs";
const sessionId="fixture-plan-session";
const send=(...records)=>process.stdout.write(records.map(r=>JSON.stringify(r)+"\n").join(""));
const result=id=>({jsonrpc:"2.0",id,result:{stopReason:"end_turn"}});
const update=(entries,id=sessionId,type="plan")=>({jsonrpc:"2.0",method:"session/update",params:{sessionId:id,update:{sessionUpdate:type,entries,_meta:{private:"synthetic-plan-metadata"}}}});
const entry=status=>({content:"synthetic-plan-private-text",priority:"high",status});
const good=[entry("pending"),entry("in_progress"),entry("completed")];
let timer,promptId;
createInterface({input:process.stdin}).on("line",line=>{
 const req=JSON.parse(line);appendFileSync("plan-fixture-methods.log",req.method+"\n");
 if(req.method==="initialize")send({jsonrpc:"2.0",id:req.id,result:{protocolVersion:1,agentCapabilities:{}}});
 else if(req.method==="session/new")send(update(good),{jsonrpc:"2.0",id:req.id,result:{sessionId}},update(good));
 else if(req.method==="session/prompt"){
  promptId=req.id;const text=req.params.prompt[0].text;
  if(text==="empty")send(update([]));
  else if(text==="wrong")send(update(good,"different-session"));
  else if(text==="invalid"){
   send(update(good));setTimeout(()=>send(update([entry("in_progress"),entry("invalid")])),100);
  }else if(text==="replace"){
   send(update(good));setTimeout(()=>send(update([entry("completed")])),100);
  }else if(text==="duplicate"){
   send(update(good));setTimeout(()=>process.stdout.write('{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"'+sessionId+'","update":{"sessionUpdate":"plan","entries":'+JSON.stringify(good)+',"sessionUpdate":"agent_message_chunk"}}}\n'),100);
  }else if(text==="unsupported"){
   send(update(good));setTimeout(()=>send(update(good,sessionId,"plan_update")),100);
  }else send(update(good));
  timer=setTimeout(()=>send(result(promptId),update(good)),1600);
 }else if(req.method==="session/cancel"){
  clearTimeout(timer);send(update(good),result(promptId),update(good));
 }
});
