/** Safe local stdio JSON-RPC envelope decoder. Reject batches and malformed
 * shapes before callbacks, coercion or dispatch; consumers own their lifecycle. */
export type RpcId = number | string;
export type RpcEnvelope =
  | {kind:"request"; id:RpcId; method:string; params:unknown}
  | {kind:"notification"; method:string; params:unknown}
  | {kind:"result"; id:RpcId; result:unknown}
  | {kind:"error"; id:RpcId; code:number; authenticationRejected:boolean};
function record(v:unknown):v is Record<string,unknown>{return typeof v==="object"&&v!==null&&!Array.isArray(v);}
function validId(v:unknown):v is RpcId {return (typeof v==="string"&&v.length>0&&v.length<=256)|| (typeof v==="number"&&Number.isSafeInteger(v));}
export function decodeRpcEnvelope(line:string):RpcEnvelope {
  const parsed:unknown=JSON.parse(line);
  const invalid=():never=>{throw new Error("Invalid JSON-RPC envelope.")};
  if(!record(parsed)||parsed.jsonrpc!=="2.0")return invalid();
  const hasId=Object.hasOwn(parsed,"id"),hasMethod=Object.hasOwn(parsed,"method"),hasResult=Object.hasOwn(parsed,"result"),hasError=Object.hasOwn(parsed,"error");
  if(hasId&&!validId(parsed.id))return invalid();
  if(hasMethod){
    if(typeof parsed.method!=="string"||!parsed.method||parsed.method.length>256||hasResult||hasError)return invalid();
    return hasId?{kind:"request",id:parsed.id as RpcId,method:parsed.method,params:parsed.params}:{kind:"notification",method:parsed.method,params:parsed.params};
  }
  if(!hasId||hasResult===hasError)return invalid();
  if(hasResult)return {kind:"result",id:parsed.id as RpcId,result:parsed.result};
  const error=parsed.error;
  if(!record(error)||typeof error.code!=="number"||!Number.isSafeInteger(error.code)||typeof error.message!=="string")return invalid();
  // Error messages/data may contain secrets. Keep only a bounded, coarse
  // authentication hint; never return provider text or error data.
  const authenticationRejected = /\b(?:unauthori[sz]ed|forbidden|not authenticated|not logged in|authentication (?:required|failed)|login required|sign[ -]?in required|credentials? required|api key required|401|403|(?:invalid|expired|missing|revoked) (?:api[ _-]key|(?:access|auth(?:entication)?|refresh|bearer|session)[ _-]token|credentials?)|(?:api[ _-]key|(?:access|auth(?:entication)?|refresh|bearer|session)[ _-]token|credentials?) (?:(?:is|has) )?(?:invalid|expired|missing|revoked)|please (?:log in|sign in|authenticate))\b/i.test(error.message.slice(0, 1024));
  return {kind:"error",id:parsed.id as RpcId,code:error.code,authenticationRejected};
}
