# Adapter SDK

Third-party integrations implement EnvironmentAdapter and publish an AdapterManifest.

## Minimal manifest

    from uair.adapter_sdk import AdapterManifest, validate_adapter

    manifest = AdapterManifest(
        adapter_id="vendor.weather",
        version="1.0.0",
        display_name="Vendor weather",
        description="Reads structured forecast data.",
        capabilities=("weather.read",),
        supported_platforms=("any",),
        required_extras=("weather-provider",),
    )

    report = validate_adapter(adapter, manifest, check_observations=True)
    if not report.valid:
        raise RuntimeError(report.issues)

The manifest identity must match adapter.descriptor.adapter_name, and its capability set must match the descriptor. The descriptor must declare a READ capability for runtime observations. check_observations=True performs a bounded observation smoke check and validates evidence IDs, provenance, JSON compatibility and payload size.

## Load and register explicitly

    from uair import AdapterRegistry, load_manifest, register_adapter

    manifest = load_manifest("./trusted-adapters/weather/adapter.json")
    registry = AdapterRegistry()
    report = register_adapter(
        registry,
        adapter_instance,
        manifest,
        check_observations=True,
    )

The JSON loader rejects unknown fields, invalid types and oversized manifests. A working example is included at examples/manifests/memory-adapter.json; run it with:

    python examples/register_memory_adapter.py

Registration validates the adapter before mutating the registry. It never imports Python modules, scans plugin folders, or runs code discovery. Supply only adapter instances obtained from a trusted source.

The manifest protocol version must match the runtime's supported adapter protocol. A manifest is not proof that its declared optional dependencies are installed; the host remains responsible for dependency installation and compatibility.

## Plugin loading

The SDK validates metadata; it does not sandbox code. Do not auto-import arbitrary installed entry points or discover adapters from untrusted directories. Load plugins only from an explicit allowlist, in a restricted process with resource limits, and validate the manifest before registration. A manifest is not proof that code is safe.

See docs/adapter-contract.md for the shared contract.
