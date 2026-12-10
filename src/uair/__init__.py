"""Universal AI Environment Runtime."""

from uair.adapter_sdk import (
    AdapterManifest,
    AdapterRegistrationError,
    AdapterValidationReport,
    load_manifest,
    register_adapter,
    validate_adapter,
)
from uair.adapters import MemoryAdapter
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
from uair.policy import PermissionDecision, PermissionPolicy
from uair.registry import AdapterRegistry
from uair.runtime import EnvironmentRuntime

__all__ = [
    "ActionExecution",
    "ActionRequest",
    "ActionResult",
    "ActionStatus",
    "AdapterManifest",
    "AdapterRegistrationError",
    "AdapterRegistry",
    "AdapterValidationReport",
    "Capability",
    "CapabilityRisk",
    "EnvironmentDescriptor",
    "EnvironmentRuntime",
    "MemoryAdapter",
    "Observation",
    "ObservationKind",
    "PermissionDecision",
    "PermissionPolicy",
    "VerificationResult",
    "create_mcp_server",
    "load_manifest",
    "register_adapter",
    "validate_adapter",
]
