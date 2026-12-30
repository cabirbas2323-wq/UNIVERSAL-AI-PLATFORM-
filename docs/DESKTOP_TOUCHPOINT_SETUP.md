# Native Desktop Observation with Touchpoint

Universal AI Platform can optionally observe native desktop applications through the upstream Touchpoint accessibility library. This is a separate Python sidecar; the platform does not vendor Touchpoint's code and does not require it for browser or ACP functionality.

## Upstream review

- Upstream: https://github.com/Touchpoint-Labs/Touchpoint
- User fork inspected: https://github.com/cabirbas2323-wq/Touchpoint
- Inspected package version: 0.3.0
- Root license: MIT; retain the upstream copyright/license if redistributing Touchpoint itself.
- Upstream status: Alpha. Windows uses native Microsoft UI Automation (UIA); macOS uses Accessibility APIs; Linux uses AT-SPI2.
- The fork currently matches the inspected upstream project; no fork source is copied into this repository.

Touchpoint is more powerful than this integration needs: its package/MCP server also supports clicks, typing, keyboard input, screenshots, and other actions. This platform integration deliberately does not expose or call those APIs. It invokes a small project-owned Python helper that only calls the read-only window and element discovery functions and serializes a bounded allowlist of structural fields. The pinned upstream backend may read selected control names, Value/RangeValue, HelpText, raw UIA properties and supported action-pattern declarations internally when constructing its element records. UAP discards these fields except explicitly opted-in labels; this is an output boundary, not a guarantee of zero backend reads. The native element call explicitly selects `source="native"`.

## 1. Install Python and Touchpoint

On Windows PowerShell, verify Python 3.10+:

~~~powershell
python --version
~~~

Install the pinned package version:

~~~powershell
python -m pip install "touchpoint-py==0.3.0"
python -c "import touchpoint; print(touchpoint.__version__)"
~~~

If python is not the executable name on your system, use the full path or set UAP_TOUCHPOINT_PYTHON to the correct executable.

Windows UI Automation is built into Windows. The first observation may be limited by application integrity level, elevated applications, or accessibility support in the target app. Do not run the platform elevated merely to bypass an application's security boundary.

## 2. Enable the adapter locally

In the repository root:

~~~powershell
$env:UAP_ENABLE_INSECURE_DEV_AUTH = "true"
$env:UAP_TOUCHPOINT_ENABLED = "true"
$env:UAP_TOUCHPOINT_PYTHON = "python"
npm run dev
~~~

UAP_TOUCHPOINT_ENABLED defaults to false. The platform launches the fixed helper at scripts/touchpoint_observer.py with shell:false, a restricted environment allowlist, a 10-second timeout, and a bounded stdout response. It does not accept a user-supplied helper path through the HTTP API.

## 3. Discover desktop windows

Desktop target discovery and observation require an explicit actor header for an owner of the default workspace. This development identity is not real authentication.

In a second PowerShell terminal:

~~~powershell
$headers = @{ "x-actor-user-id" = "user_owner" }
$targets = Invoke-RestMethod -Uri "http://127.0.0.1:3000/api/desktop/targets" -Headers $headers
$targets.targets
~~~

The target list returns only ephemeral window IDs. It does not include app names or window titles.

## 4. Observe a selected window

Copy an environmentId from the previous response:

~~~powershell
$body = @{
  environmentId = "PASTE_WINDOW_ID_HERE"
  includeLabels = $false
} | ConvertTo-Json

$observation = Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:3000/api/desktop/observe" -Headers $headers -ContentType "application/json" -Body $body
$observation.observation
~~~

Labels, application names, and window titles can contain private information. They are omitted by default. Set includeLabels = true only when a task needs those names.

## Data and security boundaries

The adapter returns:
- Native accessibility roles and a bounded set of boolean states.
- Element rectangles relative to the selected window.
- A window coordinate frame with the reported screen offset.
- Window active/visible flags.

It never returns:
- Text-field values, descriptions, arbitrary backend metadata, or action names.
- Screenshots or pixels.
- Click/type/keyboard/mouse/action tools.
- Browser CDP discovery; Touchpoint CDP auto-discovery is explicitly disabled in the helper.

