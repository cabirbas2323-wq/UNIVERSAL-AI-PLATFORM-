"""Thread-safe registry for read-only and action-capable environment adapters.

The registry describes and discovers adapters. It is deliberately not an
authorization system: a registered capability is not permission to invoke it.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from datetime import datetime, timezone
from enum import Enum
from threading import RLock
from typing import Protocol

from .adapter import AdapterDescriptor, ReadOnlyEnvironmentAdapter


class AdapterRegistryError(ValueError):
    """Base error raised for invalid adapter registry operations."""


class DuplicateAdapterError(AdapterRegistryError):
    """Raised when an adapter ID is already registered."""


class AdapterNotFoundError(AdapterRegistryError):
    """Raised when an adapter ID is not registered."""


class AdapterHealth(str, Enum):
    """Health reported by an external probe; registration does not probe."""

    UNKNOWN = "unknown"
    HEALTHY = "healthy"
    UNHEALTHY = "unhealthy"


@dataclass(frozen=True, slots=True)
class AdapterRegistration:
    """Public, immutable metadata about one registered adapter."""

    descriptor: AdapterDescriptor
    registered_at: datetime
    health: AdapterHealth = AdapterHealth.UNKNOWN
    last_health_check_at: datetime | None = None
    health_message: str | None = None


class _Entry(Protocol):
    adapter: ReadOnlyEnvironmentAdapter
    registration: AdapterRegistration


class AdapterRegistry:
    """A small thread-safe in-process registry.

    Health is updated only when the host reports a probe result. This class
    never invokes adapters automatically, opens environments, or grants
    permissions. Callers must perform authorization before using an adapter.
    """

    def __init__(self) -> None:
        self._entries: dict[str, tuple[ReadOnlyEnvironmentAdapter, AdapterRegistration]] = {}
        self._lock = RLock()

    def register(self, adapter: ReadOnlyEnvironmentAdapter) -> AdapterRegistration:
        """Register an adapter without replacing an existing adapter ID."""
        if not callable(getattr(adapter, "observe", None)):
            raise AdapterRegistryError("adapter must implement an async observe method")

        try:
            descriptor = getattr(adapter, "descriptor")
        except Exception as exc:
            raise AdapterRegistryError("adapter descriptor could not be read") from exc

        if not isinstance(descriptor, AdapterDescriptor):
            raise AdapterRegistryError("adapter descriptor must be an AdapterDescriptor")
        self._validate_descriptor(descriptor)

        registration = AdapterRegistration(
            descriptor=descriptor,
            registered_at=datetime.now(timezone.utc),
        )
        with self._lock:
            if descriptor.adapter_id in self._entries:
                raise DuplicateAdapterError(
                    f"adapter {descriptor.adapter_id!r} is already registered"
                )
            self._entries[descriptor.adapter_id] = (adapter, registration)
        return registration

    def unregister(self, adapter_id: str) -> bool:
        """Remove an adapter. Returns False when the ID was not registered."""
        _require_id(adapter_id)
        with self._lock:
            return self._entries.pop(adapter_id, None) is not None

    def get_adapter(self, adapter_id: str) -> ReadOnlyEnvironmentAdapter:
        """Return the adapter instance or raise AdapterNotFoundError."""
        _require_id(adapter_id)
        with self._lock:
            entry = self._entries.get(adapter_id)
            if entry is None:
                raise AdapterNotFoundError(f"adapter {adapter_id!r} is not registered")
            return entry[0]

    def get_registration(self, adapter_id: str) -> AdapterRegistration:
        """Return a metadata snapshot or raise AdapterNotFoundError."""
        _require_id(adapter_id)
        with self._lock:
            entry = self._entries.get(adapter_id)
            if entry is None:
                raise AdapterNotFoundError(f"adapter {adapter_id!r} is not registered")
            return entry[1]

    def list_registrations(
        self,
        *,
        capability: str | None = None,
        health: AdapterHealth | None = None,
    ) -> tuple[AdapterRegistration, ...]:
        """List immutable metadata snapshots in stable adapter-ID order."""
        if capability is not None:
            _require_capability(capability)
        if health is not None and not isinstance(health, AdapterHealth):
            raise ValueError("health must be an AdapterHealth value")

        with self._lock:
            registrations = [entry[1] for entry in self._entries.values()]

        if capability is not None:
            registrations = [
                item for item in registrations
                if capability in item.descriptor.capabilities
            ]
        if health is not None:
            registrations = [item for item in registrations if item.health is health]
        registrations.sort(key=lambda item: item.descriptor.adapter_id)
        return tuple(registrations)

    def find_by_capability(
        self,
        capability: str,
        *,
        health: AdapterHealth | None = None,
    ) -> tuple[AdapterRegistration, ...]:
        """Discover adapters declaring a capability; this does not authorize use."""
        _require_capability(capability)
        return self.list_registrations(capability=capability, health=health)

    def report_health(
        self,
        adapter_id: str,
        status: AdapterHealth,
        *,
        checked_at: datetime | None = None,
        message: str | None = None,
    ) -> AdapterRegistration:
        """Record an externally performed health probe.

        Health messages should be short, sanitized operational summaries. Do
        not pass exception dumps, credentials, URLs, or user-controlled content.
        Older probe results are rejected to prevent health state moving backwards.
        """
        _require_id(adapter_id)
        if not isinstance(status, AdapterHealth):
            raise ValueError("status must be an AdapterHealth value")
        timestamp = checked_at or datetime.now(timezone.utc)
        _require_aware("checked_at", timestamp)
        if message is not None:
            if not isinstance(message, str):
                raise ValueError("message must be a string or None")
            message = message.strip()
            if len(message) > 256:
                raise ValueError("message must be at most 256 characters")
            if not message:
                message = None

        with self._lock:
            entry = self._entries.get(adapter_id)
            if entry is None:
                raise AdapterNotFoundError(f"adapter {adapter_id!r} is not registered")
            adapter, current = entry
            previous_check = current.last_health_check_at
            if previous_check is not None and timestamp < previous_check:
                raise AdapterRegistryError("health check timestamp cannot move backwards")
            updated = replace(
                current,
                health=status,
                last_health_check_at=timestamp,
                health_message=message,
            )
            self._entries[adapter_id] = (adapter, updated)
            return updated

    def __len__(self) -> int:
        with self._lock:
            return len(self._entries)

    @staticmethod
    def _validate_descriptor(descriptor: AdapterDescriptor) -> None:
        _require_id(descriptor.adapter_id)
        for name, value in (
            ("display_name", descriptor.display_name),
            ("version", descriptor.version),
        ):
            if not isinstance(value, str) or not value.strip():
                raise AdapterRegistryError(f"{name} must not be empty")
        if not isinstance(descriptor.capabilities, tuple):
            raise AdapterRegistryError("capabilities must be a tuple")
        seen: set[str] = set()
        for capability in descriptor.capabilities:
            _require_capability(capability)
            if capability in seen:
                raise AdapterRegistryError("adapter capabilities must be unique")
            seen.add(capability)


def _require_id(value: object) -> None:
    if not isinstance(value, str) or not value.strip():
        raise ValueError("adapter_id must not be empty")


def _require_capability(value: object) -> None:
    if not isinstance(value, str) or not value.strip():
        raise ValueError("capability must not be empty")
    if value != value.strip():
        raise ValueError("capability must not contain surrounding whitespace")


def _require_aware(name: str, value: datetime) -> None:
    if not isinstance(value, datetime) or value.tzinfo is None or value.utcoffset() is None:
        raise ValueError(f"{name} must be timezone-aware")
