import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import {
 createPluginDescriptorRegistry, parsePluginDescriptorManifest, MAX_PLUGIN_MANIFEST_BYTES,
 type PluginMetadataOnly, type PluginDescriptorInput, type PluginManifestRegistrationOptions,
} from "../sdk/index.js";
import { PlatformError } from "../platform/models.js";

const descriptor:PluginDescriptorInput={pluginId:"video-editor",tools:[
 {toolId:"render",capabilities:["video.render","vendor.experimental"]},
 {toolId:"read",capabilities:["media.read","media.inspect"]},
],resources:["media-files","editing-brief"]};
const envelope=(value:unknown=descriptor)=>({format:"uap-plugin-descriptor",schemaVersion:1,descriptor:value});
const bytes=(value:unknown=envelope())=>Buffer.from(JSON.stringify(value),"utf8");
const hash=(value:Uint8Array)=>createHash("sha256").update(value).digest("hex");
const status=(code:number)=>(error:unknown)=>error instanceof PlatformError&&error.statusCode===code&&!String(error).includes("PRIVATE_FIXTURE");
const invalidManifest=(error:unknown)=>error instanceof PlatformError&&error.statusCode===400&&error.message==="Invalid plugin descriptor manifest.";
const noEffects=(value:PluginMetadataOnly)=>assert.deepEqual([value.verified,value.permissionsGranted,value.resourcesBound,value.agentSessionsCreated,value.roomsCreated,value.toolsExecuted],[false,false,false,false,false,false]);
const reviewOptions=(value:Uint8Array,revision:number):PluginManifestRegistrationOptions=>({expectedManifestSha256:hash(value),expectedCatalogRevision:revision});

test("explicit manifest byte review returns exact hash, canonical frozen declarations and no side effects; reviewed import uses existing recommender",()=>{
 const host=createPluginDescriptorRegistry(),input=bytes(),view=parsePluginDescriptorManifest(input);
 assert.equal(view.source,"explicit-host-provided-manifest");assert.equal(view.format,"uap-plugin-descriptor");assert.equal(view.schemaVersion,1);
 assert.equal(view.manifestSha256,hash(input));assert.equal(view.manifestSizeBytes,input.length);noEffects(view);
 assert.deepEqual(view.descriptor,{pluginId:"video-editor",resources:["editing-brief","media-files"],tools:[
  {toolId:"read",capabilities:["media.inspect","media.read"]},{toolId:"render",capabilities:["vendor.experimental","video.render"]},
 ]});
 assert.ok(Object.isFrozen(view)&&Object.isFrozen(view.descriptor)&&Object.isFrozen(view.descriptor.tools[0].capabilities));
 assert.deepEqual(host.reader.catalog().plugins,[]);assert.equal(host.reader.catalog().catalogRevision,0);
 const container=Buffer.concat([Buffer.from("PRIVATE_FIXTURE"),input,Buffer.from("PRIVATE_FIXTURE")]);
 const subarray=container.subarray(15,15+input.length);
 assert.deepEqual(parsePluginDescriptorManifest(subarray),view); // exact view, not backing buffer
 const receipt=host.registerManifest(input,{expectedCatalogRevision:0,expectedManifestSha256:view.manifestSha256});
 assert.deepEqual(receipt,{source:view.source,format:view.format,schemaVersion:1,manifestSha256:view.manifestSha256,
  manifestSizeBytes:input.length,pluginId:"video-editor",previousCatalogRevision:0,catalogRevision:1,
  verified:false,permissionsGranted:false,resourcesBound:false,agentSessionsCreated:false,roomsCreated:false,toolsExecuted:false});
 assert.ok(Object.isFrozen(receipt));noEffects(receipt);
 assert.deepEqual(Object.keys(host.reader).sort(),["catalog","recommend"]);
 assert.deepEqual(host.reader.catalog().plugins,[view.descriptor]);
 const recommended=host.reader.recommend({expectedCatalogRevision:1,pluginIds:["video-editor"]});noEffects(recommended);
 assert.ok(recommended.recommendations.some(item=>item.templateId==="video-editing"));
 assert.ok(recommended.permissionReview.every(item=>item.requiresSeparateAuthorization&&item.verified===false));
 assert.deepEqual(recommended.unknownDeclaredCapabilities,["vendor.experimental"]);
 input.fill(0);assert.deepEqual(host.reader.catalog().plugins,[view.descriptor]);assert.equal(receipt.manifestSha256,view.manifestSha256);
});

