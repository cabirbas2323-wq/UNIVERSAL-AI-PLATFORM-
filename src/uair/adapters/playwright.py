"""Read-structured-first browser adapter for synchronous Playwright pages.

The adapter intentionally does not import Playwright at module import time.
Pass an already-created sync_api Page object, so Playwright remains optional.
"""
from __future__ import annotations

from collections.abc import Iterable
from urllib.parse import urljoin, urlsplit

from uair.adapter import EnvironmentAdapter
from uair.events import EventBus, RuntimeEvent
from uair.models import (
    ActionExecution, ActionRequest, Capability, CapabilityRisk,
    EnvironmentDescriptor, Observation, ObservationKind, VerificationResult,
)

_INTERACTIVE_ELEMENTS_SCRIPT = """(elements, limit) => elements.slice(0, limit).map((element, index) => {
  const rects = element.getClientRects();
  const text = (element.innerText || element.textContent || "")
    .replace(/\\s+/g, " ").trim().slice(0, 160);
  return {
    index, tag: element.tagName.toLowerCase(),
    role: element.getAttribute("role"), text,
    aria_label: element.getAttribute("aria-label"),
    title: element.getAttribute("title"),
    name: element.getAttribute("name"),
    input_type: element.getAttribute("type"),
    placeholder: element.getAttribute("placeholder"),
    href: element.getAttribute("href"),
    disabled: Boolean(element.disabled),
    rendered: rects.length > 0
  };
})"""

_TARGET_METADATA_SCRIPT = """element => {
  const form = element.closest("form");
  return {
    tag: element.tagName.toLowerCase(),
    role: element.getAttribute("role"),
    href: element.getAttribute("href"),
    target: element.getAttribute("target"),
    form_action: form ? form.getAttribute("action") : null
  };
}"""


def _origin(value: str) -> tuple[str, str, int | None]:
    """Normalize a URL to its scheme/host/port origin."""
    parts = urlsplit(value)
    scheme = parts.scheme.lower()
    if scheme not in {"http", "https"} or not parts.hostname:
        raise ValueError("Only absolute HTTP(S) origins are supported.")
    try:
        port = parts.port
    except ValueError as exc:
        raise ValueError("URL contains an invalid port.") from exc
    if port is None:
        port = 443 if scheme == "https" else 80
    return scheme, parts.hostname.lower(), port


