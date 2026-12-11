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
    initiated_by_user_id: str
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


class ProviderSessionCoordinator:
    """Connects persisted session metadata to explicitly registered AI providers.

    Provider calls are always scoped to the registered agent owner's account. When
    shared execution is enabled, the initiating collaborator is recorded separately.
    This coordinator does not plan tasks or select an agent.
    """

    def __init__(self, collaboration_store: Any, providers: ProviderRegistry) -> None:
        self.store = collaboration_store
        self.providers = providers

    @staticmethod
    def _require_result(result: Any) -> ProviderResult:
        if not isinstance(result, ProviderResult):
            raise TypeError("Provider methods must return ProviderResult.")
        if not isinstance(result.session_id, str) or not result.session_id.strip():
            raise ValueError("Provider result must contain a non-empty session_id.")
        if not isinstance(result.output, str):
            raise TypeError("Provider result output must be text.")
        return result

    def start_session(
        self,
        actor_user_id: str,
        agent_id: str,
        room_id: str,
        instruction: str,
        working_directory: str | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> tuple[Any, ProviderResult]:
        if not isinstance(instruction, str) or not instruction.strip():
            raise ValueError("instruction is required.")
        agent = self.store.get_agent(actor_user_id, agent_id)
        provider = self.providers.get(agent.provider_id)
        session = self.store.create_session(actor_user_id, agent_id, room_id)
        request = ProviderStartRequest(
            user_id=agent.owner_user_id,
            initiated_by_user_id=actor_user_id,
            workspace_id=agent.workspace_id,
            room_id=room_id,
            agent_id=agent_id,
            instruction=instruction.strip(),
            working_directory=working_directory,
            metadata=metadata,
        )
        try:
            result = self._require_result(provider.start_session(request))
            updated = self.store.update_session_status(
                actor_user_id=agent.owner_user_id,
                session_id=session.id,
                status="running",
                provider_session_id=result.session_id,
            )
        except Exception:
            self.store.update_session_status(
                actor_user_id=agent.owner_user_id,
                session_id=session.id,
                status="failed",
            )
            raise
        return updated, result

    def send_message(
        self, actor_user_id: str, session_id: str, message: str
    ) -> ProviderResult:
        if not isinstance(message, str) or not message.strip():
            raise ValueError("message is required.")
        session = self.store.get_session(actor_user_id, session_id)
        if session.status.value != "running" or not session.provider_session_id:
            raise ValueError("Only a running provider session can receive messages.")
        agent = self.store.get_agent(actor_user_id, session.agent_id)
        provider = self.providers.get(agent.provider_id)
        return self._require_result(
            provider.send_message(session.provider_session_id, message)
        )

    def stop_session(self, actor_user_id: str, session_id: str) -> Any:
        session = self.store.get_session(actor_user_id, session_id)
        if session.status.value != "running" or not session.provider_session_id:
            raise ValueError("Only a running provider session can be stopped.")
        agent = self.store.get_agent(actor_user_id, session.agent_id)
        provider = self.providers.get(agent.provider_id)
        provider.stop_session(session.provider_session_id)
        return self.store.update_session_status(
            actor_user_id=session.account_owner_user_id,
            session_id=session.id,
            status="stopped",
        )

    def resume_session(
        self, actor_user_id: str, session_id: str
    ) -> tuple[Any, ProviderResult]:
        session = self.store.get_session(actor_user_id, session_id)
        if session.status.value != "stopped" or not session.provider_session_id:
            raise ValueError("Only a stopped provider session can be resumed.")
        agent = self.store.get_agent(actor_user_id, session.agent_id)
        provider = self.providers.get(agent.provider_id)
        result = self._require_result(provider.resume_session(session.provider_session_id))
        updated = self.store.update_session_status(
            actor_user_id=session.account_owner_user_id,
            session_id=session.id,
            status="running",
            provider_session_id=result.session_id,
        )
        return updated, result
