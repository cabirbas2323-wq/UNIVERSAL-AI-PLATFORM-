#!/usr/bin/env python3
"""Opt-in Windows smoke; synthetic own window only, no unrelated discovery.

The controller launches a WinForms child. A disposable worker resolves that
child's HWND directly in real Touchpoint UIA 0.3.0. It uses the shipped
sidecar projection, but replaces the fixture-only root lookup to prevent a
walk across desktop siblings. It does not test production desktop discovery.
"""
from __future__ import annotations

import argparse
import contextlib
import ctypes
from ctypes import wintypes
import importlib.metadata
import json
import math
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tempfile
import time

VERSION = "0.3.0"
ROOT = Path(__file__).resolve().parent
MAX_RESPONSE = 1_500_000
STARTUP_STAGES = {
    "script_started", "program_started", "assemblies_loaded", "form_created", "controls_created",
    "handle_created", "window_shown", "handshake_written", "message_loop_entered",
    "message_loop_exited",
}
STARTUP_ERRORS = {
    "none", "status_write_failed", "assembly_load_failed", "form_creation_failed",
    "control_creation_failed", "handle_creation_failed", "window_show_failed",
    "managed_window_not_visible", "timer_creation_failed", "handshake_write_failed",
    "message_loop_failed",
}
WORKER_STAGES = {
    "not_started", "launching", "desktop_gate", "handle_check", "backend_init",
    "uia_root", "selected_traversal", "projection_check", "completed",
    "timeout", "invalid_response",
}


def startup_facts():
    return {
        "fixtureBackend": "netfx_csc", "compilerStatus": "not_started",
        "compilerStarted": False, "compilerExitCode": None, "compilerErrorCodes": [],
        "processLaunched": False, "processExitCode": None, "stageFilePresent": False,
        "stage": "unreported", "assemblyLoaded": None, "handleCreated": None,
        "managedVisible": None, "nativeVisible": None, "readyFilePresent": False,
        "readyFileValid": False, "startupError": "unreported", "stderrCategory": "none",
        "workerStage": "not_started", "childCleaned": False,
    }


def read_small_json(path):
    try:
        with path.open("rb") as source:
            data = source.read(4097)
        return json.loads(data.decode("ascii")) if len(data) <= 4096 else None
    except (OSError, ValueError):
        return None


def update_stage_facts(facts, stage_file):
    facts["stageFilePresent"] = stage_file.exists()
    value = read_small_json(stage_file)
    if (not isinstance(value, dict) or set(value) != {"stage", "assembliesLoaded", "handleCreated",
            "managedVisible", "errorCategory"} or not isinstance(value["stage"], str) or
            value["stage"] not in STARTUP_STAGES or not isinstance(value["errorCategory"], str) or
            value["errorCategory"] not in STARTUP_ERRORS or
            any(type(value[k]) is not bool for k in ("assembliesLoaded", "handleCreated", "managedVisible"))):
        return
    facts.update(stage=value["stage"], assemblyLoaded=value["assembliesLoaded"],
                 handleCreated=value["handleCreated"], managedVisible=value["managedVisible"],
                 startupError=value["errorCategory"])


def stderr_category(path):
    # Only classify a bounded prefix of this fixture's own stderr. Never
    # publish/store it in the result, and discard the temporary file.
    try:
        with path.open("rb") as source:
            snippet = source.read(4096)
    except OSError:
        return "none"
    if not snippet.strip():
        return "none"
    lower = snippet.decode("utf-8", errors="ignore").lower().replace("\x00", "")
    if any(word in lower for word in ("pssecurityexception", "running scripts is disabled", "execution policy")):
        return "execution_policy"
    if any(word in lower for word in ("parsererror", "parseexception", "parameterbindingexception", "namedparameter", "missingargument")):
        return "script_parse_or_arguments"
    if any(word in lower for word in ("access is denied", "unauthorizedaccessexception")):
        return "access_denied"
    return "unclassified"


class Blocked(Exception):
    def __init__(self, code):
        self.code = code


class Failed(Exception):
    def __init__(self, code):
        self.code = code


def require(condition, code):
    if not condition:
        raise Failed(code)


def packet(status, reason, **fields):
    return {"status": status, "reason": reason, "nativeVerified": status == "passed", **fields}


