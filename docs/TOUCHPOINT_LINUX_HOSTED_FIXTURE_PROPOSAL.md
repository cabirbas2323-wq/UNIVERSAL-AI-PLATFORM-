# Proposed optional Linux native AT-SPI fixture (hosted CI only)

**Status: hosted native fixture verified on the isolated development branch.** The local Dot cloud sandbox forbids
creation of AF_UNIX sockets (errno EPERM). A fresh cookie-authenticated Xorg
dummy server could not open its Unix listeners; even a fresh private
dbus-daemon with isolated HOME/XDG failed with "Operation not permitted".
GTK3/PyGObject is available there, but the Atspi-2.0 GI namespace is missing.
Installing Xvfb or Python packages cannot remove that socket restriction.
No user's desktop, application or accessibility session was accessed; no
privilege escalation or workaround was attempted. Existing synthetic
Touchpoint tests remain synthetic.

The companion scripts are an **opt-in native acceptance fixture**, not a
production capability or installation tool. The isolated development branch has an optional hosted Ubuntu Node 24 diagnostic; the main branch and local runtime are unchanged. Only a disposable
GitHub-hosted Linux runner can opt in (GITHUB_ACTIONS=true,
RUNNER_ENVIRONMENT=github-hosted, RUNNER_OS=Linux, explicit
UAP_TOUCHPOINT_LINUX_CI_FIXTURE=1). No self-hosted runner or personal desktop.
The scripts do not install packages, use root, start an HTTP/MCP service,
invoke a provider, send keyboard/mouse input, perform accessibility actions,
capture screenshots, or open a real user application. Local execution remains explicitly blocked by the hosted-runner gate.

## Reviewed dependency facts

