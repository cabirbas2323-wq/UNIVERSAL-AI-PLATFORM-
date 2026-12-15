"""Incremental, privacy-preserving DOM and page event monitoring."""

from __future__ import annotations

from datetime import datetime, timezone
import math
import re
from typing import Any, Mapping, Protocol

from uap_environment import EnvironmentEvent


class EventPageLike(Protocol):
    async def evaluate(self, expression: str, arg: Mapping[str, object] | None = None) -> Any: ...


_INSTALL_SCRIPT = r"""
/* UAP_EVENT_INSTALL_V1 */
(options) => {
  const key = "__uap_environment_event_stream_v1__";
  const existing = window[key];
  if (existing && existing.observer) {
    return {document_id: existing.document_id, installed: false};
  }

  const randomPart = () => {
    try {
      const values = new Uint32Array(2);
      crypto.getRandomValues(values);
      return Array.from(values).map(value => value.toString(16)).join("");
    } catch (_) {
      return String(Math.random()).slice(2);
    }
  };
  const state = {
    document_id: "doc-" + Date.now().toString(36) + "-" + randomPart(),
    sequence: 0,
    queue: [],
    max_queue: options.max_queue,
    dropped_since_poll: 0,
    dropped_total: 0,
    observer: null,
    listeners: []
  };

  const roleOf = (element) => {
    const explicit = element.getAttribute("role");
    if (explicit) return explicit.slice(0, 64);
    const tag = element.tagName.toLowerCase();
    if (tag === "button") return "button";
    if (tag === "a") return "link";
    if (tag === "textarea" || element.isContentEditable) return "textbox";
    if (tag === "select") return "combobox";
    if (tag === "input") {
      const type = (element.type || "text").toLowerCase();
      if (type === "checkbox") return "checkbox";
      if (type === "radio") return "radio";
      if (type === "search") return "searchbox";
      if (["button", "submit", "reset", "image"].includes(type)) return "button";
      return "textbox";
    }
    return "generic";
  };

  const describe = (node) => {
    const element = node && node.nodeType === 1 ? node : (node && node.parentElement);
    if (!element || !element.tagName) return {tag: "document", role: "document", interactive: false};
    const tag = element.tagName.toLowerCase();
    const interactive = element.matches(
      "button,input,textarea,select,a[href],[role], [contenteditable='true']"
    );
    return {tag: tag.slice(0, 32), role: roleOf(element), interactive: Boolean(interactive)};
  };

  const push = (eventType, payload) => {
    state.sequence += 1;
    if (state.queue.length >= state.max_queue) {
      state.dropped_since_poll += 1;
      state.dropped_total += 1;
      return;
    }
    state.queue.push({
      sequence: state.sequence,
      event_type: eventType,
      occurred_at_ms: Date.now(),
      payload: payload || {},
      document_id: state.document_id
    });
  };

  const observer = new MutationObserver(records => {
    for (const record of records) {
      const target = describe(record.target);
      if (record.type === "childList") {
        const addedNodes = Array.from(record.addedNodes)
          .filter(node => node.nodeType === 1)
          .slice(0, 5)
          .map(describe);
        const removedNodes = Array.from(record.removedNodes)
          .filter(node => node.nodeType === 1)
          .slice(0, 5)
          .map(describe);
        if (record.addedNodes.length) {
          push("dom.node.added", {
            target,
            added_count: record.addedNodes.length,
            added: addedNodes
          });
        }
        if (record.removedNodes.length) {
          push("dom.node.removed", {
            target,
            removed_count: record.removedNodes.length,
            removed: removedNodes
          });
        }
      } else if (record.type === "attributes") {
        const allowed = new Set([
          "role", "disabled", "hidden", "aria-expanded", "aria-pressed",
          "aria-selected", "aria-checked", "aria-hidden", "aria-disabled",
          "aria-current", "aria-invalid", "aria-label"
        ]);
        if (allowed.has(record.attributeName)) {
          // Attribute values are deliberately omitted; only the name is emitted.
          push("dom.attribute.changed", {
            target,
            attribute: record.attributeName
          });
        }
      } else if (record.type === "characterData") {
        // Text values are never captured or forwarded.
        push("dom.text.changed", {target});
      }
    }
  });

  const attach = () => {
    if (!document.documentElement) return false;
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        "role", "disabled", "hidden", "aria-expanded", "aria-pressed",
        "aria-selected", "aria-checked", "aria-hidden", "aria-disabled",
        "aria-current", "aria-invalid", "aria-label"
      ],
      characterData: true
    });
    return true;
  };

  const resize = () => push("page.viewport.resized", {
    width: window.innerWidth || 0,
    height: window.innerHeight || 0
  });
  const scroll = () => push("page.scrolled", {
    x: window.scrollX || 0,
    y: window.scrollY || 0
  });
  const visibility = () => push("page.visibility.changed", {
    state: document.visibilityState || "unknown"
  });
  window.addEventListener("resize", resize, {passive: true});
  window.addEventListener("scroll", scroll, {passive: true});
  document.addEventListener("visibilitychange", visibility, {passive: true});
  state.listeners = [
    [window, "resize", resize],
    [window, "scroll", scroll],
    [document, "visibilitychange", visibility]
  ];
  state.observer = observer;

  if (!attach()) {
    document.addEventListener("DOMContentLoaded", attach, {once: true});
    state.listeners.push([document, "DOMContentLoaded", attach]);
  }
  window[key] = state;
  return {document_id: state.document_id, installed: true};
}
"""

