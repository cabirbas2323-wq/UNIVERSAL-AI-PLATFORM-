import unittest

from uap_environment import ObservationRequest
from uap_playwright import PlaywrightBrowserAdapter, PlaywrightDOMEventMonitor


class EventCapablePage:
    def __init__(self):
        self.document_id = "document-a"
        self.queue = []
        self.dropped = 0
        self.install_count = 0
        self.stopped = False

    async def evaluate(self, script, argument=None):
        argument = argument or {}
        if "UAP_EVENT_INSTALL_V1" in script:
            if self.stopped:
                self.stopped = False
            self.install_count += 1
            return {"document_id": self.document_id, "installed": True}
        if "UAP_EVENT_DRAIN_V1" in script:
            limit = argument.get("limit", 100)
            events = self.queue[:limit]
            self.queue = self.queue[limit:]
            dropped = self.dropped
            self.dropped = 0
            return {
                "document_id": self.document_id,
                "events": events,
                "dropped": dropped,
                "pending": len(self.queue),
            }
        if "UAP_EVENT_STOP_V1" in script:
            self.stopped = True
            return {"stopped": True}
        return {
            "viewport": {"width": 800, "height": 600, "scrollX": 0, "scrollY": 0},
            "devicePixelRatio": 1,
            "origin": "https://example.test",
            "title": "",
            "readyState": "complete",
            "elements": [],
        }


def raw_event(sequence, event_type, payload=None, document_id="document-a"):
    return {
        "sequence": sequence,
        "event_type": event_type,
        "occurred_at_ms": 1797019200000,
        "payload": payload or {},
        "document_id": document_id,
    }


