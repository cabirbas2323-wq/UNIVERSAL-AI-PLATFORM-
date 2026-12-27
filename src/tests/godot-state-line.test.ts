import assert from "node:assert/strict";
import test from "node:test";
import {GODOT_STATE_PREFIX,parseGodotStateLine} from "../adapters/godot-state-line.js";
import {GameStateAdapter} from "../adapters/game-state.js";

test("Godot transport accepts one bounded prefixed object only",()=>{
  assert.deepEqual(parseGodotStateLine(GODOT_STATE_PREFIX+'{"schemaVersion":1}'),{schemaVersion:1});
  for (const line of ["", "Godot Engine v4.8", GODOT_STATE_PREFIX+"null", GODOT_STATE_PREFIX+"[]",
    GODOT_STATE_PREFIX+"{broken", GODOT_STATE_PREFIX+"{}\n{}", GODOT_STATE_PREFIX+"{}\r",
    GODOT_STATE_PREFIX+JSON.stringify({data:"ö".repeat(140_000)})]){
    assert.throws(()=>parseGodotStateLine(line),/Invalid|Malformed|object/);
  }
});
test("parse success never skips game adapter contract or permission checks",async()=>{
  let reads=0;
  const adapter=new GameStateAdapter({environmentId:"demo",readState:async()=>{reads++;return parseGodotStateLine(GODOT_STATE_PREFIX+'{"schemaVersion":1,"environmentId":"forged"}')},authorize:a=>a==="owner"});
  await assert.rejects(()=>adapter.observe({environmentId:"demo",requestedBy:"guest"}),/authorized/);
  assert.equal(reads,0);
  await assert.rejects(()=>adapter.observe({environmentId:"demo",requestedBy:"owner"}),/contract or scope/);
  assert.equal(reads,1);
});
