// Public package self-resolution after build. No external I/O or user credentials.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { LocalRoomClient, createStructuralContextClient, guideStructuralContext, createPluginDescriptorRegistry } from "universal-ai-platform/sdk";
import { HostApplicationAdapter, GameStateAdapter, StructuralContextSession, AdapterRegistry, CoordinateFrame, CoordinateSpace,
  verifyStructuralAction, runVerifiedStructuralAction, createLocalGameStream, createGamePublisher } from "universal-ai-platform/environment-sdk";
import { createBrowserOwnerPeerRoom, joinBrowserGuestPeerRoom, createBrowserOwnerPeerGroup, peerRtcConfig, readSelectedPeerIcePath }
  from "universal-ai-platform/peer-sdk";
assert.equal(typeof LocalRoomClient,"function");
const plugins=createPluginDescriptorRegistry();
assert.equal(plugins.reader.catalog().catalogRevision,0);
assert.equal(plugins.reader.catalog().permissionsGranted,false);
assert.equal(typeof plugins.reader.recommend,"function");
for (const api of [createBrowserOwnerPeerRoom, joinBrowserGuestPeerRoom, createBrowserOwnerPeerGroup, peerRtcConfig, readSelectedPeerIcePath]) assert.equal(typeof api,"function");
assert.deepEqual(peerRtcConfig(),{iceServers:[],iceCandidatePoolSize:0});
for(const api of [createStructuralContextClient,guideStructuralContext,HostApplicationAdapter,GameStateAdapter,
  StructuralContextSession,AdapterRegistry,CoordinateFrame,verifyStructuralAction,runVerifiedStructuralAction,
  createLocalGameStream,createGamePublisher])assert.equal(typeof api,"function");
assert.equal(CoordinateSpace.GAME_WORLD,"game_world");
const contextClient=createStructuralContextClient({origin:"http://127.0.0.1:1",auth:{kind:"development",actorId:"fixture"}});
assert.equal(typeof contextClient.watch,"function"); // construction makes no HTTP request
for(const file of [new URL("../dist/sdk/index.d.ts",import.meta.url),new URL("../dist/environment/sdk.d.ts",import.meta.url),new URL("../dist/collaboration/peer-sdk.d.ts",import.meta.url)])assert.ok(existsSync(file));
console.log("PASS local AI, host environment and browser peer SDK public subpath exports with TypeScript declarations");