class PlaywrightDOMEventMonitorTests(unittest.IsolatedAsyncioTestCase):
    async def test_start_installs_observer_and_poll_returns_normalized_events(self):
        page = EventCapablePage()
        monitor = PlaywrightDOMEventMonitor(page, environment_id="browser-1")
        await monitor.start()
        page.queue = [
            raw_event(1, "dom.node.added", {"target": {"tag": "button", "role": "button"}}),
            raw_event(2, "dom.attribute.changed", {"attribute": "aria-expanded"}),
        ]
        events = await monitor.collect_events()
        self.assertEqual([event.event_type for event in events], ["dom.node.added", "dom.attribute.changed"])
        self.assertEqual([event.sequence for event in events], [1, 2])
        self.assertEqual(events[0].schema_version, 1)
        self.assertTrue(events[0].event_id.startswith("browser-1:document-a:"))
        self.assertEqual(events[0].payload["target"]["tag"], "button")

    async def test_poll_is_incremental_and_does_not_repeat_drained_events(self):
        page = EventCapablePage()
        monitor = PlaywrightDOMEventMonitor(page, environment_id="browser-1")
        await monitor.start()
        page.queue = [raw_event(1, "dom.node.added"), raw_event(2, "dom.node.removed")]
        first = await monitor.collect_events(limit=1)
        second = await monitor.collect_events(limit=1)
        third = await monitor.collect_events()
        self.assertEqual([item.sequence for item in first], [1])
        self.assertEqual([item.sequence for item in second], [2])
        self.assertEqual(third, ())

    async def test_poll_emits_overflow_event_when_bounded_queue_drops_changes(self):
        page = EventCapablePage()
        monitor = PlaywrightDOMEventMonitor(page, environment_id="browser-1")
        await monitor.start()
        page.dropped = 7
        events = await monitor.collect_events()
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0].event_type, "event.stream.overflow")
        self.assertEqual(events[0].payload["dropped_count"], 7)

    async def test_document_replacement_emits_one_navigation_event(self):
        page = EventCapablePage()
        monitor = PlaywrightDOMEventMonitor(page, environment_id="browser-1")
        await monitor.start()
        page.document_id = "document-b"
        first = await monitor.collect_events()
        second = await monitor.collect_events()
        self.assertEqual(first[0].event_type, "page.document.replaced")
        self.assertEqual(first[0].payload["new_document_id"], "document-b")
        self.assertEqual(second, ())

    async def test_invalid_page_payload_is_rejected(self):
        page = EventCapablePage()
        monitor = PlaywrightDOMEventMonitor(page, environment_id="browser-1")
        await monitor.start()
        async def broken_evaluate(script, argument=None):
            if "UAP_EVENT_DRAIN_V1" in script:
                return {"document_id": "document-a", "events": "not-a-list"}
            return await EventCapablePage.evaluate(page, script, argument)
        page.evaluate = broken_evaluate
        with self.assertRaisesRegex(ValueError, "events"):
            await monitor.collect_events()

    async def test_invalid_limits_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "max_queue"):
            PlaywrightDOMEventMonitor(EventCapablePage(), "browser-1", max_queue=0)
        with self.assertRaisesRegex(ValueError, "max_events_per_poll"):
            PlaywrightDOMEventMonitor(EventCapablePage(), "browser-1", max_events_per_poll=0)

    async def test_stopped_monitor_refuses_to_poll(self):
        page = EventCapablePage()
        monitor = PlaywrightDOMEventMonitor(page, environment_id="browser-1")
        await monitor.start()
        await monitor.stop()
        with self.assertRaisesRegex(RuntimeError, "not started"):
            await monitor.collect_events()

    async def test_untrusted_extra_dom_fields_are_removed_from_event_payload(self):
        page = EventCapablePage()
        monitor = PlaywrightDOMEventMonitor(page, environment_id="browser-1")
        await monitor.start()
        page.queue = [raw_event(1, "dom.node.added", {
            "target": {
                "tag": "button", "role": "button",
                "label": "PRIVATE LABEL", "text": "PRIVATE TEXT",
                "href": "https://secret.example/path?token=hidden"
            },
            "added_count": 1,
            "added": [{"tag": "input", "role": "textbox", "value": "secret-value"}],
            "form_value": "secret-form-value"
        })]
        events = await monitor.collect_events()
        rendered = repr(events)
        for secret in ("PRIVATE LABEL", "PRIVATE TEXT", "secret.example", "hidden", "secret-value", "secret-form-value"):
            self.assertNotIn(secret, rendered)

    async def test_fractional_scroll_coordinates_are_preserved(self):
        page = EventCapablePage()
        monitor = PlaywrightDOMEventMonitor(page, environment_id="browser-1")
        await monitor.start()
        page.queue = [raw_event(1, "page.scrolled", {"x": -0.5, "y": 12.25})]
        events = await monitor.collect_events()
        self.assertEqual(events[0].payload["x"], -0.5)
        self.assertEqual(events[0].payload["y"], 12.25)

    async def test_invalid_visibility_payload_raises_value_error(self):
        page = EventCapablePage()
        monitor = PlaywrightDOMEventMonitor(page, environment_id="browser-1")
        await monitor.start()
        page.queue = [raw_event(1, "page.visibility.changed", {"state": []})]
        with self.assertRaisesRegex(ValueError, "visibility state"):
            await monitor.collect_events()


class PlaywrightEventObservationIntegrationTests(unittest.IsolatedAsyncioTestCase):
    async def test_browser_observation_includes_incremental_events_when_monitor_is_attached(self):
        page = EventCapablePage()
        monitor = PlaywrightDOMEventMonitor(page, environment_id="browser-1")
        await monitor.start()
        page.queue = [raw_event(1, "page.scrolled", {"x": 0, "y": 250})]
        adapter = PlaywrightBrowserAdapter(page, environment_id="browser-1", event_monitor=monitor)
        observation = await adapter.observe(
            ObservationRequest(environment_id="browser-1", requested_by="user-1")
        )
        self.assertEqual(len(observation.events), 1)
        self.assertEqual(observation.events[0].event_type, "page.scrolled")
        self.assertEqual(observation.events[0].payload["y"], 250)


if __name__ == "__main__":
    unittest.main()