def check_desktop():
    """Capability gate only; does not list windows or inspect any application."""
    if sys.platform != "win32":
        raise Blocked("not_windows")
    if sys.prefix == sys.base_prefix:
        raise Blocked("isolated_python_required")
    try:
        if importlib.metadata.version("touchpoint-py") != VERSION:
            raise Blocked("touchpoint_version_mismatch")
        importlib.metadata.version("comtypes")
    except importlib.metadata.PackageNotFoundError:
        raise Blocked("touchpoint_or_comtypes_missing")
    user32 = ctypes.WinDLL("user32", use_last_error=True)

    class UserObjectFlags(ctypes.Structure):
        _fields_ = [("inherit", wintypes.BOOL), ("reserved", wintypes.BOOL), ("flags", wintypes.DWORD)]

    user32.GetProcessWindowStation.argtypes = []
    user32.GetProcessWindowStation.restype = wintypes.HANDLE
    user32.GetUserObjectInformationW.argtypes = [
        wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD),
    ]
    user32.GetUserObjectInformationW.restype = wintypes.BOOL
    user32.OpenInputDesktop.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    user32.OpenInputDesktop.restype = wintypes.HANDLE
    user32.CloseDesktop.argtypes = [wintypes.HANDLE]
    user32.CloseDesktop.restype = wintypes.BOOL
    station = user32.GetProcessWindowStation()
    flags = UserObjectFlags()
    needed = wintypes.DWORD()
    # UOI_FLAGS=1, WSF_VISIBLE=1. An invisible station is not a GUI proof.
    if not station or not user32.GetUserObjectInformationW(station, 1, ctypes.byref(flags), ctypes.sizeof(flags), ctypes.byref(needed)) or not flags.flags & 1:
        raise Blocked("interactive_station_unavailable")
    # DESKTOP_READOBJECTS only. Do not switch desktops, activate or elevate.
    desktop = user32.OpenInputDesktop(0, False, 0x0001)
    if not desktop:
        raise Blocked("input_desktop_unavailable")
    user32.CloseDesktop(desktop)


def native_backend():
    try:
        import touchpoint as tp
        from touchpoint.backends.windows import UiaBackend
        from touchpoint_observer import configure_read_only
    except (ImportError, OSError):
        raise Blocked("touchpoint_import_unavailable") from None

    if tp.__version__ != VERSION:
        raise Blocked("touchpoint_version_mismatch")
    configure_read_only(tp)
    try:
        backend = tp._get_backend()
    except Exception:
        raise Blocked("uia_backend_unavailable") from None
    if not isinstance(backend, UiaBackend) or not backend.is_available():
        raise Blocked("uia_backend_unavailable")
    return tp, backend


def check_handle(pid, hwnd, nonce):
    """Verify the controller's own child PID/HWND/challenge, not a title search."""
    if pid <= 0 or hwnd <= 0 or not re.fullmatch(r"[a-f0-9]{32}", nonce):
        raise Failed("fixture_identity_invalid")
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    user32.IsWindow.argtypes = [wintypes.HWND]
    user32.IsWindow.restype = wintypes.BOOL
    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user32.GetWindowThreadProcessId.restype = wintypes.DWORD
    user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user32.GetWindowTextW.restype = ctypes.c_int
    user32.IsWindowVisible.argtypes = [wintypes.HWND]
    user32.IsWindowVisible.restype = wintypes.BOOL
    owner = wintypes.DWORD()
    if not user32.IsWindow(hwnd) or not user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner)) or owner.value != pid:
        raise Failed("fixture_identity_mismatch")
    # Read just the already-known synthetic window's challenge; never enumerate.
    text = ctypes.create_unicode_buffer(128)
    user32.GetWindowTextW(hwnd, text, len(text))
    if text.value != f"UAP-FIXTURE-TITLE-{nonce}":
        raise Failed("fixture_challenge_mismatch")
    return bool(user32.IsWindowVisible(hwnd))


def finite_number(value):
    return type(value) in {int, float} and math.isfinite(value)


