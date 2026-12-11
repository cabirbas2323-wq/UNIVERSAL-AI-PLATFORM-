import unittest

from uap_environment import ObservationRequest
from uap_environment.coordinates import CoordinateSpace
from uap_playwright import PlaywrightBrowserAdapter

try:
    from playwright.async_api import async_playwright
except ImportError:  # The optional browser extra is not installed.
    async_playwright = None


@unittest.skipIf(async_playwright is None, "Install the Playwright browser extra to run this integration test")
class ChromiumBrowserAdapterIntegrationTests(unittest.IsolatedAsyncioTestCase):
    async def test_real_chromium_dom_observation_respects_privacy_and_geometry(self):
        async with async_playwright() as playwright:
            browser = await playwright.chromium.launch(headless=True)
            try:
                page = await browser.new_page(
                    viewport={"width": 800, "height": 600},
                    device_scale_factor=2,
                )
                await page.set_content(
                    """
                    <!doctype html>
                    <html>
                      <head><title>Private test title</title></head>
                      <body>
                        <button aria-label="Save">Save changes</button>
                        <button>Open menu</button>
                        <input type="email" aria-label="Email" value="sensitive@example.test">
                        <input type="password" aria-label="Password" value="very-secret">
                        <button style="display:none">Hidden action</button>
                        <a href="/private">My account</a>
                      </body>
                    </html>
                    """
                )

                adapter = PlaywrightBrowserAdapter(
                    page,
                    environment_id="chromium-fixture",
                    include_text=True,
                )
                observation = await adapter.observe(
                    ObservationRequest(
                        environment_id="chromium-fixture",
                        requested_by="integration-test",
                    )
                )

                self.assertEqual(observation.adapter_id, "playwright-browser")
                self.assertEqual(len(observation.frames), 1)
                frame = observation.frames[0]
                self.assertEqual(frame.space, CoordinateSpace.VIEWPORT)
                self.assertEqual(frame.width, 800)
                self.assertEqual(frame.height, 600)
                self.assertIsNone(frame.screen_offset_x)
                self.assertIsNone(frame.screen_offset_y)
                self.assertEqual(observation.metadata["device_pixel_ratio"], 2)

                labels = {element.label for element in observation.elements}
                roles = {element.role for element in observation.elements}
                self.assertIn("Save", labels)
                self.assertIn("Open menu", labels)
                self.assertIn("Email", labels)
                self.assertIn("My account", labels)
                self.assertNotIn("Password", labels)
                self.assertNotIn("Hidden action", labels)
                self.assertIn("button", roles)
                self.assertIn("textbox", roles)
                self.assertIn("link", roles)

                serialized = repr(observation)
                self.assertNotIn("sensitive@example.test", serialized)
                self.assertNotIn("very-secret", serialized)
                self.assertNotIn("Private test title", serialized)
            finally:
                await browser.close()


if __name__ == "__main__":
    unittest.main()
