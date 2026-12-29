import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createSocket } from "node:dgram";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readLocalGameLines } from "../dist/adapters/game-stream/engine-lines.js";
import { createLocalGameStream } from "../dist/adapters/game-stream/local.js";
import { createGamePublisher, godotGameSample, legacyGameSample } from "../dist/adapters/game-stream/publisher.js";
import { StructuralContextSession } from "../dist/environment/context.js";
import { verifyStructuralAction } from "../dist/environment/action-verification.js";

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

// Only the owned fixture process is observed. Raw output is bounded and used
// solely to recover fixture-recorded action windows; no arbitrary game control.
async function runSource(binary, args, scope, prefix, parse, fixture, processEnv = env, gameCwd = scratch) {
  const child = spawn(binary, args, { cwd: gameCwd, env: processEnv, stdio: ["ignore", "pipe", "pipe"], timeout: 12_000 });
  const completed = once(child, "close");
  // Attach an early handler so spawn failures are surfaced by awaiting completed.
  completed.catch(() => {});
  let stderr = "";
  child.stderr.on("data", chunk => {
    if (stderr.length < 32_000) stderr += chunk.toString("utf8").slice(0, 32_000 - stderr.length);
  });
  const allowed = new Set(fixture.allowedIds);
  const stream = createLocalGameStream({
    scope, canPublish: binding => binding.environmentId === scope.environmentId && binding.instanceId === scope.instanceId,
    canShareEntity: id => allowed.has(id), canObserve: actor => actor === "fixture-agent",
  });
  const port = stream.attach();
  const wire = [];
  const publisher = createGamePublisher(scope, {
    offer(line) {
      const accepted = port.offer(line);
      if (accepted) wire.push(JSON.parse(line)); // inspect only our own fixture's accepted wire frames
      return accepted;
    },
    close: () => port.close(),
  });
  const context = new StructuralContextSession({ environmentId: scope.environmentId, adapterId: stream.adapter.descriptor.adapterId });
  const samples = [];
  const rawOutput = [];
  let rawBytes = 0;
  let selectedId;
  let removedId;
  async function* boundedFixtureOutput() {
    for await (const chunk of child.stdout) {
      rawBytes += chunk.length;
      assert.ok(rawBytes <= 512 * 1024, "fixture stdout limit exceeded");
      rawOutput.push(Buffer.from(chunk));
      yield chunk;
    }
  }
  try {
    for await (const line of readLocalGameLines(boundedFixtureOutput(), prefix)) {
      assert.ok(samples.length < 16, "fixture emitted too many frames");
      assert.doesNotMatch(line, /private_(player|input)|fixture-private/);
      const sample = parse(line, scope);
      assert.ok(sample.entities.every(entity => allowed.has(entity.id)), "unselected game entity escaped exporter");
      assert.ok(publisher.publish(sample));
      if (!samples.length) {
        await assert.rejects(stream.adapter.observe({ environmentId: scope.environmentId, requestedBy: "unapproved-agent" }), { statusCode: 403 });
      }
      const observation = await stream.adapter.observe({ environmentId: scope.environmentId, requestedBy: "fixture-agent" });
      if (!samples.length) {
        selectedId = observation.elements.find(element => element.role === fixture.selectedRole)?.elementId;
        removedId = observation.elements.find(element => element.role === fixture.removedRole)?.elementId;
        assert.ok(selectedId && removedId);
      }
      const selected = [selectedId];
      if (removedId !== selectedId && (!samples.length || !observation.elements.some(element => element.elementId === removedId))) selected.push(removedId);
      const update = context.accept(observation, [], selected);
      assert.deepEqual(update.geometry.map(entry => entry.elementId), selected);
      samples.push({ observation, update });
    }
    const [code, signal] = await completed;
    assert.equal(code, 0, `engine exit ${signal}: ${stderr}`);
    assert.doesNotMatch(stderr, /SCRIPT ERROR|Parse Error|ERROR\[|ERROR:/);
    assert.equal(wire.length, samples.length);
    assert.equal(wire[0].kind, "snapshot");
    assert.doesNotMatch(JSON.stringify({ samples, wire }), /private_(player|input)|fixture-private/);
    return { samples, wire, selectedId, removedId, stdout: Buffer.concat(rawOutput).toString("utf8") };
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
    const { samples, wire, selectedId, removedId, stdout } = await runSource(approvedExecutable("GODOT_EXECUTABLE", "godot"),
      ["--headless", "--path", project, "--script", three ? "res://demo/fixture_3d.gd" : "res://demo/fixture.gd"],
      scope, three ? "UAP_GAME_V2 " : "UAP_GAME_V1 ", godotGameSample,
      { allowedIds: ["player", "wall", "rotated"], selectedRole: "player", removedRole: "object" });
    assert.equal(samples.length, 7);
    for (const [index, kind] of [[1, "entity_moved"], [2, "collision_reported"], [3, "game_paused"], [5, "game_resumed"]]) {
      assert.deepEqual(samples[index].update.eventSummary.counts, [{ kind, count: 1 }]);
    }
    assert.equal(samples[0].observation.frames.length, three ? 0 : 1);
    const player = observation => observation.elements.find(element => element.elementId === selectedId);
    const geometry = sample => three ? player(sample.observation).worldGeometry3D.bounds.z : player(sample.observation).bounds.x;
    assert.equal(geometry(samples[0]), 8);
    assert.equal(geometry(samples[1]), 14);
    for (const [index, expected] of [[0, 8], [1, 14]]) {
      const [target] = samples[index].update.geometry;
      assert.equal(target.presence, "observed");
      assert.equal(three ? target.world3D.bounds.z : target.local2D.bounds.x, expected);
      assert.equal(three ? target.local2D : target.world3D, null);
      assert.equal(samples[index].observation.metadata.screenProjectionAvailable, false);
    }
    assert.equal(samples[0].observation.elements.length, 3);
    assert.equal(samples[6].observation.elements.length, 2);
    const transformed = samples[0].update.geometry.find(entry => entry.elementId === removedId);
    assert.equal(transformed.presence, "observed");
    if (three) {
      const b = transformed.world3D.bounds;
      assert.ok([b.x - 50, b.y - 20, b.z + 38, b.width - 2, b.height - 3, b.depth - 8].every(value => Math.abs(value) < 1e-4));
      assert.equal(transformed.local2D, null);
    } else {
      assert.deepEqual(transformed.local2D.bounds, { x: 48, y: 30, width: 2, height: 8 });
      assert.equal(transformed.world3D, null);
    }
    assert.equal(samples[1].update.geometry.length, 1); // do not keep exporting previous unselected geometry
    assert.equal(wire[1].kind, "delta");
    assert.equal(wire[1].base, 0);
    assert.deepEqual(wire[1].upsert.map(entity => entity.id), ["player"]);
    assert.deepEqual(wire[1].remove, []);
    const movement = samples[1].update.delta.changes.find(change => change.id === selectedId);
    assert.ok(movement?.fields.includes(three ? "worldGeometry3D" : "bounds"));

    const removed = samples[6].update.geometry.find(entry => entry.elementId === removedId);
    assert.deepEqual(removed, { elementId: removedId, presence: "not_observed", local2D: null, world3D: null });
    assert.ok(samples[6].update.delta.changes.some(change => change.id === removedId && change.kind === "no_longer_observed"));
    assert.equal(samples[6].observation.metadata.elementsTruncated, true);
    assert.equal(wire[6].kind, "delta");
    assert.deepEqual(wire[6].remove, ["rotated"]);

    function fixtureWindow(name) {
      const matches = stdout.split(/\r?\n/).filter(line => line.startsWith("UAP_FIXTURE_" + name + "_WINDOW "));
      assert.equal(matches.length, 1, "missing or ambiguous fixture action window");
      const [, start, end] = matches[0].split(" ");
      assert.match(start, /^\d+$/);
      assert.match(end, /^\d+$/);
      return { actionId: "synthetic-owned-godot-" + name.toLowerCase(), startedAtMs: Number(start),
        completedAtMs: Number(end), verifiedAtMs: Date.now() };
    }
    const expectation = { kind: three ? "world_position_changed" : "world_position_changed_2d", elementId: selectedId, minDistance: 5 };
    const window = fixtureWindow("MOVE");
    const success = verifyStructuralAction(samples[0].observation, samples[1].observation, expectation, window);
    const failure = verifyStructuralAction(samples[0].observation, samples[1].observation, { ...expectation, minDistance: 7 }, window);
    assert.equal(success.status, "succeeded");
    assert.equal(failure.status, "failed");
    assert.match(success.evidenceRef, /^structural:v1:sha256:[a-f0-9]{64}$/);
    assert.match(failure.evidenceRef, /^structural:v1:sha256:[a-f0-9]{64}$/);
    assert.notEqual(success.evidenceRef, failure.evidenceRef);
    const absence = verifyStructuralAction(samples[5].observation, samples[6].observation,
      { ...expectation, elementId: removedId }, fixtureWindow("REMOVE"));
    assert.equal(absence.status, "unverified");
    assert.equal(absence.reason, "target_missing_or_ambiguous");
    assert.equal(absence.evidenceRef, null);
    console.log(stdout.split(/\r?\n/).find(line => line.startsWith("Godot Engine")) ?? "Godot version unreported");
    console.log(`PASS real Godot ${three ? "3D" : "2D"}: 7 samples, scoped pipe, selected geometry, movement delta and positive/negative fixture action evidence, removed target not observed/unverified`);
  }
}

async function luanti() {
  // Keep the two engines' caches/user trees independent even when both are run
  // together; Luanti otherwise tries to migrate Godot's cache into its own child.
  const luantiScratch = await mkdtemp(join(scratch, "luanti-"));
  const user = join(luantiScratch, "user");
  await mkdir(user);
  const luantiEnv = {
    ...safeEnv, HOME: user, USERPROFILE: user,
    XDG_DATA_HOME: join(luantiScratch, "data"), XDG_CACHE_HOME: join(luantiScratch, "cache"),
    XDG_CONFIG_HOME: join(luantiScratch, "config"), MINETEST_GAME_PATH: join(luantiScratch, "games"),
    MINETEST_USER_PATH: user,
  };
  const portReservation = createSocket("udp4");
  portReservation.bind(0, "127.0.0.1");
  await once(portReservation, "listening");
  const port = portReservation.address().port;
  await new Promise(resolve => portReservation.close(resolve));
  const game = join(luantiScratch, "games", "uap_fixture");
  const config = join(luantiScratch, "luanti.conf");
  await cp(join(integrations, "luanti", "fixture"), game, { recursive: true });
  await cp(join(integrations, "luanti", "publisher.lua"), join(game, "mods", "uap_fixture", "publisher.lua"));
  await writeFile(config, [
    "bind_address = 127.0.0.1", "server_announce = false", "server_announce_send_players = false",
    "enable_ipv6 = false", "enable_remote_media_server = false", "remote_media =",
    "prometheus_listener_address = 127.0.0.1:0", // compiled-in metrics, if present, use only ephemeral loopback
    "mg_name = singlenode", "",
  ].join("\n"));
  const scope = {
    environmentId: "luanti-demo", instanceId: "fixture-world",
    frame: { id: "luanti-world", basis: "right_handed_y_up", unit: "node" },
  };
  const prefix = "UAP_LUANTI_V1 ";
  const { samples, selectedId } = await runSource(approvedExecutable("LUANTI_EXECUTABLE", "luantiserver"),
    ["--gameid", "uap_fixture", "--world", join(luantiScratch, "world"), "--config", config,
      "--port", String(port), "--logfile", "", "--color", "never"],
    scope, prefix, (line, binding) => legacyGameSample(JSON.parse(line.slice(prefix.length)), binding),
    { allowedIds: ["fixture-object"], selectedRole: "object", removedRole: "object" },
    luantiEnv, process.env.LUANTI_SHARED_CWD ?? luantiScratch);
  assert.equal(samples.length, 3);
  const bounds = index => samples[index].observation.elements[0].worldGeometry3D.bounds;
  assert.deepEqual(bounds(0), { x: 1.5, y: 3, z: -6.75, width: 1, height: 2, depth: 1 });
  assert.equal(bounds(1).z, -9.75);
  assert.deepEqual(samples[1].update.eventSummary.counts, [{ kind: "entity_moved", count: 1 }]);
  assert.deepEqual(samples[0].update.geometry, [{ elementId: selectedId, presence: "observed", local2D: null,
    world3D: samples[0].observation.elements[0].worldGeometry3D }]);
  assert.equal(samples[1].update.geometry[0].world3D.bounds.z, -9.75);
  assert.equal(samples[2].observation.elements.length, 0);
  assert.equal(samples[2].observation.metadata.elementsTruncated, true);
  assert.deepEqual(samples[2].update.geometry, [{ elementId: selectedId, presence: "not_observed", local2D: null, world3D: null }]);
  assert.ok(samples[2].update.delta.changes.some(change => change.id === selectedId && change.kind === "no_longer_observed"));
  console.log("PASS real Luanti: 3 samples, reflected collision box, scoped pipe, selected movement geometry, private entity excluded and removed target not observed (coarse clock; no action timing claim)");
}

try {
  const choices = process.argv.slice(2);
  if (choices.some(name => name !== "godot" && name !== "luanti")) throw new Error("Expected godot and/or luanti");
  if (!choices.length || choices.includes("godot")) await godot();
  if (!choices.length || choices.includes("luanti")) await luanti();
} finally {
  await rm(scratch, { recursive: true, force: true });
}