class PlaywrightAdapter(EnvironmentAdapter):
    """Expose a browser page as structured state with opt-in click actions.

    Read access is enabled by default. Clicks require:
    - allow_interactions=True when constructing the adapter;
    - browser.click in the runtime policy allowlist;
    - approved=True when asking the runtime to perform the action.

    Clicks also require an expected_url and/or expected_text postcondition.
    """

    def __init__(
        self,
        page,
        environment_id: str = "browser",
        allowed_origins: Iterable[str] | None = None,
        allow_interactions: bool = False,
        max_body_chars: int = 12_000,
        max_elements: int = 100,
        max_accessibility_chars: int = 10_000,
        event_bus: EventBus | None = None,
    ) -> None:
        if max_body_chars < 1 or max_elements < 1 or max_accessibility_chars < 1:
            raise ValueError("Observation limits must be positive.")
        self._page = page
        self._allow_interactions = allow_interactions
        self._max_body_chars = max_body_chars
        self._max_elements = max_elements
        self._max_accessibility_chars = max_accessibility_chars
        self.events = event_bus or EventBus()

        current_origin = _origin(str(page.url))
        configured_origins = (
            [str(item) for item in allowed_origins]
            if allowed_origins is not None
            else [str(page.url)]
        )
        self._allowed_origins = frozenset(_origin(item) for item in configured_origins)
        if not self._allowed_origins:
            raise ValueError("At least one allowed origin is required.")
        if current_origin not in self._allowed_origins:
            raise ValueError("The page's current origin is not in allowed_origins.")

        capabilities = [Capability("browser.read", "Read the page DOM and control metadata.")]
        if allow_interactions:
            capabilities.append(
                Capability(
                    "browser.click",
                    "Click one unique, visible DOM element after explicit approval.",
                    risk=CapabilityRisk.WRITE,
                )
            )
        self._descriptor = EnvironmentDescriptor(
            environment_id=environment_id,
            name="Playwright browser page",
            adapter_name="playwright",
            capabilities=tuple(capabilities),
            read_capability="browser.read",
            metadata={
                "browser": "Playwright sync API",
                "accessibility_snapshot": "optional_locator_aria_snapshot",
                "mode": "read_write" if allow_interactions else "read_only",
                "allowed_origins": sorted(
                    f"{scheme}://{host}:{port}"
                    for scheme, host, port in self._allowed_origins
                ),
            },
        )
        self._bind_page_events()

    @property
    def descriptor(self) -> EnvironmentDescriptor:
        return self._descriptor

    def _bind_page_events(self) -> None:
        """Forward main-frame lifecycle events to the adapter's event bus."""
        on = getattr(self._page, "on", None)
        if not callable(on):
            return
        on("framenavigated", self._on_frame_navigated)
        on("domcontentloaded", lambda: self._publish_event("browser.dom_content_loaded"))
        on("load", lambda: self._publish_event("browser.load"))

    def _publish_event(self, topic: str, url: str | None = None) -> None:
        self.events.publish(
            RuntimeEvent(
                topic=topic,
                environment_id=self.descriptor.environment_id,
                payload={"url": url or str(self._page.url), "adapter": "playwright"},
            )
        )

    def _on_frame_navigated(self, frame) -> None:
        main_frame = getattr(self._page, "main_frame", None)
        if main_frame is not None and frame != main_frame:
            return
        self._publish_event("browser.navigation", str(getattr(frame, "url", self._page.url)))

    def _ensure_current_origin_allowed(self) -> None:
        if _origin(str(self._page.url)) not in self._allowed_origins:
            raise ValueError("Current browser page is outside the adapter's allowed origins.")

    def _read_snapshot(self) -> Observation:
        self._ensure_current_origin_allowed()
        url = str(self._page.url)
        title = str(self._page.title())
        body_locator = self._page.locator("body")
        body_text = body_locator.inner_text(timeout=5_000)
        truncated = len(body_text) > self._max_body_chars
        if truncated:
            body_text = body_text[: self._max_body_chars]

        accessibility_snapshot = None
        accessibility_snapshot_error = None
        accessibility_snapshot_truncated = False
        aria_snapshot = getattr(body_locator, "aria_snapshot", None)
        if callable(aria_snapshot):
            try:
                accessibility_snapshot = aria_snapshot(timeout=5_000)
                if not isinstance(accessibility_snapshot, str):
                    accessibility_snapshot = None
                    accessibility_snapshot_error = "unexpected_return_type"
                elif len(accessibility_snapshot) > self._max_accessibility_chars:
                    accessibility_snapshot = accessibility_snapshot[: self._max_accessibility_chars]
                    accessibility_snapshot_truncated = True
            except Exception as exc:
                # DOM inspection remains useful when an installed Playwright/browser
                # cannot produce an accessibility snapshot for this page.
                accessibility_snapshot_error = type(exc).__name__
        else:
            accessibility_snapshot_error = "not_supported_by_installed_playwright"

        elements = self._page.locator(
            "a,button,input,select,textarea,[role]"
        ).evaluate_all(_INTERACTIVE_ELEMENTS_SCRIPT, self._max_elements)

        return Observation(
            environment_id=self.descriptor.environment_id,
            adapter_name=self.descriptor.adapter_name,
            kind=ObservationKind.STRUCTURED_STATE,
            data={
                "url": url,
                "title": title,
                "body_text": body_text,
                "body_text_truncated": truncated,
                "accessibility_snapshot": accessibility_snapshot,
                "accessibility_snapshot_available": accessibility_snapshot is not None,
                "accessibility_snapshot_truncated": accessibility_snapshot_truncated,
                "accessibility_snapshot_error": accessibility_snapshot_error,
                "interactive_elements": elements,
                "element_count_returned": len(elements),
                "evidence_source": "playwright_dom",
            },
            source_reference=url,
            # DOM presence alone does not prove that the whole page is currently
            # visible to the user (for example, the tab may be backgrounded).
            visible_to_user=None,
        )

    def observe(self) -> tuple[Observation, ...]:
        """Read a bounded DOM snapshot; no screenshot or pixel inference is used."""
        return (self._read_snapshot(),)

    def execute(self, action: ActionRequest) -> ActionExecution:
        if action.operation != "browser.click" or action.required_capability != "browser.click":
            return ActionExecution(False, message="Only browser.click is supported.")
        if not self._allow_interactions:
            return ActionExecution(False, message="This adapter was configured as read-only.")
        self._ensure_current_origin_allowed()

        selector = action.parameters.get("selector")
        if not isinstance(selector, str) or not selector.strip() or len(selector) > 512:
            return ActionExecution(False, message="A non-empty CSS selector (max 512 chars) is required.")

        expected_url = action.parameters.get("expected_url")
        expected_text = action.parameters.get("expected_text")
        if expected_url is None and expected_text is None:
            return ActionExecution(
                False,
                message="Provide expected_url and/or expected_text so the click can be verified.",
            )
        if expected_url is not None:
            if not isinstance(expected_url, str):
                return ActionExecution(False, message="expected_url must be a string.")
            try:
                expected_absolute = urljoin(str(self._page.url), expected_url)
                if _origin(expected_absolute) not in self._allowed_origins:
                    return ActionExecution(False, message="expected_url is outside allowed origins.")
            except ValueError:
                return ActionExecution(False, message="expected_url must be an allowed HTTP(S) URL.")
        else:
            expected_absolute = None

        if expected_text is not None and (
            not isinstance(expected_text, str) or not expected_text
        ):
            return ActionExecution(False, message="expected_text must be a non-empty string.")

        locator = self._page.locator(selector)
        count = locator.count()
        if count != 1:
            return ActionExecution(
                False,
                message=f"Selector must resolve to exactly one element; found {count}.",
            )
        if not locator.is_visible():
            return ActionExecution(False, message="Target element is not visible.")

        metadata = locator.evaluate(_TARGET_METADATA_SCRIPT)
        if str(metadata.get("target") or "").lower() == "_blank":
            return ActionExecution(False, message="New-tab targets are not supported by this adapter.")
        for candidate in (metadata.get("href"), metadata.get("form_action")):
            if candidate:
                resolved = urljoin(str(self._page.url), str(candidate))
                try:
                    if _origin(resolved) not in self._allowed_origins:
                        return ActionExecution(
                            False,
                            message="External link or form targets are blocked by the origin allowlist.",
                        )
                except ValueError:
                    return ActionExecution(False, message="Non-HTTP(S) click targets are blocked.")

        before_url = str(self._page.url)
        locator.click(timeout=5_000)
        after_url = str(self._page.url)
        try:
            post_click_origin_allowed = _origin(after_url) in self._allowed_origins
        except ValueError:
            # The click may have executed and navigated to a non-HTTP URL. Keep
            # that fact as unverified instead of misreporting the click as failed.
            post_click_origin_allowed = False
        return ActionExecution(
            True,
            output={
                "selector": selector,
                "before_url": before_url,
                "after_url": after_url,
                "expected_url": expected_absolute,
                "expected_text": expected_text,
                "post_click_origin_allowed": post_click_origin_allowed,
            },
            message="Playwright dispatched the click; postconditions still need verification.",
        )

    def verify(
        self, action: ActionRequest, execution: ActionExecution
    ) -> VerificationResult:
        if not execution.success:
            return VerificationResult(False, note="Execution did not succeed.")
        output = execution.output
        if not output.get("post_click_origin_allowed", False):
            return VerificationResult(
                False,
                note="The page navigated outside allowed origins; the action is not verified.",
            )

        observation = self._read_snapshot()
        expected_url = output.get("expected_url")
        expected_text = output.get("expected_text")
        checks: list[bool] = []
        if expected_url is not None:
            checks.append(observation.source_reference == expected_url)
        if expected_text is not None:
            checks.append(expected_text in observation.data["body_text"])

        verified = bool(checks) and all(checks)
        return VerificationResult(
            verified=verified,
            evidence_ids=(observation.evidence_id,) if verified else (),
            note=(
                "The requested postcondition is present in the current DOM snapshot."
                if verified
                else "The click ran, but the requested postcondition was not observed."
            ),
        )
