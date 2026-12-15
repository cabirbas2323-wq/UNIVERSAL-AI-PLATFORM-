"""Managed stdio process client for Agent Client Protocol (ACP) agents.

This is a local process adapter, not an OS sandbox. File-system and terminal
capabilities are not advertised by this client and tool permissions default
to cancelled. The caller must configure and authenticate the provider CLI.
"""

from __future__ import annotations

import asyncio
import inspect
import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Awaitable, Callable, Mapping, Sequence

from acp import PROTOCOL_VERSION, RequestError, connect_to_agent
from acp.core import ClientSideConnection
from acp.schema import (
    ClientCapabilities,
    DeclineElicitationResponse,
    Implementation,
    PermissionOption,
    RequestPermissionResponse,
    TextContentBlock,
)

ACPUpdateHandler = Callable[[str, object], Awaitable[None] | None]
PermissionHandler = Callable[
    [str, object, Sequence[PermissionOption]], Awaitable[str | None] | str | None
]


class ACPAdapterError(RuntimeError):
    """A process could not be launched or an ACP operation could not complete."""


@dataclass(frozen=True, slots=True)
class ACPLaunchConfig:
    """Trusted local process configuration for one independent ACP runtime."""

    command: str
    working_directory: Path
    args: tuple[str, ...] = ()
    environment: Mapping[str, str] = field(default_factory=dict)
    startup_timeout: float = 30.0
    request_timeout: float = 300.0
    shutdown_timeout: float = 5.0

    def __post_init__(self) -> None:
        if not isinstance(self.command, str) or not self.command.strip():
            raise ValueError("command must be a non-empty executable name or path")
        if not isinstance(self.args, tuple) or any(not isinstance(arg, str) for arg in self.args):
            raise ValueError("args must be a tuple of strings; shell command strings are not accepted")
        if not isinstance(self.environment, Mapping):
            raise ValueError("environment must be a mapping of variable names to values")
        for key, value in self.environment.items():
            if (
                not isinstance(key, str) or not key or "=" in key or "\x00" in key
                or not isinstance(value, str) or "\x00" in value
            ):
                raise ValueError("environment must contain valid string variable names and values")
        for name, value in (
            ("startup_timeout", self.startup_timeout),
            ("request_timeout", self.request_timeout),
            ("shutdown_timeout", self.shutdown_timeout),
        ):
            if isinstance(value, bool) or not isinstance(value, (int, float)) or value <= 0:
                raise ValueError(f"{name} must be a positive number")