For Linux AT-SPI2, the child receives only bounded local Unix session routes from
the explicitly enabled host: a local X11 display (for example `:0`), a Wayland
socket basename, absolute XDG runtime/Xauthority paths, and single Unix
D-Bus/AT-SPI addresses. TCP, SSH-forwarded display names, multiple bus
transports, relative paths and unrelated environment secrets are not passed.
This does not install accessibility services, grant OS permissions, or verify
a live session. Requiring a local socket is not a secure OS sandbox.

The normal production sidecar checks the selected visible window's unique ID,
PID when reported, position, size, active state and visibility before/after
native element traversal and during both projected window records. The
actual intermediate record must agree even if the backend reports the
original state again later. Detectable changes fail the entire observation
rather than mixing a newer focus flag with older elements, stale geometry
or labels. A bounded second discovery (up to 512 windows, the existing scan
limit) does not create an atomic snapshot: an unseen move-and-return or
reused identity can still occur. This is same-observation reconciliation,
not a guarantee of window lifetime identity or cross-observation action
verification.

Window active/visible flags must be genuine, explicit Python booleans.
Missing, null, numeric, string and arbitrary truthy values (including
"false") are not evidence; the request fails closed. Discovery skips only
explicitly hidden windows; it rejects a detected visible-to-hidden change
while building an entry. The Node bridge independently requires actual
own boolean fields, rejects duplicate JSON property names, and will not
expose structure from an unexpected hidden-window observation. Errors carry
bounded generic diagnostics, not raw application labels, exception strings
or arbitrary exception class names.
The reported native geometry is in the backend's coordinate units; the current
frame uses its reported offset and a 1.0 scale, not independently calibrated
physical DPI. Mixed-DPI and multi-monitor physical screen accuracy remain
unverified.

The sidecar is started for each request and terminated after the JSON response. It is not a persistent agent session. Element IDs are ephemeral and must not be treated as stable across observations or process restarts.

**Important:** UI Automation exposes information from applications running in the same desktop session. Only enable this integration on a trusted local machine and only when the user explicitly requests desktop observation. The platform's current development identity mode is not production authentication. The observer does not create an OS sandbox around other ACP processes.

## Verification status

The TypeScript adapter is tested with a fake sidecar response for:
- visible-window discovery and explicit target selection;
- window-relative geometry and coordinate-frame offsets;
- labels opt-in;
- exclusion of values, descriptions, screenshots, and action capabilities;
- malformed sidecar response rejection.

CI also syntax-checks the Python helper and runs the TypeScript test suite on Linux and Windows. This does **not** prove live Windows UI Automation works on the user's computer. The separately opt-in fixture below provides a reproducible, own-window native test, without selecting Notepad or other real applications. It is not run by default CI, and passing the synthetic tests above is not a native UIA observation.

### Geometri ve görünürlük güven sınırı
Yardımcı aynı pencere veya eleman kimliğini birden fazla kez döndürürse örnek reddedilir; negatif boyutlar ve taşan sayılar sıfıra sıkıştırılmaz. `visible/showing` ve `offscreen` aynı anda bildirilirse görünürlük bilinmiyor olarak kalır. Adaptörün 120 eleman sınırı uygulanırsa eksik örnek işaretlenir. Bu kurallar sentetik yardımcı yanıtlarıyla test edilmiştir; gerçek Windows/macOS/Linux erişilebilirlik ağacının doğrulandığı anlamına gelmez.

## Opt-in Windows native UIA fixture (no personal applications)

Use only on an explicitly approved isolated Windows desktop or a disposable
Windows runner. The fixture opens its own small WinForms window for at most
45 seconds. It contains an edit field, a button and a checkbox with generated
synthetic private sentinels in the title, labels, description and edit value.
It never clicks, types, takes screenshots, switches desktops, discovers CDP
ports, reads another app's title or enumerates other apps' windows.

The fixture uses the exact 0.3.0 upstream Windows UIA backend, pinned here
because its public discovery function otherwise walks the desktop. The
controller validates its child's PID and HWND plus random title challenge,
then uses native UIA `ElementFromHandle` to obtain only that window. Its
disposable worker guards the upstream root resolver to return just this
verified fixture root and forbids broad window discovery. Actual accessibility
roles, states and geometry come from the real upstream UIA traversal with
`source="native"`; the normal shipped Python sidecar's selected-window
projection and the TypeScript adapter transformation are then checked. This
deliberately **does not exercise production `tp.windows()` discovery** or prove
all desktop applications are compatible.

