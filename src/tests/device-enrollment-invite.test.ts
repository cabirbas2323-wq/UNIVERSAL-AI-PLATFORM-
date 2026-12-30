import assert from "node:assert/strict";
import { test } from "node:test";
import { randomBytes } from "node:crypto";
import worker, { createSignalingHandler, type AtomicSignalingStorage, type SignalingTransaction } from "../collaboration/cloudflare-signaling.js";
import { APPROVAL_MS, DEVICE_KEY } from "../collaboration/device-enrollment.js";
import { DEVICE_INVITE_KEY, DEVICE_INVITE_TTL_MS, DEVICE_INVITE_RETENTION_MS, type DeviceInvites } from "../collaboration/device-enrollment-invite.js";
import { generateDeviceProofIdentity, signDeviceEnrollmentInvite, signDeviceChallengeRequest, signDeviceGrantProof,
  type DeviceGrantChallenge } from "../collaboration/device-provisioning-proof.js";

const origin = "https://enrollment.example.invalid", operator = randomBytes(32).toString("base64url");
const fakeToken = () => "uapi1_" + randomBytes(32).toString("base64url");
const issueRoute = "issue-device-invite", redeemRoute = "redeem-device-invite", revokeRoute = "revoke-device-invite";
const base = origin + "/v1/signaling/";
type Key = Awaited<ReturnType<typeof generateDeviceProofIdentity>>;
type InviteReply = { invitation: string; expiresAt: number };
function request(route: string, bearer?: string, body: unknown = {}, target = base + route): Request {
  return new Request(target, { method: "POST", headers: {"content-type":"application/json", ...(bearer ? {authorization: "Bearer " + bearer} : {})}, body: JSON.stringify(body) });
}
class Storage implements AtomicSignalingStorage {
  data = new Map<string, unknown>();
  alarmTime: number | null = null;
  transactions = 0;
  fail?: (key: string, value: unknown) => boolean;
  private tail: Promise<unknown> = Promise.resolve();
  transaction<T>(work: (tx: SignalingTransaction) => Promise<T>): Promise<T> {
    const run = this.tail.then(async () => {
      this.transactions++;
      const draft = structuredClone(this.data);
      const result = await work({
        get: async <V>(key: string) => structuredClone(draft.get(key)) as V | undefined,
        put: async (key, value) => {
          if (this.fail?.(key, value)) throw new Error("private fixture failure");
          draft.set(key, structuredClone(value));
        },
        delete: async key => draft.delete(key),
      });
      this.data = draft; return result;
    });
    this.tail = run.then(() => undefined, () => undefined); return run;
  }
  async getAlarm() { return this.alarmTime; }
  async setAlarm(time: number) { this.alarmTime = time; }
  async deleteAlarm() { this.alarmTime = null; }
}
function fixture() {
  const storage = new Storage(); let now = 1_000_000;
  const start = () => createSignalingHandler({storage, operatorToken:operator, devicePilot:true, deviceOrigin:origin,now:()=>now});
  let handler=start();
  const call=(route:string,bearer?:string,body:unknown={})=>handler.fetch(request(route,bearer,body));
  const issue=async(key:Key):Promise<InviteReply>=>{
    const r=await call(issueRoute,operator,{fingerprint:key.identity.fingerprint});assert.equal(r.status,201);
    assert.equal(r.headers.get("cache-control"),"no-store");const reply=await r.json() as InviteReply;
    assert.deepEqual(Object.keys(reply).sort(),["expiresAt","invitation"]);assert.match(reply.invitation,/^uapi1_[A-Za-z0-9_-]{43}$/);
    assert.equal(reply.expiresAt,now+DEVICE_INVITE_TTL_MS);return reply;
  };
  return {storage,start,call,issue,now:()=>now,tick:(n:number)=>now+=n,restart:()=>handler=start(),
    devices:()=>((storage.data.get(DEVICE_KEY) as {devices:unknown[]}|undefined)?.devices.length??0),
    ledger:()=>storage.data.get(DEVICE_INVITE_KEY) as DeviceInvites|undefined};
}
async function proof(key:Key, invitation:string, fingerprint=key.identity.fingerprint, target=origin) {
  return { ...key.identity, fingerprint, signature: await signDeviceEnrollmentInvite(key.privateKey,target,invitation,fingerprint) };
}

