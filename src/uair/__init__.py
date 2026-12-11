"""Universal AI Platform core and environment runtime."""

from uair.adapter_sdk import (
    AdapterManifest,
    AdapterRegistrationError,
    AdapterValidationReport,
    load_manifest,
    register_adapter,
    validate_adapter,
)
from uair.adapters import MemoryAdapter
from uair.collaboration import (
    AgentSession,
    AgentVisibility,
    CollaborationService,
    RegisteredAgent,
    Room,
    RoomRole,
    RoomVisibility,
    SessionStatus,
    Task,
    TaskStatus,
    Workspace,
    WorkspaceRole,
)
from uair.mcp_server import create_mcp_server
from uair.models import (
    ActionExecution,
    ActionRequest,
    ActionResult,
    ActionStatus,
    Capability,
    CapabilityRisk,
    EnvironmentDescriptor,
    Observation,
    ObservationKind,
    VerificationResult,
)
from uair.plugins import PluginCatalog, PluginManifest
from uair.policy import PermissionDecision, PermissionPolicy
from uair.providers import (
    AgentProvider,
    CodexCliProvider,
    ProviderRegistry,
    ProviderResult,
    ProviderSessionCoordinator,
    ProviderStartRequest,
)
from uair.registry import AdapterRegistry
from uair.runtime import EnvironmentRuntime
from uair.security import AccessDenied, ResourceNotFound
from uair.spatial import (
    CoordinateFrame,
    CoordinateOrigin,
    CoordinatePoint,
    CoordinateRect,
    CoordinateSpace,
)

__all__ = [
    "AccessDenied",
    "ActionExecution",
    "ActionRequest",
    "ActionResult",
    "ActionStatus",
    "AdapterManifest",
    "AdapterRegistrationError",
    "AdapterRegistry",
    "AdapterValidationReport",
    "AgentProvider",
    "AgentSession",
    "AgentVisibility",
    "Capability",
    "CapabilityRisk",
    "CodexCliProvider",
    "CollaborationService",
    "CoordinateFrame",
    "CoordinateOrigin",
    "CoordinatePoint",
    "CoordinateRect",
    "CoordinateSpace",
    "EnvironmentDescriptor",
    "EnvironmentRuntime",
    "MemoryAdapter",
    "Observation",
    "ObservationKind",
    "PermissionDecision",
    "PermissionPolicy",
    "PluginCatalog",
    "PluginManifest",
    "ProviderRegistry",
    "ProviderResult",
    "ProviderSessionCoordinator",
    "ProviderStartRequest",
    "RegisteredAgent",
    "ResourceNotFound",
    "Room",
    "RoomRole",
    "RoomVisibility",
    "SessionStatus",
    "Task",
    "TaskStatus",
    "VerificationResult",
    "Workspace",
    "WorkspaceRole",
    "create_mcp_server",
    "load_manifest",
    "register_adapter",
    "validate_adapter",
]