test("strict UTF-8, JSON duplicate decoded keys and version/schema whitelist fail without raw data echo or prototype pollution",()=>{
 const good=bytes().toString("utf8");
 const rawInvalid=[
  "",good+" trailing",good.replace('"schemaVersion":1','"schemaVersion":2'),good.replace('"schemaVersion":1','"schemaVersion":"1"'),
  good.replace('"format":"uap-plugin-descriptor"','"format":"package-json"'),good.replace('"format":','"format":"wrong","format":'),
  good.replace('"pluginId":"video-editor"','"pluginId":"wrong","\\u0070luginId":"video-editor"'),
  good.replace('"toolId":"render"','"toolId":"wrong","toolId":"render"'),
  good.replace('"capabilities":','"capabilities":[],"capabilities":'),
  good.replace('"resources":','"resources":[],"resources":'),
  good.replace('"descriptor":','"descriptor":{},"descriptor":'),
  good.replace('"descriptor":','"__proto__":{"polluted":true},"descriptor":'),
  good.replace('"pluginId":','"constructor":{"prototype":{"polluted":true}},"pluginId":'),
  good.replace('"pluginId":','"command":"PRIVATE_FIXTURE","pluginId":'),
  good.replace('"pluginId":','"token":"PRIVATE_FIXTURE","pluginId":'),
  good.replace('"toolId":','"path":"PRIVATE_FIXTURE","toolId":'),
  good.replace('"toolId":','"inputSchema":{"PRIVATE_FIXTURE":true},"toolId":'),
  good.replace('"pluginId":"video-editor"','"pluginId":"https://PRIVATE_FIXTURE"'),
  good.replace('"media.read"','"media.inspect"'),
  "[".repeat(33)+"0"+"]".repeat(33),
 ];
 const host=createPluginDescriptorRegistry();
 for(const raw of rawInvalid){
  const input=Buffer.from(raw);
  assert.throws(()=>parsePluginDescriptorManifest(input),invalidManifest);
  assert.throws(()=>host.registerManifest(input,reviewOptions(input,0)),invalidManifest);
 }
 for(const input of [
  Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),bytes()]),
  Buffer.concat([Buffer.from([0xff,0xfe]),bytes()]),
  Buffer.from([0xc0,0xaf]),Buffer.from([0xed,0xa0,0x80]),
  bytes({...envelope(),verified:true}),bytes({...envelope(),path:"PRIVATE_FIXTURE"}),
  bytes(envelope({...descriptor,resources:["x","x"]})),bytes(envelope({...descriptor,tools:[descriptor.tools[0],descriptor.tools[0]]})),
  bytes(envelope({...descriptor,tools:[{toolId:"x",capabilities:["*"]}]})),
 ]){
  assert.throws(()=>parsePluginDescriptorManifest(input),invalidManifest);
  assert.throws(()=>host.registerManifest(input,reviewOptions(input,0)),invalidManifest);
 }
 assert.equal((Object.prototype as Record<string,unknown>).polluted,undefined);
 assert.deepEqual(host.reader.catalog().plugins,[]);assert.equal(host.reader.catalog().catalogRevision,0);
});

test("manifest byte admission is bounded, genuine typed arrays only; no proxies/getters, shared backing or detached views",()=>{
 const input=bytes();
 const exact=Buffer.concat([input,Buffer.alloc(MAX_PLUGIN_MANIFEST_BYTES-input.length,0x20)]);
 assert.equal(parsePluginDescriptorManifest(exact).manifestSizeBytes,MAX_PLUGIN_MANIFEST_BYTES);
 for(const bad of [Buffer.concat([exact,Buffer.from(" ")]),new Uint8Array(),new Uint16Array(4),new DataView(new ArrayBuffer(8)),
  new Uint8Array(new SharedArrayBuffer(input.length)),new (class extends Uint8Array {})(input),"/PRIVATE_FIXTURE",{},null]){
  assert.throws(()=>parsePluginDescriptorManifest(bad as Uint8Array),invalidManifest);
 }
 let accessed=0;
 const proxy=new Proxy(input,{get(){accessed++;throw Error("PRIVATE_FIXTURE");},ownKeys(){accessed++;throw Error("PRIVATE_FIXTURE");}});
 assert.throws(()=>parsePluginDescriptorManifest(proxy),invalidManifest);
 const valid=Uint8Array.from(input);
 Object.defineProperty(valid,"byteLength",{get(){accessed++;throw Error("PRIVATE_FIXTURE");}});
 Object.defineProperty(valid,"buffer",{get(){accessed++;throw Error("PRIVATE_FIXTURE");}});
 assert.equal(parsePluginDescriptorManifest(valid).manifestSha256,hash(input));assert.equal(accessed,0);
 const detached=Uint8Array.from(input);structuredClone(detached.buffer,{transfer:[detached.buffer]});
 assert.throws(()=>parsePluginDescriptorManifest(detached),invalidManifest);
 // Largest compact valid registry descriptor fits the byte envelope.
 const caps=Array.from({length:32},(_,i)=>"a".repeat(31)+"."+"b".repeat(31)+"."+"c".repeat(31)+"."+"d".repeat(29)+String(i).padStart(2,"0"));
 const maxDescriptor={pluginId:"p".repeat(48),tools:Array.from({length:32},(_,i)=>({toolId:"t".repeat(46)+String(i).padStart(2,"0"),capabilities:caps})),resources:Array.from({length:64},(_,i)=>"r".repeat(62)+String(i).padStart(2,"0"))};
 const max=bytes(envelope(maxDescriptor));
 assert.ok(max.length<=MAX_PLUGIN_MANIFEST_BYTES);assert.equal(parsePluginDescriptorManifest(max).descriptor.tools.length,32);
});

