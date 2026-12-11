"""Provider-neutral AI lifecycle contracts and local provider implementations.

A provider is an adapter to an existing AI product. The platform does not invent
model behavior or credentials; it invokes the explicitly configured provider under
the account owner's local environment and permission boundary.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Protocol, Sequence, runtime_checkable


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

    def send_message(
        self,
        session_id: str,
        message: str,
        context: dict[str, Any] | None = None,
    ) -> ProviderResult:
        ...

    def stop_session(
        self, session_id: str, context: dict[str, Any] | None = None
    ) -> None:
        ...

    def resume_session(
        self, session_id: str, context: dict[str, Any] | None = None
    ) -> ProviderResult:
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
    """Connect persisted session metadata to explicitly registered AI providers.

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
        if result.metadata is not None and not isinstance(result.metadata, dict):
            raise TypeError("Provider result metadata must be an object.")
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
            provider_context = dict(result.metadata or {})
            provider_context.setdefault("owner_user_id", agent.owner_user_id)
            provider_context.setdefault("workspace_id", agent.workspace_id)
            if working_directory:
                provider_context.setdefault("working_directory", working_directory)
            updated = self.store.update_session_status(
                actor_user_id=agent.owner_user_id,
                session_id=session.id,
                status="running",
                provider_session_id=result.session_id,
                provider_metadata=provider_context,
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
            provider.send_message(
                session.provider_session_id,
                message,
                session.provider_metadata,
            )
        )

    def stop_session(self, actor_user_id: str, session_id: str) -> Any:
        session = self.store.get_session(actor_user_id, session_id)
        if session.status.value != "running" or not session.provider_session_id:
            raise ValueError("Only a running provider session can be stopped.")
        agent = self.store.get_agent(actor_user_id, session.agent_id)
        provider = self.providers.get(agent.provider_id)
        provider.stop_session(session.provider_session_id, session.provider_metadata)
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
        result = self._require_result(
            provider.resume_session(
                session.provider_session_id,
                session.provider_metadata,
            )
        )
        updated = self.store.update_session_status(
            actor_user_id=session.account_owner_user_id,
            session_id=session.id,
            status="running",
            provider_session_id=result.session_id,
            provider_metadata=result.metadata or session.provider_metadata,
        )
        return updated, result


