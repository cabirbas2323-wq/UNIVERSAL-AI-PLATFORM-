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

The manifest identity must match adapter.descriptor.adapter_name, and its capability set must match the descriptor. The descriptor must declare a READ capability for runtime observations. check_observations=True performs one observation smoke check and validates evidence IDs and provenance.

## Plugin loading

The SDK validates metadata; it does not sandbox code. Do not auto-import arbitrary installed entry points or discover adapters from untrusted directories. Load plugins only from an explicit allowlist, in a restricted process with resource limits, and validate the manifest before registration. A manifest is not proof that code is safe.

See docs/adapter-contract.md for the shared contract.
