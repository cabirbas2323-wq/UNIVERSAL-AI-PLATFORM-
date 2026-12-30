"""Run the shipped Python sidecar against explicit synthetic desktop objects."""
import contextlib
import io
import json
from pathlib import Path
import runpy
import sys
from types import SimpleNamespace
from unittest.mock import patch

helper = str(Path(__file__).with_name("touchpoint_observer.py"))
window = SimpleNamespace(id="window-fixture", position=(5, 10), size=(800, 600),
                         is_visible=True, is_active=False, title="private title", app="private app")
child = SimpleNamespace(id="child", role="button", bounds=(5, 10, 5, 5),
                        states=["enabled", "private backend state"], name="private label", children=[])
root = child
for index in range(10):
    root = SimpleNamespace(**{**vars(root), "id": "level-" + str(index), "children": [root]})
calls = []


def configure(**options):
    assert not options["cdp_discover"] and not options["cdp_ports"] and not options["fallback_input"]


def elements(**options):
    calls.append(options)
    assert options["window_id"] == window.id and options["max_elements"] == 120
    assert options["source"] == "native"
    return [root]


mock = SimpleNamespace(configure=configure, windows=lambda: [window, *[SimpleNamespace(**{**vars(window), "id": "other-" + str(i)}) for i in range(999)]], elements=elements)


def run(request, return_code=0):
    output = io.StringIO()
    with patch.dict(sys.modules, {"touchpoint": mock}), patch.object(sys, "stdin", io.StringIO(request)), \
         contextlib.redirect_stdout(output):
        try:
            runpy.run_path(helper, run_name="__main__")
        except SystemExit as error:
            assert error.code == return_code
        else:
            assert return_code == 0
    return json.loads(output.getvalue())


targets = run('{"operation":"targets"}')
assert len(targets["windows"]) == 128 and not calls
assert "private" not in json.dumps(targets)
observed = run('{"operation":"observe","environmentId":"window-fixture"}')
assert observed["truncated"] and len(observed["elements"]) == 5
assert observed["elements"][0]["states"] == ["enabled"]
assert "private" not in json.dumps(observed)
assert not run('{"operation":"observe","environmentId":"missing"}')["windows"]
assert not run("x" * 5000, 1)["ok"]
assert len(calls) == 1
# A successful traversal must still belong to the requested visible window,
# with unchanged coordinate geometry. Do not return stale labels or bounds.
standard_windows = mock.windows
for replacement in (
    SimpleNamespace(**{**vars(window), "pid": 800, "position": (30, 40)}),
    SimpleNamespace(**{**vars(window), "pid": 800, "size": (400, 300)}),
    SimpleNamespace(**{**vars(window), "pid": 800, "is_visible": False}),
    SimpleNamespace(**{**vars(window), "pid": 900}),
    None,
):
    first = SimpleNamespace(**{**vars(window), "pid": 800})
    scans = iter(([first], [] if replacement is None else [replacement]))
    mock.windows = lambda: next(scans)
    rejected = run('{"operation":"observe","environmentId":"window-fixture","includeLabels":true}', 1)
    assert not rejected["ok"] and "private" not in json.dumps(rejected)
mock.windows = lambda: [window, window]
assert not run('{"operation":"observe","environmentId":"window-fixture"}', 1)["ok"]
# Same geometry but contradictory active flag is no longer accepted:
# returning the newest focus flag beside stale accessibility elements is not
# an observation of a coherent window state.
request = '{"operation":"observe","environmentId":"window-fixture","includeLabels":true}'
def check_rejected(response):
    assert response["ok"] is False
    assert "private" not in json.dumps(response).lower()
    assert set(response) == {"ok", "error", "errorType"}

