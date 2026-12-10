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
