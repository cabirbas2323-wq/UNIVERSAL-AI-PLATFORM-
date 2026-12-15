"""Safe manual smoke check for the Windows UIA adapter (prints no labels)."""

from __future__ import annotations

import asyncio
from collections import Counter

from uap_environment import ObservationRequest
from uap_windows_uia import WindowsUIAAdapter


async def main() -> None:
    adapter = WindowsUIAAdapter(max_elements=500, include_labels=False)
    observation = await adapter.observe(
        ObservationRequest(
            environment_id="windows.local",
            requested_by="interactive-user",
        )
    )
    roles = Counter(element.role for element in observation.elements)
    print("Adapter:", observation.adapter_id)
    print("Elements observed:", len(observation.elements))
    print("Role counts:", dict(sorted(roles.items())))
    print("Truncated:", observation.metadata["truncated"])
    print("Labels included:", observation.metadata["labels_included"])


if __name__ == "__main__":
    asyncio.run(main())
