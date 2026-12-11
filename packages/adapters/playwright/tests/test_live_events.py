import unittest

from uap_playwright import PlaywrightDOMEventMonitor

try:
    from playwright.async_api import async_playwright
except ImportError:
    async_playwright = None


@unittest.skipIf(async_playwright is None, "Install the Playwright browser extra to run this integration test")
class ChromiumDOMEventIntegrationTests(unittest.IsolatedAsyncioTestCase):
    async def test_real_dom_mutations_are_incremental_and_do_not_capture_text_or_values(self):
        async with async_playwright() as playwright:
            browser = await playwright.chromium.launch(headless=True)
            try:
                page = await browser.new_page(viewport={"width": 800, "height": 600})
                await page.set_content(
                    """
                    <!doctype html>
                    <html>
                      <body>
                        <button id="action" aria-expanded="false">Original private text</button>
                        <input id="email" value="private@example.test">
                      </body>
                    </html>
                    """
                )
                monitor = PlaywrightDOMEventMonitor(page, "live-events")
                await monitor.start()

                await page.evaluate(
                    """
                    () => {
                      const button = document.querySelector("#action");
                      button.setAttribute("aria-expanded", "true");
                      button.firstChild.textContent = "Changed confidential text";
                      const added = document.createElement("button");
                      added.setAttribute("aria-label", "New action");
                      added.textContent = "Do not forward this text";
                      document.body.appendChild(added);
                      const removed = document.createElement("button");
                      removed.textContent = "Temporary";
                      document.body.appendChild(removed);
                      removed.remove();
                    }
                    """
                )
                await page.wait_for_timeout(20)

                events = await monitor.collect_events()
                event_types = {event.event_type for event in events}
                self.assertIn("dom.attribute.changed", event_types)
                self.assertIn("dom.text.changed", event_types)
                self.assertIn("dom.node.added", event_types)
                self.assertIn("dom.node.removed", event_types)

                rendered = repr(events)
                self.assertNotIn("Changed confidential text", rendered)
                self.assertNotIn("Do not forward this text", rendered)
                self.assertNotIn("private@example.test", rendered)

                self.assertEqual(await monitor.collect_events(), ())
                await monitor.stop()
            finally:
                await browser.close()


if __name__ == "__main__":
    unittest.main()
