import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createPluginDescriptorRegistry, type PluginDescriptorInput, type PluginMetadataOnly,
  type PluginRecommendationOptions, type PluginDescriptorReader,
} from "../sdk/index.js";
import { recommendRoomTemplates } from "../platform/room-recommendations.js";
import { PlatformError } from "../platform/models.js";

const status = (code: number) => (error: unknown) => error instanceof PlatformError && error.statusCode === code;
const noEffects = (value: PluginMetadataOnly) => assert.deepEqual(
  [value.verified, value.permissionsGranted, value.resourcesBound, value.agentSessionsCreated, value.roomsCreated, value.toolsExecuted],
  [false, false, false, false, false, false]
);
const descriptor = (pluginId: string, tools: PluginDescriptorInput["tools"] = [], resources?: readonly string[]): PluginDescriptorInput =>
  ({ pluginId, tools, resources });
const tool = (toolId: string, capabilities: readonly string[] = []) => ({ toolId, capabilities });

test("generic metadata reuses room recommendations with declared video/research hints and separate permission review", () => {
  const host = createPluginDescriptorRegistry();
  const reader: PluginDescriptorReader = host.reader;
  assert.deepEqual(Object.keys(reader).sort(), ["catalog","recommend"]);
  assert.deepEqual(reader.catalog().plugins, []);
  assert.equal(reader.catalog().catalogRevision, 0);
  noEffects(reader.catalog());
  assert.equal(host.register(descriptor("video-editor", [
    tool("preview", ["video.preview","media.inspect"]),
    tool("edit", ["video.edit","vendor.special","video.render"]),
    tool("render-name-only"), // names never imply a capability
  ], ["media-files","editing-brief","vendor-resource"]),0), 1);
  assert.equal(host.register(descriptor("research", [
    tool("search", ["web.search","document.read","citation.verify"]),
    tool("maybe-read", ["document.read","vendor.unknown"]),
  ], ["research-question"]),1), 2);

  const catalog = reader.catalog();
  assert.deepEqual(catalog.plugins.map(plugin=>plugin.pluginId), ["research","video-editor"]);
  assert.equal(catalog.catalogRevision, 2);
  const plan = reader.recommend({ expectedCatalogRevision:2 });
  assert.equal(plan.catalogRevision, 2);
  assert.equal(plan.source,"host-declared-plugin-metadata");
  noEffects(catalog);
  noEffects(plan);
  assert.ok(plan.recommendations.some(item=>item.templateId==="video-editing"&&item.matchedCapabilityCount===4));
  assert.ok(plan.recommendations.some(item=>item.templateId==="research"&&item.matchedCapabilityCount===3));
  assert.deepEqual(plan.unknownDeclaredResources, ["vendor-resource"]);
  assert.deepEqual(plan.unknownDeclaredCapabilities, ["vendor.special","vendor.unknown"]);
  assert.equal(plan.unclassifiedToolCount,1);
  const find = (pluginId:string,toolId:string) => plan.permissionReview.find(entry=>entry.pluginId===pluginId&&entry.toolId===toolId)!;
  assert.equal(find("video-editor","edit").effectHint,"possible_write_or_execution");
  assert.equal(find("video-editor","preview").effectHint,"read_like_unverified");
  assert.equal(find("video-editor","render-name-only").effectHint,"unknown");
  assert.equal(find("research","maybe-read").effectHint,"unknown");
  assert.ok(plan.permissionReview.every(entry=>entry.requiresSeparateAuthorization&&entry.verified===false));
  assert.ok(plan.candidates.every(entry=>entry.source==="host-declaration"&&entry.verified===false));
  assert.ok(plan.candidates.every(entry=>entry.supportedByRoomCatalog===!entry.capability.startsWith("vendor.")));

  // Proposals use the exact generic recommender; no second planner/ranking.
  const same = recommendRoomTemplates({
    tools: catalog.plugins.flatMap(plugin=>plugin.tools.map(tool=>({
      toolId:"plugin."+plugin.pluginId+"."+tool.toolId, capabilities:tool.capabilities,
    }))),
    resources: plan.declaredResources,
  });
  assert.deepEqual(plan.recommendations,same.recommendations);
  assert.deepEqual(plan.unknownDeclaredCapabilities,same.unmatchedDeclaredCapabilities);
  const video = reader.recommend({pluginIds:["video-editor"],expectedCatalogRevision:2});
  assert.ok(video.candidates.every(entry=>entry.pluginId==="video-editor"));
  assert.deepEqual(video.unknownDeclaredCapabilities,["vendor.special"]);
  assert.ok(video.recommendations.every(item=>item.templateId!=="research"));
  assert.deepEqual(reader.recommend({pluginIds:[]}).recommendations,[]);
  assert.throws(()=>reader.recommend({pluginIds:["absent"]}),status(404));
  assert.equal(reader.catalog().catalogRevision,2); // reads are side-effect free
});