def assert_projection(observation, selected_id, nonce):
    require(type(observation) is dict and set(observation) == {"ok", "windows", "elements", "truncated"}, "projection_shape")
    require(observation["ok"] is True and type(observation["truncated"]) is bool, "projection_shape")
    require(isinstance(observation["windows"], list) and len(observation["windows"]) == 1, "fixture_scope")
    window = observation["windows"][0]
    require(set(window) == {"id", "position", "size", "is_active", "is_visible"} and window["id"] == selected_id, "window_projection")
    require(window["is_visible"] is True and type(window["is_active"]) is bool, "fixture_window_not_visible")
    require(isinstance(window["position"], list) and isinstance(window["size"], list) and len(window["position"]) == len(window["size"]) == 2 and all(finite_number(v) for v in window["position"] + window["size"]) and all(v > 0 for v in window["size"]), "window_geometry")
    elements = observation["elements"]
    require(isinstance(elements, list) and 0 < len(elements) <= 120, "element_count")
    ids = set()
    found = set()
    sx, sy = window["position"]
    width, height = window["size"]
    from touchpoint_observer import SAFE_STATES
    for e in elements:
        require(set(e) == {"id", "role", "bounds", "states"}, "element_projection")
        require(isinstance(e["id"], str) and e["id"].startswith(selected_id + ":") and e["id"] not in ids, "element_scope")
        ids.add(e["id"])
        require(isinstance(e["role"], str) and isinstance(e["bounds"], list) and len(e["bounds"]) == 4 and all(finite_number(v) for v in e["bounds"]), "element_geometry")
        x, y, w, h = e["bounds"]
        require(w >= 0 and h >= 0 and math.isfinite(x + w) and math.isfinite(y + h), "element_geometry")
        require(isinstance(e["states"], list) and all(isinstance(state, str) and state in SAFE_STATES for state in e["states"]), "element_states")
        # Require a *real visible* expected control with positive geometry
        # intersecting this fixture's client/window coordinate frame.
        if (w > 0 and h > 0 and x < sx + width and y < sy + height and x + w > sx and y + h > sy and
                "offscreen" not in e["states"] and ("visible" in e["states"] or "showing" in e["states"])):
            found.add(e["role"])
    require({"button", "text_field", "check_box"}.issubset(found), "expected_uia_controls_missing")
    # The challenge appears in title, accessible labels/description and value.
    # Do not accidentally log the payload or challenge in failure paths.
    require(nonce not in json.dumps(observation), "private_fixture_data_exposed")


def fixture_worker(pid, hwnd, nonce, progress):
    progress["workerStage"] = "desktop_gate"
    check_desktop()
    progress["workerStage"] = "handle_check"
    if not check_handle(pid, hwnd, nonce):
        raise Blocked("fixture_window_not_visible")
    progress["workerStage"] = "backend_init"
    tp, backend = native_backend()
    from touchpoint_observer import observe_selected

    progress["workerStage"] = "uia_root"
    # Actual UIA ElementFromHandle. Use pinned upstream's own Window builder.
    try:
        root = backend._uia.ElementFromHandle(hwnd)
        if int(root.CurrentProcessId) != pid or int(root.CurrentNativeWindowHandle) != hwnd:
            raise Failed("uia_fixture_identity_mismatch")
        selected = backend._build_window(root)
    except Failed:
        raise
    except Exception:
        raise Blocked("uia_fixture_root_unavailable") from None
    if selected is None:
        raise Blocked("uia_fixture_root_unavailable")
    require(selected.pid == pid and selected.id.startswith(f"uia:{pid}:") and selected.id != f"uia:{pid}:0" and selected.title == f"UAP-FIXTURE-TITLE-{nonce}", "uia_fixture_identity_mismatch")
    if not selected.is_visible:
        raise Blocked("fixture_window_not_visible")

    # 0.3.0's generic resolver otherwise traverses desktop sibling IDs after
    # clearing its runtime cache. Fixture-only replacement guards that path:
    # all actual UIA element/state/geometry reads still use the real backend.
    # No production path is patched, and the worker exits after this sample.
    original_resolve, original_windows, original_public_windows = backend._resolve_element, backend.get_windows, tp.windows

    def resolve_only(identity):
        if identity != selected.id:
            raise Failed("unexpected_root_lookup")
        check_handle(pid, hwnd, nonce)
        return root

    def no_discovery(*_args, **_kwargs):
        raise Failed("broad_discovery_forbidden")

    progress["workerStage"] = "selected_traversal"
    backend._resolve_element = resolve_only
    backend.get_windows = no_discovery
    tp.windows = no_discovery
    try:
        result = observe_selected(tp, selected)
    finally:
        backend._resolve_element = original_resolve
        backend.get_windows = original_windows
        tp.windows = original_public_windows
    progress["workerStage"] = "projection_check"
    if not check_handle(pid, hwnd, nonce):
        raise Blocked("fixture_window_not_visible")
    assert_projection(result, selected.id, nonce)
    progress["workerStage"] = "completed"
    return packet("passed", "native_fixture_observed", projection=result)


