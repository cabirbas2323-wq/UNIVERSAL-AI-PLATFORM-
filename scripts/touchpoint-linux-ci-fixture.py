#!/usr/bin/env python3
"""PROPOSED opt-in GitHub-hosted Linux native fixture; never local desktop.
Runs only inside the fresh Xvfb and D-Bus session made by the Node launcher.
No real application, screenshot, action, input, CDP or external service.
"""
from __future__ import annotations

import contextlib
import importlib.metadata
import io
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parent
VERSION = "0.3.0"


class Blocked(Exception):
    pass


class Failed(Exception):
    pass


def require(value, reason):
    if not value:
        raise Failed(reason)


def private_gate():
    if not (sys.platform == "linux"
            and os.environ.get("GITHUB_ACTIONS") == "true"
            and os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted"
            and os.environ.get("RUNNER_OS") == "Linux"
            and os.environ.get("UAP_TOUCHPOINT_LINUX_CI_FIXTURE") == "1"):
        raise Blocked("hosted_runner_opt_in_required")
    nonce = os.environ.get("UAP_TP_FIXTURE_NONCE", "")
    if not re.fullmatch(r"[a-f0-9]{32}", nonce):
        raise Blocked("private_launcher_required")
    directory = Path(os.environ.get("UAP_TP_FIXTURE_DIR", ""))
    if not directory.is_absolute() or not directory.is_dir() or directory.resolve() != directory:
        raise Blocked("private_launcher_required")
    if directory.stat().st_mode & 0o077:
        raise Blocked("private_launcher_required")
    for key in ("HOME", "TMPDIR", "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME"):
        candidate = Path(os.environ.get(key, ""))
        if not candidate.is_absolute() or not candidate.is_dir() or not candidate.resolve().is_relative_to(directory):
            raise Blocked("private_launcher_required")
    auth = Path(os.environ.get("XAUTHORITY", ""))
    if (not auth.is_absolute() or not auth.is_file() or auth.is_symlink()
            or not auth.resolve().is_relative_to(directory)):
        raise Blocked("private_x_authority_required")
    if not re.fullmatch(r":[0-9]+(?:\.[0-9]+)?", os.environ.get("DISPLAY", "")):
        raise Blocked("private_display_required")
    if not re.fullmatch(r"unix:(?:path=/|abstract=)[^;\r\n\0]+", os.environ.get("DBUS_SESSION_BUS_ADDRESS", "")):
        raise Blocked("private_session_bus_required")
    if os.environ.get("WAYLAND_DISPLAY") or os.environ.get("AT_SPI_BUS_ADDRESS"):
        raise Blocked("unexpected_inherited_desktop_route")
    if sys.prefix == sys.base_prefix:
        raise Blocked("isolated_python_required")
    return nonce


def gtk_child(nonce):
    # These names, descriptions and values are created exclusively in this
    # disposable app. No keyboard/mouse dispatch or external program is used.
    import gi
    gi.require_version("Gtk", "3.0")
    from gi.repository import Gtk, GLib

    window = Gtk.Window(title="UAP-LINUX-FIXTURE-TITLE-" + nonce)
    window.set_default_size(420, 260)
    layout = Gtk.Fixed()
    window.add(layout)
    entry = Gtk.Entry()
    entry.set_text("UAP-LINUX-FIXTURE-VALUE-" + nonce)
    button = Gtk.Button(label="UAP-LINUX-FIXTURE-BUTTON-" + nonce)
    check = Gtk.CheckButton(label="UAP-LINUX-FIXTURE-CHECK-" + nonce)
    for widget, y, suffix in ((entry, 25, "ENTRY"), (button, 90, "BUTTON"), (check, 155, "CHECK")):
        widget.set_size_request(380, 44)
        layout.put(widget, 20, y)
        accessible = widget.get_accessible()
        accessible.set_name("UAP-LINUX-FIXTURE-" + suffix + "-" + nonce)
        accessible.set_description("UAP-LINUX-FIXTURE-DESCRIPTION-" + nonce)
    window.connect("destroy", Gtk.main_quit)
    window.show_all()
    # Fixture-only coordination, never an adapter action or user input.
    # An exact private scratch marker means the first actual observation
    # completed; the app itself moves one fixed synthetic widget once.
    private = Path(os.environ["UAP_TP_FIXTURE_DIR"])
    go, ready = private / "dynamic-go", private / "dynamic-ready"

    def await_first_observation():
        if not go.is_file() or go.is_symlink() or go.read_text() != nonce:
            return True
        before = button.get_allocation().y
        layout.move(button, 20, 102)

        def await_allocation():
            if button.get_allocation().y != before + 12:
                return True
            def acknowledge():
                with ready.open("x") as output:
                    output.write(nonce)
                return False
            GLib.timeout_add(150, acknowledge)
            return False
        GLib.timeout_add(50, await_allocation)
        return False

    GLib.timeout_add(50, await_first_observation)
    GLib.timeout_add_seconds(50, lambda: (Gtk.main_quit(), False)[1])
    Gtk.main()