The underlying upstream UIA implementation can internally read the selected
fixture's values, title, HelpText and UIA action-pattern metadata. The default
UAP sidecar/adapter output must contain none of those private values or labels.
Legacy output flags `valuesCollected: false` and `descriptionsCollected: false`
refer to the UAP-projected observation, not all internal upstream reads.

### Reproduce in a disposable virtual environment

From PowerShell in the repository, with Python 3.12 and the existing Node.js
locked dependencies installed:

~~~powershell
$venv = Join-Path ([System.IO.Path]::GetTempPath()) ("uap-touchpoint-" + [Guid]::NewGuid().ToString("N"))
py -3.12 -m venv $venv
$py = Join-Path $venv "Scripts\python.exe"
& $py -m pip install --disable-pip-version-check "touchpoint-py==0.3.0"
$env:UAP_TOUCHPOINT_TEST_PYTHON = $py

# Capability check only; never launches a window.
node scripts/touchpoint-windows-native-smoke.mjs --probe

# Only after an explicit ready result and approval to show the own fixture.
npm run build
node scripts/touchpoint-windows-native-smoke.mjs --run
~~~

The fixture never installs dependencies itself, edits the system Python,
requires an outside account, modifies OS permissions, or launches the normal
UAP server. The package version and import version must match 0.3.0. The
underlying PyPI wheel inspected for this fixture was
`touchpoint_py-0.3.0-py3-none-any.whl`, SHA-256
`f31f49a02f1d6c81e71145cf2712567983cb0de91c9fc0fb1252d6c4d48f0199`.
Transitive dependency resolution is performed by pip only inside the new
venv; this is not a complete locked Windows wheelhouse. Remove the disposable
venv when done if no longer needed.

### Statuses and evidence limits

Both commands print a bounded JSON status, never raw accessibility output,
window IDs, synthetic sentinels, or provider error text.

- `ready / uia_backend_available_not_fixture_verified`: package, accessible
  interactive window station/input desktop and UIA COM backend are available;
  native fixture evidence has **not** yet been produced.
- `passed / native_fixture_and_adapter_verified`: only the explicit native
  run may report this. It requires exactly the own fixture's window, at most
  120 unique scoped native elements, UIA-reported visible positive-area button, edit and
  checkbox roles, finite geometry, consistent window-relative mapping, and
  omission of titles, labels, value data, descriptions, raw metadata and
  action fields. The worker is timeout-bounded; the controller cleans up only
  the child it launched. No screenshot or action verification is claimed.
- `blocked` (exit 2): unavailable environment, e.g. `not_windows`,
  `touchpoint_or_comtypes_missing`, `interactive_station_unavailable`,
  `input_desktop_unavailable`, `uia_backend_unavailable`,
  `fixture_window_not_created` or `uia_fixture_timeout`. Never treat this as
  successful native evidence.
- `failed` (exit 1): a fixture/privacy/geometry contract check failed. Do
  not change permissions or target a real application to retry.

GitHub-hosted `windows-latest` jobs are fresh VMs, not a promise of a usable
interactive UIA desktop for the runner process. Microsoft also documents that
Windows services cannot directly interact with the user's desktop on current
Windows systems. A Windows-hosted native diagnostic may be an explicit,
separate optional workflow/manual step in an approved disposable runner;
probe first and retain its actual status. Do not silently pass or skip that
diagnostic when no interactive desktop is available; it does not replace any
existing unit/CI checks. There is no native Windows proof from the Linux
development environment used to create this harness.