_DRAIN_SCRIPT = r"""
/* UAP_EVENT_DRAIN_V1 */
(options) => {
  const state = window["__uap_environment_event_stream_v1__"];
  if (!state || !state.observer) return null;
  const limit = Math.max(1, Math.min(1000, options.limit || 100));
  const events = state.queue.splice(0, limit);
  const dropped = state.dropped_since_poll;
  state.dropped_since_poll = 0;
  return {
    document_id: state.document_id,
    events,
    dropped,
    dropped_total: state.dropped_total,
    pending: state.queue.length
  };
}
"""

_STOP_SCRIPT = r"""
/* UAP_EVENT_STOP_V1 */
() => {
  const key = "__uap_environment_event_stream_v1__";
  const state = window[key];
  if (!state) return {stopped: false};
  if (state.observer) state.observer.disconnect();
  for (const [target, name, listener] of (state.listeners || [])) {
    target.removeEventListener(name, listener);
  }
  delete window[key];
  return {stopped: true};
}
"""

_ALLOWED_ATTRIBUTES = {
    "role", "disabled", "hidden", "aria-expanded", "aria-pressed",
    "aria-selected", "aria-checked", "aria-hidden", "aria-disabled",
    "aria-current", "aria-invalid", "aria-label",
}
_ALLOWED_EVENT_TYPES = {
    "dom.node.added", "dom.node.removed", "dom.attribute.changed",
    "dom.text.changed", "page.viewport.resized", "page.scrolled",
    "page.visibility.changed",
}
_TOKEN_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,96}$")
_TAG_PATTERN = re.compile(r"^[a-z][a-z0-9-]{0,31}$")
_ROLE_PATTERN = re.compile(r"^[A-Za-z][A-Za-z0-9_-]{0,63}$")


