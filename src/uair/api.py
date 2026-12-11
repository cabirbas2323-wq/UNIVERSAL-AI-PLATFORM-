"""Optional authenticated HTTP API for the collaboration core.

Authentication is supplied by the hosting application. This module deliberately
has no insecure default identity header, local password store, or anonymous mode.
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from dataclasses import fields, is_dataclass
from enum import Enum
from typing import Any, Callable

from fastapi import Depends, FastAPI, HTTPException, Request, status
from fastapi.responses import HTMLResponse, JSONResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from uair.collaboration import (
    AgentVisibility,
    CollaborationService,
    RoomRole,
    RoomVisibility,
    TaskStatus,
    WorkspaceRole,
)
from uair.plugins import PluginManifest
from uair.security import AccessDenied, ResourceNotFound


class _InputModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class WorkspaceCreate(_InputModel):
    name: str = Field(min_length=1, max_length=120)


class WorkspaceMemberCreate(_InputModel):
    user_id: str = Field(min_length=1, max_length=200)
    role: WorkspaceRole = WorkspaceRole.MEMBER


class RoomCreate(_InputModel):
    name: str = Field(min_length=1, max_length=120)
    kind: str = Field(min_length=1, max_length=64)
    visibility: RoomVisibility = RoomVisibility.WORKSPACE


class RoomMemberCreate(_InputModel):
    user_id: str = Field(min_length=1, max_length=200)
    role: RoomRole = RoomRole.MEMBER


class AgentCreate(_InputModel):
    name: str = Field(min_length=1, max_length=120)
    provider_id: str = Field(min_length=1, max_length=80)
    visibility: AgentVisibility = AgentVisibility.PERSONAL
    shared_execution: bool = False


class TaskCreate(_InputModel):
    title: str = Field(min_length=1, max_length=240)
    description: str = Field(default="", max_length=20_000)
    assigned_agent_id: str | None = None


class TaskUpdate(_InputModel):
    status: TaskStatus
    result: str | None = Field(default=None, max_length=50_000)


class PluginAttach(_InputModel):
    manifest: dict[str, Any]


class SessionStart(_InputModel):
    instruction: str = Field(min_length=1, max_length=50_000)
    working_directory: str | None = Field(default=None, max_length=2_048)
    metadata: dict[str, Any] | None = None


class SessionMessage(_InputModel):
    message: str = Field(min_length=1, max_length=50_000)


def _serialize(value: Any) -> Any:
    if isinstance(value, Enum):
        return value.value
    if is_dataclass(value):
        return {
            field.name: _serialize(getattr(value, field.name))
            for field in fields(value)
            if field.name != "provider_metadata"
        }
    if isinstance(value, dict):
        return {str(key): _serialize(item) for key, item in value.items()}
    if isinstance(value, (tuple, list)):
        return [_serialize(item) for item in value]
    return value


def create_api_app(
    collaboration: CollaborationService,
    identity_resolver: Callable[[Request], str],
    provider_coordinator: Any | None = None,
) -> FastAPI:
    """Create the HTTP API using a trusted host-provided identity resolver.

    The resolver must validate a real session/token and return a stable user ID.
    A plain client-supplied X-User-ID header is not authentication.
    """
    if not callable(identity_resolver):
        raise ValueError("A trusted callable identity_resolver is required.")

    app = FastAPI(
        title="Universal AI Platform API",
        version="0.5.0",
        description=(
            "Authenticated workspace, room, agent, task, plugin, and provider-session API."
        ),
    )

    def current_user(request: Request) -> str:
        try:
            user_id = identity_resolver(request)
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Authentication required.",
            ) from None
        if not isinstance(user_id, str) or not user_id.strip():
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Authentication required.",
            )
        return user_id.strip()

    @app.exception_handler(AccessDenied)
    async def access_denied_handler(_: Request, exc: AccessDenied) -> JSONResponse:
        return JSONResponse(status_code=403, content={"detail": str(exc)})

    @app.exception_handler(ResourceNotFound)
    async def not_found_handler(_: Request, exc: ResourceNotFound) -> JSONResponse:
        return JSONResponse(status_code=404, content={"detail": str(exc)})

    @app.exception_handler(ValueError)
    async def validation_handler(_: Request, exc: ValueError) -> JSONResponse:
        return JSONResponse(status_code=422, content={"detail": str(exc)})

    @app.exception_handler(KeyError)
    async def missing_provider_handler(_: Request, exc: KeyError) -> JSONResponse:
        return JSONResponse(status_code=503, content={"detail": str(exc)})

    @app.get("/v1/rooms/{room_id}/events")
    def stream_room_events(
        room_id: str,
        request: Request,
        user_id: str = Depends(current_user),
    ) -> StreamingResponse:
        # Authorize before opening a long-lived response. Events are filtered
        # again by room_id inside the subscriber callback.
        collaboration.get_room(user_id, room_id)

        async def event_stream():
            loop = asyncio.get_running_loop()
            queue: asyncio.Queue[Any] = asyncio.Queue(maxsize=100)

            def enqueue(event: Any) -> None:
                payload = event.payload
                if payload.get("room_id") != room_id:
                    return

                def add_event() -> None:
                    if queue.full():
                        try:
                            queue.get_nowait()
                        except asyncio.QueueEmpty:
                            pass
                    queue.put_nowait(event)

                if loop.is_closed():
                    return
                try:
                    loop.call_soon_threadsafe(add_event)
                except RuntimeError:
                    # The client disconnected while an adapter was publishing.
                    return

            collaboration.events.subscribe("collaboration.changed", enqueue)
            try:
                yield ": connected\\n\\n"
                while not await request.is_disconnected():
                    try:
                        collaboration.get_room(user_id, room_id)
                    except (AccessDenied, ResourceNotFound):
                        break
                    try:
                        event = await asyncio.wait_for(queue.get(), timeout=15.0)
                    except asyncio.TimeoutError:
                        yield ": keep-alive\\n\\n"
                        continue
                    try:
                        # Re-check access immediately before sending each event so
                        # revoked memberships do not keep receiving room updates.
                        collaboration.get_room(user_id, room_id)
                    except (AccessDenied, ResourceNotFound):
                        break
                    event_type = str(event.payload.get("event_type", "message"))
                    data = json.dumps(
                        event.payload,
                        ensure_ascii=False,
                        separators=(",", ":"),
                    )
                    yield f"id: {event.event_id}\\nevent: {event_type}\\ndata: {data}\\n\\n"
            finally:
                collaboration.events.unsubscribe("collaboration.changed", enqueue)

        return StreamingResponse(
            event_stream(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "X-Accel-Buffering": "no",
            },
        )

    @app.get("/v1/providers")
    def list_providers(_: str = Depends(current_user)) -> dict[str, list[str]]:
        if provider_coordinator is None:
            return {"providers": []}
        return {"providers": list(provider_coordinator.providers.list_providers())}

    @app.get("/dashboard", response_class=HTMLResponse)
    def dashboard(_: str = Depends(current_user)) -> HTMLResponse:
        dashboard_file = Path(__file__).with_name("dashboard.html")
        return HTMLResponse(dashboard_file.read_text(encoding="utf-8"))

    @app.get("/v1/workspaces")
    def list_workspaces(user_id: str = Depends(current_user)) -> list[dict[str, Any]]:
        return _serialize(collaboration.list_workspaces(user_id))

    @app.post("/v1/workspaces", status_code=201)
    def create_workspace(
        payload: WorkspaceCreate, user_id: str = Depends(current_user)
    ) -> dict[str, Any]:
        return _serialize(
            collaboration.create_workspace(owner_user_id=user_id, name=payload.name)
        )

    @app.get("/v1/workspaces/{workspace_id}")
    def get_workspace(
        workspace_id: str, user_id: str = Depends(current_user)
    ) -> dict[str, Any]:
        return _serialize(collaboration.get_workspace(user_id, workspace_id))

    @app.post("/v1/workspaces/{workspace_id}/members", status_code=201)
    def add_workspace_member(
        workspace_id: str,
        payload: WorkspaceMemberCreate,
        user_id: str = Depends(current_user),
    ) -> dict[str, bool]:
        collaboration.add_workspace_member(
            actor_user_id=user_id,
            workspace_id=workspace_id,
            user_id=payload.user_id,
            role=payload.role,
        )
        return {"success": True}

    @app.get("/v1/workspaces/{workspace_id}/rooms")
    def list_rooms(
        workspace_id: str, user_id: str = Depends(current_user)
    ) -> list[dict[str, Any]]:
        return _serialize(collaboration.list_rooms(user_id, workspace_id))

    @app.post("/v1/workspaces/{workspace_id}/rooms", status_code=201)
    def create_room(
        workspace_id: str,
        payload: RoomCreate,
        user_id: str = Depends(current_user),
    ) -> dict[str, Any]:
        return _serialize(
            collaboration.create_room(
                actor_user_id=user_id,
                workspace_id=workspace_id,
                name=payload.name,
                kind=payload.kind,
                visibility=payload.visibility,
            )
        )

    @app.get("/v1/rooms/{room_id}")
    def get_room(room_id: str, user_id: str = Depends(current_user)) -> dict[str, Any]:
        return _serialize(collaboration.get_room(user_id, room_id))

    @app.post("/v1/rooms/{room_id}/members", status_code=201)
    def add_room_member(
        room_id: str,
        payload: RoomMemberCreate,
        user_id: str = Depends(current_user),
    ) -> dict[str, bool]:
        collaboration.add_room_member(
            actor_user_id=user_id,
            room_id=room_id,
            user_id=payload.user_id,
            role=payload.role,
        )
        return {"success": True}

    @app.post("/v1/workspaces/{workspace_id}/agents", status_code=201)
    def register_agent(
        workspace_id: str,
        payload: AgentCreate,
        user_id: str = Depends(current_user),
    ) -> dict[str, Any]:
        return _serialize(
            collaboration.register_agent(
                actor_user_id=user_id,
                workspace_id=workspace_id,
                name=payload.name,
                provider_id=payload.provider_id,
                visibility=payload.visibility,
                shared_execution=payload.shared_execution,
            )
        )

    @app.get("/v1/rooms/{room_id}/agents")
    def list_agents(
        room_id: str, user_id: str = Depends(current_user)
    ) -> list[dict[str, Any]]:
        return _serialize(collaboration.list_agents(user_id, room_id))

    @app.post("/v1/rooms/{room_id}/agents/{agent_id}", status_code=201)
    def attach_agent(
        room_id: str, agent_id: str, user_id: str = Depends(current_user)
    ) -> dict[str, bool]:
        collaboration.attach_agent_to_room(user_id, room_id, agent_id)
        return {"success": True}

    @app.post("/v1/rooms/{room_id}/tasks", status_code=201)
    def create_task(
        room_id: str,
        payload: TaskCreate,
        user_id: str = Depends(current_user),
    ) -> dict[str, Any]:
        return _serialize(
            collaboration.create_task(
                actor_user_id=user_id,
                room_id=room_id,
                title=payload.title,
                description=payload.description,
                assigned_agent_id=payload.assigned_agent_id,
            )
        )

    @app.get("/v1/rooms/{room_id}/tasks")
    def list_tasks(
        room_id: str, user_id: str = Depends(current_user)
    ) -> list[dict[str, Any]]:
        return _serialize(collaboration.list_tasks(user_id, room_id))

    @app.patch("/v1/tasks/{task_id}")
    def update_task(
        task_id: str,
        payload: TaskUpdate,
        user_id: str = Depends(current_user),
    ) -> dict[str, Any]:
        return _serialize(
            collaboration.update_task_status(
                actor_user_id=user_id,
                task_id=task_id,
                status=payload.status,
                result=payload.result,
            )
        )

    @app.post("/v1/rooms/{room_id}/plugins", status_code=201)
    def attach_plugin(
        room_id: str,
        payload: PluginAttach,
        user_id: str = Depends(current_user),
    ) -> dict[str, bool]:
        manifest = PluginManifest.from_dict(payload.manifest)
        collaboration.attach_plugin_to_room(user_id, room_id, manifest)
        return {"success": True}

    @app.get("/v1/rooms/{room_id}/plugins")
    def list_plugins(
        room_id: str, user_id: str = Depends(current_user)
    ) -> list[dict[str, Any]]:
        return _serialize(collaboration.list_room_plugins(user_id, room_id))

    @app.post("/v1/rooms/{room_id}/agents/{agent_id}/sessions", status_code=201)
    def start_provider_session(
        room_id: str,
        agent_id: str,
        payload: SessionStart,
        user_id: str = Depends(current_user),
    ) -> dict[str, Any]:
        if provider_coordinator is None:
            raise HTTPException(status_code=503, detail="No provider coordinator is configured.")
        session, provider_result = provider_coordinator.start_session(
            actor_user_id=user_id,
            agent_id=agent_id,
            room_id=room_id,
            instruction=payload.instruction,
            working_directory=payload.working_directory,
            metadata=payload.metadata,
        )
        return {
            "session": _serialize(session),
            "provider_result": _serialize(provider_result),
        }

    @app.post("/v1/sessions/{session_id}/messages")
    def send_provider_message(
        session_id: str,
        payload: SessionMessage,
        user_id: str = Depends(current_user),
    ) -> dict[str, Any]:
        if provider_coordinator is None:
            raise HTTPException(status_code=503, detail="No provider coordinator is configured.")
        return _serialize(
            provider_coordinator.send_message(
                actor_user_id=user_id,
                session_id=session_id,
                message=payload.message,
            )
        )

    @app.post("/v1/sessions/{session_id}/stop")
    def stop_provider_session(
        session_id: str, user_id: str = Depends(current_user)
    ) -> dict[str, Any]:
        if provider_coordinator is None:
            raise HTTPException(status_code=503, detail="No provider coordinator is configured.")
        return _serialize(
            provider_coordinator.stop_session(
                actor_user_id=user_id, session_id=session_id
            )
        )

    @app.post("/v1/sessions/{session_id}/resume")
    def resume_provider_session(
        session_id: str, user_id: str = Depends(current_user)
    ) -> dict[str, Any]:
        if provider_coordinator is None:
            raise HTTPException(status_code=503, detail="No provider coordinator is configured.")
        session, provider_result = provider_coordinator.resume_session(
            actor_user_id=user_id, session_id=session_id
        )
        return {
            "session": _serialize(session),
            "provider_result": _serialize(provider_result),
        }

    return app
