// Synthetic local test process only. Private IPC controls fault injection, never HTTP.
import { fileURLToPath } from "node:url";
import { RoomRole, WorkspaceRole } from "../../platform/models.ts";
import { acpManager, store } from "../../server.ts";
const fixture=fileURLToPath(new URL("./fake-acp-agent.mjs",import.meta.url));
acpManager.profileForProvider=()=>({providerId:"gemini",executable:process.execPath,args:[fixture],installHint:"synthetic fixture"});
const w=store.createWorkspace("Consent fixture","alice"),r=store.createRoom(w.workspaceId,"alice","Target"),other=store.createRoom(w.workspaceId,"alice","Other");
store.addWorkspaceMember(w.workspaceId,"alice","bob",WorkspaceRole.EDITOR);
store.addRoomMember(r.roomId,"alice","bob",RoomRole.EDITOR);store.addRoomMember(other.roomId,"alice","bob",RoomRole.EDITOR);
process.send({kind:"ready",room:r.roomId,other:other.roomId});
process.on("message",m=>{
 try{
  if(m.kind==="fail")store.database.exec("CREATE TRIGGER fail_explicit_withdrawal BEFORE UPDATE ON handoff_execution_records WHEN NEW.status='revoked' BEGIN SELECT RAISE(ABORT,'synthetic-private-storage-fault'); END;");
  else if(m.kind==="heal")store.database.exec("DROP TRIGGER IF EXISTS fail_explicit_withdrawal");
  else if(m.kind==="shutdown") {
   // Invoke the actual registered Node runtime drain handler in this owned
   // fixture, not OS process termination (Windows lacks POSIX SIGTERM delivery).
   process.send({id:m.id,ok:true},()=>{if(process.connected)process.disconnect();process.emit("SIGTERM","SIGTERM");});
   return;
  }
  else if(m.kind==="inspect"){
   const row=store.database.prepare("SELECT messaging_enabled FROM agent_sessions WHERE session_id=?").get(m.sessionId);
   process.send({id:m.id,enabled:row?.messaging_enabled,receipt:store.readHandoffExecution(m.taskId)?.status});return;
  }else throw Error("Unknown fixture command");
  process.send({id:m.id,ok:true});
 }catch{process.send({id:m.id,ok:false});}
});
