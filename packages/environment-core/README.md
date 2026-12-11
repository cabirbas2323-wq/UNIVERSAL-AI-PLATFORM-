# Environment Core

A dependency-free Python package defining the shared data contracts for digital-environment adapters.

## Scope (0.1.0)

- Coordinate frames with explicit origin, axis directions, units, scale, and screen offset.
- A canonical environment-observation model for frames, elements, events, and evidence.
- Adapter protocols for observations and requested actions.
- Action outcomes that cannot be marked `succeeded` without verification evidence.

This package does **not** automate browsers, inspect operating systems, control games, manage permissions, or call an AI model. Those capabilities belong in separately implemented adapters and platform services.

## Test

From the repository root:

```bash
PYTHONPATH=packages/environment-core/src python -m unittest discover -s packages/environment-core/tests -v
```
