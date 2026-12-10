from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from uair.adapter_sdk import (
    AdapterManifest,
    AdapterRegistrationError,
    load_manifest,
    register_adapter,
    validate_adapter,
)
from uair.adapters import MemoryAdapter
from uair.registry import AdapterRegistry


def manifest():
    return AdapterManifest(
        adapter_id="memory",
        version="1.0.0",
        display_name="Memory adapter",
        description="Reference adapter for tests.",
        capabilities=("state.read", "entity.create"),
    )


class AdapterSDKTests(unittest.TestCase):
    def test_manifest_rejects_invalid_adapter_id(self):
        with self.assertRaises(ValueError):
            AdapterManifest("Bad Adapter", "1.0.0", "Bad", "Bad manifest", ("state.read",))

    def test_manifest_rejects_one_character_capability_or_empty_identifier(self):
        with self.assertRaises(ValueError):
            AdapterManifest("", "1.0.0", "Bad", "Bad manifest", ("state.read",))
        with self.assertRaises(ValueError):
            AdapterManifest("example.adapter", "1.0.0", "Bad", "Bad manifest", ("?",))

    def test_manifest_rejects_duplicate_capabilities(self):
        with self.assertRaises(ValueError):
            AdapterManifest(
                "example.adapter", "1.0.0", "Example", "An example adapter.",
                ("state.read", "state.read"),
            )

    def test_manifest_rejects_bool_protocol_version(self):
        with self.assertRaises(ValueError):
            AdapterManifest(
                "example.adapter", "1.0.0", "Example", "An example adapter.",
                ("state.read",), protocol_version=True,
            )

    def test_manifest_round_trip(self):
        original = manifest()
        restored = AdapterManifest.from_dict(original.to_dict())
        self.assertEqual(restored, original)

    def test_manifest_rejects_unknown_fields_and_wrong_types(self):
        value = manifest().to_dict()
        value["unexpected"] = True
        with self.assertRaises(ValueError):
            AdapterManifest.from_dict(value)

        value = manifest().to_dict()
        value["capabilities"] = "state.read"
        with self.assertRaises(ValueError):
            AdapterManifest.from_dict(value)

    def test_repository_example_manifest_loads_and_registers(self):
        root = Path(__file__).resolve().parents[1]
        example_manifest = load_manifest(root / "examples" / "manifests" / "memory-adapter.json")
        self.assertEqual(example_manifest.adapter_id, "memory")

        registry = AdapterRegistry()
        report = register_adapter(
            registry,
            MemoryAdapter(),
            example_manifest,
            check_observations=True,
        )
        self.assertTrue(report.valid)
        self.assertEqual(registry.get("memory-demo").descriptor.adapter_name, "memory")

    def test_load_manifest_reads_one_explicit_json_file(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "adapter.json"
            path.write_text(json.dumps(manifest().to_dict()), encoding="utf-8")
            self.assertEqual(load_manifest(path), manifest())

    def test_load_manifest_enforces_size_limit(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "adapter.json"
            path.write_text('{"x":"' + ("a" * 100) + '"}', encoding="utf-8")
            with self.assertRaises(ValueError):
                load_manifest(path, max_bytes=32)

    def test_valid_adapter_passes_static_and_observation_validation(self):
        report = validate_adapter(MemoryAdapter(), manifest(), check_observations=True)
        self.assertTrue(report.valid)
        self.assertEqual(report.issues, ())

    def test_manifest_mismatch_is_reported(self):
        invalid = AdapterManifest(
            "different.adapter", "1.0.0", "Wrong identity", "Does not match the adapter.",
            ("state.read", "entity.create"),
        )
        report = validate_adapter(MemoryAdapter(), invalid)
        self.assertFalse(report.valid)
        self.assertIn("adapter_id_does_not_match_descriptor", report.issues)

    def test_observation_size_limit_is_enforced(self):
        class LargeObservationAdapter(MemoryAdapter):
            def observe(self):
                result = super().observe()[0]
                from dataclasses import replace
                return (replace(result, data={"payload": "x" * 300}),)

        report = validate_adapter(
            LargeObservationAdapter(),
            manifest(),
            check_observations=True,
            max_observation_bytes=128,
        )
        self.assertFalse(report.valid)
        self.assertIn("observation_exceeds_size_limit", report.issues)

    def test_infinite_observation_iterator_is_bounded(self):
        class InfiniteAdapter(MemoryAdapter):
            def observe(self):
                observation = super().observe()[0]
                while True:
                    yield observation

        report = validate_adapter(
            InfiniteAdapter(),
            manifest(),
            check_observations=True,
            max_observations=3,
        )
        self.assertFalse(report.valid)
        self.assertIn("observation_count_exceeds_limit", report.issues)

    def test_registration_validates_before_registry_mutation(self):
        registry = AdapterRegistry()
        adapter = MemoryAdapter()
        report = register_adapter(registry, adapter, manifest(), check_observations=True)
        self.assertTrue(report.valid)
        self.assertIs(registry.get("memory-demo"), adapter)

    def test_invalid_registration_does_not_mutate_registry(self):
        registry = AdapterRegistry()
        invalid = AdapterManifest(
            "different.adapter", "1.0.0", "Wrong identity", "Does not match the adapter.",
            ("state.read", "entity.create"),
        )
        with self.assertRaises(AdapterRegistrationError):
            register_adapter(registry, MemoryAdapter(), invalid)
        self.assertEqual(registry.list_descriptors(), ())


if __name__ == "__main__":
    unittest.main()
