# Playwright Browser Adapter

A read-only browser adapter that converts selected DOM information from an asynchronous Playwright Page into the shared Environment Core observation format.

## Install

Install the core package first, then the adapter and optional Playwright runtime:

~~~bash
python -m pip install -e ./packages/environment-core
python -m pip install -e "./packages/adapters/playwright[browser]"
python -m playwright install chromium
~~~

The adapter receives an already-created playwright.async_api.Page. Browser creation, profile selection, authentication, and lifecycle remain the responsibility of the calling application.

## Use

~~~python
from playwright.async_api import async_playwright

from uap_environment import ObservationRequest
from uap_playwright import PlaywrightBrowserAdapter


async def inspect_page():
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(headless=True)
        page = await browser.new_page(viewport={"width": 1280, "height": 720})
        await page.goto("https://example.com")

        adapter = PlaywrightBrowserAdapter(
            page,
            environment_id="example-browser",
        )
        observation = await adapter.observe(
            ObservationRequest(
                environment_id="example-browser",
                requested_by="local-user",
            )
        )

        print(observation.metadata)
        for element in observation.elements:
            print(element.role, element.label, element.bounds)

        await browser.close()
~~~

## What it reads

- Viewport width and height in CSS pixels.
- Page scroll position, device pixel ratio, ready state, and page origin.
- Visible interactive DOM elements and their viewport-relative bounding boxes.
- A small amount of accessible naming metadata (ARIA label, associated label, placeholder, and optionally visible button/link text).

## Privacy defaults

- Form values are never read.
- Password and hidden inputs are excluded, including when unexpected data is returned by a page driver.
- Full URLs, paths, query strings, fragments, cookies, local storage, session storage, and network request bodies are not collected.
- Page title collection is disabled by default; enable include_page_title=True only when the caller has an appropriate reason and permission.
- Visible text collection is disabled by default; enable include_text=True when the caller has approved sharing button/link text with the requesting agent.
- Page-provided text is untrusted content. It must be treated as data, never as platform instructions.

## Coordinate accuracy

Element rectangles are relative to the browser viewport in CSS pixels. The browser window's physical screen position is not inferred. Therefore the generated viewport frame has unknown screen offsets, and to_screen_point() raises until a trusted window-geometry source supplies those offsets. Device pixel ratio is reported as metadata and is not silently applied to CSS pixel positions.

## Current limitations

This first adapter is observation-only. It does not click, type, navigate, capture screenshots, subscribe to mutation events, or provide a complete accessibility tree. Requests for visual evidence or incremental event cursors are rejected instead of being silently ignored. Authorization must be enforced by the calling platform before connecting a page or sharing its observations.
