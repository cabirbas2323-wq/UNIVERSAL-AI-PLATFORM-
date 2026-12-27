# Native Desktop Observation with Touchpoint

Universal AI Platform can optionally observe native desktop applications through the upstream Touchpoint accessibility library. This is a separate Python sidecar; the platform does not vendor Touchpoint's code and does not require it for browser or ACP functionality.

## Upstream review

- Upstream: https://github.com/Touchpoint-Labs/Touchpoint
- User fork inspected: https://github.com/cabirbas2323-wq/Touchpoint
- Inspected package version: 0.3.0
- Root license: MIT; retain the upstream copyright/license if redistributing Touchpoint itself.
- Upstream status: Alpha. Windows uses native Microsoft UI Automation (UIA); macOS uses Accessibility APIs; Linux uses AT-SPI2.
- The fork currently matches the inspected upstream project; no fork source is copied into this repository.

Touchpoint is more powerful than this integration needs: its package/MCP server also supports clicks, typing, keyboard input, screenshots, and other actions. This platform integration deliberately does not expose or call those APIs. It invokes a small project-owned Python helper that only calls the read-only window and element discovery functions and serializes a bounded allowlist of structural fields.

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

The sidecar is started for each request and terminated after the JSON response. It is not a persistent agent session. Element IDs are ephemeral and must not be treated as stable across observations or process restarts.

**Important:** UI Automation exposes information from applications running in the same desktop session. Only enable this integration on a trusted local machine and only when the user explicitly requests desktop observation. The platform's current development identity mode is not production authentication. The observer does not create an OS sandbox around other ACP processes.

## Verification status

The TypeScript adapter is tested with a fake sidecar response for:
- visible-window discovery and explicit target selection;
- window-relative geometry and coordinate-frame offsets;
- labels opt-in;
- exclusion of values, descriptions, screenshots, and action capabilities;
- malformed sidecar response rejection.

CI also syntax-checks the Python helper and runs the TypeScript test suite on Linux and Windows. This does **not** prove live Windows UI Automation works on the user's computer. A real smoke test still requires installing Touchpoint and observing a harmless app such as Notepad locally.

### Geometri ve görünürlük güven sınırı
Yardımcı aynı pencere veya eleman kimliğini birden fazla kez döndürürse örnek reddedilir; negatif boyutlar ve taşan sayılar sıfıra sıkıştırılmaz. `visible/showing` ve `offscreen` aynı anda bildirilirse görünürlük bilinmiyor olarak kalır. Adaptörün 120 eleman sınırı uygulanırsa eksik örnek işaretlenir. Bu kurallar sentetik yardımcı yanıtlarıyla test edilmiştir; gerçek Windows/macOS/Linux erişilebilirlik ağacının doğrulandığı anlamına gelmez.
