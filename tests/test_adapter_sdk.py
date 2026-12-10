from __future__ import annotations

import unittest

from uair.adapter_sdk import AdapterManifest, validate_adapter
from uair.adapters import MemoryAdapter


class AdapterSDKTests(unittest.TestCase):
    def test_manifest_rejects_invalid_adapter_id(self):
        with self.assertRaises(ValueError):
            AdapterManifest(
                adapter_id="Bad Adapter",
                version="1.0.0",
                display_name="Bad",
                description="Bad manifest",
                capabilities=("state.read",),
            )

    def test_manifest_rejects_duplicate_capabilities(self):
        with self.assertRaises(ValueError):
            AdapterManifest(
                adapter_id="example.adapter",
                version="1.0.0",
                display_name="Example",
                description="An example adapter.",
                capabilities=("state.read", "state.read"),
            )

    def test_valid_adapter_passes_static_and_observation_validation(self):
        adapter = MemoryAdapter()
        manifest = AdapterManifest(
            adapter_id="memory",
            version="1.0.0",
            display_name="Memory adapter",
            description="Reference adapter for tests.",
            capabilities=("state.read", "entity.create"),
        )

        report = validate_adapter(adapter, manifest, check_observations=True)

        self.assertTrue(report.valid)
        self.assertEqual(report.issues, ())

    def test_manifest_mismatch_is_reported(self):
        adapter = MemoryAdapter()
        manifest = AdapterManifest(
            adapter_id="different.adapter",
            version="1.0.0",
            display_name="Wrong identity",
            description="Does not match the adapter.",
            capabilities=("state.read", "entity.create"),
        )

        report = validate_adapter(adapter, manifest)

        self.assertFalse(report.valid)
        self.assertIn("adapter_id_does_not_match_descriptor", report.issues)


if __name__ == "__main__":
    unittest.main()