test("invitation routes are staging-only, exact origin and edge limiter gated; normal grants are unchanged", async()=>{
  const f=fixture(),key=await generateDeviceProofIdentity(), off=createSignalingHandler({storage:f.storage,operatorToken:operator,deviceOrigin:origin});
  const env={SIGNALING_OPERATOR_TOKEN:operator,SIGNALING_DEVICE_PILOT:"staging",SIGNALING_DEVICE_ORIGIN:origin,
    SIGNALING_MAILBOX:{idFromName:()=>1,get:()=>f.start()}};
  for(const route of [issueRoute,redeemRoute,revokeRoute]){
    assert.equal((await off.fetch(request(route,operator,{}))).status,404);
    assert.equal((await worker.fetch(request(route,operator,{}),env)).status,404);
    assert.equal((await worker.fetch(request(route,operator,{}),{...env,SIGNAL_LIMIT:{limit:async()=>({success:false})}})).status,429);
    assert.equal((await worker.fetch(request(route,operator,{}),{...env,SIGNAL_LIMIT:{limit:async()=>{throw Error("private limiter")}}})).status,503);
    for(const target of ["http://enrollment.example.invalid/v1/signaling/"+route,"https://other.invalid/v1/signaling/"+route,base+route+"?x=1"])
      assert.ok(!(await f.start().fetch(request(route,operator,{},target))).ok);
  }
  assert.equal(f.storage.transactions,0);
  assert.equal((await f.call(issueRoute,randomBytes(32).toString("base64url"),{fingerprint:key.identity.fingerprint})).status,403);
  assert.equal((await f.call(issueRoute,operator,{fingerprint:key.identity.fingerprint,actorId:"extra"})).status,400);
  assert.equal((await f.call(redeemRoute,operator,{})).status,403);
  assert.equal((await f.call("grant",operator)).status,201);
  const issued=await f.issue(key);
  assert.equal((await f.call("create",issued.invitation)).status,403);
  assert.equal((await f.call("grant",issued.invitation)).status,403);
  assert.equal((await f.call(revokeRoute,issued.invitation,{invitation:issued.invitation})).status,403);
  assert.equal(f.devices(),0);
});

test("proof is candidate fingerprint, invite and HTTPS-origin bound; at most one concurrent redeem and ordinary grant flow works",async()=>{
  const f=fixture(),key=await generateDeviceProofIdentity(),other=await generateDeviceProofIdentity();
  const a=await f.issue(key),b=await f.issue(other),good=await proof(key,a.invitation);
  assert.equal((await f.call(redeemRoute,a.invitation,await proof(other,a.invitation))).status,403);
  assert.equal((await f.call(redeemRoute,a.invitation,await proof(other,a.invitation,key.identity.fingerprint))).status,403);
  assert.equal((await f.call(redeemRoute,a.invitation,await proof(key,a.invitation,key.identity.fingerprint,"https://else.invalid"))).status,403);
  assert.equal((await f.call(redeemRoute,a.invitation,await proof(key,b.invitation))).status,403);
  assert.equal((await f.call(redeemRoute,a.invitation,{...good,signature:good.signature.slice(0,-1)+"B"})).status,400);
  assert.equal((await f.call(redeemRoute,a.invitation,{...good,extra:operator})).status,400);
  assert.equal((await f.call(redeemRoute,fakeToken(),good)).status,403);
  assert.equal(f.devices(),0);
  f.restart();
  const outcomes=await Promise.all([f.call(redeemRoute,a.invitation,good),f.start().fetch(request(redeemRoute,a.invitation,good))]);
  assert.deepEqual(outcomes.map(r=>r.status).sort((x,y)=>x-y),[201,403]);
  const won=await outcomes.find(r=>r.ok)!.json() as {deviceId:string};
  assert.deepEqual(Object.keys(won),["deviceId"]);assert.match(won.deviceId,/^[a-f0-9]{32}$/);
  assert.equal(f.devices(),1);
  assert.equal((await f.call(redeemRoute,a.invitation,good)).status,403);
  assert.equal((await f.call(redeemRoute,b.invitation,await proof(other,b.invitation))).status,201);
  const issuedAt=f.tick(1), auth="uapd1_"+await signDeviceChallengeRequest(key.privateKey,origin,won.deviceId,issuedAt);
  const ch=await f.call("device-challenge",auth,{deviceId:won.deviceId,issuedAt});assert.equal(ch.status,201);
  const challenge=await ch.json() as DeviceGrantChallenge;
  const grant=await f.call("device-grant","uapd1_"+await signDeviceGrantProof(key.privateKey,challenge,origin,won.deviceId,f.now()),challenge);
  assert.equal(grant.status,201);
  const {grant:token}=await grant.json() as {grant:string};
  assert.equal((await f.call("create",token)).status,201);assert.equal((await f.call("create",token)).status,403);
  const stored=JSON.stringify([...f.storage.data.values()]);
  for(const secret of [operator,a.invitation,b.invitation,good.signature,token,auth])
    assert.ok(!stored.includes(secret),"no token/signature/operator storage");
  assert.ok(f.ledger()!.invites.every(i=>i.status==="consumed"));
});