def desktop(Atspi):
    # This private D-Bus and X server were both started by our launcher.
    result = Atspi.get_desktop(0)
    return result, result.get_child_count() if result is not None else 0


def fixture_registry(Atspi, pid, nonce, allow_missing=False):
    root, count = desktop(Atspi)
    if count == 0 and allow_missing:
        return False
    # Never read another application's name, geometry, or controls.
    require(count == 1 and root is not None, "private_registry_not_single_app")
    app = root.get_child_at_index(0)
    require(app is not None and app.get_process_id() == pid, "private_app_pid_mismatch")
    count = app.get_child_count()
    if count == 0 and allow_missing:
        return False
    require(count == 1, "private_app_not_single_window")
    window = app.get_child_at_index(0)
    require(window is not None and window.get_name() == "UAP-LINUX-FIXTURE-TITLE-" + nonce,
            "fixture_window_challenge_mismatch")
    return True


def run_helper(module, request):
    old = sys.stdin
    capture = io.StringIO()
    try:
        sys.stdin = io.StringIO(json.dumps(request) + "\n")
        with contextlib.redirect_stdout(capture):
            module.main()
    finally:
        sys.stdin = old
    result = capture.getvalue()
    require(len(result) <= 1_500_000, "native_projection_size")
    value = json.loads(result)
    require(isinstance(value, dict) and value.get("ok") is True, "sidecar_projection_failed")
    return value


def verify_default_transport(Atspi, child, nonce, projection):
    """Run the existing Node default runner only while the owned GTK lives."""
    fixture_registry(Atspi, child.pid, nonce)
    node = Path(os.environ.get("UAP_TP_FIXTURE_NODE", ""))
    if not node.is_absolute() or not node.is_file():
        return "default_transport_launcher_missing", "dynamic_fixture_not_attempted"
    env = os.environ.copy()
    env["UAP_TP_FIXTURE_PYTHON"] = sys.executable
    env.pop("AT_SPI_BUS_ADDRESS", None)
    request = json.dumps({"pid": child.pid, "projection": projection}, allow_nan=False)
    require(len(request) <= 1_500_000, "native_projection_size")
    try:
        result = subprocess.run([str(node), str(ROOT / "touchpoint-linux-ci-transport.mjs")],
                                cwd=ROOT, env=env, input=request, text=True,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                timeout=27, check=False)
        reason = {0: "default_transport_verified", 3: "default_transport_verified",
                  4: "default_transport_verified", 2: "default_transport_private_gate_blocked"}.get(
            result.returncode, "default_transport_observation_failed")
        dynamic = {0: "dynamic_fixture_verified", 3: "dynamic_fixture_observation_failed",
                   4: "dynamic_fixture_sync_timeout"}.get(result.returncode, "dynamic_fixture_not_attempted")
    except subprocess.TimeoutExpired:
        # The child writes this exact marker only after static validation.
        # Keep that independent proof if the dynamic phase alone times out.
        marker = Path(os.environ["UAP_TP_FIXTURE_DIR"]) / "dynamic-go"
        static = marker.is_file() and not marker.is_symlink() and marker.read_text() == nonce
        reason = "default_transport_verified" if static else "default_transport_timeout"
        dynamic = "dynamic_fixture_timeout" if static else "dynamic_fixture_not_attempted"
    except OSError:
        reason = "default_transport_launcher_missing"
        dynamic = "dynamic_fixture_not_attempted"
    # The native proof is independently retained for transport-only failures,
    # but identity/scope failure invalidates the entire fixture.
    fixture_registry(Atspi, child.pid, nonce)
    return reason, dynamic


def finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def observe(nonce):
    try:
        if importlib.metadata.version("touchpoint-py") != VERSION:
            raise Blocked("touchpoint_version_mismatch")
        import gi
        gi.require_version("Atspi", "2.0")
        from gi.repository import Atspi
        import touchpoint as tp
        from touchpoint.backends.linux.atspi import AtSpiBackend
        import touchpoint_observer as helper
    except (ImportError, ValueError, importlib.metadata.PackageNotFoundError):
        raise Blocked("native_atspi_dependencies_missing") from None

    # First prove our private accessibility registry has no application at all.
    # Do not enumerate or inspect any unexpected child.
    try:
        Atspi.init()
        deadline = time.monotonic() + 5
        while True:
            root, count = desktop(Atspi)
            if root is not None or time.monotonic() >= deadline:
                break
            time.sleep(0.1)
    except Exception:
        raise Blocked("private_atspi_registry_unavailable") from None
    if root is None:
        raise Blocked("private_atspi_registry_unavailable")
    require(count == 0, "private_registry_not_empty")
    helper.configure_read_only(tp)
    require(tp.__version__ == VERSION and isinstance(tp._get_backend(), AtSpiBackend),
            "not_pinned_native_backend")

    child_env = os.environ.copy()
    # Resolve accessibility through our fresh session bus, not an inherited
    # address even if the observer library populated its own environment.
    child_env.pop("AT_SPI_BUS_ADDRESS", None)
    child = subprocess.Popen([sys.executable, str(Path(__file__).resolve()), "--gtk-child"],
                             cwd=ROOT, env=child_env, stdin=subprocess.DEVNULL,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    original_windows = tp.windows
    try:
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            if child.poll() is not None:
                raise Blocked("gtk_fixture_exited_before_registration")
            if fixture_registry(Atspi, child.pid, nonce, allow_missing=True):
                break
            time.sleep(0.15)
        else:
            raise Blocked("gtk_fixture_not_registered")

        # Guard every shipped helper discovery inside this already isolated
        # private registry. The original native backend supplies real evidence.
        def guarded_windows():
            fixture_registry(Atspi, child.pid, nonce)
            windows = list(original_windows())
            require(len(windows) == 1, "native_window_count")
            selected = windows[0]
            require(getattr(selected, "pid", None) == child.pid
                    and str(selected.id).startswith(f"atspi:{child.pid}:")
                    and selected.title == "UAP-LINUX-FIXTURE-TITLE-" + nonce,
                    "native_window_scope")
            fixture_registry(Atspi, child.pid, nonce)
            return windows

        tp.windows = guarded_windows
        targets = run_helper(helper, {"operation": "targets", "includeLabels": False})
        require(set(targets) == {"ok", "windows"} and len(targets["windows"]) == 1, "native_target_scope")
        selected_id = targets["windows"][0]["id"]
        require(selected_id.startswith(f"atspi:{child.pid}:"), "native_target_scope")
        projection = run_helper(helper, {"operation": "observe", "environmentId": selected_id, "includeLabels": False})
        fixture_registry(Atspi, child.pid, nonce)
        require(set(projection) == {"ok", "windows", "elements", "truncated"}
                and type(projection["truncated"]) is bool and len(projection["windows"]) == 1,
                "native_projection_shape")
        w = projection["windows"][0]
        require(set(w) == {"id", "position", "size", "is_active", "is_visible"} and w["id"] == selected_id
                and type(w["is_active"]) is bool and w["is_visible"] is True,
                "native_window_projection")
        require(len(w["position"]) == len(w["size"]) == 2
                and all(finite(n) for n in w["position"] + w["size"])
                and all(n > 0 for n in w["size"]), "native_window_geometry")
        ids, roles = set(), set()
        sx, sy = w["position"]
        width, height = w["size"]
        require(0 < len(projection["elements"]) <= helper.MAX_ELEMENTS, "native_element_count")
        for item in projection["elements"]:
            require(set(item) == {"id", "role", "bounds", "states"}
                    and item["id"].startswith(selected_id + ":") and item["id"] not in ids,
                    "native_element_scope")
            ids.add(item["id"])
            require(len(item["bounds"]) == 4 and all(finite(v) for v in item["bounds"])
                    and all(v >= 0 for v in item["bounds"][2:])
                    and all(s in helper.SAFE_STATES for s in item["states"]), "native_element_geometry")
            x, y, ew, eh = item["bounds"]
            require(finite(x+ew) and finite(y+eh), "native_element_geometry")
            if (ew > 0 and eh > 0 and x < sx+width and y < sy+height and x+ew > sx and y+eh > sy
                    and "offscreen" not in item["states"] and ("visible" in item["states"] or "showing" in item["states"])):
                roles.add(item["role"])
        require({"button", "text_field", "check_box"}.issubset(roles), "native_fixture_controls_missing")
        require(nonce not in json.dumps([targets, projection]) and "UAP-LINUX-FIXTURE-" not in json.dumps([targets, projection]),
                "native_private_fields_leaked")
        transport_reason, dynamic_reason = verify_default_transport(Atspi, child, nonce, projection)
        return {"status": "passed", "reason": "native_fixture_observed", "nativeVerified": True,
                "projection": projection, "defaultTransportReason": transport_reason,
                "dynamicFixtureReason": dynamic_reason}
    finally:
        tp.windows = original_windows
        if child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=3)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait(timeout=3)


def emit(result):
    # Native library/activation logs may share wrapper stdout. Only the fixed
    # launcher challenge frames the protocol result; never print the logs.
    nonce = os.environ.get("UAP_TP_FIXTURE_NONCE", "")
    payload = json.dumps(result, separators=(",", ":"), allow_nan=False)
    if re.fullmatch(r"[a-f0-9]{32}", nonce):
        print(f"\nUAP_TP_RESULT_{nonce}:{payload}", flush=True)
    else:
        print(payload, flush=True)


def main():
    try:
        nonce = private_gate()
        if sys.argv[1:] == ["--gtk-child"]:
            gtk_child(nonce)
            return 0
        if sys.argv[1:] != ["--observe"]:
            raise Blocked("explicit_fixture_mode_required")
        result = observe(nonce)
        emit(result)
        return 0
    except Blocked as exc:
        emit({"status": "blocked", "reason": str(exc), "nativeVerified": False})
        return 2
    except Failed as exc:
        emit({"status": "failed", "reason": str(exc), "nativeVerified": False})
        return 1
    except Exception:
        emit({"status": "failed", "reason": "native_fixture_contract_failed", "nativeVerified": False})
        return 1


if __name__ == "__main__":
    sys.exit(main())
