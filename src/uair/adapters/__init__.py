from uair.adapters.desktop import PywinautoDesktopAdapter
from uair.adapters.desktop_atspi import LinuxAtSpiDesktopAdapter
from uair.adapters.desktop_macos import MacOSAccessibilityDesktopAdapter
from uair.adapters.desktop_atspi import LinuxAtSpiDesktopAdapter
from uair.adapters.desktop_macos import MacOSAccessibilityDesktopAdapter
from uair.adapters.memory import MemoryAdapter
from uair.adapters.minecraft import MCPFabricAdapter, MCPFabricHTTPClient
from uair.adapters.playwright import PlaywrightAdapter

__all__ = [
    "MemoryAdapter",
    "PlaywrightAdapter",
    "PywinautoDesktopAdapter",
    "LinuxAtSpiDesktopAdapter",
    "MacOSAccessibilityDesktopAdapter",
    "LinuxAtSpiDesktopAdapter",
    "MacOSAccessibilityDesktopAdapter",
    "MCPFabricAdapter",
    "MCPFabricHTTPClient",
]