for first_state in (False, True):
    first = SimpleNamespace(**{**vars(window), "is_active": first_state})
    last = SimpleNamespace(**{**vars(window), "is_active": not first_state})
    scans = iter(([first], [last]))
    mock.windows = lambda: next(scans)
    check_rejected(run(request, 1))
    # Stable explicit true/false remains a useful observation.
    mock.windows = lambda: [first]
    stable = run('{"operation":"observe","environmentId":"window-fixture"}')
    assert stable["windows"][0]["is_active"] is first_state
    assert stable["windows"][0]["is_visible"] is True
    assert "private" not in json.dumps(stable)

# Real helper with dynamic synthetic properties: capture a contradictory
# intermediate read even if the state later returns to its original value.
class DynamicWindow:
    def __init__(self, active=None, visible=None):
        self.id, self.position, self.size = window.id, window.position, window.size
        self.title, self.app = window.title, window.app
        self._active = iter(active or [False] * 16)
        self._visible = iter(visible or [True] * 16)

    @property
    def is_active(self):
        return next(self._active)

    @property
    def is_visible(self):
        return next(self._visible)

for changed_field, values in (("active", [False, True, False]), ("visible", [True, False, True])):
    dynamic = DynamicWindow(**{changed_field: values})
    mock.windows = lambda: [dynamic]
    check_rejected(run(request, 1))

# Both after-rediscovery and the final projection must agree, not just
# original and final stored objects.
for changed_field, values in (("active", [False, True, False]), ("visible", [True, False, True])):
    after = DynamicWindow(**{changed_field: values})
    scans = iter(([window], [after]))
    mock.windows = lambda: next(scans)
    check_rejected(run(request, 1))
# Also reject a change observed after reading final projected labels.
for changed_field, values in (("active", [False, False, True]), ("visible", [True, True, False])):
    after = DynamicWindow(**{changed_field: values})
    scans = iter(([window], [after]))
    mock.windows = lambda: next(scans)
    check_rejected(run(request, 1))

# Discovery and explicit observation must never coerce malformed or missing
# upstream booleans. Do not call arbitrary __bool__ on unknown backend data.
class UnknownState:
    def __bool__(self):
        raise AssertionError("private truthiness must not be called")

for field in ("is_active", "is_visible"):
    for invalid in (None, 0, 1, "false", "true", [], {}, UnknownState()):
        invalid_window = SimpleNamespace(**{**vars(window), field: invalid})
        mock.windows = lambda: [invalid_window]
        check_rejected(run('{"operation":"targets"}', 1))
        check_rejected(run(request, 1))
    missing = SimpleNamespace(**{k: v for k, v in vars(window).items() if k != field})
    mock.windows = lambda: [missing]
    check_rejected(run('{"operation":"targets"}', 1))
    check_rejected(run(request, 1))

class PrivateFixtureError(RuntimeError):
    pass

class FailedStateWindow(DynamicWindow):
    @property
    def is_active(self):
        raise PrivateFixtureError("private application and window state")

mock.windows = lambda: [FailedStateWindow()]
for operation in ('{"operation":"targets"}', request):
    failed = run(operation, 1)
    check_rejected(failed)
    assert failed["errorType"] == "Exception"

hidden = SimpleNamespace(**{**vars(window), "is_visible": False})
mock.windows = lambda: [hidden]
num_calls = len(calls)
assert run(request)["windows"] == []
assert run('{"operation":"targets"}')["windows"] == []
assert len(calls) == num_calls
changed_visibility = DynamicWindow(visible=[True, False])
mock.windows = lambda: [changed_visibility]
check_rejected(run('{"operation":"targets"}', 1))
mock.windows = standard_windows
print("PASS real Python helper, simulated UI Automation: bounded request/window/tree; active/visible strict state and reconciliation; no private fields")

