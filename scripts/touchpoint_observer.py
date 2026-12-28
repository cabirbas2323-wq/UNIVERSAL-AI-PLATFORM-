#!/usr/bin/env python3
"""Narrow, read-only JSON-lines bridge to Touchpoint's public API.

Only window discovery and accessibility metadata are exposed. This helper
never calls click/type/keyboard/mouse/action/screenshot APIs and never returns
text-field values, descriptions, raw backend data, or action names.
"""
from __future__ import annotations

from itertools import islice
import json
import sys

MAX_ELEMENTS = 120
MAX_DEPTH = 4
MAX_WINDOWS = 128
MAX_WINDOW_SCAN = 512
MAX_REQUEST_CHARS = 4096
MAX_LABEL_LENGTH = 160
SAFE_STATES = {
    "visible", "showing", "enabled", "sensitive", "focusable", "focused",
    "selected", "checked", "pressed", "expanded", "collapsed", "required",
    "invalid", "read_only", "editable", "busy", "offscreen",
}


def _value(item):
    return getattr(item, "value", str(item))


def _window_payload(window, include_labels):
    x, y = window.position
    width, height = window.size
    result = {
        "id": str(window.id),
        "position": [float(x), float(y)],
        "size": [float(width), float(height)],
        "is_active": bool(window.is_active),
        "is_visible": bool(window.is_visible),
    }
    if include_labels:
        result["title"] = str(window.title)[:MAX_LABEL_LENGTH]
        result["app"] = str(window.app)[:MAX_LABEL_LENGTH]
    return result


def _flatten(elements):
    stack = [iter(elements)]
    output = []
    depth_capped = False
    while stack and len(output) < MAX_ELEMENTS:
        element = next(stack[-1], None)
        if element is None:
            stack.pop()
            continue
        output.append(element)
        children = iter(getattr(element, "children", None) or ())
        if len(stack) <= MAX_DEPTH:
            stack.append(children)
        elif next(children, None) is not None:
            depth_capped = True
    return output, depth_capped or len(output) >= MAX_ELEMENTS


def configure_read_only(tp):
    tp.configure(
        cdp_discover=False,
        cdp_ports={},
        fallback_input=False,
        max_elements=MAX_ELEMENTS,
        max_depth=MAX_DEPTH,
    )


def observe_selected(tp, selected, include_labels=False):
    """Project one explicitly selected native window (no discovery here).

    The upstream library may read additional properties internally while
    constructing Elements. Only this allowlist leaves the sidecar.
    """
    raw_elements = tp.elements(
        window_id=selected.id,
        tree=True,
        max_depth=MAX_DEPTH,
        max_elements=MAX_ELEMENTS,
        named_only=False,
        source="native",
    )
    flattened, truncated = _flatten(raw_elements)
    elements = []
    for item in flattened:
        x, y, width, height = item.bounds
        states = [_value(state) for state in islice(item.states, 64)]
        record = {
            "id": str(item.id),
            "role": _value(item.role),
            "bounds": [float(x), float(y), float(width), float(height)],
            "states": [state for state in states if state in SAFE_STATES],
        }
        if include_labels and isinstance(item.name, str) and item.name:
            record["name"] = item.name[:MAX_LABEL_LENGTH]
        elements.append(record)

    payload = {
        "ok": True,
        "windows": [_window_payload(selected, include_labels)],
        "elements": elements,
        "truncated": truncated,
    }
    return payload


def main():
    line = sys.stdin.readline(MAX_REQUEST_CHARS + 1)
    if len(line) > MAX_REQUEST_CHARS:
        raise ValueError("oversized request")
    request = json.loads(line or "{}")
    operation = request.get("operation")
    include_labels = request.get("includeLabels") is True
    if operation not in {"targets", "observe"}:
        raise ValueError("unsupported operation")
    environment_id = request.get("environmentId")
    if operation == "observe" and (
        not isinstance(environment_id, str) or not environment_id or len(environment_id) > 256
    ):
        raise ValueError("invalid environment ID")

    # This sidecar deliberately calls only read-only APIs.
    import touchpoint as tp
    configure_read_only(tp)

    windows = islice(tp.windows(), MAX_WINDOW_SCAN)
    if operation == "targets":
        visible = (w for w in windows if w.is_visible and 0 < len(str(w.id)) <= 256)
        payload = [_window_payload(w, False) for w in islice(visible, MAX_WINDOWS)]
        print(json.dumps({"ok": True, "windows": payload}, separators=(",", ":"), allow_nan=False))
        return

    selected = next((w for w in windows if str(w.id) == environment_id), None)
    if selected is None:
        print(json.dumps({"ok": True, "windows": []}, separators=(",", ":")))
        return

    print(json.dumps(observe_selected(tp, selected, include_labels), separators=(",", ":"), allow_nan=False))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        # Do not send exception strings or tracebacks to the platform API:
        # they can include user data from the desktop application.
        print(json.dumps({
            "ok": False,
            "error": "touchpoint_runtime_error",
            "errorType": type(exc).__name__,
        }))
        raise SystemExit(1)
