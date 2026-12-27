import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { arch, availableParallelism, cpus, platform } from "node:os";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { createLocalGameStream } from "../dist/adapters/game-stream/local.js";
import { createGamePublisher } from "../dist/adapters/game-stream/publisher.js";

const fixture = { entitiesPerSource: 80, warmupRounds: 5, measuredRounds: 30 };

async function bench(sourceCount) {
  let offeredBytes = 0;
  let referenceBytes = 0;
  let pressureCount = 0;
  let time = Date.now();
  const sources = Array.from({ length: sourceCount }, (_, n) => {
    const scope = {
      environmentId: `room-${n}`, instanceId: `world-${n}`,
      frame: { id: "synthetic-frame", basis: "right_handed_y_up", unit: "world" },
    };
    const stream = createLocalGameStream({ scope, canPublish: () => true, canShareEntity: () => true,
      canObserve: actor => actor === "test-agent", now: () => time });
    const port = stream.attach();
    const publisher = createGamePublisher(scope, {
      offer(line) {
        const accepted = port.offer(line);
        if (accepted) offeredBytes += Buffer.byteLength(line);
        return accepted;
      },
      close: () => port.close(),
    });
    const entities = Array.from({ length: fixture.entitiesPerSource }, (_, index) => ({
      id: `opaque-${index}`, role: "object", x: index, y: 2, z: index * 2, width: 1, height: 2, depth: 1,
    }));
    return { scope, stream, publisher, entities };
  });
  const latency = [];
  async function round(tick, measure) {
    time++;
    await Promise.all(sources.map(async ({ scope, stream, publisher, entities }) => {
      const start = performance.now();
      const sample = {
        tick, capturedAt: new Date(time).toISOString(), paused: false, truncated: false, events: [],
        entities: [{ ...entities[0], z: tick }, ...entities.slice(1)],
      };
      assert.ok(publisher.publish(sample));
      if (measure) {
        referenceBytes += Buffer.byteLength(JSON.stringify({ version: 1, kind: "snapshot", seq: tick - 1, scope, ...sample }));
        if (tick % 5 === 0 && !publisher.publish(sample)) pressureCount++;
      }
      const observation = await stream.adapter.observe({ environmentId: scope.environmentId, requestedBy: "test-agent" });
      assert.equal(observation.elements.length, fixture.entitiesPerSource);
      if (measure) latency.push(performance.now() - start);
    }));
  }
  for (let tick = 1; tick <= fixture.warmupRounds; tick++) await round(tick, false);
  offeredBytes = 0;
  global.gc?.();
  const baseline = process.memoryUsage();
  const start = performance.now();
  for (let i = 1; i <= fixture.measuredRounds; i++) await round(fixture.warmupRounds + i, true);
  const wallMs = performance.now() - start;
  const end = process.memoryUsage();
  latency.sort((a, b) => a - b);
  const percentile = p => Number(latency[Math.ceil(p * latency.length) - 1].toFixed(3));
  for (const source of sources) source.stream.close();
  return {
    sources: sourceCount, observations: latency.length, pressureCount,
    latencyMs: { p50: percentile(0.5), p95: percentile(0.95), max: percentile(1) },
    wallMs: Number(wallMs.toFixed(2)), observationsPerSecond: Math.round(latency.length * 1000 / wallMs),
    bytes: { accepted: offeredBytes, alwaysSnapshot: referenceBytes, acceptedRatio: Number((offeredBytes / referenceBytes).toFixed(4)) },
    memoryBytes: { baselineHeap: baseline.heapUsed, endHeap: end.heapUsed,
      baselineRss: baseline.rss, endRss: end.rss, maxRss: process.resourceUsage().maxRSS * 1024 },
  };
}

if (process.argv[2] === "--worker") {
  console.log(JSON.stringify(await bench(Number(process.argv[3]))));
} else {
  const self = fileURLToPath(import.meta.url);
  const measurements = [1, 10, 50].map(count => JSON.parse(execFileSync(process.execPath,
    ["--expose-gc", self, "--worker", String(count)], { encoding: "utf8", timeout: 60_000 })));
  console.log(JSON.stringify({
    runtime: process.version, platform: platform(), arch: arch(), cpu: cpus()[0]?.model,
    availableParallelism: availableParallelism(), fixture, measurements,
  }, null, 2));
}
