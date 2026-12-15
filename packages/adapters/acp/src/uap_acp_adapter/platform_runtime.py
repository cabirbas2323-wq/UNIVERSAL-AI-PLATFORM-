"""Bridge persistent platform sessions to local ACP subprocesses.

The platform core remains provider-neutral. This adapter coordinates its
SQLite session records with one local ACP process per selected AI session.
Authentication must happen in a trusted host before user IDs are passed here.
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Mapping, Sequence

from uap_platform import (
    AccessDeniedError,
    AgentSession,
    InvalidTransitionError,
    NotFoundError,
    SessionStatus,
    SQLitePlatformStore,
)

from .process import ACPAgentProcess, ACPLaunchConfig, ACPUpdateHandler, PermissionHandler
from .providers import get_provider_command


class _ManagedSession:
    def __init__(self, owner_user_id: str, runtime: ACPAgentProcess) -> None:
        self.owner_user_id = owner_user_id
        self.runtime = runtime
        self.lock = asyncio.Lock()


class ACPPlatformSessionManager:
    """Coordinate SQLite session state with local ACP provider processes.

    Each managed platform session owns exactly one ACP process and one ACP
    session. The selected AI still performs task planning; this manager only
    connects, forwards prompts/updates, records lifecycle state, and shuts
    processes down. It does not forward one agent's private context to another.
    """

    def __init__(self, store: SQLitePlatformStore) -> None:
        self.store = store
        self._managed: dict[str, _ManagedSession] = {}
        self._lock = asyncio.Lock()

    async def start_session(
        self,
        *,
        room_id: str,
        actor_user_id: str,
        provider: str,
        label: str,
        working_directory: str | Path,
        command: str | None = None,
        args: Sequence[str] | None = None,
        environment: Mapping[str, str] | None = None,
        update_handler: ACPUpdateHandler | None = None,
        permission_handler: PermissionHandler | None = None,
        startup_timeout: float = 30.0,
        request_timeout: float = 300.0,
        shutdown_timeout: float = 5.0,
    ) -> AgentSession:
        """Create a stored session, launch its ACP process, and await readiness.

        Executables are not installed automatically. If command/args are not
        supplied, the built-in provider profile is used (Gemini native ACP,
        or the upstream Codex/Claude ACP bridge).
        """
        profile = get_provider_command(provider)
        executable = profile.executable if command is None else command
        if args is not None and isinstance(args, (str, bytes)):
            raise ValueError("args must be a sequence of separate argument strings")
        process_args = tuple(profile.args if args is None else args)
        if any(not isinstance(item, str) for item in process_args):
            raise ValueError("args must contain only strings")

        session = self.store.create_agent_session(room_id, actor_user_id, provider, label)
        self.store.update_agent_session_status(
            session.session_id, actor_user_id, SessionStatus.CONNECTING
        )
        config = ACPLaunchConfig(
            command=executable,
            args=process_args,
            working_directory=Path(working_directory),
            environment={} if environment is None else environment,
            startup_timeout=startup_timeout,
            request_timeout=request_timeout,
            shutdown_timeout=shutdown_timeout,
        )
        runtime: ACPAgentProcess | None = None
        try:
            runtime = await ACPAgentProcess.launch(
                config,
                update_handler=update_handler,
                permission_handler=permission_handler,
            )
            await runtime.new_session()
            ready = self.store.update_agent_session_status(
                session.session_id, actor_user_id, SessionStatus.READY
            )
            async with self._lock:
                self._managed[session.session_id] = _ManagedSession(actor_user_id, runtime)
            return ready
        except BaseException:
            if runtime is not None:
                await runtime.close()
            try:
                current = self.store.get_agent_session(session.session_id, actor_user_id)
                if current.status in {
                    SessionStatus.CONNECTING, SessionStatus.READY, SessionStatus.BUSY
                }:
                    self.store.update_agent_session_status(
                        session.session_id, actor_user_id, SessionStatus.FAILED
                    )
            except Exception:
                pass
            raise

    async def prompt(self, session_id: str, actor_user_id: str, text: str) -> object:
        """Send user-authored text to a managed provider session."""
        await self._require_owned_session(session_id, actor_user_id)
        managed = await self._get_managed(session_id, actor_user_id)
        async with managed.lock:
            current = self.store.get_agent_session(session_id, actor_user_id)
            if current.status is not SessionStatus.READY:
                raise InvalidTransitionError(
                    f"session {session_id!r} is not ready to receive a prompt"
                )
            self.store.update_agent_session_status(
                session_id, actor_user_id, SessionStatus.BUSY
            )
            try:
                response = await managed.runtime.prompt(text)
                self.store.update_agent_session_status(
                    session_id, actor_user_id, SessionStatus.READY
                )
                return response
            except BaseException:
                try:
                    current = self.store.get_agent_session(session_id, actor_user_id)
                    if current.status is SessionStatus.BUSY:
                        self.store.update_agent_session_status(
                            session_id, actor_user_id, SessionStatus.FAILED
                        )
                finally:
                    await managed.runtime.close()
                    async with self._lock:
                        self._managed.pop(session_id, None)
                raise

    async def cancel(self, session_id: str, actor_user_id: str) -> None:
        """Request cancellation without granting access to another user's session."""
        await self._require_owned_session(session_id, actor_user_id)
        managed = await self._get_managed(session_id, actor_user_id)
        await managed.runtime.cancel()

    async def authenticate(
        self, session_id: str, actor_user_id: str, method_id: str, **params: object
    ) -> object:
        """Call an authentication method advertised by the ACP process."""
        await self._require_owned_session(session_id, actor_user_id)
        managed = await self._get_managed(session_id, actor_user_id)
        return await managed.runtime.authenticate(method_id, **params)

    async def stop_session(self, session_id: str, actor_user_id: str) -> AgentSession:
        """Stop a user's managed provider process and persist STOPPED status."""
        await self._require_owned_session(session_id, actor_user_id)
        managed = await self._get_managed_optional(session_id, actor_user_id)
        if managed is not None:
            async with managed.lock:
                await managed.runtime.close()
                async with self._lock:
                    self._managed.pop(session_id, None)
        current = self.store.get_agent_session(session_id, actor_user_id)
        if current.status is not SessionStatus.STOPPED:
            self.store.update_agent_session_status(
                session_id, actor_user_id, SessionStatus.STOPPED
            )
        return self.store.get_agent_session(session_id, actor_user_id)

    async def close_all(self, actor_user_id: str) -> tuple[str, ...]:
        """Gracefully stop all processes owned by one user (e.g. host shutdown)."""
        async with self._lock:
            owned = [
                session_id for session_id, managed in self._managed.items()
                if managed.owner_user_id == actor_user_id
            ]
        stopped: list[str] = []
        for session_id in owned:
            await self.stop_session(session_id, actor_user_id)
            stopped.append(session_id)
        return tuple(stopped)

    async def managed_session_ids(self, actor_user_id: str) -> tuple[str, ...]:
        """Return only process IDs owned by the supplied authenticated user."""
        async with self._lock:
            return tuple(sorted(
                session_id for session_id, managed in self._managed.items()
                if managed.owner_user_id == actor_user_id
            ))

    async def _require_owned_session(self, session_id: str, actor_user_id: str) -> AgentSession:
        return self.store.get_agent_session(session_id, actor_user_id)

    async def _get_managed(self, session_id: str, actor_user_id: str) -> _ManagedSession:
        managed = await self._get_managed_optional(session_id, actor_user_id)
        if managed is None:
            raise NotFoundError(
                f"session {session_id!r} has no live ACP process in this manager"
            )
        return managed

    async def _get_managed_optional(
        self, session_id: str, actor_user_id: str
    ) -> _ManagedSession | None:
        async with self._lock:
            managed = self._managed.get(session_id)
            if managed is not None and managed.owner_user_id != actor_user_id:
                raise AccessDeniedError("ACP process is private to its session owner")
            return managed
