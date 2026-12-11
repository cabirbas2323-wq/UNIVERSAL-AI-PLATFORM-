import unittest

from uair.plugins import PluginCatalog, PluginManifest
from uair.providers import ProviderRegistry


class PluginCatalogTests(unittest.TestCase):
    def test_manifest_is_validated_and_recommends_room_type(self):
        manifest = PluginManifest.from_dict({
            "id": "video-editor",
            "name": "Video Editor",
            "category": "video_editing",
            "version": "1.2.0",
            "tools": ["create_project", "render"],
            "required_permissions": ["files.read", "video.render"],
        })
        catalog = PluginCatalog()
        catalog.register(manifest)
        self.assertEqual(catalog.get("video-editor"), manifest)
        self.assertEqual(catalog.recommend_room_kinds(["video-editor"]), ("video",))

    def test_manifest_rejects_duplicate_or_invalid_tool_names(self):
        with self.assertRaises(ValueError):
            PluginManifest.from_dict({
                "id": "unsafe-plugin",
                "name": "Unsafe",
                "category": "other",
                "tools": ["write", "write"],
            })
        with self.assertRaises(ValueError):
            PluginManifest.from_dict({
                "id": "../escape",
                "name": "Unsafe",
                "category": "other",
                "tools": [],
            })

    def test_plugin_catalog_rejects_duplicate_ids(self):
        manifest = PluginManifest.from_dict({
            "id": "research-kit",
            "name": "Research Kit",
            "category": "research",
            "tools": ["search"],
        })
        catalog = PluginCatalog()
        catalog.register(manifest)
        with self.assertRaises(ValueError):
            catalog.register(manifest)


class ProviderRegistryTests(unittest.TestCase):
    def test_provider_registry_requires_full_lifecycle_contract(self):
        class IncompleteProvider:
            provider_id = "codex"

            def start_session(self, request):
                return "session"

        registry = ProviderRegistry()
        with self.assertRaises(TypeError):
            registry.register(IncompleteProvider())

    def test_provider_registry_resolves_supported_provider_by_id(self):
        class FakeProvider:
            provider_id = "test-provider"

            def start_session(self, request):
                return {"id": "session-1"}

            def send_message(self, session_id, message):
                return {"text": message}

            def stop_session(self, session_id):
                return None

            def resume_session(self, session_id):
                return {"id": session_id}

        registry = ProviderRegistry()
        provider = FakeProvider()
        registry.register(provider)
        self.assertIs(registry.get("test-provider"), provider)
        self.assertEqual(registry.list_providers(), ("test-provider",))
        with self.assertRaises(KeyError):
            registry.get("not-installed")


if __name__ == "__main__":
    unittest.main()
