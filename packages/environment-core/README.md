# Environment Core

A dependency-free Python package defining the shared data contracts for digital-environment adapters.

## Scope (0.2.0)

- Coordinate frames with explicit origin, axis directions, units, scale, and screen offset.
- A canonical environment-observation model for frames, elements, events, and evidence.
- Adapter protocols for observations and requested actions.
- A thread-safe in-process adapter registry with exact capability discovery and externally reported health state.
- Action outcomes that cannot be marked `succeeded` without verification evidence.

The registry does **not** execute health probes, authorize capabilities, automate browsers, inspect operating systems, control games, or call an AI model. Those capabilities belong in separately implemented adapters and platform services.

## Test

From the repository root:

```bash
PYTHONPATH=packages/environment-core/src python -m unittest discover -s packages/environment-core/tests -v
```
