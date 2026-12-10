"""Base contract implemented by browser, desktop, game, and app adapters."""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Iterable

from uair.models import (
    ActionExecution,
    ActionRequest,
    EnvironmentDescriptor,
    Observation,
    VerificationResult,
)


class EnvironmentAdapter(ABC):
    @property
    @abstractmethod
    def descriptor(self) -> EnvironmentDescriptor:
        """Return the environment identity and its advertised capabilities."""

    @abstractmethod
    def observe(self) -> Iterable[Observation]:
        """Return current evidence without relabeling inferences as native state."""

    @abstractmethod
    def execute(self, action: ActionRequest) -> ActionExecution:
        """Execute one action after the runtime has authorized it."""

    @abstractmethod
    def verify(
        self, action: ActionRequest, execution: ActionExecution
    ) -> VerificationResult:
        """Check the resulting environment state independently of execution success."""
