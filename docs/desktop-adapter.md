# Desktop adapter

## Current provider: Windows UI Automation

PywinautoDesktopAdapter uses pywinauto's UIA backend to read visible top-level windows and a bounded list of accessible controls.

Install on Windows:

    python -m pip install -e ".[desktop]"

Example:

    from pywinauto import Desktop
    from uair.adapters.desktop import PywinautoDesktopAdapter

    adapter = PywinautoDesktopAdapter(
        desktop=Desktop(backend="uia"),
        environment_id="my-desktop",
        max_windows=20,
        max_controls_per_window=80,
    )

The adapter currently supports reading only. It does not click, type, invoke controls, or read Edit/Document/Text control values. Names are omitted for common user-content controls. Visible windows are not guaranteed to be foreground or unobscured, so observations do not claim visible_to_user=True.

This adapter uses pywinauto 0.6.x, which is Windows-specific. Linux AT-SPI and macOS Accessibility require separate platform providers; they are not covered by this implementation. pywinauto 1.0.0b1 is a prerelease with expanded platform work and is not the dependency used here.

The UIA provider may not expose custom-drawn, canvas, game-rendered, or otherwise inaccessible controls. Such cases need a separate visual fallback adapter, not an invented structured control tree.

Run the adapter at the same or lower privilege as the user, never as administrator unless required. Desktop contents can include private window titles and control names; treat observations as sensitive. This adapter never exposes a write capability.


## Linux provider: AT-SPI

On Debian/Ubuntu install the distribution-provided bindings and accessibility bus:

    sudo apt install python3-pyatspi at-spi2-core

The Linux provider is LinuxAtSpiDesktopAdapter. The AT-SPI Python bindings are supplied by the Linux distribution and are intentionally not installed from PyPI. Use a Python interpreter that can import the distribution's pyatspi module; a virtual environment may need system site packages enabled.

    from uair.adapters import LinuxAtSpiDesktopAdapter
    from uair import AdapterRegistry, EnvironmentRuntime, PermissionPolicy

    adapter = LinuxAtSpiDesktopAdapter(environment_id="my-linux-desktop")
    registry = AdapterRegistry()
    registry.register(adapter)
    runtime = EnvironmentRuntime(
        registry=registry,
        policy=PermissionPolicy(allowed_capabilities=frozenset({"desktop.read"})),
    )
    observation = runtime.observe("my-linux-desktop")[0]
    print(observation.data["applications"])

This provider reads the AT-SPI application/control tree with limits on applications, nodes, and depth. It deliberately does not request text or value attributes from entry, text, terminal, or document-content roles. The graphical session and accessibility bus must be active; coverage also depends on applications exposing AT-SPI information.

## macOS provider: Apple Accessibility API

Install the optional frameworks:

    python -m pip install -e ".[macos-desktop]"

Grant the Python host process Accessibility access in System Settings > Privacy & Security > Accessibility. The provider is MacOSAccessibilityDesktopAdapter:

    from uair.adapters import MacOSAccessibilityDesktopAdapter

    adapter = MacOSAccessibilityDesktopAdapter(environment_id="my-macos-desktop")
    observation = tuple(adapter.observe())[0]
    print(observation.data["applications"])

The macOS provider uses application-scoped AXUIElement trees. It checks the host's Accessibility trust state, bounds applications/nodes/depth, and does not request AXValue or text contents. Application and window titles can still contain private information; handle observations as sensitive. Some apps expose incomplete accessibility trees, and permission or runtime restrictions can prevent access.

All three desktop providers are read-only. Linux AT-SPI and macOS AXUIElement integrations are tested with deterministic fake API objects in CI; a live desktop session is still required for end-to-end validation on each operating system.


## Linux provider: AT-SPI

On Debian/Ubuntu install the distribution-provided bindings and accessibility bus:

    sudo apt install python3-pyatspi at-spi2-core

The Linux provider is LinuxAtSpiDesktopAdapter. AT-SPI Python bindings are supplied by the Linux distribution and are intentionally not installed from PyPI. Use a Python interpreter that can import the distribution's pyatspi module; a virtual environment may need system site packages enabled.

    from uair.adapters import LinuxAtSpiDesktopAdapter
    from uair import AdapterRegistry, EnvironmentRuntime, PermissionPolicy

    adapter = LinuxAtSpiDesktopAdapter(environment_id="my-linux-desktop")
    registry = AdapterRegistry()
    registry.register(adapter)
    runtime = EnvironmentRuntime(
        registry=registry,
        policy=PermissionPolicy(allowed_capabilities=frozenset({"desktop.read"})),
    )
    observation = runtime.observe("my-linux-desktop")[0]
    print(observation.data["applications"])

This provider reads the AT-SPI application/control tree with limits on applications, nodes, and depth. It deliberately does not request text or value attributes from entry, text, terminal, or document-content roles. The graphical session and accessibility bus must be active; coverage also depends on applications exposing AT-SPI information.

## macOS provider: Apple Accessibility API

Install the optional frameworks:

    python -m pip install -e ".[macos-desktop]"

Grant the Python host process Accessibility access in System Settings > Privacy & Security > Accessibility. The provider is MacOSAccessibilityDesktopAdapter:

    from uair.adapters import MacOSAccessibilityDesktopAdapter

    adapter = MacOSAccessibilityDesktopAdapter(environment_id="my-macos-desktop")
    observation = tuple(adapter.observe())[0]
    print(observation.data["applications"])

The macOS provider uses application-scoped AXUIElement trees. It checks the host's Accessibility trust state, bounds applications/nodes/depth, and does not request AXValue or text contents. Application and window titles can still contain private information; handle observations as sensitive. Some apps expose incomplete accessibility trees, and permission or runtime restrictions can prevent access.

All three desktop providers are read-only. Linux AT-SPI and macOS AXUIElement integrations are tested with deterministic fake API objects in CI; a live desktop session is still required for end-to-end validation on each operating system.