test("review fences reject byte changes including whitespace, stale revision and duplicate import without replacing prior declarations",()=>{
 const host=createPluginDescriptorRegistry(),input=bytes(),review=parsePluginDescriptorManifest(input);
 const changed=Buffer.concat([input,Buffer.from(" ")]);
 assert.deepEqual(parsePluginDescriptorManifest(changed).descriptor,review.descriptor);
 assert.notEqual(hash(changed),review.manifestSha256);
 assert.throws(()=>host.registerManifest(changed,reviewOptions(input,0)),status(409));
 const mutable=Buffer.from(input);mutable[mutable.indexOf("video-editor")]=0x61;
 assert.throws(()=>host.registerManifest(mutable,reviewOptions(input,0)),status(409));
 assert.equal(host.reader.catalog().catalogRevision,0);
 host.register({pluginId:"prior",tools:[]},0);
 const before=host.reader.catalog();
 assert.throws(()=>host.registerManifest(input,reviewOptions(input,0)),status(409));
 assert.deepEqual(host.reader.catalog(),before);
 const receipt=host.registerManifest(input,reviewOptions(input,1));assert.equal(receipt.catalogRevision,2);
 const committed=host.reader.catalog();
 assert.throws(()=>host.registerManifest(input,reviewOptions(input,2)),status(409));
 assert.deepEqual(host.reader.catalog(),committed);
 for(const opts of [undefined,null,{}, {expectedCatalogRevision:2},{expectedManifestSha256:hash(input)},
  {expectedCatalogRevision:NaN,expectedManifestSha256:hash(input)},{expectedCatalogRevision:2,expectedManifestSha256:hash(input).toUpperCase()},
  {expectedCatalogRevision:2,expectedManifestSha256:hash(input)+"\n"},{...reviewOptions(input,2),path:"PRIVATE_FIXTURE"}]){
  assert.throws(()=>host.registerManifest(input,opts as PluginManifestRegistrationOptions),status(400));
 }
 let read=0;const unsafe={expectedManifestSha256:hash(input),get expectedCatalogRevision():number{read++;throw Error("PRIVATE_FIXTURE");}};
 assert.throws(()=>host.registerManifest(input,unsafe),status(400));assert.equal(read,0);assert.deepEqual(host.reader.catalog(),committed);
});

test("manifest import obeys existing aggregate registry limits; failed admission leaves revision and unrelated entries intact",()=>{
 const host=createPluginDescriptorRegistry();
 for(let i=0;i<4;i++)host.register({pluginId:"existing-"+i,tools:Array.from({length:32},(_,j)=>({toolId:"t"+j,capabilities:[]}))});
 const data=bytes(),before=host.reader.catalog();
 assert.throws(()=>host.registerManifest(data,reviewOptions(data,4)),status(429));assert.deepEqual(host.reader.catalog(),before);
 assert.equal(host.unregister("existing-0",4),5);
 const receipt=host.registerManifest(data,reviewOptions(data,5));assert.equal(receipt.catalogRevision,6);
 assert.equal(host.reader.catalog().plugins.length,4);assert.ok(host.reader.catalog().plugins.some(d=>d.pluginId==="video-editor"));noEffects(receipt);
});
