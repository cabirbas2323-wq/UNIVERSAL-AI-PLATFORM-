import unittest
from datetime import datetime, timedelta, timezone

from uap_environment import (
    AdapterDescriptor,
    AdapterHealth,
    AdapterNotFoundError,
    AdapterRegistry,
    AdapterRegistryError,
    CoordinateSpace,
    DuplicateAdapterError,
    ObservationRequest,
)


class FakeAdapter:
    def __init__(self, adapter_id, capabilities=("observe.dom",)):
        self._descriptor = AdapterDescriptor(
            adapter_id=adapter_id,
            display_name=adapter_id.title(),
            version="1.0.0",
            supported_spaces=(CoordinateSpace.BROWSER_VIEWPORT,),
            capabilities=capabilities,
        )

    @property
    def descriptor(self):
        return self._descriptor

    async def observe(self, request: ObservationRequest):
        raise NotImplementedError


class AdapterRegistryTests(unittest.TestCase):
    def test_registers_adapter_as_unknown_without_executing_it(self):
        registry = AdapterRegistry()
        adapter = FakeAdapter("browser.main")

        registration = registry.register(adapter)

        self.assertEqual(len(registry), 1)
        self.assertEqual(registration.health, AdapterHealth.UNKNOWN)
        self.assertIs(registry.get_adapter("browser.main"), adapter)
        self.assertIsNone(registration.last_health_check_at)

    def test_rejects_duplicate_ids_without_replacing_existing_adapter(self):
        registry = AdapterRegistry()
        first = FakeAdapter("browser.main")
        second = FakeAdapter("browser.main")
        registry.register(first)

        with self.assertRaises(DuplicateAdapterError):
            registry.register(second)

        self.assertIs(registry.get_adapter("browser.main"), first)

    def test_rejects_objects_that_do_not_implement_observe(self):
        class InvalidAdapter:
            descriptor = AdapterDescriptor(
                "invalid", "Invalid", "1.0.0", ()
            )

        with self.assertRaisesRegex(AdapterRegistryError, "observe"):
            AdapterRegistry().register(InvalidAdapter())

    def test_rejects_non_adapter_descriptor(self):
        class InvalidAdapter:
            descriptor = {"adapter_id": "invalid"}

            async def observe(self, request):
                raise NotImplementedError

        with self.assertRaisesRegex(AdapterRegistryError, "AdapterDescriptor"):
            AdapterRegistry().register(InvalidAdapter())

    def test_capability_discovery_is_exact_and_stably_sorted(self):
        registry = AdapterRegistry()
        registry.register(FakeAdapter("z-browser", ("observe.dom", "observe.events")))
        registry.register(FakeAdapter("a-browser", ("observe.dom",)))
        registry.register(FakeAdapter("desktop", ("observe.accessibility",)))

        matches = registry.find_by_capability("observe.dom")

        self.assertEqual(
            [item.descriptor.adapter_id for item in matches],
            ["a-browser", "z-browser"],
        )
        self.assertEqual(registry.find_by_capability("observe"), ())

    def test_health_is_unknown_until_host_reports_probe(self):
        registry = AdapterRegistry()
        registry.register(FakeAdapter("browser.main"))

        self.assertEqual(
            registry.list_registrations(health=AdapterHealth.UNKNOWN).__len__(),
            1,
        )
        self.assertEqual(
            registry.list_registrations(health=AdapterHealth.HEALTHY),
            (),
        )

    def test_reports_health_and_filters_discovery(self):
        registry = AdapterRegistry()
        registry.register(FakeAdapter("browser.main"))
        checked_at = datetime(2026, 12, 15, tzinfo=timezone.utc)

        updated = registry.report_health(
            "browser.main",
            AdapterHealth.HEALTHY,
            checked_at=checked_at,
            message="Probe succeeded",
        )

        self.assertEqual(updated.health, AdapterHealth.HEALTHY)
        self.assertEqual(updated.last_health_check_at, checked_at)
        self.assertEqual(updated.health_message, "Probe succeeded")
        self.assertEqual(
            len(registry.find_by_capability("observe.dom", health=AdapterHealth.HEALTHY)),
            1,
        )
        self.assertEqual(
            registry.find_by_capability("observe.dom", health=AdapterHealth.UNHEALTHY),
            (),
        )

    def test_rejects_out_of_order_health_results(self):
        registry = AdapterRegistry()
        registry.register(FakeAdapter("browser.main"))
        later = datetime.now(timezone.utc)
        registry.report_health("browser.main", AdapterHealth.HEALTHY, checked_at=later)

        with self.assertRaisesRegex(AdapterRegistryError, "move backwards"):
            registry.report_health(
                "browser.main",
                AdapterHealth.UNHEALTHY,
                checked_at=later - timedelta(seconds=1),
            )

    def test_health_messages_are_bounded_and_timestamps_must_be_aware(self):
        registry = AdapterRegistry()
        registry.register(FakeAdapter("browser.main"))

        with self.assertRaisesRegex(ValueError, "256 characters"):
            registry.report_health(
                "browser.main",
                AdapterHealth.UNHEALTHY,
                message="x" * 257,
            )
        with self.assertRaisesRegex(ValueError, "timezone-aware"):
            registry.report_health(
                "browser.main",
                AdapterHealth.UNHEALTHY,
                checked_at=datetime(2026, 12, 15),
            )

    def test_unregister_and_missing_adapter_behaviour(self):
        registry = AdapterRegistry()
        registry.register(FakeAdapter("browser.main"))

        self.assertTrue(registry.unregister("browser.main"))
        self.assertFalse(registry.unregister("browser.main"))
        self.assertEqual(len(registry), 0)
        with self.assertRaises(AdapterNotFoundError):
            registry.get_adapter("browser.main")
        with self.assertRaises(AdapterNotFoundError):
            registry.get_registration("browser.main")

    def test_rejects_invalid_query_values(self):
        registry = AdapterRegistry()
        registry.register(FakeAdapter("browser.main"))
        with self.assertRaisesRegex(ValueError, "capability"):
            registry.find_by_capability(" ")
        with self.assertRaisesRegex(ValueError, "health"):
            registry.list_registrations(health="healthy")


if __name__ == "__main__":
    unittest.main()
