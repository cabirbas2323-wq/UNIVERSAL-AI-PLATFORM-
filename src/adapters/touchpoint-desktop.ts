/**
 * Optional read-only native desktop observer backed by the MIT-licensed
 * Touchpoint Python package. The helper is a separate process and exposes
 * only window discovery + bounded accessibility metadata; no action API is
 * called or exposed here.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AxisDirection,
  CoordinateFrame,
  CoordinateOrigin,
  CoordinateSpace,
  CoordinateUnit,
  type Rect,
} from "../environment/coordinates.js";
import {
  EvidenceSource,
  type AdapterDescriptor,
  type ElementSnapshot,
  type EnvironmentObservation,
  type ObservationRequest,
  type ReadOnlyEnvironmentAdapter,
} from "../environment/models.js";
import { NotFoundError, PlatformError, ValidationError } from "../platform/models.js";
import { parseStrictJson } from "../mcp-host/strict-json.js";

const MAX_ELEMENTS = 120;
const MAX_LABEL_LENGTH = 160;
const MAX_STDOUT_CHARS = 1_500_000;
const HELPER_TIMEOUT_MS = 10_000;
const SAFE_STATES = new Set([
  "visible", "showing", "enabled", "sensitive", "focusable", "focused",
  "selected", "checked", "pressed", "expanded", "collapsed", "required",
  "invalid", "read_only", "editable", "busy", "offscreen",
]);

type HelperRunner = (request: Record<string, unknown>) => Promise<unknown>;

interface TouchpointWindow {
  readonly id: string;
  readonly title?: string;
  readonly app?: string;
  readonly pid?: number;
  readonly position: [number, number];
  readonly size: [number, number];
  readonly is_active: boolean;
  readonly is_visible: boolean;
}

interface TouchpointElement {
  readonly id: string;
  readonly role: string;
  readonly name?: string;
  readonly bounds: [number, number, number, number];
  readonly states: string[];
}

interface TouchpointPayload {
  readonly windows: TouchpointWindow[];
  readonly elements?: TouchpointElement[];
  readonly truncated?: boolean;
}

export interface TouchpointDesktopAdapterOptions {
  readonly pythonExecutable?: string;
  readonly helperPath?: string;
  readonly runner?: HelperRunner;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFinitePair(value: unknown): value is [number, number] {
  return Array.isArray(value) && value.length === 2 &&
    value.every((item) => typeof item === "number" && Number.isFinite(item));
}

function parseWindow(value: unknown): TouchpointWindow | null {
  if (!isRecord(value) || typeof value.id !== "string" || !value.id ||
      !isFinitePair(value.position) || !isFinitePair(value.size) ||
      value.size[0] <= 0 || value.size[1] <= 0 ||
      !Number.isFinite(value.position[0] + value.size[0]) ||
      !Number.isFinite(value.position[1] + value.size[1]) ||
      !Object.hasOwn(value, "is_active") || !Object.hasOwn(value, "is_visible") ||
      typeof value.is_active !== "boolean" || typeof value.is_visible !== "boolean") {
    return null;
  }
  return {
    id: value.id,
    position: value.position,
    size: value.size,
    is_active: value.is_active,
    is_visible: value.is_visible,
    ...(typeof value.title === "string" ? { title: value.title.slice(0, MAX_LABEL_LENGTH) } : {}),
    ...(typeof value.app === "string" ? { app: value.app.slice(0, MAX_LABEL_LENGTH) } : {}),
    ...(typeof value.pid === "number" && Number.isInteger(value.pid) ? { pid: value.pid } : {}),
  };
}

function parseElement(value: unknown): TouchpointElement | null {
  if (!isRecord(value) || typeof value.id !== "string" || !value.id ||
      typeof value.role !== "string" || !value.role ||
      !Array.isArray(value.bounds) || value.bounds.length !== 4 ||
      !value.bounds.every((item) => typeof item === "number" && Number.isFinite(item)) ||
      value.bounds[2] < 0 || value.bounds[3] < 0 ||
      !Number.isFinite(value.bounds[0] + value.bounds[2]) || !Number.isFinite(value.bounds[1] + value.bounds[3]) ||
      !Array.isArray(value.states) ||
      !value.states.every((item) => typeof item === "string")) {
    return null;
  }
  return {
    id: value.id,
    role: value.role.slice(0, 80),
    bounds: value.bounds as [number, number, number, number],
    states: value.states.filter((state): state is string => SAFE_STATES.has(state)),
    ...(typeof value.name === "string" ? { name: value.name.slice(0, MAX_LABEL_LENGTH) } : {}),
  };
}

function childEnvironment(): NodeJS.ProcessEnv {
  const allowed = [
    "PATH", "SystemRoot", "WINDIR", "USERPROFILE", "APPDATA",
    "LOCALAPPDATA", "TEMP", "TMP", "HOME", "TMPDIR", "LANG", "LC_ALL",
  ];
  const env: NodeJS.ProcessEnv = {};
  for (const key of allowed) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  // AT-SPI may need the explicitly authorised host's own local desktop
  // session routing. Do not inherit SSH-forwarded/TCP display addresses,
  // multiple D-Bus transports, arbitrary environment variables or secrets.
  const localSession: Record<string, (value: string) => boolean> = {
    DISPLAY: (value) => /^(?:unix\/?|):[0-9]+(?:\.[0-9]+)?$/.test(value),
    WAYLAND_DISPLAY: (value) => /^[A-Za-z0-9_.-]{1,108}$/.test(value) && value !== "." && value !== "..",
    XDG_RUNTIME_DIR: (value) => value.startsWith("/") && !/[\r\n\0]/.test(value),
    XAUTHORITY: (value) => value.startsWith("/") && !/[\r\n\0]/.test(value),
    DBUS_SESSION_BUS_ADDRESS: (value) => /^unix:(?:path=\/|abstract=)[^;\r\n\0]+$/.test(value),
    AT_SPI_BUS_ADDRESS: (value) => /^unix:(?:path=\/|abstract=)[^;\r\n\0]+$/.test(value),
  };
  for (const [key, valid] of Object.entries(localSession)) {
    const value = process.env[key];
    if (value !== undefined && value.length <= 4096 && valid(value)) env[key] = value;
  }
  env.TOUCHPOINT_CDP_DISCOVER = "false";
  env.TOUCHPOINT_FALLBACK_INPUT = "false";
  env.TOUCHPOINT_MAX_ELEMENTS = String(MAX_ELEMENTS);
  env.TOUCHPOINT_MAX_DEPTH = "4";
  return env;
}

function defaultRunner(pythonExecutable: string, helperPath: string): HelperRunner {
  return (request) => new Promise((resolvePromise, rejectPromise) => {
    let child;
    try {
      child = spawn(pythonExecutable, [helperPath], {
        shell: false,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        env: childEnvironment(),
      });
    } catch {
      rejectPromise(new PlatformError("Could not start the Touchpoint Python sidecar.", 503));
      return;
    }

    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (error?: Error, result?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) rejectPromise(error);
      else resolvePromise(result);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(new PlatformError("Touchpoint desktop observation timed out.", 504));
    }, HELPER_TIMEOUT_MS);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      if (stdout.length > MAX_STDOUT_CHARS) {
        child.kill();
        finish(new PlatformError("Touchpoint returned an oversized observation.", 502));
      }
    });
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < 2_000) stderr += chunk.slice(0, 2_000 - stderr.length);
    });
    child.on("error", () => {
      finish(new PlatformError("Could not start the Touchpoint Python sidecar. Check UAP_TOUCHPOINT_PYTHON.", 503));
    });
    child.on("close", (code: number | null) => {
      if (settled) return;
      if (code !== 0) {
        finish(new PlatformError(
          "Touchpoint sidecar exited unsuccessfully. Install touchpoint-py==0.3.0 and check local desktop accessibility permissions.",
          503
        ));
        return;
      }
      try {
        const parsed = parseStrictJson(stdout);
        if (!isRecord(parsed) || parsed.ok !== true) {
          finish(new PlatformError("Touchpoint returned an invalid observation response.", 502));
          return;
        }
        finish(undefined, parsed);
      } catch {
        finish(new PlatformError("Touchpoint returned malformed JSON.", 502));
      }
    });
    child.stdin.on("error", () => {
      if (!settled) finish(new PlatformError("Could not send a request to the Touchpoint sidecar.", 503));
    });
    child.stdin.end(JSON.stringify(request) + "\n");
  });
}

export class TouchpointDesktopAdapter implements ReadOnlyEnvironmentAdapter {
  public readonly descriptor: AdapterDescriptor = {
    adapterId: "touchpoint-native-desktop",
    displayName: "Touchpoint Native Accessibility Observer",
    version: "0.3.0",
    supportedSpaces: [CoordinateSpace.WINDOW],
    capabilities: [
      "observe.desktop.windows",
      "observe.desktop.accessibility-tree",
      "observe.desktop.viewport-geometry",
    ],
    metadata: {
      upstream: "https://github.com/Touchpoint-Labs/Touchpoint",
      upstream_license: "MIT",
      access_mode: "read_only_sidecar",
      supported_platforms: "Windows UI Automation, macOS Accessibility, Linux AT-SPI2",
      labels: "opt_in",
      values: "not_forwarded",
      descriptions: "not_forwarded",
      screenshots: "never_collected",
      actions: "not_exposed",
      cdp_auto_discovery: "disabled",
    },
  };

  private readonly runner: HelperRunner;

  constructor(options: TouchpointDesktopAdapterOptions = {}) {
    const pythonExecutable = options.pythonExecutable ??
      process.env.UAP_TOUCHPOINT_PYTHON ??
      (process.platform === "win32" ? "python" : "python3");
    const helperPath = options.helperPath ??
      resolve(dirname(fileURLToPath(import.meta.url)), "../../scripts/touchpoint_observer.py");
    this.runner = options.runner ?? defaultRunner(pythonExecutable, helperPath);
  }

  async listTargets(): Promise<Array<{ environmentId: string }>> {
    const raw = await this.runner({ operation: "targets" });
    const payload = this.parsePayload(raw);
    return payload.windows
      .filter((window) => window.is_visible)
      .map((window) => ({ environmentId: window.id }));
  }

  async observe(request: ObservationRequest): Promise<EnvironmentObservation> {
    if (request.includeVisualEvidence) {
      throw new ValidationError("Touchpoint desktop observation is structural-only; screenshots are not supported.");
    }
    if (!request.environmentId.trim()) {
      throw new ValidationError("environmentId is required; select a desktop window explicitly.");
    }

    const raw = await this.runner({
      operation: "observe",
      environmentId: request.environmentId,
      includeLabels: request.includeLabels === true,
    });
    const payload = this.parsePayload(raw);
    const window = payload.windows.find((item) => item.id === request.environmentId);
    // The production helper omits hidden windows. Reject a contradictory
    // injected/old helper payload rather than publishing hidden structure.
    if (!window || window.is_visible !== true) {
      throw new NotFoundError("The requested native desktop window was not found or not visible.");
    }

    if (payload.windows.length !== 1) {
      throw new PlatformError("Touchpoint returned ambiguous window scope.", 502);
    }

    const frameId = "window:" + window.id;
    const frame = new CoordinateFrame({
      frameId,
      space: CoordinateSpace.WINDOW,
      width: window.size[0],
      height: window.size[1],
      unit: CoordinateUnit.PIXEL,
      origin: CoordinateOrigin.TOP_LEFT,
      xAxis: AxisDirection.POSITIVE_RIGHT,
      yAxis: AxisDirection.POSITIVE_DOWN,
      scaleFactor: 1,
      screenOffsetX: window.position[0],
      screenOffsetY: window.position[1],
    });

    const elements: ElementSnapshot[] = (payload.elements ?? []).slice(0, MAX_ELEMENTS).map((element) => {
      const [screenX, screenY, width, height] = element.bounds;
      const bounds: Rect = {
        x: screenX - window.position[0],
        y: screenY - window.position[1],
        width,
        height,
      };
      if (![bounds.x, bounds.y, bounds.x + bounds.width, bounds.y + bounds.height].every(Number.isFinite)) {
        throw new PlatformError("Touchpoint returned invalid window-relative geometry.", 502);
      }
      const states = new Set(element.states);
      const reportsVisible = states.has("visible") || states.has("showing");
      const reportsOffscreen = states.has("offscreen");
      const attributes: Record<string, string> = {};
      for (const state of states) attributes[state] = "true";
      return {
        elementId: "touchpoint:" + element.id,
        role: element.role,
        bounds,
        frameId,
        ...(reportsVisible !== reportsOffscreen ? { visible: reportsVisible } : {}),
        ...(states.has("enabled") || states.has("sensitive")
          ? { enabled: true }
          : {}),
        attributes,
        ...(request.includeLabels === true && element.name
          ? { label: element.name.slice(0, MAX_LABEL_LENGTH) }
          : {}),
      };
    });

    const capturedAt = new Date().toISOString();
    return {
      observationId: randomUUID(),
      environmentId: window.id,
      adapterId: this.descriptor.adapterId,
      capturedAt,
      frames: [frame],
      elements,
      events: [],
      evidence: [{
        source: EvidenceSource.STRUCTURAL,
        description: "Native accessibility metadata from the Touchpoint sidecar; no page values or screenshots.",
        reference: window.id,
        capturedAt,
      }],
      metadata: {
        platform: "native_desktop",
        windowVisible: window.is_visible,
        windowActive: window.is_active,
        elementsTruncated: payload.truncated === true || payload.elements === undefined || payload.elements.length > MAX_ELEMENTS,
        elementCount: elements.length,
        // Legacy wire flags describe data exposed by UAP, not properties
        // the upstream UIA library may read internally.
        valuesCollected: false,
        descriptionsCollected: false,
        screenshotsCollected: false,
        actionsSupported: false,
        ...(request.includeLabels === true && window.app ? { application: window.app } : {}),
        ...(request.includeLabels === true && window.title ? { windowTitle: window.title } : {}),
      },
    };
  }

  private parsePayload(value: unknown): TouchpointPayload {
    if (!isRecord(value) || value.ok !== true || !Array.isArray(value.windows)) {
      throw new PlatformError("Touchpoint returned an invalid desktop observation payload.", 502);
    }
    const windows = value.windows.map(parseWindow).filter((item): item is TouchpointWindow => item !== null);
    if (windows.length !== value.windows.length || new Set(windows.map(w => w.id)).size !== windows.length) {
      throw new PlatformError("Touchpoint returned invalid window metadata.", 502);
    }
    const elementsRaw = value.elements;
    let elements: TouchpointElement[] | undefined;
    if (elementsRaw !== undefined) {
      if (!Array.isArray(elementsRaw)) {
        throw new PlatformError("Touchpoint returned invalid element metadata.", 502);
      }
      const parsedElements = elementsRaw.map(parseElement);
      if (parsedElements.some((item) => item === null)) {
        throw new PlatformError("Touchpoint returned invalid element metadata.", 502);
      }
      elements = parsedElements as TouchpointElement[];
      if (new Set(elements.map(e => e.id)).size !== elements.length) throw new PlatformError("Touchpoint returned duplicate element identities.", 502);
    }
    return {
      windows,
      ...(elements ? { elements } : {}),
      ...(value.truncated === true ? { truncated: true } : {}),
    };
  }
}
