#!/usr/bin/env python3
"""Narrow, read-only JSON-lines bridge to Touchpoint's public API.

Only window discovery and accessibility metadata are exposed. This helper
never calls click/type/keyboard/mouse/action/screenshot APIs and never returns
text-field values, descriptions, raw backend data, or action names.
"""
from __future__ import annotations

import json
import sys
import traceback

MAX_ELEMENTS = 120
MAX_DEPTH = 4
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
    stack = list(reversed(elements))
    output = []
    while stack and len(output) < MAX_ELEMENTS:
        element = stack.pop()
        output.append(element)
        children = getattr(element, "children", None) or []
        for child in reversed(children):
            stack.append(child)
    return output


def main():
    request = json.loads(sys.stdin.readline() or "{}")
    operation = request.get("operation")
    include_labels = request.get("includeLabels") is True

    # Disable Touchpoint's optional browser discovery and any coordinate
    # fallback. This sidecar deliberately calls only read-only APIs below.
    import touchpoint as tp
    tp.configure(
        cdp_discover=False,
        fallback_input=False,
        max_elements=MAX_ELEMENTS,
        max_depth=MAX_DEPTH,
    )

    windows = tp.windows()
    if operation == "targets":
        payload = [_window_payload(w, False) for w in windows if w.is_visible]
        print(json.dumps({"ok": True, "windows": payload}, separators=(",", ":")))
        return

    if operation != "observe":
        print(json.dumps({"ok": False, "error": "unsupported_operation"}))
        raise SystemExit(2)

    environment_id = request.get("environmentId")
    if not isinstance(environment_id, str) or not environment_id:
        print(json.dumps({"ok": False, "error": "invalid_environment_id"}))
        raise SystemExit(2)

    selected = next((w for w in windows if str(w.id) == environment_id), None)
    if selected is None:
        print(json.dumps({"ok": True, "windows": []}, separators=(",", ":")))
        return

    raw_elements = tp.elements(
        window_id=selected.id,
        tree=True,
        max_depth=MAX_DEPTH,
        max_elements=MAX_ELEMENTS,
        named_only=False,
    )
    flattened = _flatten(raw_elements)
    elements = []
    for item in flattened:
        x, y, width, height = item.bounds
        states = [_value(state) for state in item.states]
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
        "truncated": len(flattened) >= MAX_ELEMENTS,
    }
    print(json.dumps(payload, separators=(",", ":")))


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