# Exercise the new Windows fixture validator offline. This is not native proof
# and does not import Touchpoint, launch GUI, or inspect Windows.
native = runpy.run_path(str(Path(__file__).with_name("touchpoint-windows-native-smoke.py")))
validate = native["assert_projection"]
failure = native["Failed"]
marker = "a" * 32
selected_id = "uia:1234:42.42"
projected = {
    "ok": True, "truncated": False,
    "windows": [{"id": selected_id, "position": [0, 0], "size": [400, 210],
                 "is_active": False, "is_visible": True}],
    "elements": [
        {"id": selected_id + ":" + str(index), "role": role,
         "bounds": [10, 10 + index * 20, 100, 15], "states": ["visible", "enabled"]}
        for index, role in enumerate(("button", "text_field", "check_box"))
    ],
}
validate(projected, selected_id, marker)
for bad in (
    {**projected, "windows": [{**projected["windows"][0], "title": "private"}]},
    {**projected, "elements": [{**projected["elements"][0], "id": "uia:other:root"}, *projected["elements"][1:]]},
    {**projected, "elements": [{**projected["elements"][0], "name": marker}, *projected["elements"][1:]]},
    {**projected, "elements": [{**projected["elements"][0], "states": ["offscreen"]}, *projected["elements"][1:]]},
    {**projected, "elements": [{**projected["elements"][0], "bounds": [0, 0, float("inf"), 10]}, *projected["elements"][1:]]},
):
    try:
        validate(bad, selected_id, marker)
    except failure:
        pass
    else:
        raise AssertionError("fixture-only projection accepted unsafe or malformed synthetic evidence")
if sys.platform != "win32":
    try:
        native["check_desktop"]()
    except native["Blocked"] as error:
        assert error.code == "not_windows"
    else:
        raise AssertionError("non-Windows cannot prove native UIA")
print("PASS fixture-only validator offline contract; no native desktop proof")

# Startup facts are allowlisted; arbitrary text, local paths and malformed
# stage files do not become diagnostic fields.
import tempfile
with tempfile.TemporaryDirectory() as temporary:
    path = Path(temporary) / "stage.json"
    facts = native["startup_facts"]()
    native["update_stage_facts"](facts, path)
    assert not facts["stageFilePresent"] and facts["stage"] == "unreported"
    path.write_text(json.dumps({
        "stage": "handle_created", "assembliesLoaded": True,
        "handleCreated": True, "managedVisible": False,
        "errorCategory": "none",
    }), encoding="ascii")
    native["update_stage_facts"](facts, path)
    assert facts["stageFilePresent"] and facts["stage"] == "handle_created"
    assert facts["assemblyLoaded"] is facts["handleCreated"] is True
    path.write_text(json.dumps({"stage": "private path", "errorCategory": "secret"}), encoding="ascii")
    native["update_stage_facts"](facts, path)
    assert facts["stage"] == "handle_created" and "private" not in json.dumps(facts)
    path.write_text("x" * 5000, encoding="ascii")
    assert native["read_small_json"](path) is None
    path.write_text("PSSecurityException: private path", encoding="ascii")
    assert native["stderr_category"](path) == "execution_policy"
    path.write_text("ParserError at private path", encoding="ascii")
    assert native["stderr_category"](path) == "script_parse_or_arguments"
    path.write_text("unknown private error", encoding="ascii")
    assert native["stderr_category"](path) == "unclassified"
print("PASS bounded fixture startup diagnostics offline; no raw text or native proof")

# Compiler diagnostics never include source paths or error messages.
with tempfile.TemporaryDirectory() as temporary:
    compiler_log = Path(temporary) / "compiler.log"
    compiler_log.write_text("private path error CS0246: hidden type\nCS0006\nCS0246", encoding="ascii")
    assert native["compiler_error_codes"](compiler_log) == ["CS0006", "CS0246"]
    compiler_log.write_text("x" * 8192 + " CS9999", encoding="ascii")
    assert native["compiler_error_codes"](compiler_log) == []
    assert native["startup_facts"]()["compilerStatus"] == "not_started"
print("PASS fixture compiler diagnostic projection offline; no native proof")
