// Public package self-resolution after build. No external I/O or user credentials.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { LocalRoomClient, createStructuralContextClient, guideStructuralContext } from "universal-ai-platform/sdk";
import { HostApplicationAdapter, GameStateAdapter, StructuralContextSession, AdapterRegistry, CoordinateFrame, CoordinateSpace,
  verifyStructuralAction, runVerifiedStructuralAction, createLocalGameStream, createGamePublisher } from "universal-ai-platform/environment-sdk";
assert.equal(typeof LocalRoomClient,"function");
for(const api of [createStructuralContextClient,guideStructuralContext,HostApplicationAdapter,GameStateAdapter,
  StructuralContextSession,AdapterRegistry,CoordinateFrame,verifyStructuralAction,runVerifiedStructuralAction,
  createLocalGameStream,createGamePublisher])assert.equal(typeof api,"function");
assert.equal(CoordinateSpace.GAME_WORLD,"game_world");
for(const file of [new URL("../dist/sdk/index.d.ts",import.meta.url),new URL("../dist/environment/sdk.d.ts",import.meta.url)])assert.ok(existsSync(file));
console.log("PASS local AI SDK and host environment SDK public subpath exports with TypeScript declarations");
