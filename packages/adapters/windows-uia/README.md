# Windows UI Automation Adapter

A read-only desktop observation adapter built on Microsoft's UI Automation surface through
[pywinauto](https://github.com/pywinauto/pywinauto).

It reports top-level windows and bounded descendant control metadata through the
`uap-environment-core` observation contract. It does not click, type, launch applications,
capture screenshots, or read clipboard contents.

## Install on Windows

From the repository root:

```powershell
python -m pip install -e ./packages/environment-core
python -m pip install -e "./packages/adapters/windows-uia[windows]"
```

## Use

```python
import asyncio

from uap_environment import ObservationRequest
from uap_windows_uia import WindowsUIAAdapter

async def main():
    adapter = WindowsUIAAdapter(max_elements=400)
    observation = await adapter.observe(
        ObservationRequest(
            environment_id="windows.local",
            requested_by="local-user",
        )
    )
    print(observation.metadata)
    for element in observation.elements:
        print(element.element_id, element.role, element.bounds)

asyncio.run(main())
```

Labels are excluded by default to reduce accidental exposure of private text. Set
`include_labels=True` only for a user-approved observation scope. The adapter reports
UI Automation bounding rectangles in a named virtual-screen frame; it does not infer
browser viewport, window-local, or physical-pixel conversions beyond the geometry
reported by Windows.

## Test

The unit tests use a fake UIA surface and do not require Windows or pywinauto:

```bash
PYTHONPATH=packages/environment-core/src:packages/adapters/windows-uia/src python -m unittest discover -s packages/adapters/windows-uia/tests -v
```

A real desktop integration smoke test must be run on the target Windows machine, with
the applications and windows the user has authorized available in that session.


## Real Windows desktop smoke check

After installing the optional Windows dependency, run the following from the repository
root to verify that this Windows session can be queried through UI Automation:

```powershell
python tools/windows_uia_smoke.py
```

The smoke check prints control roles and counts only; it does not print window titles,
element labels, screenshots, or perform input actions.