class _ACPClient:
    """Minimal ACP client: streaming updates and explicit permission decisions."""

    def __init__(
        self,
        *,
        update_handler: ACPUpdateHandler | None,
        permission_handler: PermissionHandler | None,
    ) -> None:
        self._update_handler = update_handler
        self._permission_handler = permission_handler
        self.last_callback_error: Exception | None = None

    def on_connect(self, conn: object) -> None:
        return None

    async def session_update(self, session_id: str, update: object, **kwargs: Any) -> None:
        if self._update_handler is None:
            return
        try:
            result = self._update_handler(session_id, update)
            if inspect.isawaitable(result):
                await result
        except Exception as exc:
            self.last_callback_error = exc

    async def request_permission(
        self,
        session_id: str,
        tool_call: object,
        options: list[PermissionOption],
        **kwargs: Any,
    ) -> RequestPermissionResponse:
        if self._permission_handler is None:
            return _cancel_permission(options)
        try:
            selected_id = self._permission_handler(session_id, tool_call, options)
            if inspect.isawaitable(selected_id):
                selected_id = await selected_id
        except Exception as exc:
            self.last_callback_error = exc
            return _cancel_permission(options)
        selected = next(
            (option for option in options if isinstance(selected_id, str) and option.option_id == selected_id),
            None,
        )
        if selected is None or selected.kind not in {"allow_once", "reject_once"}:
            return _cancel_permission(options)
        return RequestPermissionResponse(
            outcome={"outcome": "selected", "optionId": selected.option_id}
        )

    async def create_elicitation(self, message: str, mode: object, **kwargs: Any):
        return DeclineElicitationResponse(action="decline")

    async def complete_elicitation(self, elicitation_id: str, **kwargs: Any) -> None:
        return None

    async def auth_status_update(self, state: str, accounts: object = None, **kwargs: Any) -> None:
        return None

    async def mcp_message(self, *args: Any, **kwargs: Any) -> None:
        raise RequestError.method_not_found("mcp/message")

    async def read_text_file(self, *args: Any, **kwargs: Any) -> None:
        raise RequestError.method_not_found("fs/read_text_file")

    async def write_text_file(self, *args: Any, **kwargs: Any) -> None:
        raise RequestError.method_not_found("fs/write_text_file")

    async def create_terminal(self, *args: Any, **kwargs: Any) -> None:
        raise RequestError.method_not_found("terminal/create")

    async def terminal_output(self, *args: Any, **kwargs: Any) -> None:
        raise RequestError.method_not_found("terminal/output")

    async def wait_for_terminal_exit(self, *args: Any, **kwargs: Any) -> None:
        raise RequestError.method_not_found("terminal/wait_for_exit")

    async def release_terminal(self, *args: Any, **kwargs: Any) -> None:
        raise RequestError.method_not_found("terminal/release")

    async def kill_terminal(self, *args: Any, **kwargs: Any) -> None:
        raise RequestError.method_not_found("terminal/kill")

    async def ext_method(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
        raise RequestError.method_not_found(method)

    async def ext_notification(self, method: str, params: dict[str, Any]) -> None:
        return None


def _cancel_permission(options: Sequence[PermissionOption]) -> RequestPermissionResponse:
    reject = next((item for item in options if item.kind == "reject_once"), None)
    if reject is not None:
        return RequestPermissionResponse(
            outcome={"outcome": "selected", "optionId": reject.option_id}
        )
    return RequestPermissionResponse(outcome={"outcome": "cancelled"})


async def _drain_stderr(stream: asyncio.StreamReader) -> None:
    """Drain stderr to avoid deadlocks without retaining possible secret-bearing logs."""
    while await stream.read(4096):
        pass


class ACPAgentProcess:
    """One ACP subprocess and one ACP session.

    Not an OS sandbox: the provider CLI may still access files or execute
    commands according to its own settings. Do not expose to untrusted remote
    users until OS isolation, authentication, quotas, and an approval surface
    have been implemented by the host.
    """

    def __init__(
        self,
        config: ACPLaunchConfig,
        working_directory: Path,
        process: asyncio.subprocess.Process,
        connection: ClientSideConnection,
        client: _ACPClient,
        initialize_response: object,
        stderr_task: asyncio.Task[None] | None,
    ) -> None:
        self.config = config
        self.working_directory = working_directory
        self.process = process
        self.connection = connection
        self.client = client
        self.initialize_response = initialize_response
        self.session_id: str | None = None
        self._stderr_task = stderr_task
        self._closed = False
        self._prompt_lock = asyncio.Lock()

    @classmethod
    async def launch(
        cls,
        config: ACPLaunchConfig,
        *,
        update_handler: ACPUpdateHandler | None = None,
        permission_handler: PermissionHandler | None = None,
    ) -> "ACPAgentProcess":
        try:
            working_directory = Path(config.working_directory).expanduser().resolve(strict=True)
        except (OSError, RuntimeError) as exc:
            raise ValueError("working_directory must exist and be resolvable") from exc
        if not working_directory.is_dir():
            raise ValueError("working_directory must be a directory")

        process_environment = os.environ.copy()
        process_environment.update(config.environment)
        process: asyncio.subprocess.Process | None = None
        connection: ClientSideConnection | None = None
        stderr_task: asyncio.Task[None] | None = None
        client = _ACPClient(
            update_handler=update_handler,
            permission_handler=permission_handler,
        )
        try:
            process = await asyncio.create_subprocess_exec(
                config.command,
                *config.args,
                cwd=str(working_directory),
                env=process_environment,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
            if process.stdin is None or process.stdout is None:
                raise ACPAdapterError("ACP process did not expose stdio pipes")
            if process.stderr is not None:
                stderr_task = asyncio.create_task(_drain_stderr(process.stderr))

            connection = connect_to_agent(client, process.stdin, process.stdout)
            initialize_response = await asyncio.wait_for(
                connection.initialize(
                    protocol_version=PROTOCOL_VERSION,
                    client_capabilities=ClientCapabilities(),
                    client_info=Implementation(
                        name="universal-ai-platform",
                        title="Universal AI Platform",
                        version="0.1.0",
                    ),
                ),
                timeout=config.startup_timeout,
            )
            return cls(
                config, working_directory, process, connection, client,
                initialize_response, stderr_task,
            )
        except BaseException:
            if connection is not None:
                try:
                    await connection.close()
                except Exception:
                    pass
            if process is not None and process.returncode is None:
                process.terminate()
                try:
                    await asyncio.wait_for(process.wait(), timeout=config.shutdown_timeout)
                except (asyncio.TimeoutError, ProcessLookupError):
                    process.kill()
                    await process.wait()
            if stderr_task is not None:
                stderr_task.cancel()
                try:
                    await stderr_task
                except asyncio.CancelledError:
                    pass
            raise

    @property
    def is_running(self) -> bool:
        return not self._closed and self.process.returncode is None

    @property
    def auth_methods(self) -> tuple[object, ...]:
        return tuple(getattr(self.initialize_response, "auth_methods", None) or ())

    @property
    def callback_error(self) -> Exception | None:
        return self.client.last_callback_error

    async def authenticate(self, method_id: str, **params: Any) -> object:
        self._ensure_running()
        return await asyncio.wait_for(
            self.connection.authenticate(method_id=method_id, **params),
            timeout=self.config.request_timeout,
        )

    async def new_session(self) -> str:
        self._ensure_running()
        if self.session_id is not None:
            raise ACPAdapterError("this process already owns an ACP session")
        response = await asyncio.wait_for(
            self.connection.new_session(cwd=str(self.working_directory), mcp_servers=[]),
            timeout=self.config.request_timeout,
        )
        self.session_id = response.session_id
        return self.session_id

    async def prompt(self, text: str) -> object:
        self._ensure_running()
        if self.session_id is None:
            raise ACPAdapterError("create an ACP session before sending a prompt")
        if not isinstance(text, str) or not text.strip():
            raise ValueError("prompt must not be empty")
        if len(text) > 100_000:
            raise ValueError("prompt must be at most 100000 characters")
        async with self._prompt_lock:
            return await asyncio.wait_for(
                self.connection.prompt(
                    session_id=self.session_id,
                    prompt=[TextContentBlock(type="text", text=text)],
                ),
                timeout=self.config.request_timeout,
            )

    async def cancel(self) -> None:
        self._ensure_running()
        if self.session_id is None:
            raise ACPAdapterError("no ACP session is active")
        await asyncio.wait_for(
            self.connection.cancel(session_id=self.session_id),
            timeout=self.config.request_timeout,
        )

    def _ensure_running(self) -> None:
        if self._closed:
            raise ACPAdapterError("ACP process is closed")
        if self.process.returncode is not None:
            raise ACPAdapterError(f"ACP process exited with return code {self.process.returncode}")

    async def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        try:
            await self.connection.close()
        except Exception:
            pass
        if self.process.returncode is None:
            self.process.terminate()
            try:
                await asyncio.wait_for(self.process.wait(), timeout=self.config.shutdown_timeout)
            except (asyncio.TimeoutError, ProcessLookupError):
                self.process.kill()
                await self.process.wait()
        if self._stderr_task is not None:
            self._stderr_task.cancel()
            try:
                await self._stderr_task
            except asyncio.CancelledError:
                pass

    async def __aenter__(self) -> "ACPAgentProcess":
        return self

    async def __aexit__(self, exc_type: object, exc: object, traceback: object) -> None:
        await self.close()
