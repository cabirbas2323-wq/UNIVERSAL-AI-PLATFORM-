/** Read-only Playwright browser adapter contract.
 *
 * Native Chromium browser execution is stripped in the AI Studio web container;
 * this adapter exposes its descriptor and privacy-preserving contract in the
 * Environment Registry and reports unsupported live observation cleanly.
 */

import { CoordinateSpace } from "../environment/coordinates.js";
import {
  AdapterDescriptor,
  EnvironmentObservation,
  ObservationRequest,
  ReadOnlyEnvironmentAdapter,
} from "../environment/models.js";

export class PlaywrightBrowserAdapter implements ReadOnlyEnvironmentAdapter {
  public readonly descriptor: AdapterDescriptor = {
    adapterId: "playwright-browser",
    displayName: "Playwright Browser Observer",
    version: "0.2.0",
    supportedSpaces: [CoordinateSpace.VIEWPORT],
    capabilities: [
      "observe.dom.interactive-elements",
      "observe.viewport-geometry",
      "observe.page-origin",
      "observe.dom.events.incremental",
    ],
    metadata: {
      access_mode: "read_only",
      driver: "playwright-async-page (stubbed in web container)",
      form_values: "never_collected",
      page_title: "opt_in",
      visible_text: "opt_in",
      incremental_events: "opt_in",
    },
  };

  async observe(_request: ObservationRequest): Promise<EnvironmentObservation> {
    throw new Error(
      "Not yet migrated: live Chromium Playwright browser driver is unavailable in this runtime"
    );
  }
}