def compiler_error_codes(path):
    # The compiler can include private workspace paths in diagnostics. Keep
    # only up to eight simple C# error codes from a bounded prefix.
    try:
        with path.open("rb") as source:
            text = source.read(8192).decode("utf-8", errors="ignore").replace("\x00", "")
    except OSError:
        return []
    return sorted(set(re.findall(r"\bCS[0-9]{4}\b", text)))[:8]


def trusted_framework_compiler():
    # Ask the OS for the Windows directory, rather than searching PATH or
    # accepting a caller-supplied compiler. Only these framework paths qualify.
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.GetWindowsDirectoryW.argtypes = [wintypes.LPWSTR, wintypes.UINT]
    kernel32.GetWindowsDirectoryW.restype = wintypes.UINT
    buffer = ctypes.create_unicode_buffer(32768)
    size = kernel32.GetWindowsDirectoryW(buffer, len(buffer))
    if not 0 < size < len(buffer):
        raise Blocked("framework_compiler_unavailable")
    found_compiler = False
    for family in ("Framework64", "Framework"):
        candidate = Path(buffer.value) / "Microsoft.NET" / family / "v4.0.30319" / "csc.exe"
        if not candidate.is_file():
            continue
        found_compiler = True
        references = [candidate.parent / name for name in ("System.dll", "System.Windows.Forms.dll", "System.Drawing.dll")]
        if all(path.is_file() for path in references):
            return candidate, references
    raise Blocked("framework_references_unavailable" if found_compiler else "framework_compiler_unavailable")


def compile_fixture(directory, facts):
    try:
        compiler, references = trusted_framework_compiler()
    except Blocked:
        facts["compilerStatus"] = "unavailable"
        raise
    executable = Path(directory) / "uap-native-fixture.exe"
    log = Path(directory) / "compiler-log.txt"
    source = ROOT / "touchpoint-windows-fixture.cs"
    require(source.is_file(), "fixture_source_missing")
    with log.open("wb") as output:
        try:
            process = subprocess.Popen([
                str(compiler), "/nologo", "/noconfig", "/target:winexe", "/out:" + str(executable),
                *("/reference:" + str(path) for path in references), str(source),
            ], cwd=directory, stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.STDOUT,
                creationflags=subprocess.CREATE_NO_WINDOW)
        except OSError:
            facts["compilerStatus"] = "launch_unavailable"
            raise Blocked("fixture_compiler_launch_unavailable") from None
        facts["compilerStarted"] = True
        try:
            facts["compilerExitCode"] = process.wait(timeout=15)
        except subprocess.TimeoutExpired:
            facts["compilerStatus"] = "timeout"
            process.kill()
            process.wait(timeout=3)
            raise Blocked("fixture_compiler_timeout") from None
    facts["compilerErrorCodes"] = compiler_error_codes(log)
    if facts["compilerExitCode"] != 0 or not executable.is_file():
        facts["compilerStatus"] = "failed"
        raise Failed("fixture_compile_failed")
    facts["compilerStatus"] = "compiled"
    return executable