class CodexCliProvider:
    """Run Codex CLI as a bounded, local, non-interactive provider.

    The CLI runs via an argument array (never a shell). Each invocation has an
    enforced timeout, a validated owner-specific working-directory allowlist,
    a Git repository requirement, and an explicit sandbox. Read-only is the
    default; workspace-write is available only when the host explicitly enables it.

    Codex persists its thread in its own local session store. The resolved workspace
    path is stored as small session metadata so follow-up messages can resume safely
    even after this Python service restarts.
    """

    provider_id = "codex-cli"
    _THREAD_ID = re.compile(
        r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
    )

    def __init__(
        self,
        workspace_roots: dict[str, Sequence[str | Path]],
        command: str = "codex",
        allow_workspace_write: bool = False,
        timeout_seconds: int = 240,
        max_output_chars: int = 50_000,
        codex_home_by_owner: dict[str, str | Path] | None = None,
        runner: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
    ) -> None:
        if not isinstance(command, str) or not command.strip():
            raise ValueError("Codex CLI executable name/path is required.")
        if (
            isinstance(timeout_seconds, bool)
            or not isinstance(timeout_seconds, int)
            or not 1 <= timeout_seconds <= 3_600
        ):
            raise ValueError("timeout_seconds must be between 1 and 3600.")
        if (
            isinstance(max_output_chars, bool)
            or not isinstance(max_output_chars, int)
            or not 100 <= max_output_chars <= 1_000_000
        ):
            raise ValueError("max_output_chars must be between 100 and 1000000.")
        if not isinstance(workspace_roots, dict) or not workspace_roots:
            raise ValueError("At least one owner-specific workspace root is required.")

        normalized_roots: dict[str, tuple[Path, ...]] = {}
        for owner_id, roots in workspace_roots.items():
            if not isinstance(owner_id, str) or not owner_id.strip():
                raise ValueError("Workspace root owner IDs must be non-empty strings.")
            if not isinstance(roots, (list, tuple)) or not roots:
                raise ValueError(f"At least one workspace root is required for {owner_id}.")
            resolved_roots: list[Path] = []
            for root in roots:
                try:
                    resolved = Path(root).expanduser().resolve(strict=True)
                except (OSError, TypeError) as exc:
                    raise ValueError(f"Configured workspace root is unavailable for {owner_id}.") from exc
                if not resolved.is_dir():
                    raise ValueError("Configured workspace roots must be directories.")
                if resolved not in resolved_roots:
                    resolved_roots.append(resolved)
            normalized_roots[owner_id] = tuple(resolved_roots)

        if codex_home_by_owner is None:
            codex_homes: dict[str, Path] = {}
        else:
            if not isinstance(codex_home_by_owner, dict):
                raise ValueError("codex_home_by_owner must be an owner-to-directory mapping.")
            codex_homes = {}
            for owner_id, home in codex_home_by_owner.items():
                if owner_id not in normalized_roots:
                    raise ValueError("A Codex home was configured for an unknown owner.")
                try:
                    resolved_home = Path(home).expanduser().resolve(strict=True)
                except (OSError, TypeError) as exc:
                    raise ValueError(f"Codex home is unavailable for {owner_id}.") from exc
                if not resolved_home.is_dir():
                    raise ValueError("Codex homes must be existing directories.")
                if resolved_home in codex_homes.values():
                    raise ValueError("Different account owners cannot share one Codex home.")
                codex_homes[owner_id] = resolved_home
        if len(normalized_roots) > 1 and set(codex_homes) != set(normalized_roots):
            raise ValueError(
                "Multiple account owners require a separate codex_home_by_owner entry each."
            )

        if not isinstance(allow_workspace_write, bool):
            raise ValueError("allow_workspace_write must be a boolean.")
        self.command = command.strip()
        self.workspace_roots = normalized_roots
        self.codex_home_by_owner = codex_homes
        self.allow_workspace_write = allow_workspace_write
        self.timeout_seconds = timeout_seconds
        self.max_output_chars = max_output_chars
        self._runner = runner

    @staticmethod
    def _is_within(path: Path, root: Path) -> bool:
        return path == root or root in path.parents

    def _resolve_workspace(self, owner_id: str, requested_path: str | None) -> Path:
        roots = self.workspace_roots.get(owner_id)
        if not roots:
            raise PermissionError("No local workspace is configured for this agent account.")
        if not isinstance(requested_path, str) or not requested_path.strip():
            raise ValueError("A working_directory is required for the Codex CLI provider.")
        try:
            candidate = Path(requested_path).expanduser().resolve(strict=True)
        except OSError as exc:
            raise ValueError("The requested working directory does not exist.") from exc
        if not candidate.is_dir():
            raise ValueError("The requested working directory must be a directory.")
        if not any(self._is_within(candidate, root) for root in roots):
            raise PermissionError("The requested working directory is outside the account's allowlist.")

        has_git_repository = False
        for ancestor in (candidate, *candidate.parents):
            if not any(self._is_within(ancestor, root) for root in roots):
                continue
            if (ancestor / ".git").exists():
                has_git_repository = True
                break
        if not has_git_repository:
            raise ValueError("Codex CLI requires the selected workspace to be inside a Git repository.")
        return candidate

    @classmethod
    def _validate_thread_id(cls, session_id: str) -> str:
        if not isinstance(session_id, str) or not cls._THREAD_ID.fullmatch(session_id):
            raise ValueError("Codex session ID is invalid.")
        return session_id

    def _execute(
        self,
        owner_id: str,
        workspace: Path,
        prompt: str,
        session_id: str | None = None,
    ) -> tuple[str, str | None]:
        if not isinstance(prompt, str) or not prompt.strip():
            raise ValueError("Codex instruction/message is required.")

        sandbox = "workspace-write" if self.allow_workspace_write else "read-only"
        with tempfile.TemporaryDirectory(prefix="uair-codex-") as temp_dir:
            last_message_path = Path(temp_dir) / "last-message.txt"
            args = [
                self.command,
                "exec",
                "--json",
                "--color",
                "never",
                "--sandbox",
                sandbox,
                "--ask-for-approval",
                "never",
                "--cd",
                str(workspace),
                "--output-last-message",
                str(last_message_path),
            ]
            if session_id is None:
                args.append(prompt.strip())
            else:
                args.extend(["resume", self._validate_thread_id(session_id), prompt.strip()])

            env = os.environ.copy()
            if owner_id in self.codex_home_by_owner:
                env["CODEX_HOME"] = str(self.codex_home_by_owner[owner_id])
            try:
                completed = self._runner(
                    args,
                    cwd=str(workspace),
                    capture_output=True,
                    text=True,
                    timeout=self.timeout_seconds,
                    check=False,
                    shell=False,
                    env=env,
                )
            except subprocess.TimeoutExpired:
                raise TimeoutError("Codex CLI request exceeded the configured timeout.") from None
            except FileNotFoundError:
                raise RuntimeError(
                    "Codex CLI executable was not found. Install it and verify that it is on PATH."
                ) from None
            except OSError as exc:
                raise RuntimeError(f"Could not start Codex CLI ({type(exc).__name__}).") from None

            if completed.returncode != 0:
                raise RuntimeError(
                    f"Codex CLI exited with status {completed.returncode}; no successful result was recorded."
                )

            thread_id = None
            for line in (completed.stdout or "").splitlines():
                try:
                    event = json.loads(line)
                except (json.JSONDecodeError, TypeError):
                    continue
                candidate = event.get("thread_id")
                if candidate is None and isinstance(event.get("thread"), dict):
                    candidate = event["thread"].get("id")
                if isinstance(candidate, str) and self._THREAD_ID.fullmatch(candidate):
                    thread_id = candidate
                    break

            if session_id is not None:
                thread_id = self._validate_thread_id(session_id)
            elif thread_id is None:
                raise RuntimeError("Codex CLI completed without returning a thread ID.")

            try:
                output = last_message_path.read_text(encoding="utf-8")
            except OSError:
                output = ""
            if len(output) > self.max_output_chars:
                output = output[: self.max_output_chars] + "\n[Output truncated by Universal AI Platform.]"
            return output.strip(), thread_id

    def start_session(self, request: ProviderStartRequest) -> ProviderResult:
        workspace = self._resolve_workspace(request.user_id, request.working_directory)
        output, thread_id = self._execute(
            request.user_id, workspace, request.instruction
        )
        if thread_id is None:
            raise RuntimeError("Codex CLI did not create a resumable thread.")
        return ProviderResult(
            session_id=thread_id,
            output=output,
            status="completed",
            metadata={
                "working_directory": str(workspace),
                "owner_user_id": request.user_id,
                "workspace_id": request.workspace_id,
            },
        )

    def send_message(
        self,
        session_id: str,
        message: str,
        context: dict[str, Any] | None = None,
    ) -> ProviderResult:
        if not isinstance(context, dict):
            raise ValueError("The saved Codex workspace context is missing.")
        owner_user_id = context.get("owner_user_id")
        if not isinstance(owner_user_id, str) or not owner_user_id.strip():
            raise ValueError("The saved Codex account owner context is missing.")
        workspace = self._resolve_workspace(
            owner_user_id,
            context.get("working_directory"),
        )
        output, resumed_id = self._execute(
            owner_user_id,
            workspace,
            message,
            session_id=self._validate_thread_id(session_id),
        )
        return ProviderResult(
            session_id=resumed_id or session_id,
            output=output,
            status="completed",
            metadata=dict(context),
        )

    def stop_session(
        self, session_id: str, context: dict[str, Any] | None = None
    ) -> None:
        # codex exec is request/response and has already exited before this call.
        # The coordinator stops further messages until the user resumes the thread.
        self._validate_thread_id(session_id)
        if not isinstance(context, dict):
            raise ValueError("The saved Codex workspace context is missing.")
        owner_user_id = context.get("owner_user_id")
        if not isinstance(owner_user_id, str) or not owner_user_id.strip():
            raise ValueError("The saved Codex account owner context is missing.")
        self._resolve_workspace(owner_user_id, context.get("working_directory"))

    def resume_session(
        self, session_id: str, context: dict[str, Any] | None = None
    ) -> ProviderResult:
        self._validate_thread_id(session_id)
        if not isinstance(context, dict):
            raise ValueError("The saved Codex workspace context is missing.")
        owner_user_id = context.get("owner_user_id")
        if not isinstance(owner_user_id, str) or not owner_user_id.strip():
            raise ValueError("The saved Codex account owner context is missing.")
        workspace = self._resolve_workspace(owner_user_id, context.get("working_directory"))
        return ProviderResult(
            session_id=session_id,
            output="The saved Codex CLI thread is ready. Send a message to continue it.",
            status="ready",
            metadata={
                **context,
                "working_directory": str(workspace),
                "owner_user_id": owner_user_id,
            },
        )
