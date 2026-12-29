/** Separate synthetic projection-only microbenchmark. Does not replace or
 * change host-context-benchmark.mjs, which also measures host observation.
 * Usage: node scripts/context-index-microbenchmark.mjs --baseline-dir PATH */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { arch, availableParallelism, cpus, platform } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

const fixture = Object.freeze({
  entities: [80, 512], targets: [2, 16, 64], scopes: 10,
  warmupRounds: 6, measuredRounds: 30, repetitions: 5,
});
const self = fileURLToPath(import.meta.url);
const candidate = fileURLToPath(new URL("../dist/environment/context.js", import.meta.url));
const precise = (value) => Number(value.toFixed(3));
const stamp = 1_800_000_000_000;

function makeScopes(Session, entities, targets) {
  return Array.from({ length: fixture.scopes }, (_, n) => {
    const scope = { adapterId: "micro-adapter-" + n, environmentId: "micro-environment-" + n };
    const frame = {
      frameId: "micro-viewport", space: "viewport", unit: "pixel", width: 4096, height: 2048,
      origin: "top_left", xAxis: "positive_right", yAxis: "positive_down",
      scaleFactor: 1, screenOffsetX: null, screenOffsetY: null,
    };
    const base = Array.from({ length: entities }, (_, i) => ({
      elementId: "micro-entity-" + i, role: "button", frameId: frame.frameId,
      visible: true, enabled: i % 2 === 0, bounds: { x: i * 3, y: i, width: 8, height: 6 },
      // Deliberate synthetic privacy canaries; never become output fields.
      label: "private-label-canary", attributes: { secret: "private-attributes-canary" },
    }));
    return {
      scope, frame, base, selected: base.slice(0, targets).map(e => e.elementId),
      session: new Session(scope),
    };
  });
}

async function worker(modulePath, entities, targets) {
  assert.ok(fixture.entities.includes(entities) && fixture.targets.includes(targets));
  const { StructuralContextSession } = await import(pathToFileURL(modulePath).href);
  const scopes = makeScopes(StructuralContextSession, entities, targets);
  const latencies = [];
  const digest = createHash("sha256");
  let bytes = 0, changes = 0, totalAcceptMs = 0;
  function round(tick, measured) {
    for (const { scope, frame, base, selected, session } of scopes) {
      // Input construction deliberately outside measured accept interval.
      const observation = {
        ...scope, observationId: "micro-observation-" + tick, capturedAt: new Date(stamp + tick).toISOString(),
        frames: [frame], elements: base.map((e, i) => i < 64 ? { ...e, bounds: { ...e.bounds, x: e.bounds.x + tick } } : e),
        metadata: { elementsTruncated: false, eventCoverage: "sample_only", secret: "private-metadata-canary" },
        evidence: [], events: [],
      };
      const start = performance.now();
      const update = session.accept(observation, selected, selected, selected);
      const elapsed = performance.now() - start;
      assert.equal(update.diagnoses.length, targets);
      assert.equal(update.geometry.length, targets);
      if (measured) {
        latencies.push(elapsed);
        totalAcceptMs += elapsed;
        assert.equal(update.delta.changes.length, targets);
        assert.equal(update.delta.outputTruncated, false);
        const payload = JSON.stringify(update);
        assert.doesNotMatch(payload, /private-.*-canary/);
        digest.update(payload);
        digest.update("\n");
        bytes += Buffer.byteLength(payload);
        changes += update.delta.changes.length;
      }
    }
  }
  for (let i = 1; i <= fixture.warmupRounds; i++) round(i, false);
  global.gc?.();
  const cpuStart = process.cpuUsage();
  const start = performance.now();
  for (let i = 1; i <= fixture.measuredRounds; i++) round(fixture.warmupRounds + i, true);
  const wallMs = performance.now() - start;
  const cpu = process.cpuUsage(cpuStart);
  latencies.sort((a, b) => a - b);
  const percentile = p => precise(latencies[Math.ceil(latencies.length * p) - 1]);
  return {
    entities, targets, observations: latencies.length, changes, bytes, outputSha256: digest.digest("hex"),
    acceptLatencyMs: { p50: percentile(0.5), p95: percentile(0.95), max: percentile(1) },
    acceptTotalMs: precise(totalAcceptMs), wallMs: precise(wallMs),
    processCpuMs: { user: precise(cpu.user / 1000), system: precise(cpu.system / 1000) },
    peakRssMiB: precise(process.resourceUsage().maxRSS / 1024),
  };
}

if (process.argv[2] === "--worker") {
  console.log(JSON.stringify(await worker(resolve(process.argv[3]), Number(process.argv[4]), Number(process.argv[5]))));
} else {
  assert.equal(process.argv[2], "--baseline-dir", "Provide the independently built baseline dist directory");
  assert.ok(process.argv[3], "Missing baseline dist directory");
  const baseline = resolve(process.argv[3], "environment/context.js");
  assert.notEqual(baseline, candidate, "Baseline must be a separate build");
  const pairs = [];
  for (let repetition = 1; repetition <= fixture.repetitions; repetition++) {
    for (const entities of fixture.entities) {
      for (const targets of fixture.targets) {
        // Reverse order for paired repetitions to reduce order bias.
        const order = repetition % 2 ? ["baseline", "candidate"] : ["candidate", "baseline"];
        const results = {};
        for (const mode of order) {
          const path = mode === "baseline" ? baseline : candidate;
          results[mode] = JSON.parse(execFileSync(process.execPath,
            ["--expose-gc", self, "--worker", path, String(entities), String(targets)],
            { encoding: "utf8", timeout: 60_000 }));
        }
        assert.equal(results.baseline.outputSha256, results.candidate.outputSha256);
        assert.equal(results.baseline.bytes, results.candidate.bytes);
        assert.equal(results.baseline.changes, results.candidate.changes);
        pairs.push({ repetition, order, ...results });
      }
    }
  }
  console.log(JSON.stringify({ runtime: process.version, platform: platform(), arch: arch(),
    cpu: cpus()[0]?.model, availableParallelism: availableParallelism(), fixture, pairs }, null, 2));
}
