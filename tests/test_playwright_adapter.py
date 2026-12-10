from __future__ import annotations

import unittest

from uair.adapters import PlaywrightAdapter
from uair.models import ActionRequest, ActionStatus, ObservationKind
from uair.policy import PermissionPolicy
from uair.registry import AdapterRegistry
from uair.runtime import EnvironmentRuntime
from uair.events import EventBus


class FakeFrame:
    def __init__(self, page):
        self.page = page

    @property
    def url(self):
        return self.page.url


class FakeLocator:
    def __init__(self, page, selector: str) -> None:
        self.page = page
        self.selector = selector

    def inner_text(self, timeout=0):
        return self.page.body_text

    def evaluate_all(self, script, limit):
        return self.page.elements[:limit]

    def aria_snapshot(self, timeout=0):
        if not self.page.aria_supported:
            raise NotImplementedError("ARIA snapshot is disabled in this fake page.")
        return self.page.aria_tree

    def count(self):
        return self.page.selector_counts.get(self.selector, 1)

    def is_visible(self):
        return self.page.target_visible

    def evaluate(self, script):
        return self.page.target_metadata

    def click(self, timeout=0):
        self.page.click_count += 1
        self.page.body_text = self.page.after_click_text
        if self.page.after_click_url:
            self.page.url = self.page.after_click_url


class FakePage:
    def __init__(self):
        self.url = "https://example.test/start"
        self.main_frame = FakeFrame(self)
        self.handlers = {}
        self.body_text = "Welcome"
        self.aria_supported = True
        self.aria_tree = '- main:\\n  - heading "Welcome"\\n  - button "Save"'
        self.after_click_text = "Saved successfully"
        self.after_click_url = None
        self.target_visible = True
        self.click_count = 0
        self.selector_counts = {}
        self.target_metadata = {
            "tag": "button", "role": None, "href": None,
            "target": None, "form_action": None,
        }
        self.elements = [{
            "index": 0, "tag": "button", "role": None, "text": "Save",
            "aria_label": None, "title": None, "name": "save",
            "input_type": None, "placeholder": None, "href": None,
            "disabled": False, "rendered": True,
        }]

    def on(self, event_name, handler):
        self.handlers.setdefault(event_name, []).append(handler)

    def emit(self, event_name, *args):
        for handler in self.handlers.get(event_name, []):
            handler(*args)

    def title(self):
        return "Example app"

    def locator(self, selector):
        return FakeLocator(self, selector)


def make_runtime(adapter, allowed=()):
    registry = AdapterRegistry()
    registry.register(adapter)
    return EnvironmentRuntime(
        registry=registry,
        policy=PermissionPolicy(allowed_capabilities=frozenset(allowed)),
    )


def click_action(expected_text="Saved successfully"):
    return ActionRequest(
        environment_id="browser-demo",
        operation="browser.click",
        required_capability="browser.click",
        parameters={"selector": "button[name=save]", "expected_text": expected_text},
    )


