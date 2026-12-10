"""SDK helpers for third-party environment adapter authors.

Manifests are descriptive metadata, not a sandbox. Do not automatically import
untrusted Python entry points: importing an adapter executes its code.
"""
from __future__ import annotations

import re
import sys
from dataclasses import dataclass

from uair.adapter import EnvironmentAdapter
from uair.models import Observation

_ADAPTER_ID = re.compile(r"^[a-z][a-z0-9_.-]{1,63}$")
_VERSION = re.compile(r"^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$")
_PLATFORMS = frozenset({"any", "windows", "linux", "macos"})


def current_platform() -> str:
    if sys.platform == "win32":
        return "windows"
    if sys.platform.startswith("linux"):
        return "linux"
    if sys.platform == "darwin":
        return "macos"
    return "unknown"


@dataclass(frozen=True)
class AdapterManifest:
    adapter_id: str
    version: str
    display_name: str
    description: str
    capabilities: tuple[str, ...]
    supported_platforms: tuple[str, ...] = ("any",)
    required_extras: tuple[str, ...] = ()
    protocol_version: int = 1

    def __post_init__(self) -> None:
        if not _ADAPTER_ID.fullmatch(self.adapter_id):
            raise ValueError("adapter_id must be a lowercase identifier.")
        if not _VERSION.fullmatch(self.version):
            raise ValueError("Adapter version must use MAJOR.MINOR.PATCH syntax.")
        if not self.display_name.strip() or not self.description.strip():
            raise ValueError("Manifest display_name and description are required.")
        if not self.capabilities or any(not item.strip() for item in self.capabilities):
            raise ValueError("Manifest must declare at least one non-empty capability.")
        if len(self.capabilities) != len(set(self.capabilities)):
            raise ValueError("Manifest capability names must be unique.")
        if not self.supported_platforms or not set(self.supported_platforms) <= _PLATFORMS:
            raise ValueError("supported_platforms must contain windows, linux, macos, or any.")
        if "any" in self.supported_platforms and len(self.supported_platforms) != 1:
            raise ValueError("'any' cannot be combined with explicit platform names.")
        if self.protocol_version < 1:
            raise ValueError("protocol_version must be positive.")


@dataclass(frozen=True)
class AdapterValidationReport:
    valid: bool
    issues: tuple[str, ...]


def validate_adapter(
    adapter: EnvironmentAdapter,
    manifest: AdapterManifest,
    *,
    check_observations: bool = False,
) -> AdapterValidationReport:
    """Validate adapter metadata and optionally run a read-only observation smoke check."""
    issues: list[str] = []
    try:
        descriptor = adapter.descriptor
    except Exception as exc:
        return AdapterValidationReport(False, (f"descriptor_error:{type(exc).__name__}",))

    if descriptor.adapter_name != manifest.adapter_id:
        issues.append("adapter_id_does_not_match_descriptor")
    descriptor_capabilities = {capability.name for capability in descriptor.capabilities}
    manifest_capabilities = set(manifest.capabilities)
    if descriptor_capabilities != manifest_capabilities:
        issues.append("manifest_capabilities_do_not_match_descriptor")
    if descriptor.read_capability is None:
        issues.append("read_capability_not_declared")
    elif descriptor.read_capability not in manifest.capabilities:
        issues.append("read_capability_missing_from_manifest")
    platform_name = current_platform()
    if "any" not in manifest.supported_platforms and platform_name not in manifest.supported_platforms:
        issues.append(f"unsupported_current_platform:{platform_name}")

    if check_observations and not issues:
        try:
            observations = tuple(adapter.observe())
        except Exception as exc:
            issues.append(f"observation_error:{type(exc).__name__}")
        else:
            seen: set[str] = set()
            for item in observations:
                if not isinstance(item, Observation):
                    issues.append("observe_returned_non_observation")
                    break
                if item.environment_id != descriptor.environment_id:
                    issues.append("observation_environment_id_mismatch")
                    break
                if item.adapter_name != descriptor.adapter_name:
                    issues.append("observation_adapter_name_mismatch")
                    break
                if item.evidence_id in seen:
                    issues.append("duplicate_evidence_id")
                    break
                seen.add(item.evidence_id)

    return AdapterValidationReport(not issues, tuple(issues))