class PlaywrightDOMEventMonitor:
    """Poll a bounded MutationObserver queue from one already-authorized Page.

    Payloads contain structural summaries only. They never include text node
    contents, form values, attribute values, URLs, cookies, or browser storage.
    """

    def __init__(
        self,
        page: EventPageLike,
        environment_id: str,
        *,
        max_queue: int = 500,
        max_events_per_poll: int = 100,
    ) -> None:
        if not isinstance(environment_id, str) or not environment_id.strip():
            raise ValueError("environment_id must not be empty")
        if isinstance(max_queue, bool) or not isinstance(max_queue, int) or not 1 <= max_queue <= 10000:
            raise ValueError("max_queue must be an integer between 1 and 10000")
        if (
            isinstance(max_events_per_poll, bool)
            or not isinstance(max_events_per_poll, int)
            or not 1 <= max_events_per_poll <= 1000
        ):
            raise ValueError("max_events_per_poll must be an integer between 1 and 1000")
        self._page = page
        self._environment_id = environment_id
        self._max_queue = max_queue
        self._max_events_per_poll = max_events_per_poll
        self._document_id: str | None = None
        self._running = False

    @property
    def is_running(self) -> bool:
        return self._running

    async def start(self) -> None:
        if self._running:
            return
        result = await self._page.evaluate(_INSTALL_SCRIPT, {"max_queue": self._max_queue})
        if not isinstance(result, Mapping) or not _is_token(result.get("document_id")):
            raise ValueError("Playwright could not install the DOM event monitor")
        self._document_id = str(result["document_id"])
        self._running = True

    async def collect_events(self, *, limit: int | None = None) -> tuple[EnvironmentEvent, ...]:
        if not self._running:
            raise RuntimeError("Event monitor has not started")
        if limit is None:
            effective_limit = self._max_events_per_poll
        elif isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= self._max_events_per_poll:
            raise ValueError(f"limit must be between 1 and {self._max_events_per_poll}")
        else:
            effective_limit = limit

        result = await self._page.evaluate(_DRAIN_SCRIPT, {"limit": effective_limit})
        replacement = None
        if result is None:
            installed = await self._page.evaluate(_INSTALL_SCRIPT, {"max_queue": self._max_queue})
            if not isinstance(installed, Mapping) or not _is_token(installed.get("document_id")):
                raise ValueError("Playwright could not reinstall the DOM event monitor")
            result = await self._page.evaluate(_DRAIN_SCRIPT, {"limit": effective_limit})
            if not isinstance(result, Mapping):
                raise ValueError("Playwright returned an invalid event batch")
            new_document_id = result.get("document_id")
            if not _is_token(new_document_id):
                raise ValueError("Playwright returned an invalid event document ID")
            previous = self._document_id
            self._document_id = str(new_document_id)
            if previous is not None and previous != self._document_id:
                replacement = _document_replaced_event(self._environment_id, previous, self._document_id)
        if not isinstance(result, Mapping):
            raise ValueError("Playwright returned an invalid event batch")

        document_id = result.get("document_id")
        if not _is_token(document_id):
            raise ValueError("Playwright returned an invalid event document ID")
        document_id = str(document_id)
        if self._document_id is not None and document_id != self._document_id:
            previous = self._document_id
            self._document_id = document_id
            replacement = _document_replaced_event(self._environment_id, previous, document_id)

        raw_events = result.get("events")
        if not isinstance(raw_events, list):
            raise ValueError("Playwright event batch must contain an events list")

        events: list[EnvironmentEvent] = []
        for raw in raw_events[:effective_limit]:
            if not isinstance(raw, Mapping):
                continue
            converted = self._convert_event(raw, document_id)
            if converted is not None:
                events.append(converted)

        if replacement is not None:
            events.insert(0, replacement)

        dropped = result.get("dropped", 0)
        if isinstance(dropped, bool) or not isinstance(dropped, int) or dropped < 0:
            raise ValueError("Playwright dropped event count is invalid")
        if dropped:
            dropped_total = result.get("dropped_total", dropped)
            if isinstance(dropped_total, bool) or not isinstance(dropped_total, int) or dropped_total < dropped:
                dropped_total = dropped
            events.append(
                EnvironmentEvent(
                    event_id=f"{self._environment_id}:{document_id}:overflow:{dropped_total}",
                    event_type="event.stream.overflow",
                    occurred_at=datetime.now(timezone.utc),
                    payload={"dropped_count": dropped, "dropped_total": dropped_total},
                )
            )
        return tuple(events)

    async def stop(self) -> None:
        if not self._running:
            return
        await self._page.evaluate(_STOP_SCRIPT)
        self._running = False

    def _convert_event(self, raw: Mapping[str, object], document_id: str) -> EnvironmentEvent | None:
        event_type = raw.get("event_type")
        if not isinstance(event_type, str) or event_type not in _ALLOWED_EVENT_TYPES:
            return None
        sequence = raw.get("sequence")
        if isinstance(sequence, bool) or not isinstance(sequence, int) or sequence < 1:
            raise ValueError("Playwright event sequence must be a positive integer")
        timestamp = raw.get("occurred_at_ms")
        if isinstance(timestamp, bool) or not isinstance(timestamp, (int, float)) or not math.isfinite(timestamp):
            raise ValueError("Playwright event timestamp is invalid")
        payload = _sanitize_payload(event_type, raw.get("payload", {}))
        try:
            occurred_at = datetime.fromtimestamp(timestamp / 1000, tz=timezone.utc)
        except (OverflowError, OSError, ValueError) as exc:
            raise ValueError("Playwright event timestamp is out of range") from exc
        return EnvironmentEvent(
            event_id=f"{self._environment_id}:{document_id}:{sequence}",
            event_type=event_type,
            occurred_at=occurred_at,
            payload=payload,
            schema_version=1,
            sequence=sequence,
        )


