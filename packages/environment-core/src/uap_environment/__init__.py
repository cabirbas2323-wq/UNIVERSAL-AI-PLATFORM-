"""Public exports for the Universal AI Platform environment core."""

from .adapter import (
    AdapterDescriptor,
    EnvironmentAdapter,
    ObservationRequest,
    ReadOnlyEnvironmentAdapter,
)
from .coordinates import (
    AxisDirection,
    CoordinateFrame,
    CoordinateOrigin,
    CoordinateSpace,
    CoordinateUnit,
    Point2D,
    Rect,
)
from .registry import (
    AdapterHealth,
    AdapterNotFoundError,
    AdapterRegistration,
    AdapterRegistry,
    AdapterRegistryError,
    DuplicateAdapterError,
)
from .models import (
    ActionExecutionResult,
    ActionRequest,
    ActionStatus,
    ElementSnapshot,
    EnvironmentEvent,
    EnvironmentObservation,
    Evidence,
    EvidenceSource,
)

__all__ = [
    "ActionExecutionResult",
    "ActionRequest",
    "ActionStatus",
    "AdapterDescriptor",
    "AdapterHealth",
    "AdapterNotFoundError",
    "AdapterRegistration",
    "AdapterRegistry",
    "AdapterRegistryError",
    "DuplicateAdapterError",
    "AxisDirection",
    "CoordinateFrame",
    "CoordinateOrigin",
    "CoordinateSpace",
    "CoordinateUnit",
    "ElementSnapshot",
    "EnvironmentAdapter",
    "EnvironmentEvent",
    "EnvironmentObservation",
    "Evidence",
    "EvidenceSource",
    "ObservationRequest",
    "Point2D",
    "ReadOnlyEnvironmentAdapter",
    "Rect",
]
