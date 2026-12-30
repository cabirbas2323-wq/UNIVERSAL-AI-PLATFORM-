// Public package self-resolution after build. No external I/O or user credentials.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { LocalRoomClient, createStructuralContextClient, guideStructuralContext, createPluginDescriptorRegistry, createAcpProviderPreflight } from "universal-ai-platform/sdk";
import { HostApplicationAdapter, GameStateAdapter, StructuralContextSession, AdapterRegistry, CoordinateFrame, CoordinateSpace,
  verifyStructuralAction, runVerifiedStructuralAction, createLocalGameStream, createGamePublisher,
  GodotViewport2DReader, GodotViewport3DReader, deriveStructuralRelationship, explainStructuralTarget } from "universal-ai-platform/environment-sdk";
import { createBrowserOwnerPeerRoom, joinBrowserGuestPeerRoom, createBrowserOwnerPeerGroup, peerRtcConfig, capturePeerRtcConfig, parseTemporaryTurnExpiryUtc, readSelectedPeerIcePath }
  from "universal-ai-platform/peer-sdk";
assert.equal(typeof LocalRoomClient,"function");
for (const name of ["getAcpModelSelector","getAcpPlanCounts","getLocalProcessResources","listRoomTasks","listRoomReferences","listRoomRepositories","listMessages"]) {
  assert.equal(typeof LocalRoomClient.prototype[name],"function",name+" must be present on public SDK");
} // Method availability only; no API call is made.
for(const api of [GodotViewport2DReader,GodotViewport3DReader,deriveStructuralRelationship,explainStructuralTarget])assert.equal(typeof api,"function");

const plugins=createPluginDescriptorRegistry();
assert.equal(plugins.reader.catalog().catalogRevision,0);
assert.equal(plugins.reader.catalog().permissionsGranted,false);
assert.equal(typeof plugins.reader.recommend,"function");
let candidateCalls = 0;
const providerPreflight = createAcpProviderPreflight({
  metadataBoundary: "host-attested-local-allowlist", platform: "posix",
  authorize: () => true,
  inspectCandidate: candidate => { candidateCalls++; assert.equal(candidate.basename, "codex-acp"); return "present"; },
});
assert.equal(candidateCalls, 0);
const candidate = providerPreflight.check({providerId:"codex"});
assert.equal(candidateCalls, 1);
assert.equal(candidate.candidateStatus, "candidate_present");
assert.equal(candidate.verified, false);
assert.equal(candidate.launchChecked, false);
assert.equal(candidate.authenticationChecked, false);
for (const api of [createBrowserOwnerPeerRoom, joinBrowserGuestPeerRoom, createBrowserOwnerPeerGroup, peerRtcConfig, capturePeerRtcConfig, parseTemporaryTurnExpiryUtc, readSelectedPeerIcePath]) assert.equal(typeof api,"function");
assert.deepEqual(peerRtcConfig(),{iceServers:[],iceCandidatePoolSize:0});
assert.deepEqual(capturePeerRtcConfig(),{rtcConfig:{iceServers:[],iceCandidatePoolSize:0}});
for(const api of [createStructuralContextClient,guideStructuralContext,HostApplicationAdapter,GameStateAdapter,
  StructuralContextSession,AdapterRegistry,CoordinateFrame,verifyStructuralAction,runVerifiedStructuralAction,
  createLocalGameStream,createGamePublisher])assert.equal(typeof api,"function");
assert.equal(CoordinateSpace.GAME_WORLD,"game_world");
const contextClient=createStructuralContextClient({origin:"http://127.0.0.1:1",auth:{kind:"development",actorId:"fixture"}});
assert.equal(typeof contextClient.watch,"function");
assert.equal(typeof contextClient.listLocalTargets,"function"); // construction makes no HTTP request
for(const file of [new URL("../dist/sdk/index.d.ts",import.meta.url),new URL("../dist/environment/sdk.d.ts",import.meta.url),new URL("../dist/collaboration/peer-sdk.d.ts",import.meta.url)])assert.ok(existsSync(file));
console.log("PASS local AI, host environment and browser peer SDK public subpath exports with TypeScript declarations; current model selector, room metadata, local targets, Godot viewport and geometry types accessible");