class PlaywrightAdapterTests(unittest.TestCase):
    def test_read_snapshot_uses_structured_dom_evidence(self):
        page = FakePage()
        adapter = PlaywrightAdapter(page, environment_id="browser-demo")
        runtime = make_runtime(adapter, allowed={"browser.read"})
        observation = runtime.observe("browser-demo")[0]
        self.assertEqual(observation.kind, ObservationKind.STRUCTURED_STATE)
        self.assertEqual(observation.data["url"], "https://example.test/start")
        self.assertEqual(observation.data["title"], "Example app")
        self.assertEqual(observation.data["interactive_elements"][0]["text"], "Save")
        self.assertTrue(observation.data["accessibility_snapshot_available"])
        self.assertIn('button "Save"', observation.data["accessibility_snapshot"])
        self.assertEqual(observation.source_reference, page.url)
        self.assertIsNone(observation.visible_to_user)

    def test_accessibility_snapshot_failure_keeps_dom_observation_available(self):
        page = FakePage()
        page.aria_supported = False
        adapter = PlaywrightAdapter(page, environment_id="browser-demo")
        runtime = make_runtime(adapter, allowed={"browser.read"})

        observation = runtime.observe("browser-demo")[0]

        self.assertIsNone(observation.data["accessibility_snapshot"])
        self.assertFalse(observation.data["accessibility_snapshot_available"])
        self.assertEqual(observation.data["accessibility_snapshot_error"], "NotImplementedError")
        self.assertEqual(observation.data["body_text"], "Welcome")

    def test_interaction_capability_is_absent_by_default(self):
        page = FakePage()
        adapter = PlaywrightAdapter(page, environment_id="browser-demo")
        runtime = make_runtime(adapter, allowed={"browser.click"})
        result = runtime.perform(click_action(), approved=True)
        self.assertEqual(result.status, ActionStatus.BLOCKED)
        self.assertEqual(page.click_count, 0)

    def test_click_requires_runtime_approval(self):
        page = FakePage()
        adapter = PlaywrightAdapter(page, environment_id="browser-demo", allow_interactions=True)
        runtime = make_runtime(adapter, allowed={"browser.click"})
        result = runtime.perform(click_action(), approved=False)
        self.assertEqual(result.status, ActionStatus.BLOCKED)
        self.assertEqual(page.click_count, 0)

    def test_approved_click_is_verified_by_postcondition(self):
        page = FakePage()
        adapter = PlaywrightAdapter(page, environment_id="browser-demo", allow_interactions=True)
        runtime = make_runtime(adapter, allowed={"browser.click", "browser.read"})
        result = runtime.perform(click_action(), approved=True)
        self.assertEqual(result.status, ActionStatus.VERIFIED)
        self.assertEqual(page.click_count, 1)
        self.assertTrue(result.verification.evidence_ids)

    def test_ambiguous_selector_is_not_clicked(self):
        page = FakePage()
        page.selector_counts["button[name=save]"] = 2
        adapter = PlaywrightAdapter(page, environment_id="browser-demo", allow_interactions=True)
        runtime = make_runtime(adapter, allowed={"browser.click"})
        result = runtime.perform(click_action(), approved=True)
        self.assertEqual(result.status, ActionStatus.FAILED)
        self.assertEqual(page.click_count, 0)

    def test_external_link_target_is_blocked(self):
        page = FakePage()
        page.target_metadata["href"] = "https://outside.example/leave"
        adapter = PlaywrightAdapter(page, environment_id="browser-demo", allow_interactions=True)
        runtime = make_runtime(adapter, allowed={"browser.click"})
        result = runtime.perform(click_action(), approved=True)
        self.assertEqual(result.status, ActionStatus.FAILED)
        self.assertEqual(page.click_count, 0)

    def test_redirect_outside_allowlist_is_not_reported_as_verified(self):
        page = FakePage()
        page.after_click_url = "https://outside.example/redirect"
        adapter = PlaywrightAdapter(page, environment_id="browser-demo", allow_interactions=True)
        runtime = make_runtime(adapter, allowed={"browser.click", "browser.read"})
        result = runtime.perform(click_action(), approved=True)
        self.assertEqual(result.status, ActionStatus.EXECUTED_UNVERIFIED)
        self.assertIn("outside allowed origins", result.message)
        self.assertEqual(page.click_count, 1)

    def test_wrong_postcondition_is_not_reported_as_verified(self):
        page = FakePage()
        adapter = PlaywrightAdapter(page, environment_id="browser-demo", allow_interactions=True)
        runtime = make_runtime(adapter, allowed={"browser.click", "browser.read"})
        result = runtime.perform(click_action("This message never appears"), approved=True)
        self.assertEqual(result.status, ActionStatus.EXECUTED_UNVERIFIED)
        self.assertEqual(page.click_count, 1)

    def test_main_frame_navigation_is_forwarded_to_event_bus(self):
        page = FakePage()
        bus = EventBus()
        received = []
        bus.subscribe("browser.navigation", received.append)
        PlaywrightAdapter(page, environment_id="browser-demo", event_bus=bus)

        page.url = "https://example.test/next"
        page.emit("framenavigated", page.main_frame)

        self.assertEqual(len(received), 1)
        self.assertEqual(received[0].environment_id, "browser-demo")
        self.assertEqual(received[0].payload["url"], "https://example.test/next")

    def test_subframe_navigation_is_not_reported_as_top_level_navigation(self):
        page = FakePage()
        bus = EventBus()
        received = []
        bus.subscribe("browser.navigation", received.append)
        PlaywrightAdapter(page, environment_id="browser-demo", event_bus=bus)

        page.emit("framenavigated", FakeFrame(page))

        self.assertEqual(received, [])

    def test_external_origin_is_rejected_at_construction(self):
        page = FakePage()
        with self.assertRaises(ValueError):
            PlaywrightAdapter(
                page, environment_id="browser-demo",
                allowed_origins=["https://different.example"],
            )


if __name__ == "__main__":
    unittest.main()
