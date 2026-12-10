"""Demonstrate explicit manifest loading and validate-before-register."""

from pathlib import Path

from uair.adapters import MemoryAdapter
from uair.adapter_sdk import load_manifest, register_adapter
from uair.registry import AdapterRegistry


def main() -> None:
    manifest_path = Path(__file__).parent / "manifests" / "memory-adapter.json"
    manifest = load_manifest(manifest_path)

    registry = AdapterRegistry()
    report = register_adapter(
        registry,
        MemoryAdapter(environment_id="sdk-demo"),
        manifest,
        check_observations=True,
    )
    descriptor = registry.get("sdk-demo").descriptor
    print(f"Registered {descriptor.name} ({manifest.version})")
    print(f"Capabilities: {', '.join(manifest.capabilities)}")
    print(f"Validation: {'passed' if report.valid else report.issues}")


if __name__ == "__main__":
    main()
