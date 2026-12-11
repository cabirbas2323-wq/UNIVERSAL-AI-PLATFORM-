"""Read-only adapter for an already-authorized Playwright async Page."""

from __future__ import annotations

from datetime import datetime, timezone
import math
from typing import Mapping, Protocol, Any

from uap_environment import (
    AdapterDescriptor,
    CoordinateFrame,
    CoordinateOrigin,
    CoordinateSpace,
    CoordinateUnit,
    ElementSnapshot,
    EnvironmentObservation,
    Evidence,
    EvidenceSource,
    ObservationRequest,
    Rect,
)


class AsyncPageLike(Protocol):
    """Small structural type so tests and compatible page wrappers need no import."""

    async def evaluate(self, expression: str, arg: Mapping[str, object]) -> Mapping[str, Any]: ...


_SNAPSHOT_SCRIPT = r"""
(options) => {
  const viewportWidth = Math.max(1, window.innerWidth || document.documentElement.clientWidth);
  const viewportHeight = Math.max(1, window.innerHeight || document.documentElement.clientHeight);
  const selectors = [
    "button",
    "input",
    "textarea",
    "select",
    "a[href]",
    '[role="button"]',
    '[role="link"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="tab"]',
    '[contenteditable="true"]'
  ].join(",");

  const getRole = (element, tag, inputType) => {
    const explicitRole = element.getAttribute("role");
    if (explicitRole) return explicitRole;

    if (tag === "button" || (tag === "input" && ["button", "submit", "reset", "image"].includes(inputType))) return "button";
    if (tag === "a") return "link";
    if (tag === "textarea" || element.isContentEditable) return "textbox";
    if (tag === "select") return "combobox";
    if (tag === "input") {
      if (inputType === "checkbox") return "checkbox";
      if (inputType === "radio") return "radio";
      if (inputType === "search") return "searchbox";
      return "textbox";
    }
    return "generic";
  };

  const candidates = Array.from(document.querySelectorAll(selectors));
  const elements = candidates.map((element, index) => {
    const tag = element.tagName.toLowerCase();
    const inputType = tag === "input" ? (element.type || "text").toLowerCase() : null;

    // Secret-bearing and non-user-facing fields are never collected.
    if (inputType === "password" || inputType === "hidden") return null;

    const style = window.getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    const visible =
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      Number(style.opacity) > 0 &&
      element.getAttribute("aria-hidden") !== "true" &&
      rect.width > 0 &&
      rect.height > 0 &&
      rect.right > 0 &&
      rect.bottom > 0 &&
      rect.left < viewportWidth &&
      rect.top < viewportHeight;

    if (!visible) return null;

    const role = getRole(element, tag, inputType);
    const labelElement = element.labels && element.labels.length ? element.labels[0] : null;
    const associatedLabel = labelElement ? labelElement.innerText : "";
    const visibleText = options.includeText && ["button", "link", "tab"].includes(role)
      ? (element.innerText || element.textContent || "")
      : "";
    const rawLabel =
      element.getAttribute("aria-label") ||
      associatedLabel ||
      element.getAttribute("placeholder") ||
      visibleText ||
      "";
    const label = rawLabel.replace(/\s+/g, " ").trim().slice(0, 160) || null;

    return {
      tag,
      index,
      role,
      label,
      bounds: {
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height
      },
      enabled: !element.matches(":disabled") && element.getAttribute("aria-disabled") !== "true",
      inputType
    };
  }).filter(Boolean).slice(0, options.maxElements);

  let origin = null;
  try {
    origin = new URL(window.location.href).origin;
    if (origin === "null") origin = null;
  } catch (_) {
    origin = null;
  }

  return {
    viewport: {
      width: viewportWidth,
      height: viewportHeight,
      scrollX: window.scrollX || 0,
      scrollY: window.scrollY || 0
    },
    devicePixelRatio: window.devicePixelRatio || 1,
    origin,
    title: document.title || "",
    readyState: document.readyState,
    elements
  };
}
"""


