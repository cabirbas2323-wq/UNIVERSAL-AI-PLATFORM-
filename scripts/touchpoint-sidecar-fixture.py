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
    assert not options["cdp_discover"] and not options["fallback_input"]


def elements(**options):
    calls.append(options)
    assert options["window_id"] == window.id and options["max_elements"] == 120
    return [root]


mock = SimpleNamespace(configure=configure, windows=lambda: [window] * 1000, elements=elements)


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
print("PASS real Python helper, simulated UI Automation: bounded request/window/tree, explicit target, private fields omitted")
