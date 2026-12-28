import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { arch, availableParallelism, cpus, platform } from "node:os";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { HostApplicationAdapter } from "../dist/adapters/host-application.js";
import { StructuralContextSession } from "../dist/environment/context.js";
import { CoordinateUnit } from "../dist/environment/coordinates.js";

const fixture = Object.freeze({
  entitiesPerScope: 96, sharedPerScope: 80, changingPerScope: 48, selectedPerScope: 4,
  geometryPerScope: 2, diagnosesPerScope: 2, warmupRounds: 5, measuredRounds: 30,
});
const scopeCounts = [1, 10, 50];
const modes = ["full", "selected"];
const startTimestamp = 1_800_000_000_000;
const roundMs = 25;
const precise = value => Number(value.toFixed(3));

async function measure(scopeCount, mode) {
  let revision = 0;
  const now = () => startTimestamp + revision * roundMs;
  const streams = Array.from({ length: scopeCount }, (_, index) => {
    const scope = { adapterId: "bench-app-" + index, environmentId: "bench-view-" + index };
    const actor = "bench-owner-" + index;
    const entities = Array.from({ length: fixture.entitiesPerScope }, (_, n) => ({
      id: "entity-" + n, role: "button", visible: true, enabled: n % 2 === 0,
      bounds: { x: n * 3, y: n, width: 16, height: 12 },
    }));
    const shared = new Set(entities.slice(0, fixture.sharedPerScope).map(element => element.id));
    const adapter = new HostApplicationAdapter({
      ...scope, now,
      authorize: (candidate, environment) => candidate === actor && environment === scope.environmentId,
      canShareEntity: (candidate, environment, id) =>
        candidate === actor && environment === scope.environmentId && shared.has(id),
      sharingRevision: () => 0,
      readState: () => ({
        schemaVersion: 1, environmentId: scope.environmentId, instanceId: "fixture-view",
        revision, capturedAt: new Date(now()).toISOString(),
        frame: { width: 1_000, height: 600, unit: CoordinateUnit.DIP },
        elements: entities.map((element, n) => n < fixture.changingPerScope
          ? { ...element, bounds: { ...element.bounds, x: element.bounds.x + revision } }
          : element),
        elementsTruncated: false, eventCoverage: "sample_only", events: [],
      }),
    });
    return { adapter, session: new StructuralContextSession(scope),
      request: { environmentId: scope.environmentId, requestedBy: actor }, selected: [] };
  });

  const latency = [];
  let jsonBytes = 0;
  let changes = 0;
  async function round(measured) {
    revision++;
    await Promise.all(streams.map(async stream => {
      const started = performance.now();
      const observation = await stream.adapter.observe(stream.request);
      if (stream.selected.length === 0) {
        stream.selected = observation.elements.slice(0, fixture.selectedPerScope).map(element => element.elementId);
      }
      const deltaIds = mode === "selected" ? stream.selected : undefined;
      const context = stream.session.accept(observation,
        stream.selected.slice(0, fixture.diagnosesPerScope), stream.selected.slice(0, fixture.geometryPerScope), deltaIds);
      const bytes = Buffer.byteLength(JSON.stringify({ context }), "utf8");
      if (measured) latency.push(performance.now() - started);
      assert.equal(observation.elements.length, fixture.sharedPerScope);
      assert.equal(context.geometry.length, fixture.geometryPerScope);
      if (measured) {
        assert.equal(context.delta.coverage, "bounded_or_unknown");
        assert.equal(context.delta.outputTruncated, false);
        assert.equal(context.delta.changes.length, mode === "full" ? fixture.changingPerScope : fixture.selectedPerScope);
        jsonBytes += bytes;
        changes += context.delta.changes.length;
      }
    }));
  }

  for (let roundIndex = 0; roundIndex < fixture.warmupRounds; roundIndex++) await round(false);
  global.gc?.();
  const before = process.memoryUsage();
  const cpuStart = process.cpuUsage();
  const begin = performance.now();
  for (let roundIndex = 0; roundIndex < fixture.measuredRounds; roundIndex++) await round(true);
  const wallMs = performance.now() - begin;
  const cpu = process.cpuUsage(cpuStart);
  const after = process.memoryUsage();
  latency.sort((a, b) => a - b);
  const p = fraction => precise(latency[Math.ceil(fraction * latency.length) - 1]);
  return {
    scopes: scopeCount, mode, observations: latency.length,
    changeEntries: changes,
    utf8JsonBytes: { total: jsonBytes, meanPerObservation: precise(jsonBytes / latency.length) },
    latencyMs: { p50: p(0.5), p95: p(0.95), max: p(1) },
    wallMs: precise(wallMs),
    processCpuMs: { user: precise(cpu.user / 1_000), system: precise(cpu.system / 1_000) },
    memoryBytes: {
      startHeap: before.heapUsed, endHeap: after.heapUsed,
      startRss: before.rss, endRss: after.rss, workerLifetimePeakRss: process.resourceUsage().maxRSS * 1_024,
    },
  };
}

if (process.argv[2] === "--worker") {
  const scopeCount = Number(process.argv[3]);
  const mode = process.argv[4];
  assert.ok(scopeCounts.includes(scopeCount) && modes.includes(mode), "Unsupported benchmark configuration");
  console.log(JSON.stringify(await measure(scopeCount, mode)));
} else {
  const self = fileURLToPath(import.meta.url);
  const measurements = scopeCounts.flatMap(scopeCount => modes.map(mode => JSON.parse(execFileSync(
    process.execPath, ["--expose-gc", self, "--worker", String(scopeCount), mode],
    { encoding: "utf8", timeout: 60_000 },
  ))));
  console.log(JSON.stringify({
    runtime: process.version, platform: platform(), arch: arch(), cpu: cpus()[0]?.model,
    availableParallelism: availableParallelism(), fixture, measurements,
  }, null, 2));
}
