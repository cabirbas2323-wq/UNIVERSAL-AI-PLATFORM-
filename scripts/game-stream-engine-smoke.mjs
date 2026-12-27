import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createSocket } from "node:dgram";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readLocalGameLines } from "../dist/adapters/game-stream/engine-lines.js";
import { createLocalGameStream } from "../dist/adapters/game-stream/local.js";
import { createGamePublisher, godotGameSample, legacyGameSample } from "../dist/adapters/game-stream/publisher.js";
import { StructuralContextSession } from "../dist/environment/context.js";

const integrations = fileURLToPath(new URL("../integrations/", import.meta.url));
const scratch = await mkdtemp(join(tmpdir(), "uap-game-engines-"));
const safeEnv = Object.fromEntries(["PATH", "LANG", "LC_ALL", "LD_LIBRARY_PATH", "SYSTEMROOT", "WINDIR"]
  .flatMap(key => typeof process.env[key] === "string" ? [[key, process.env[key]]] : []));
const env = { ...safeEnv, HOME: scratch, USERPROFILE: scratch, XDG_DATA_HOME: join(scratch, "data"),
  XDG_CACHE_HOME: join(scratch, "cache"), XDG_CONFIG_HOME: join(scratch, "config") };

function approvedExecutable(variable, fallback) {
  const value = process.env[variable] ?? fallback;
  if (value !== fallback && !isAbsolute(value)) throw new Error(variable + " must be an absolute trusted path");
  return value;
}

async function runSource(binary, args, scope, prefix, parse, processEnv = env, gameCwd = scratch) {
  const child = spawn(binary, args, { cwd: gameCwd, env: processEnv, stdio: ["ignore", "pipe", "pipe"], timeout: 12_000 });
  const completed = once(child, "close");
  // Attach an early handler so spawn failures are surfaced by awaiting completed.
  completed.catch(() => {});
  let stderr = "";
  child.stderr.on("data", chunk => {
    if (stderr.length < 32_000) stderr += chunk.toString("utf8").slice(0, 32_000 - stderr.length);
  });
  const stream = createLocalGameStream({ scope, canPublish: () => true, canShareEntity: () => true,
    canObserve: actor => actor === "fixture-agent" });
  const publisher = createGamePublisher(scope, stream.attach());
  const context = new StructuralContextSession({ environmentId: scope.environmentId, adapterId: stream.adapter.descriptor.adapterId });
  const samples = [];
  try {
    for await (const line of readLocalGameLines(child.stdout, prefix)) {
      assert.ok(samples.length < 16, "fixture emitted too many frames");
      assert.doesNotMatch(line, /private_(player|input)|fixture-private/);
      assert.ok(publisher.publish(parse(line, scope)));
      const observation = await stream.adapter.observe({ environmentId: scope.environmentId, requestedBy: "fixture-agent" });
      samples.push({ observation, update: context.accept(observation) });
    }
    const [code, signal] = await completed;
    assert.equal(code, 0, `engine exit ${signal}: ${stderr}`);
    assert.doesNotMatch(stderr, /SCRIPT ERROR|Parse Error|ERROR\[/);
    return samples;
  } finally {
    stream.close();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await completed.catch(() => {});
  }
}

async function godot() {
  for (const three of [false, true]) {
    const scope = {
      environmentId: three ? "godot-3d-demo" : "godot-demo", instanceId: "world-1",
      frame: three ? { id: "world-3d", basis: "right_handed_y_up", unit: "world" }
        : { id: "world-2d", basis: "x_right_y_down", unit: "world", width: 100, height: 100 },
    };
    const project = join(integrations, "godot");
    const samples = await runSource(approvedExecutable("GODOT_EXECUTABLE", "godot"),
      ["--headless", "--path", project, "--script", three ? "res://demo/fixture_3d.gd" : "res://demo/fixture.gd"],
      scope, three ? "UAP_GAME_V2 " : "UAP_GAME_V1 ", godotGameSample);
    assert.equal(samples.length, 7);
    for (const [index, kind] of [[1, "entity_moved"], [2, "collision_reported"], [3, "game_paused"], [5, "game_resumed"]]) {
      assert.deepEqual(samples[index].update.eventSummary.counts, [{ kind, count: 1 }]);
    }
    assert.equal(samples[0].observation.frames.length, three ? 0 : 1);
    const player = observation => observation.elements.find(element => element.role === "player");
    const geometry = sample => three ? player(sample.observation).worldGeometry3D.bounds.z : player(sample.observation).bounds.x;
    assert.ok(geometry(samples[1]) > geometry(samples[0]));
    assert.ok(samples[6].update.delta.changes.some(change => change.kind === "no_longer_observed"));
    console.log(`PASS real Godot ${three ? "3D" : "2D"}: 7 samples, process pipe, permissions, geometry, movement, collision, pause/resume and removed-node coverage`);
  }
}

async function luanti() {
  const portReservation = createSocket("udp4");
  portReservation.bind(0, "127.0.0.1");
  await once(portReservation, "listening");
  const port = portReservation.address().port;
  await new Promise(resolve => portReservation.close(resolve));
  const game = join(scratch, "games", "uap_fixture");
  const config = join(scratch, "luanti.conf");
  await cp(join(integrations, "luanti", "fixture"), game, { recursive: true });
  await cp(join(integrations, "luanti", "publisher.lua"), join(game, "mods", "uap_fixture", "publisher.lua"));
  await writeFile(config, "bind_address = 127.0.0.1\nserver_announce = false\nenable_ipv6 = false\nmg_name = singlenode\n");
  const scope = {
    environmentId: "luanti-demo", instanceId: "fixture-world",
    frame: { id: "luanti-world", basis: "right_handed_y_up", unit: "node" },
  };
  const prefix = "UAP_LUANTI_V1 ";
  const samples = await runSource(approvedExecutable("LUANTI_EXECUTABLE", "luantiserver"),
    ["--gameid", "uap_fixture", "--world", join(scratch, "world"), "--config", config,
      "--port", String(port), "--logfile", "", "--color", "never"],
    scope, prefix, (line, binding) => legacyGameSample(JSON.parse(line.slice(prefix.length)), binding),
    { ...env, MINETEST_GAME_PATH: join(scratch, "games"), MINETEST_USER_PATH: scratch },
    process.env.LUANTI_SHARED_CWD ?? scratch);
  assert.equal(samples.length, 3);
  const bounds = index => samples[index].observation.elements[0].worldGeometry3D.bounds;
  assert.deepEqual(bounds(0), { x: 1.5, y: 3, z: -6.75, width: 1, height: 2, depth: 1 });
  assert.equal(bounds(1).z, -9.75);
  assert.deepEqual(samples[1].update.eventSummary.counts, [{ kind: "entity_moved", count: 1 }]);
  assert.equal(samples[2].observation.elements.length, 0);
  assert.ok(samples[2].update.delta.changes.some(change => change.kind === "no_longer_observed"));
  console.log("PASS real Luanti: 3 samples, reflected collision box, movement, private entity excluded and removed-object coverage");
}

try {
  const choices = process.argv.slice(2);
  if (choices.some(name => name !== "godot" && name !== "luanti")) throw new Error("Expected godot and/or luanti");
  if (!choices.length || choices.includes("godot")) await godot();
  if (!choices.length || choices.includes("luanti")) await luanti();
} finally {
  await rm(scratch, { recursive: true, force: true });
}
