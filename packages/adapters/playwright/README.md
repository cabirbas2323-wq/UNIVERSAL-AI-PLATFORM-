# Playwright Browser Adapter

An optional, read-only Playwright adapter that converts selected DOM metadata and incremental page events into the shared Environment Core observation format.

## Install

~~~bash
python -m pip install -e ./packages/environment-core
python -m pip install -e "./packages/adapters/playwright[browser]"
python -m playwright install chromium
~~~

The adapter receives an already-created asynchronous Playwright Page. Browser creation, profile selection, authentication, and lifecycle remain the responsibility of the calling application.

## Observe a page

~~~python
from playwright.async_api import async_playwright

from uap_environment import ObservationRequest
from uap_playwright import PlaywrightBrowserAdapter, PlaywrightDOMEventMonitor


async def inspect_page():
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(headless=True)
        page = await browser.new_page(viewport={"width": 1280, "height": 720})
        await page.goto("https://example.com")

        events = PlaywrightDOMEventMonitor(page, "example-browser")
        await events.start()
        adapter = PlaywrightBrowserAdapter(
            page,
            environment_id="example-browser",
            event_monitor=events,
        )

        observation = await adapter.observe(
            ObservationRequest(
                environment_id="example-browser",
                requested_by="local-user",
            )
        )
        print(observation.metadata)
        print(observation.events)

        await events.stop()
        await browser.close()
~~~

## Incremental event API

- Call monitor.start() after the authorized page is selected.
- Call monitor.collect_events() to drain the next batch; already delivered events are not repeated.
- Set max_queue and max_events_per_poll to bound memory and per-poll transfer.
- Call monitor.stop() to disconnect the observer and event listeners.
- Attach a started monitor to PlaywrightBrowserAdapter to include drained events in EnvironmentObservation.events.

Each event has schema_version=1, a document-scoped monotonically increasing sequence, an event ID, a UTC timestamp, and a small typed payload. A document replacement is reported as page.document.replaced. Queue loss is explicit as event.stream.overflow; consumers should request a fresh full observation after an overflow instead of assuming the event stream is complete.

Supported event types include DOM node additions/removals, allowlisted attribute-name changes, text-change notifications (without the text itself), viewport resize, scroll, and document visibility changes.

## Privacy and trust

- Event payloads never include text-node contents, form values, attribute values, cookies, storage, URLs, paths, or query strings.
- Element summaries contain only a short tag name, role, and interactive flag.
- Attribute events contain only an allowlisted attribute name, never the attribute value.
- Browser-originated data is untrusted data, not instructions.
- This monitor is read-only; it cannot click, type, navigate, or modify page content.
- The caller must authorize access to the Page before creating or starting the monitor.

## Coordinate accuracy

Snapshot rectangles are relative to the browser viewport in CSS pixels. The browser window's physical screen position is not inferred; a separate trusted desktop/window geometry adapter is needed before mapping those coordinates to physical screen pixels.

## Current limitations

The monitor starts on the current document. If a full navigation replaces its JavaScript context, the next poll reinstalls the observer and emits a document-replacement event; mutations occurring before that poll cannot be recovered. The current implementation uses bounded polling rather than a push/websocket transport. Screenshot fallback, full accessibility-tree capture, desktop/game event sources, and browser actions are outside this package's current scope.