References:
- [GitHub Actions hosted runner environment](https://docs.github.com/en/actions/how-tos/manage-runners/github-hosted-runners/use-github-hosted-runners)
- [Microsoft interactive services restrictions](https://learn.microsoft.com/en-us/windows/desktop/Services/interactive-services)
- [Touchpoint 0.3.0 package](https://pypi.org/project/touchpoint-py/0.3.0/)

### Bounded startup diagnosis

A previous hosted Windows diagnostic could initialize the pinned UIA backend
but did not produce a fixture-window handshake. This is distinct from an
accessibility-reading failure and still provides no native fixture proof.
A second hosted attempt launched the PowerShell child but never reported
its first script stage or handshake before cleanup. This does not establish
why that child was blocked. The controller now compiles the fixed
`touchpoint-windows-fixture.cs` source using only the installed Windows
.NET Framework `v4.0.30319/csc.exe` and its framework assemblies, in a new
temporary directory. It does not search PATH for arbitrary compilers, install
a runtime, or fall back to PowerShell. The C# fixture records entry before
loading WinForms types, synchronously creates its own handle, shows only its
own window, writes the handshake, then enters the message loop. No desktop
switching, elevation, execution-policy bypass, or unrelated app access is
used.

The explicit run can also include a fixed `diagnostic` object: fixture
backend, compiler status/start/exit and at most eight bounded C# error
codes (no source paths or error text), process launched, pre-cleanup exit code (null if running), stage/ready-file presence,
last valid startup stage, assembly/handle/managed visibility flags, verified
own-HWND native visibility, valid handshake, known synthetic startup error
category, stderr category, last reported worker stage, and child cleanup
status. Missing values are null or `unreported`, never invented. Error text,
local paths, PIDs, HWNDs, the random challenge and recorded accessibility
data are not logged. The controller classifies at most a 4096-byte prefix of
its own fixture child's temporary stderr into a fixed enum, discards the
temporary file, and does not transmit the raw text. A missing framework
compiler/reference or timeout is an explicit blocker; a compile failure is
a diagnostic failure, not native success. No startup or probe status proves
native observation.


### 28 Aralık 2026: gerçek native Windows fixture kanıtı

[GitHub Actions 52293989263](https://github.com/cabirbas2323-wq/UNIVERSAL-AI-PLATFORM-/actions/runs/52293989263)
Windows Node 24 işinde pinned Touchpoint 0.3.0 capability probe hazır ve
own-window fixture **nativeVerified:true** döndürdü. Sabit C# WinForms
fixture .NET Framework csc ile izole geçici dizinde derlendi (exit 0).
Kendi PID/HWND/challenge'ı eşleşti, pencere yönetilen ve gerçek native
durumda görünürdü, UIA worker tamamlandı, çocuk süreç temizlendi.
Gerçek UIA'dan seçili pencerenin bounded yapısal rol, durum ve geometri
projeksiyonu, UAP Node adaptörü içinde doğrulandı; ham değer, etiket,
başlık, açıklama, screenshot veya action metadata aktarılmadı.
Bu, kullanıcının masaüstü veya rastgele dış uygulamalar değil, yalnız
kontrollü kendi fixture'ımızdır. Normal platform discovery ve fiziksel
Windows/macOS/Linux uygulama uyumu ayrı test gerektirir. Upstream
Touchpoint'un iç kontrol-property okumaları ve OS izin sınırları hakkında
önceki kısıtlar geçerlidir.

### 30 Aralık hosted Linux fixture

Ayrı geliştirme dalında GitHub Actions run 52755164589, Ubuntu Node 24
job 163281754602, özel Xvfb/D-Bus oturumunda tek sahip olunan GTK
örnek penceresinin gerçek AT-SPI yapısal verisini mevcut Node adaptör
dönüşümüyle doğruladı (nativeVerified=true). Kullanıcı masaüstü, fiziksel
piksel, gerçek uygulama çeşitliliği veya aksiyon çalıştırma değildir.
Aynı private fixture için sonraki hosted run 52757692742, Ubuntu Node 24
job 163290200280, mevcut varsayılan Node/Python helper subprocess yolunda
aynı seçili pencerenin yapısal geometrisini doğruladı
(defaultTransportVerified=true). Genel kullanıcı masaüstü anlamına gelmez;
yerel Dot ortamındaki AF_UNIX kısıtı devam eder.

Ek hosted run 52759688669 (Ubuntu Node 24, job 163296976112): kendi GTK
fixture'ı örnek düğmesini içeriden 12 mantıksal Y birimi taşıdı. İkinci
açık salt okunur varsayılan subprocess gözlemi ve seçili bounds delta
doğrulandı (dynamicFixtureVerified=true). UAP tıklama/yazma yapmadı;
gerçek olay aboneliği, kullanıcı masaüstü veya fiziksel ekran kanıtı
değildir.
