"""Deny-by-default capability authorization."""

from __future__ import annotations

from dataclasses import dataclass, field

from uair.models import CapabilityRisk, EnvironmentDescriptor


@dataclass(frozen=True)
class PermissionDecision:
    allowed: bool
    reason: str


@dataclass(frozen=True)
class PermissionPolicy:
    allowed_capabilities: frozenset[str] = frozenset()
    blocked_capabilities: frozenset[str] = frozenset()
    require_confirmation_for: frozenset[str] = frozenset()

    def authorize(
        self,
        descriptor: EnvironmentDescriptor,
        capability_name: str,
        approved: bool = False,
    ) -> PermissionDecision:
        capability = descriptor.capability(capability_name)
        if capability is None:
            return PermissionDecision(False, "The adapter did not declare this capability.")
        if capability_name in self.blocked_capabilities:
            return PermissionDecision(False, "This capability is explicitly blocked.")
        if capability_name not in self.allowed_capabilities:
            return PermissionDecision(False, "This capability is not on the allowlist.")

        requires_confirmation = (
            capability.risk in {CapabilityRisk.WRITE, CapabilityRisk.DESTRUCTIVE}
            or capability_name in self.require_confirmation_for
        )
        if requires_confirmation and not approved:
            return PermissionDecision(False, "Explicit user approval is required.")
        return PermissionDecision(True, "Capability allowed by policy.")
