import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import test from "node:test";
const url=new URL("../../scripts/launch-local.mjs",import.meta.url);
const {createTemporaryOwnerIdentity,launchConfiguration}=await import(url.href) as {
  createTemporaryOwnerIdentity:()=>{token:string;config:string};
  launchConfiguration:(args:string[],env:Record<string,string|undefined>)=>{temporaryOwner:boolean;memory:boolean;dev:boolean};
};
test("explicit temporary owner generates a fresh canonical local token and fingerprint-only config",()=>{
  const a=createTemporaryOwnerIdentity(),b=createTemporaryOwnerIdentity();
  assert.match(a.token,/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/);assert.notEqual(a.token,b.token);
  assert.deepEqual(JSON.parse(a.config),[{actorId:"user_owner",sha256:createHash("sha256").update(a.token).digest("hex")}]);
  assert.ok(!a.config.includes(a.token));
});
test("temporary owner is explicit disposable memory only, never dev or an existing identity/SQLite",()=>{
  const c=launchConfiguration(["--temporary-owner"],{});assert.equal(c.temporaryOwner,true);assert.equal(c.memory,true);assert.equal(c.dev,false);
  for(const [args,env] of [
    [["--temporary-owner","--dev"],{}],
    [["--temporary-owner"],{UAP_LOCAL_AUTH_JSON:"[]"}],
    [["--temporary-owner"],{UAP_ENABLE_INSECURE_DEV_AUTH:"true"}],
    [["--temporary-owner"],{UAP_STORAGE:"sqlite"}],
  ] as [string[],Record<string,string>][])assert.throws(()=>launchConfiguration(args,env));
});
test("temporary-owner launch refuses redirected/noninteractive credential output before opening runtime",()=>{
  const result=spawnSync(process.execPath,[fileURLToPath(url),"--temporary-owner"],{env:{PATH:process.env.PATH,HOME:process.env.HOME,SystemRoot:process.env.SystemRoot},encoding:"utf8",timeout:7000});
  assert.equal(result.status,1);assert.match(result.stderr,/etkileşimli yerel terminalde/);
  assert.doesNotMatch(result.stdout+result.stderr,/[A-Za-z0-9_-]{43}/);
});