def controlled_fixture(facts):
    check_desktop()
    nonce = secrets.token_hex(16)
    with tempfile.TemporaryDirectory(prefix="uap-touchpoint-fixture-") as directory:
        executable = compile_fixture(directory, facts)
        handshake = Path(directory) / "fixture.json"
        stage_file = Path(directory) / "fixture-stage.json"
        stderr_file = Path(directory) / "fixture-stderr.txt"
        with stderr_file.open("wb") as stderr_output:
            try:
                app = subprocess.Popen([
                    str(executable), str(handshake), str(stage_file), nonce,
                ], cwd=directory, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=stderr_output)
            except OSError:
                raise Blocked("fixture_launch_unavailable") from None
            facts["processLaunched"] = True
        try:
            deadline = time.monotonic() + 12
            info = None
            while time.monotonic() < deadline:
                update_stage_facts(facts, stage_file)
                facts["readyFilePresent"] = handshake.exists()
                if facts["readyFilePresent"]:
                    info = read_small_json(handshake)
                    if info is not None:
                        break
                if app.poll() is not None:
                    break
                time.sleep(0.1)
            if info is None:
                raise Blocked("fixture_window_not_created")
            require(type(info) is dict and set(info) == {"pid", "hwnd"} and type(info["pid"]) is int and
                    info["pid"] == app.pid and isinstance(info["hwnd"], str) and info["hwnd"].isdigit() and
                    0 < len(info["hwnd"]) <= 20, "fixture_handshake_invalid")
            facts["readyFileValid"] = True
            if app.poll() is not None:
                raise Blocked("fixture_window_exited")
            facts["nativeVisible"] = check_handle(app.pid, int(info["hwnd"]), nonce)
            if not facts["nativeVisible"]:
                raise Blocked("fixture_window_not_visible")
            # Separate disposable worker makes a stuck UIA provider finite.
            facts["workerStage"] = "launching"
            try:
                worker = subprocess.run([sys.executable, str(Path(__file__).resolve()), "--worker",
                                         str(app.pid), info["hwnd"], nonce],
                                        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                        timeout=18, check=False)
            except subprocess.TimeoutExpired:
                facts["workerStage"] = "timeout"
                raise Blocked("uia_fixture_timeout") from None
            require(len(worker.stdout) <= MAX_RESPONSE, "worker_response_oversized")
            facts["workerStage"] = "invalid_response"
            try:
                result = json.loads(worker.stdout)
            except ValueError:
                raise Failed("worker_response_invalid") from None
            require(isinstance(result, dict) and result.get("status") in {"passed", "failed", "blocked"} and
                    isinstance(result.get("reason"), str) and re.fullmatch(r"[a-z_]{1,64}", result["reason"]) and
                    isinstance(result.get("workerStage"), str) and result["workerStage"] in WORKER_STAGES,
                    "worker_response_invalid")
            facts["workerStage"] = result["workerStage"]
            if result["status"] == "passed":
                require(worker.returncode == 0 and result["reason"] == "native_fixture_observed" and
                        facts["workerStage"] == "completed" and isinstance(result.get("projection"), dict),
                        "worker_response_invalid")
                assert_projection(result["projection"], result["projection"]["windows"][0]["id"], nonce)
                return packet("passed", "native_fixture_observed", projection=result["projection"])
            require(worker.returncode in {1, 2} and "projection" not in result, "worker_response_invalid")
            return packet(result["status"], result["reason"])
        finally:
            # Record exit code BEFORE intentional cleanup; null means running.
            facts["processExitCode"] = app.poll()
            update_stage_facts(facts, stage_file)
            facts["readyFilePresent"] = handshake.exists()
            # Kill only the Popen handle we created, never a discovered process.
            if app.poll() is None:
                app.terminate()
                try:
                    app.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    app.kill()
                    app.wait(timeout=3)
            facts["childCleaned"] = app.poll() is not None
            facts["stderrCategory"] = stderr_category(stderr_file)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--probe", action="store_true", help="Probe platform, package and UIA capability only; does not launch a window.")
    group.add_argument("--run", action="store_true", help="Run synthetic own-window fixture; print safe status only.")
    group.add_argument("--fixture-json", action="store_true", help=argparse.SUPPRESS)
    group.add_argument("--worker", nargs=3, help=argparse.SUPPRESS)
    args = parser.parse_args()
    facts = startup_facts()
    worker_progress = {"workerStage": "not_started"}
    try:
        # Upstream logging/tracebacks can contain local metadata. Never relay.
        with open(os.devnull, "w") as sink, contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
            if args.probe:
                check_desktop()
                native_backend()
                result = packet("ready", "uia_backend_available_not_fixture_verified")
            elif args.worker:
                result = fixture_worker(int(args.worker[0]), int(args.worker[1]), args.worker[2], worker_progress)
            else:
                result = controlled_fixture(facts)
    except Blocked as error:
        result = packet("blocked", error.code)
    except Failed as error:
        result = packet("failed", error.code)
    except Exception:
        result = packet("failed", "native_fixture_runtime_error")
    if args.worker:
        result["workerStage"] = worker_progress["workerStage"]
    elif not args.probe:
        result["diagnostic"] = facts
    if not (args.fixture_json or args.worker):
        result.pop("projection", None)
    print(json.dumps(result, separators=(",", ":"), allow_nan=False))
    return 0 if result["status"] in {"passed", "ready"} else 2 if result["status"] == "blocked" else 1


if __name__ == "__main__":
    raise SystemExit(main())