test("registration and returned snapshots are detached, deeply immutable and scoped to one host", () => {
  const host = createPluginDescriptorRegistry(), other = createPluginDescriptorRegistry();
  const input = {pluginId:"sample", tools:[{toolId:"review",capabilities:["diff.review"]}],resources:["repository"]};
  assert.equal(host.register(input),1);
  input.pluginId="changed";
  input.tools[0].toolId="new";
  input.tools[0].capabilities.push("repository.write");
  input.resources.push("media-files");
  const catalog = host.reader.catalog();
  const plan = host.reader.recommend();
  assert.equal(catalog.plugins[0].pluginId,"sample");
  assert.deepEqual(catalog.plugins[0].tools,[{toolId:"review",capabilities:["diff.review"]}]);
  assert.deepEqual(catalog.plugins[0].resources,["repository"]);
  assert.notEqual(host.reader.catalog().plugins[0],catalog.plugins[0]);
  assert.ok(Object.isFrozen(host)&&Object.isFrozen(host.reader)&&Object.isFrozen(catalog)&&Object.isFrozen(catalog.plugins[0].tools[0].capabilities));
  assert.ok(Object.isFrozen(plan)&&Object.isFrozen(plan.candidates[0])&&Object.isFrozen(plan.permissionReview[0].capabilities));
  assert.ok(Object.isFrozen(plan.recommendations[0].matches[0].declaredToolIds));
  assert.throws(()=>(catalog.plugins[0].tools[0].capabilities as string[]).push("image.edit"),TypeError);
  assert.throws(()=>(plan.permissionReview[0] as any).requiresSeparateAuthorization=false,TypeError);
  assert.throws(()=>(plan.recommendations[0].matches[0].declaredToolIds as string[]).push("forged"),TypeError);
  assert.deepEqual(host.reader.recommend(),plan);
  assert.equal(other.reader.catalog().catalogRevision,0);
  assert.deepEqual(other.reader.catalog().plugins,[]);
});

test("explicit revision fences prevent stale mutation/recommendation; duplicates do not overwrite", () => {
  const host = createPluginDescriptorRegistry();
  const input = descriptor("original",[tool("same",["media.read"])]);
  const r1 = host.register(input,0);
  assert.equal(r1,1);
  assert.throws(()=>host.register(input,1),status(409));
  assert.throws(()=>host.register(descriptor("other"),0),status(409));
  assert.throws(()=>host.unregister("original",0),status(409));
  assert.throws(()=>host.unregister("missing",1),status(404));
  assert.throws(()=>host.reader.recommend({expectedCatalogRevision:0}),status(409));
  for(const invalid of [-1,Infinity,NaN,1.25,Number.MAX_SAFE_INTEGER+1]) {
    assert.throws(()=>host.unregister("original",invalid),status(400));
    assert.throws(()=>host.reader.recommend({expectedCatalogRevision:invalid}),status(400));
  }
  assert.equal(host.reader.catalog().catalogRevision,1);
  assert.equal(host.unregister("original",1),2);
  assert.throws(()=>host.reader.recommend({expectedCatalogRevision:1}),status(409));
  assert.deepEqual(host.reader.recommend().recommendations,[]);
  assert.equal(host.register(descriptor("original",[tool("same",["video.render"])]),2),3);
  const plan = host.reader.recommend({expectedCatalogRevision:3});
  assert.deepEqual(plan.candidates.map(entry=>entry.capability),["video.render"]);
  assert.equal(plan.permissionReview[0].effectHint,"possible_write_or_execution");
  noEffects(plan);
});