test("invalid proofs have durable per-invite attempt cap; expiry, revoke, superseding manual approval and corrupt state deny", async()=>{
  const f=fixture(),key=await generateDeviceProofIdentity(),other=await generateDeviceProofIdentity();
  const a=await f.issue(key),bad=await proof(other,a.invitation,key.identity.fingerprint),good=await proof(key,a.invitation);
  for(let i=0;i<5;i++){ assert.equal((await f.call(redeemRoute,a.invitation,bad)).status,403);f.restart(); }
  assert.equal((await f.call(redeemRoute,a.invitation,good)).status,429);assert.equal(f.ledger()!.invites[0].attempts,5);
  assert.equal(f.devices(),0);assert.equal((await f.call(revokeRoute,operator,{invitation:a.invitation})).status,200);
  assert.equal((await f.call(redeemRoute,a.invitation,good)).status,403);
  const b=await f.issue(other);
  const manual=await f.call("enroll-device",operator,other.identity);assert.equal(manual.status,201);
  const {deviceId}=await manual.json() as {deviceId:string};
  assert.equal((await f.call("revoke-device",operator,{deviceId})).status,200);
  assert.equal((await f.call(redeemRoute,b.invitation,await proof(other,b.invitation))).status,403);
  assert.equal(f.devices(),0);
  f.tick(60_000);const c=await f.issue(key);f.tick(DEVICE_INVITE_TTL_MS);
  assert.equal((await f.call(redeemRoute,c.invitation,await proof(key,c.invitation))).status,403);
  await f.start().alarm();assert.ok(f.ledger());f.tick(DEVICE_INVITE_RETENTION_MS);await f.start().alarm();
  assert.equal(f.ledger(),undefined);assert.equal(f.storage.alarmTime,null);
  f.storage.data.set(DEVICE_INVITE_KEY,{schemaVersion:2,invites:[]});
  assert.equal((await f.call(issueRoute,operator,{fingerprint:key.identity.fingerprint})).status,503);
});

test("consume and enrollment commit atomically; rollback and concurrent revoke fail closed",async()=>{
  const f=fixture(),key=await generateDeviceProofIdentity(),a=await f.issue(key),body=await proof(key,a.invitation);
  f.storage.fail=(key,value)=>key===DEVICE_INVITE_KEY&&JSON.stringify(value).includes('"status":"consumed"');
  const failed=await f.call(redeemRoute,a.invitation,body);
  assert.equal(failed.status,503);assert.doesNotMatch(await failed.text(),/private|uapi1_/);
  assert.equal(f.devices(),0);assert.equal(f.ledger()!.invites[0].status,"active");assert.equal(f.ledger()!.invites[0].attempts,1);
  f.storage.fail=undefined;
  f.restart();
  assert.equal((await f.call(redeemRoute,a.invitation,body)).status,201);
  const next=await generateDeviceProofIdentity(),b=await f.issue(next),body2=await proof(next,b.invitation);
  const original=f.storage.transaction.bind(f.storage);let hit=false;
  f.storage.transaction=async work=>{
    const result=await original(work);
    if(!hit&&f.ledger()?.invites.at(-1)?.attempts===1){
      hit=true;
      // Simulate an intervening authorized operator transaction/other instance.
      await original(async tx=>{
        const ledger=(await tx.get<DeviceInvites>(DEVICE_INVITE_KEY))!;
        ledger.invites.at(-1)!.status="revoked";await tx.put(DEVICE_INVITE_KEY,ledger);
      });
    }
    return result;
  };
  assert.equal((await f.call(redeemRoute,b.invitation,body2)).status,403);
  assert.equal(f.devices(),1);
  f.tick(APPROVAL_MS);await f.start().alarm();assert.equal(f.devices(),0);
});

