from uair.adapters.desktop import PywinautoDesktopAdapter
from uair.adapters.memory import MemoryAdapter
from uair.adapters.minecraft import MCPFabricAdapter, MCPFabricHTTPClient
from uair.adapters.playwright import PlaywrightAdapter

__all__ = [
    "MemoryAdapter",
    "PlaywrightAdapter",
    "PywinautoDesktopAdapter",
    "MCPFabricAdapter",
    "MCPFabricHTTPClient",
]