def _document_replaced_event(environment_id: str, previous: str, current: str) -> EnvironmentEvent:
    return EnvironmentEvent(
        event_id=f"{environment_id}:{current}:document-replaced",
        event_type="page.document.replaced",
        occurred_at=datetime.now(timezone.utc),
        payload={"previous_document_id": previous, "new_document_id": current},
    )


def _is_token(value: object) -> bool:
    return isinstance(value, str) and bool(_TOKEN_PATTERN.fullmatch(value))


def _sanitize_target(value: object) -> dict[str, object]:
    if not isinstance(value, Mapping):
        return {}
    result: dict[str, object] = {}
    tag = value.get("tag")
    role = value.get("role")
    interactive = value.get("interactive")
    if isinstance(tag, str) and _TAG_PATTERN.fullmatch(tag.lower()):
        result["tag"] = tag.lower()
    if isinstance(role, str) and _ROLE_PATTERN.fullmatch(role):
        result["role"] = role
    if isinstance(interactive, bool):
        result["interactive"] = interactive
    return result


def _bounded_count(value: object, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError(f"{name} must be a non-negative integer")
    return min(value, 1000000)


def _sanitize_payload(event_type: str, value: object) -> dict[str, object]:
    if not isinstance(value, Mapping):
        raise ValueError("Playwright event payload must be an object")

    if event_type in {"dom.node.added", "dom.node.removed"}:
        result: dict[str, object] = {"target": _sanitize_target(value.get("target"))}
        count_key = "added_count" if event_type == "dom.node.added" else "removed_count"
        nodes_key = "added" if event_type == "dom.node.added" else "removed"
        if count_key in value:
            result[count_key] = _bounded_count(value[count_key], count_key)
        nodes = value.get(nodes_key)
        if isinstance(nodes, list):
            result[nodes_key] = [_sanitize_target(item) for item in nodes[:5]]
        return result

    if event_type == "dom.attribute.changed":
        attribute = value.get("attribute")
        if not isinstance(attribute, str) or attribute not in _ALLOWED_ATTRIBUTES:
            raise ValueError("Playwright event attribute is not allowlisted")
        return {"target": _sanitize_target(value.get("target")), "attribute": attribute}

    if event_type == "dom.text.changed":
        return {"target": _sanitize_target(value.get("target"))}

    if event_type == "page.viewport.resized":
        return {
            "width": _bounded_count(value.get("width"), "width"),
            "height": _bounded_count(value.get("height"), "height"),
        }

    if event_type == "page.scrolled":
        return {
            "x": _finite_coordinate(value.get("x"), "x"),
            "y": _finite_coordinate(value.get("y"), "y"),
        }

    if event_type == "page.visibility.changed":
        state = value.get("state")
        if not isinstance(state, str) or state not in {"visible", "hidden", "prerender", "unknown"}:
            raise ValueError("Playwright visibility state is invalid")
        return {"state": state}

    return {}

def _finite_coordinate(value: object, name: str) -> int | float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"{name} must be a finite coordinate number")
    if abs(value) > 1000000000:
        raise ValueError(f"{name} is outside the supported coordinate range")
    return value