test("metadata validation rejects executable/path/schemas/credentials, malformed/wildcard aliases and non-data input without executing getters", () => {
  const host=createPluginDescriptorRegistry();
  const reject=(value:unknown)=>assert.throws(()=>host.register(value as PluginDescriptorInput),error=>
    error instanceof PlatformError && error.statusCode===400 && error.message==="Invalid plugin descriptor metadata.");
  const aliases=["a/b","../x","a:b","a.b","C:\\x","https://x","*","A"," a","a ","a\n","", "x".repeat(49)];
  for(const alias of aliases){
    reject(descriptor(alias));
    reject(descriptor("valid",[tool(alias)]));
  }
  for(const cap of ["*","media.*","read_media","a","MEDIA.read","media.read\n","media.read ","media..read","media.read/secret"]) {
    reject(descriptor("valid",[tool("x",[cap])]));
  }
  for(const resource of ["/private/file","some.path","*","credentials:secret","media-files\n",""]) {
    reject(descriptor("valid",[],[resource]));
  }
  for(const value of [null,{},[],{pluginId:"valid",tools:"wrong"},
    {...descriptor("valid"),command:"secret"},
    {...descriptor("valid"),credentials:{token:"secret"}},
    {...descriptor("valid"),resourcePath:"/secret"},
    {...descriptor("valid"),tools:[{...tool("x"),inputSchema:{secret:"value"}}]},
    {...descriptor("valid"),tools:[{...tool("x"),description:"secret"}]},
    descriptor("valid",[tool("duplicate"),tool("duplicate")]),
    descriptor("valid",[tool("x",["media.read","media.read"])]),
    descriptor("valid",[],["repository","repository"]),
    descriptor("valid",new Array(2)),
  ])reject(value);

  let accessed=0;
  const getter=Object.defineProperty({pluginId:"valid"},"tools",{enumerable:true,get(){accessed++;return [];}});
  const arr=[tool("x")];
  Object.defineProperty(arr,"0",{enumerable:true,get(){accessed++;return tool("x");}});
  const proxy=new Proxy(descriptor("valid"),{get(){accessed++;throw new Error("trap");},ownKeys(){accessed++;throw new Error("trap");}});
  const symbolObject={...descriptor("valid"),[Symbol("secret")]:"private"};
  const extras=Object.assign([tool("x")],{extra:"secret"});
  reject(getter);
  reject(descriptor("valid",arr));
  reject(proxy);
  reject(symbolObject);
  reject(descriptor("valid",extras));
  assert.throws(()=>host.reader.recommend({pluginIds:arr as any}),status(400));
  assert.throws(()=>host.reader.recommend({get pluginIds(){accessed++;return [];}}),status(400));
  assert.throws(()=>host.reader.recommend({pluginIds:["x","x"]}),status(400));
  assert.throws(()=>host.reader.recommend({credentials:"secret"} as PluginRecommendationOptions),status(400));
  assert.equal(accessed,0);
  assert.equal(host.reader.catalog().catalogRevision,0);
  assert.deepEqual(host.reader.catalog().plugins,[]);
});

test("registry bounds reject whole registrations, namespaces aliases without collisions, and capacity is reclaimable", () => {
  const host=createPluginDescriptorRegistry();
  assert.throws(()=>host.register(descriptor("oversized",Array.from({length:33},(_,i)=>tool("t"+i)))),status(400));
  assert.throws(()=>host.register(descriptor("oversized",[tool("x",Array.from({length:33},(_,i)=>"custom.cap"+i))])),status(400));
  assert.throws(()=>host.register(descriptor("oversized",[],Array.from({length:65},(_,i)=>"resource-"+i))),status(400));
  // Same local alias is permitted in independent plugin namespaces.
  for(let i=0;i<4;i++) {
    host.register(descriptor("plugin-"+i,Array.from({length:32},(_,j)=>tool("t"+j,["repository.read"]))));
  }
  assert.equal(host.reader.recommend().permissionReview.length,128);
  const ids=host.reader.recommend().candidates.map(entry=>entry.evidenceToolId);
  assert.equal(new Set(ids).size,128);
  assert.throws(()=>host.register(descriptor("overflow",[tool("t0")]),4),status(429));
  assert.equal(host.reader.catalog().catalogRevision,4);
  host.unregister("plugin-0",4);
  assert.equal(host.register(descriptor("x".repeat(48),[tool("y".repeat(48),["media.inspect"])]),5),6);
  assert.ok(host.reader.recommend().candidates.every(entry=>entry.evidenceToolId.length<=128));

  const plugins=createPluginDescriptorRegistry();
  for(let i=0;i<32;i++)plugins.register(descriptor("p"+i));
  assert.throws(()=>plugins.register(descriptor("p32")),status(429));
  assert.equal(plugins.reader.catalog().plugins.length,32);
  assert.equal(plugins.reader.catalog().catalogRevision,32);

  const resources=createPluginDescriptorRegistry();
  resources.register(descriptor("r1",[],Array.from({length:64},(_,i)=>"resource-"+i)));
  resources.register(descriptor("r2",[],["resource-0"])); // union, not duplicate slot
  assert.throws(()=>resources.register(descriptor("r3",[],["resource-new"])),status(429));
  assert.equal(resources.reader.catalog().catalogRevision,2);
  assert.equal(resources.reader.recommend().unknownDeclaredResources.length,64);
  assert.equal(resources.reader.recommend().declaredResources.length,64);
  resources.unregister("r1",2);
  assert.equal(resources.register(descriptor("r3",[],["resource-new"]),3),4);
});