- Official distribution: [Touchpoint-py 0.3.0 on PyPI](https://pypi.org/project/touchpoint-py/0.3.0/).
- [Versioned PyPI metadata](https://pypi.org/pypi/touchpoint-py/0.3.0/json)
  identifies the wheel touchpoint_py-0.3.0-py3-none-any.whl, Python >=3.10,
  MIT license, size 208498 bytes, SHA-256:
  f31f49a02f1d6c81e71145cf2712567983cb0de91c9fc0fb1252d6c4d48f0199.
  The wheel was downloaded from the official metadata URL and matched this
  digest in the local audit; it was not installed or executed there.
- Its Linux backend imports gi.repository.Atspi (PyGObject >=3.42), not
  pyatspi. Existing platform dependencies listed by the wheel are rapidfuzz
  >=3.0, websocket-client >=1.0, Pillow >=10.0, screeninfo >=0.8 and
  mcp[cli] >=1.0. These are upstream declared dependency ranges, not a
  reviewed transitive lockfile.
- Expected Ubuntu runner prerequisites from official Ubuntu repositories:
  xvfb, xauth, dbus, at-spi2-core, python3-gi, gir1.2-atspi-2.0,
  gir1.2-gtk-3.0 and python3-venv. Use the distro's installed Gtk3/AT-SPI2
  library dependencies and system Python GI bindings. Depending on runner
  packaging, GTK accessibility bridge components may be separate
  (for example libatk-adaptor). No xdotool, screenshot tool or window manager
  is required or invoked by the fixture.

For the **disposable hosted Ubuntu CI diagnostic only**, a reviewer may
install the required official distro packages, then create a new temporary
system-Python venv with system-site-packages to retain the distro GI bindings.
Do not perform this on the user's PC. For example, after package preparation:

~~~sh
/usr/bin/python3 -m venv --system-site-packages "$RUNNER_TEMP/uap-tp-linux"
py="$RUNNER_TEMP/uap-tp-linux/bin/python"
"$py" -m pip download --index-url https://pypi.org/simple \
  --only-binary=:all: --no-deps --dest "$RUNNER_TEMP" "touchpoint-py==0.3.0"
(cd "$RUNNER_TEMP" && printf '%s  %s\n' \
  f31f49a02f1d6c81e71145cf2712567983cb0de91c9fc0fb1252d6c4d48f0199 \
  touchpoint_py-0.3.0-py3-none-any.whl | sha256sum -c -)
# Install the validated wheel and its required dependencies from the
# explicitly chosen approved package index, no editable checkout or source build.
"$py" -m pip install --index-url https://pypi.org/simple --only-binary=:all: \
  "$RUNNER_TEMP/touchpoint_py-0.3.0-py3-none-any.whl"
npm run build
UAP_TOUCHPOINT_TEST_PYTHON="$py" UAP_TOUCHPOINT_LINUX_CI_FIXTURE=1 \
  node scripts/touchpoint-linux-ci-fixture.mjs
~~~

The package installation is not part of these scripts. Stop if the digest,
dependency availability or runner-provided hosted identity differs. The
wheel digest establishes matching artifact bytes, not a complete supply-chain
audit. The fixture does not rely on user tokens or secrets.

## Exact acceptance boundary and evidence

1. The explicit hosted-runner gate succeeds before any process starts.
   The launcher creates restricted fresh HOME, XDG and TMP directories and
   passes a minimal environment. It invokes the fixed distro dbus-run-session
   and xvfb-run wrapper (private Xauthority, no TCP display listener). It
   does not forward existing DISPLAY, D-Bus/AT-SPI addresses, account or
   provider environment. Wrappers own their test sessions and cleanup;
   the launcher bounds duration/output and can terminate its disposable
   process group on timeout.
2. Inside that private session the Python worker verifies the Xauthority
   file is under its own scratch and the session route is local. The
   fresh AT-SPI registry must have zero registered apps before the fixture.
   Then it starts a single own GTK window with three controls (entry,
   button and checkbox), only synthetic title/name/description/value
   challenges. No desktop activation or user input is invoked.
3. The registry must contain exactly one app and one top-level window,
   matching the child's PID and random title challenge. Any extra app,
   window or identity disagreement fails before reading unrelated names,
   coordinates or tree. Every shipped sidecar discovery is additionally
   guarded in this already private fixture registry. The real pinned
   AtSpiBackend, native tp.windows() and native selected-window
   tp.elements() supply the data. The normal sidecar targets/observe
   projection is used with labels off. This does not authorize general
   production desktop discovery.
4. Exactly one selected native-window ID, positive finite dimensions and
   explicit Boolean visibility/activity; at most 120 unique selected
   element IDs, with actual native button, text_field and check_box
   roles and positive in-window/intersecting reported bounds. No synthetic
   challenge or private label/value/description/raw action property is
   returned. Position/size are reported native units, not calibrated
   physical display pixels.
5. The exact native sidecar response (not fake fixture values) is checked
   through the existing TypeScript TouchpointDesktopAdapter transformation
   with an injected fixture-only runner. The window-local offsets must be
   numerically consistent; no screenshots, actions or private labels.
   The original injected transformation remains a separate native-data
   proof. While the same owned GTK window is alive, a second fixed child
   now also instantiates the existing default Node subprocess runner
   using the exact pinned venv Python and the normal sidecar path.
   No discovery request, alternate helper, action, retry or label request
   is made. The selected ID is supplied only by the guarded native
   fixture; the sole registry PID/window is checked before and after.
   Actual returned window geometry must match the direct native
   observation and three static synthetic controls must have matching
   role/bounds in both observations. This is still a hosted own-window
   demonstration, not general desktop access or the user's machine. Upstream may internally read values/labels/action
   metadata of **our own synthetic window**; its projected boundary is
   checked, not a zero-internal-read claim.
6. The owner fixture is terminated and wrapper-owned private sessions
   close; no persistent profile or public listener is created. Timeout,
   absent AT-SPI bridge, unexpected private app, malformed/missing
   observation, or incomplete controls never counts as success.

Only status=passed, reason=native_fixture_and_adapter_verified,
nativeVerified=true, exit 0 counts as native Linux fixture evidence.
An independent defaultTransportVerified=true and
defaultTransportReason=default_transport_verified additionally proves
the real default Node/Python transport in this same private fixture.
A transport-only failure does not erase a valid guarded native
projection: it is separately marked false with one of
default_transport_launcher_missing, default_transport_private_gate_blocked,
default_transport_observation_failed or default_transport_timeout.
Scope disagreement invalidates the whole fixture. The child has a
16-second outer bound, and the existing runner has its own 10-second
bound. No child stdout/stderr is surfaced; no local fallback.
A blocked result is exit 2 with nativeVerified=false; assertion failure is
exit 1. Fixed reasons include hosted_runner_opt_in_required,
private_display_or_bus_dependency_missing, native_atspi_dependencies_missing,
private_atspi_registry_unavailable, gtk_fixture_not_registered,
private_fixture_result_missing, private_wrapper_no_fixture_result,
private_fixture_result_ambiguous, private_fixture_result_invalid, private_registry_not_empty,
native_fixture_controls_missing and native_fixture_contract_failed.
Only one nonce-framed result is accepted; unrelated bounded launcher stdout is ignored.
Raw upstream stdout/stderr, fixture IDs, challenge values and payload are never
printed in the final output. The local verification of this proposal was
only Python/Node syntax checking and the non-hosted CLI gate returning
blocked. The first hosted branch diagnostic verified dependency preparation
and the wheel digest, but the private launcher output did not establish native
verification (nativeVerified=false). The nonce-framed follow-up at commit
f79009e, GitHub Actions run 52755164589, Ubuntu Node 24 job 163281754602,
returned **nativeVerified=true** and reason native_fixture_and_adapter_verified.
This is a real private synthetic GTK window, not the user desktop or a production
Node subprocess transport test. Local Dot AF_UNIX restriction remains.

## Hosted default-transport confirmation

At commit `0c91ea8`, GitHub Actions run 52757692742, Ubuntu Node 24 job
163290200280, returned both `nativeVerified:true` and
`defaultTransportVerified:true` (reason `default_transport_verified`).
The existing default Node/Python helper path observed the same guarded
private GTK fixture once, with labels off, and its static control bounds
matched the direct native observation. No target discovery, action,
physical desktop, user information or real application was accessed.
This verifies the default transport in this disposable hosted fixture,
not arbitrary Linux desktops or production deployment.

### Optional bounded dynamic fixture follow-up

The synthetic GTK app can move its own test button once after a private
fixture handshake, without UAP input or actions. The same selected window
may then be observed exactly once more via the existing default read-only
transport. An independent `dynamicFixtureVerified:true` result requires
the same button ID, unchanged frame and dimensions, a +12 Y logical
position change, and the existing selected structural context delta with
only bounds changed. This is not a desktop event subscription, automatic
watch, physical screen calibration or user application interaction.
Static native and default transport results remain separate if this
additional fixture phase is blocked or fails.

The optional dynamic phase passed at commit e527ac9, GitHub Actions run
52759688669, Ubuntu Node 24 job 163296976112: nativeVerified=true,
defaultTransportVerified=true and dynamicFixtureVerified=true. The owned
GTK fixture itself moved its synthetic button 12 logical Y units.
The second explicit read through the existing default transport preserved
identity/frame/size and yielded the selected bounds-only context delta.
This does not establish event subscription, auto observation, calibration,
user desktop access or UAP control of another application.
