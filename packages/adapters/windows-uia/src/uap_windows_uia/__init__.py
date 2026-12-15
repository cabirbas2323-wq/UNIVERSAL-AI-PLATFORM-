"""Public exports for the optional Windows UI Automation adapter."""

from .adapter import WindowsUIAAdapter, WindowsUIAUnavailableError

__all__ = ["WindowsUIAAdapter", "WindowsUIAUnavailableError"]
