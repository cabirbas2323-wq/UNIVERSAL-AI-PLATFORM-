/** Synthetic local stdio provider; no application/credential/network access. */
import {createInterface} from "node:readline";
import {appendFileSync} from "node:fs";
const model=id=>({id:"choice",name:"Synthetic selector private label",category:"model",type:"select",currentValue:id,
 options:[{value:id,name:"private synthetic display name",description:"synthetic-confidential-description"}],_meta:{private:"synthetic-private-config"}});
const config=id=>[model(id)];
let sessionId="fixture-session";
const send=(...messages)=>process.stdout.write(messages.map(m=>JSON.stringify(m)+"\n").join(""));
const update=(id,options)=>({jsonrpc:"2.0",method:"session/update",params:{sessionId:id,update:{sessionUpdate:"config_option_update",configOptions:options}}});
const response=(id,result)=>({jsonrpc:"2.0",id,result});
createInterface({input:process.stdin}).on("line",line=>{
 const request=JSON.parse(line);appendFileSync("model-fixture-methods.log",request.method+"\n");
 if(request.method==="initialize")send(response(request.id,{protocolVersion:1,agentCapabilities:{loadSession:true}}));
 else if(request.method==="session/new"){
   send(update("wrong-session",config("foreign-model")),
     response(request.id,{sessionId,configOptions:config("initial-model")}),
     update(sessionId,config("same-batch-model")));
 }else if(request.method==="session/load"){
   sessionId=request.params.sessionId;
   send(update(sessionId,config("pre-load-replay")),
     response(request.id,{configOptions:config("restored-model")}));
 }else if(request.method==="session/prompt"){
   const text=request.params.prompt[0].text;
   if(text==="valid")send(update(sessionId,config("updated-model")),response(request.id,{stopReason:"end_turn"}));
   else if(text==="wrong")send(update("wrong-session",config("foreign-model")),response(request.id,{stopReason:"end_turn"}));
   else if(text==="invalid")send(update(sessionId,[model("one-model"),{...model("another-model"),id:"other"}]),response(request.id,{stopReason:"end_turn"}));
   else if(text==="late")send(response(request.id,{stopReason:"end_turn"}),update(sessionId,config("late-model")));
   else if(text==="legacy")send({jsonrpc:"2.0",method:"session/update",params:{sessionId,update:{sessionUpdate:"current_model_update",currentModelId:"legacy-private-model",models:{description:"legacy-private-description"}}}},response(request.id,{stopReason:"end_turn"}));
   else if(text==="secret")send(update(sessionId,config("sk-fixture-secret")),response(request.id,{stopReason:"end_turn"}));
   else if(text==="duplicate-json"){
     process.stdout.write('{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"'+sessionId+'","update":{"sessionUpdate":"config_option_update","configOptions":'+JSON.stringify(config("duplicate-model"))+',"configOptions":'+JSON.stringify(config("other-model"))+'}}}\n');
     send(response(request.id,{stopReason:"end_turn"}));
   }else send(response(request.id,{stopReason:"end_turn"}));
 }else if(request.id!==undefined)send({jsonrpc:"2.0",id:request.id,error:{code:-32601,message:"Unexpected fixture request"}});
});
