/** ACP v1 legacy session-scoped checklist. Never retain entry descriptions. */
export interface AcpPlanCounts {
  readonly total:number;
  readonly pending:number;
  readonly inProgress:number;
  readonly completed:number;
}
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
export function projectAcpPlanCounts(entries:unknown):AcpPlanCounts|null {
  if(!Array.isArray(entries)||entries.length>256)return null;
  let pending=0,inProgress=0,completed=0;
  for(const entry of entries){
    if(!record(entry)||typeof entry.content!=="string"||
      !["low","medium","high"].includes(entry.priority as string))return null;
    switch(entry.status){
      case "pending":pending++;break;
      case "in_progress":inProgress++;break;
      case "completed":completed++;break;
      default:return null;
    }
  }
  return {total:entries.length,pending,inProgress,completed};
}
export function isAcpPlanCounts(v:unknown):v is AcpPlanCounts{
  if(!record(v)||Object.keys(v).sort().join(",")!=="completed,inProgress,pending,total")return false;
  const {total,pending,inProgress,completed}=v;
  if(![total,pending,inProgress,completed].every(x=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=0&&x<=256))return false;
  return total===(pending as number)+(inProgress as number)+(completed as number);
}
