/** Deterministic synthetic byte/latency measurement for the bounded projection. */
import { performance } from "node:perf_hooks";
import { StructuralContextSession } from "../dist/environment/context.js";

const capturedAt = new Date().toISOString();
const payload = "x".repeat(1024);
const events = Array.from({ length: 512 }, (_, index) => ({ eventId: `fixture-${index}`,
  eventType: "document_updated", occurredAt: capturedAt, schemaVersion: 1, sequence: index,
  payload: { synthetic: payload } }));
const observation = { observationId: "benchmark-1", adapterId: "fixture", environmentId: "fixture",
  capturedAt, frames: [], elements: [], events, evidence: [], metadata: { eventCoverage: "sample_only" } };
const inputBytes = Buffer.byteLength(JSON.stringify(events));
const context = new StructuralContextSession({ adapterId: "fixture", environmentId: "fixture" });
const started = performance.now();
const update = context.accept(observation);
const elapsedMs = performance.now() - started;
const summaryBytes = Buffer.byteLength(JSON.stringify(update.eventSummary));
console.log(JSON.stringify({ fixture: "synthetic-512-events-with-1KiB-payloads", inputEvents: events.length,
  projectedEventsCap: 256, counts: update.eventSummary.counts, truncated: update.eventSummary.truncated,
  inputEventBytes: inputBytes, eventSummaryBytes: summaryBytes, reductionRatio: Number((inputBytes / summaryBytes).toFixed(1)),
  projectionMilliseconds: Number(elapsedMs.toFixed(3)), sampleOnly: update.eventSummary.coverage }));