test("rolling invite issue quota retains consumed/revoked/expired accounting across restart and caps storage",async()=>{
  const f=fixture();
  for(let hour=0;hour<4;hour++){
    for(let minute=0;minute<3;minute++){
      for(let j=0;j<2;j++){const key=await generateDeviceProofIdentity(),a=await f.issue(key);assert.equal((await f.call(revokeRoute,operator,{invitation:a.invitation})).status,200);}
      let key=await generateDeviceProofIdentity();assert.equal((await f.call(issueRoute,operator,{fingerprint:key.identity.fingerprint})).status,429);
      f.tick(60_000);f.restart();
    }
    const key=await generateDeviceProofIdentity();assert.equal((await f.call(issueRoute,operator,{fingerprint:key.identity.fingerprint})).status,429);
    f.tick(60*60_000);
  }
  const key=await generateDeviceProofIdentity();assert.equal(f.ledger()!.invites.length,24);
  assert.equal((await f.call(issueRoute,operator,{fingerprint:key.identity.fingerprint})).status,429);
  f.tick(DEVICE_INVITE_RETENTION_MS);await f.start().alarm();assert.equal(f.ledger(),undefined);
  await f.issue(key);
});

test("existing eight-device cap is rechecked at final enrollment even after prior invite authorization",async()=>{
  const f=fixture(),candidate=await generateDeviceProofIdentity(),inv=await f.issue(candidate);
  for(let i=0;i<8;i++){
    const k=await generateDeviceProofIdentity();assert.equal((await f.call("enroll-device",operator,k.identity)).status,201);
  }
  assert.equal((await f.call(redeemRoute,inv.invitation,await proof(candidate,inv.invitation))).status,429);
  assert.equal(f.devices(),8);assert.equal(f.ledger()!.invites[0].status,"active");
  const other=await generateDeviceProofIdentity();
  assert.equal((await f.call(issueRoute,operator,{fingerprint:other.identity.fingerprint})).status,429);
});

test("invite request JSON rejects duplicate decoded keys, nesting and malformed text before state writes", async()=>{
  const f=fixture(),key=await generateDeviceProofIdentity(),fp=key.identity.fingerprint;
  const call=(route:string,bearer:string,body:string)=>f.start().fetch(new Request(base+route,{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+bearer},body}));
  const quote=JSON.stringify(fp);
  for(const body of ['{"fingerprint":'+quote+',"fingerprint":'+quote+'}',
    '{"fingerprint":'+quote+',"\\u0066ingerprint":'+quote+'}', '{"fingerprint":['+quote+']}', '{"fingerprint":{"value":'+quote+'}}',
    '{"fingerprint":'+quote+',}', '[]']){
    assert.equal((await call(issueRoute,operator,body)).status,400);assert.equal(f.storage.transactions,0);
  }
  const invitation=(await f.issue(key)).invitation,selected=await proof(key,invitation),baseline=f.storage.transactions;
  const duplicate=JSON.stringify(selected).slice(0,-1)+',"\\u0073ignature":'+JSON.stringify(selected.signature)+'}';
  assert.equal((await call(redeemRoute,invitation,duplicate)).status,400);
  assert.equal((await call(revokeRoute,operator,'{"invitation":'+JSON.stringify(invitation)+',"\\u0069nvitation":'+JSON.stringify(invitation)+'}')).status,400);
  assert.equal(f.storage.transactions,baseline);assert.equal(f.devices(),0);
  assert.equal((await f.call(redeemRoute,invitation,selected)).status,201);
});
