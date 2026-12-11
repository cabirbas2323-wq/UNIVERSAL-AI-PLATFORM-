"""Provider-neutral lifecycle contract for existing AI agent products.

Concrete Codex, Claude, Gemini, and other integrations can register adapters here.
This module deliberately contains no model, planner, credential store, or implicit
network caller. A registered provider is invoked only by the host application.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Protocol, runtime_checkable


@dataclass(frozen=True)
class ProviderStartRequest:
    user_id: str
    workspace_id: str
    room_id: str
    agent_id: str
    instruction: str
    working_directory: str | None = None
    metadata: dict[str, Any] | None = None


@dataclass(frozen=True)
class ProviderResult:
    session_id: str
    output: str
    status: str = "completed"
    metadata: dict[str, Any] | None = None


@runtime_checkable
class AgentProvider(Protocol):
    """Provider lifecycle expected by the platform."""

    provider_id: str

    def start_session(self, request: ProviderStartRequest) -> ProviderResult:
        ...

    def send_message(self, session_id: str, message: str) -> ProviderResult:
        ...

    def stop_session(self, session_id: str) -> None:
        ...

    def resume_session(self, session_id: str) -> ProviderResult:
        ...


class ProviderRegistry:
    """Explicit registry; no provider is loaded from disk or network automatically."""

    _REQUIRED_METHODS = (
        "start_session",
        "send_message",
        "stop_session",
        "resume_session",
    )

    def __init__(self) -> None:
        self._providers: dict[str, AgentProvider] = {}

    def register(self, provider: AgentProvider) -> None:
        provider_id = getattr(provider, "provider_id", None)
        if not isinstance(provider_id, str) or not provider_id.strip():
            raise TypeError("Provider must declare a non-empty provider_id.")
        if any(not callable(getattr(provider, name, None)) for name in self._REQUIRED_METHODS):
            raise TypeError("Provider does not implement the complete session lifecycle.")
        provider_id = provider_id.strip().lower()
        if provider_id in self._providers:
            raise ValueError(f"Provider already registered: {provider_id}")
        self._providers[provider_id] = provider

    def get(self, provider_id: str) -> AgentProvider:
        try:
            return self._providers[provider_id.strip().lower()]
        except KeyError as exc:
            raise KeyError(f"Provider is not registered: {provider_id}") from exc

    def list_providers(self) -> tuple[str, ...]:
        return tuple(sorted(self._providers))