class PlaywrightBrowserAdapter:
    """Expose limited DOM observations from one Playwright async Page.

    The page must already be selected and authorized by the host application.
    This adapter intentionally has no action method and implements the
    read-only adapter contract only.
    """

    def __init__(
        self,
        page: AsyncPageLike,
        environment_id: str,
        *,
        max_elements: int = 100,
        include_text: bool = False,
        include_page_title: bool = False,
    ) -> None:
        if not isinstance(environment_id, str) or not environment_id.strip():
            raise ValueError("environment_id must not be empty")
        if not isinstance(max_elements, int) or isinstance(max_elements, bool) or not 1 <= max_elements <= 500:
            raise ValueError("max_elements must be an integer between 1 and 500")
        self._page = page
        self._environment_id = environment_id
        self._max_elements = max_elements
        self._include_text = include_text
        self._include_page_title = include_page_title

    @property
    def descriptor(self) -> AdapterDescriptor:
        return AdapterDescriptor(
            adapter_id="playwright-browser",
            display_name="Playwright Browser Observer",
            version="0.1.0",
            supported_spaces=(CoordinateSpace.VIEWPORT,),
            capabilities=(
                "observe.dom.interactive-elements",
                "observe.viewport-geometry",
                "observe.page-origin",
            ),
            metadata={
                "access_mode": "read_only",
                "driver": "playwright-async-page",
                "form_values": "never_collected",
                "page_title": "opt_in",
                "visible_text": "opt_in",
            },
        )

    async def observe(self, request: ObservationRequest) -> EnvironmentObservation:
        if request.environment_id != self._environment_id:
            raise ValueError("Observation request environment_id does not match this adapter")
        if request.include_visual_evidence:
            raise NotImplementedError("This adapter does not capture visual evidence")
        if request.since_event_id is not None:
            raise NotImplementedError("Incremental event subscriptions are not implemented yet")

        payload = await self._page.evaluate(
            _SNAPSHOT_SCRIPT,
            {
                "maxElements": self._max_elements,
                "includeText": self._include_text,
            },
        )
        if not isinstance(payload, Mapping):
            raise ValueError("Playwright returned an invalid observation payload")

        viewport = _require_mapping(payload.get("viewport"), "viewport")
        width = _positive_number(viewport.get("width"), "viewport.width")
        height = _positive_number(viewport.get("height"), "viewport.height")
        scroll_x = _finite_number(viewport.get("scrollX", 0), "viewport.scrollX")
        scroll_y = _finite_number(viewport.get("scrollY", 0), "viewport.scrollY")
        device_pixel_ratio = _positive_number(payload.get("devicePixelRatio", 1), "devicePixelRatio")

        frame_id = f"{self._environment_id}:viewport"
        frame = CoordinateFrame(
            frame_id=frame_id,
            space=CoordinateSpace.VIEWPORT,
            width=width,
            height=height,
            unit=CoordinateUnit.PIXEL,
            origin=CoordinateOrigin.TOP_LEFT,
            scale_factor=1.0,
            screen_offset_x=None,
            screen_offset_y=None,
        )

        raw_elements = payload.get("elements", [])
        if not isinstance(raw_elements, list):
            raise ValueError("Playwright returned an invalid elements collection")

        elements: list[ElementSnapshot] = []
        for item in raw_elements[: self._max_elements]:
            if not isinstance(item, Mapping):
                continue
            input_type = item.get("inputType")
            if isinstance(input_type, str) and input_type.lower() in {"password", "hidden"}:
                continue

            tag = item.get("tag")
            role = item.get("role")
            index = item.get("index")
            if not isinstance(tag, str) or not isinstance(role, str):
                continue
            if not isinstance(index, int) or isinstance(index, bool) or index < 0:
                continue

            bounds_data = _require_mapping(item.get("bounds"), "element.bounds")
            bounds = Rect(
                x=_finite_number(bounds_data.get("x"), "element.bounds.x"),
                y=_finite_number(bounds_data.get("y"), "element.bounds.y"),
                width=_positive_number(bounds_data.get("width"), "element.bounds.width"),
                height=_positive_number(bounds_data.get("height"), "element.bounds.height"),
            )

            label = item.get("label")
            if not isinstance(label, str):
                label = None
            attributes = {"tag": tag}
            if isinstance(input_type, str):
                attributes["input_type"] = input_type.lower()

            elements.append(
                ElementSnapshot(
                    element_id=f"dom:{index}:{tag}",
                    role=role,
                    label=label,
                    bounds=bounds,
                    frame_id=frame_id,
                    visible=True,
                    enabled=bool(item.get("enabled", True)),
                    attributes=attributes,
                )
            )

        now = datetime.now(timezone.utc)
        metadata: dict[str, object] = {
            "viewport_width": width,
            "viewport_height": height,
            "scroll_x": scroll_x,
            "scroll_y": scroll_y,
            "device_pixel_ratio": device_pixel_ratio,
            "document_ready_state": str(payload.get("readyState", "unknown")),
            "coordinate_units": "css_pixel",
            "form_values_collected": False,
            "full_url_collected": False,
        }
        origin = payload.get("origin")
        if isinstance(origin, str) and origin:
            metadata["page_origin"] = origin
        if self._include_page_title:
            title = payload.get("title")
            if isinstance(title, str):
                metadata["page_title"] = title[:200]

        evidence = Evidence(
            source=EvidenceSource.STRUCTURAL,
            description=(
                "Captured visible interactive DOM element metadata and viewport geometry. "
                "Form values, cookies, storage, and full URLs were not collected."
            ),
            captured_at=now,
        )

        return EnvironmentObservation(
            observation_id=f"playwright:{now.timestamp()}",
            environment_id=self._environment_id,
            adapter_id=self.descriptor.adapter_id,
            captured_at=now,
            frames=(frame,),
            elements=tuple(elements),
            evidence=(evidence,),
            metadata=metadata,
        )


def _require_mapping(value: object, name: str) -> Mapping[str, Any]:
    if not isinstance(value, Mapping):
        raise ValueError(f"Playwright returned invalid {name} data")
    return value


def _finite_number(value: object, name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"{name} must be a finite number")
    return float(value)


def _positive_number(value: object, name: str) -> float:
    result = _finite_number(value, name)
    if result <= 0:
        raise ValueError(f"{name} must be greater than zero")
    return result
