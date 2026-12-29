import assert from "node:assert/strict";
import test from "node:test";
import {decodeRpcEnvelope} from "../adapters/json-rpc-shape.js";
test("RPC envelopes reject nonobject, batches, wrong versions, ambiguous responses and unsafe error values",()=>{
 for(const value of [null,[],42,"text",{jsonrpc:"1.0",id:1,result:{}},{jsonrpc:"2.0",id:{},result:{}},{jsonrpc:"2.0",id:1,result:1,error:{code:1,message:"x"}},{jsonrpc:"2.0",id:1,method:"call",result:1},{jsonrpc:"2.0",id:1,error:{code:{toString:"bad"},message:"x"}},{jsonrpc:"2.0",id:1,error:{code:1,message:{toString:"bad"}}}])assert.throws(()=>decodeRpcEnvelope(JSON.stringify(value)));
 assert.deepEqual(decodeRpcEnvelope('{"jsonrpc":"2.0","id":1,"error":{"code":-1,"message":"secret","data":"secret"}}'),{kind:"error",id:1,code:-1,authenticationRejected:false});
 assert.deepEqual(decodeRpcEnvelope('{"jsonrpc":"2.0","id":1,"error":{"code":-1,"message":"Unauthorized; api_key=private-secret","data":"private-secret"}}'),{kind:"error",id:1,code:-1,authenticationRejected:true});
 assert.deepEqual(decodeRpcEnvelope('{"jsonrpc":"2.0","id":1,"result":null}'),{kind:"result",id:1,result:null});
 assert.deepEqual(decodeRpcEnvelope('{"jsonrpc":"2.0","id":"id","method":"x","params":{}}'),{kind:"request",id:"id",method:"x",params:{}});
});
