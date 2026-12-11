"""SDK helpers for trusted third-party environment adapter authors.

Manifests are descriptive metadata, not a sandbox. This module never imports
plugin code or scans directories. Callers must explicitly supply an adapter
instance they already trust, then validate and register it.
"""
from __future__ import annotations

import json
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, TYPE_CHECKING

from uair.adapter import EnvironmentAdapter
from uair.models import Observation

if TYPE_CHECKING:
    from uair.registry import AdapterRegistry

SUPPORTED_ADAPTER_PROTOCOL = 1
MAX_MANIFEST_BYTES = 64 * 1024
DEFAULT_MAX_OBSERVATIONS = 100
DEFAULT_MAX_OBSERVATION_BYTES = 512 * 1024

_ADAPTER_ID = re.compile(r"^[a-z][a-z0-9_.-]{0,63}$")
_CAPABILITY = re.compile(r"^[a-z][a-z0-9_.-]{0,95}$")
_VERSION = re.compile(r"^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$")
_EXTRA = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$")
_PLATFORMS = frozenset({"any", "windows", "linux", "macos"})
_MANIFEST_FIELDS = frozenset({
    "adapter_id",
    "version",
    "display_name",
    "description",
    "capabilities",
    "supported_platforms",
    "required_extras",
    "protocol_version",
})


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
    protocol_version: int = SUPPORTED_ADAPTER_PROTOCOL

    def __post_init__(self) -> None:
        if not isinstance(self.adapter_id, str) or not _ADAPTER_ID.fullmatch(self.adapter_id):
            raise ValueError("adapter_id must be a lowercase identifier.")
        if not isinstance(self.version, str) or not _VERSION.fullmatch(self.version):
            raise ValueError("Adapter version must use MAJOR.MINOR.PATCH syntax.")
        if not isinstance(self.display_name, str) or not self.display_name.strip():
            raise ValueError("Manifest display_name is required.")
        if not isinstance(self.description, str) or not self.description.strip():
            raise ValueError("Manifest description is required.")

        if not isinstance(self.capabilities, tuple) or not self.capabilities:
            raise ValueError("Manifest must declare at least one capability.")
        if any(not isinstance(item, str) or not _CAPABILITY.fullmatch(item) for item in self.capabilities):
            raise ValueError("Manifest capability names must be lowercase identifiers.")
        if len(self.capabilities) != len(set(self.capabilities)):
            raise ValueError("Manifest capability names must be unique.")

        if not isinstance(self.supported_platforms, tuple) or not self.supported_platforms:
            raise ValueError("supported_platforms must not be empty.")
        if any(not isinstance(item, str) for item in self.supported_platforms):
            raise ValueError("supported_platforms entries must be strings.")
        if not set(self.supported_platforms) <= _PLATFORMS:
            raise ValueError("supported_platforms must contain windows, linux, macos, or any.")
        if len(self.supported_platforms) != len(set(self.supported_platforms)):
            raise ValueError("supported_platforms entries must be unique.")
        if "any" in self.supported_platforms and len(self.supported_platforms) != 1:
            raise ValueError("'any' cannot be combined with explicit platform names.")

        if not isinstance(self.required_extras, tuple):
            raise ValueError("required_extras must be a tuple of package extra names.")
        if any(not isinstance(item, str) or not _EXTRA.fullmatch(item) for item in self.required_extras):
            raise ValueError("required_extras contains an invalid extra name.")
        if len(self.required_extras) != len(set(self.required_extras)):
            raise ValueError("required_extras entries must be unique.")

        if (
            not isinstance(self.protocol_version, int)
            or isinstance(self.protocol_version, bool)
            or self.protocol_version < 1
        ):
            raise ValueError("protocol_version must be a positive integer.")

    def to_dict(self) -> dict[str, Any]:
        return {
            "adapter_id": self.adapter_id,
            "version": self.version,
            "display_name": self.display_name,
            "description": self.description,
            "capabilities": list(self.capabilities),
            "supported_platforms": list(self.supported_platforms),
            "required_extras": list(self.required_extras),
            "protocol_version": self.protocol_version,
        }

    @classmethod
    def from_dict(cls, value: dict[str, Any]) -> "AdapterManifest":
        if not isinstance(value, dict):
            raise ValueError("Adapter manifest root must be a JSON object.")
        unknown = set(value) - _MANIFEST_FIELDS
        if unknown:
            raise ValueError(f"Unknown manifest field(s): {', '.join(sorted(unknown))}")
        required = {"adapter_id", "version", "display_name", "description", "capabilities"}
        missing = required - set(value)
        if missing:
            raise ValueError(f"Missing manifest field(s): {', '.join(sorted(missing))}")

        for field_name in ("adapter_id", "version", "display_name", "description"):
            if not isinstance(value[field_name], str):
                raise ValueError(f"{field_name} must be a string.")

        sequence_fields = ("capabilities", "supported_platforms", "required_extras")
        for field_name in sequence_fields:
            if field_name in value and (
                not isinstance(value[field_name], list)
                or any(not isinstance(item, str) for item in value[field_name])
            ):
                raise ValueError(f"{field_name} must be an array of strings.")

        protocol_version = value.get("protocol_version", SUPPORTED_ADAPTER_PROTOCOL)
        if (
            not isinstance(protocol_version, int)
            or isinstance(protocol_version, bool)
        ):
            raise ValueError("protocol_version must be an integer.")

        return cls(
            adapter_id=value["adapter_id"],
            version=value["version"],
            display_name=value["display_name"],
            description=value["description"],
            capabilities=tuple(value["capabilities"]),
            supported_platforms=tuple(value.get("supported_platforms", ["any"])),
            required_extras=tuple(value.get("required_extras", [])),
            protocol_version=protocol_version,
        )


def load_manifest(path: str | Path, max_bytes: int = MAX_MANIFEST_BYTES) -> AdapterManifest:
    """Load one explicitly selected JSON manifest; no directory discovery occurs."""
    if max_bytes < 1:
        raise ValueError("max_bytes must be positive.")
    raw = Path(path).read_bytes()
    if len(raw) > max_bytes:
        raise ValueError("Adapter manifest exceeds the configured size limit.")
    try:
        value = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError("Adapter manifest must be valid UTF-8 JSON.") from exc
    return AdapterManifest.from_dict(value)


@dataclass(frozen=True)
class AdapterValidationReport:
    valid: bool
    issues: tuple[str, ...]


class AdapterRegistrationError(ValueError):
    def __init__(self, report: AdapterValidationReport) -> None:
        self.report = report
        super().__init__("Adapter registration rejected: " + ", ".join(report.issues))


def validate_adapter(
    adapter: EnvironmentAdapter,
    manifest: AdapterManifest,
    *,
    check_observations: bool = False,
    max_observations: int = DEFAULT_MAX_OBSERVATIONS,
    max_observation_bytes: int = DEFAULT_MAX_OBSERVATION_BYTES,
) -> AdapterValidationReport:
    """Validate metadata and optionally run a bounded, read-only observation smoke check.

    check_observations executes adapter code directly. Only use it with an adapter
    instance obtained from a trusted source. This is not a plugin sandbox.
    """
    if max_observations < 1 or max_observation_bytes < 1:
        raise ValueError("Observation validation limits must be positive.")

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
    if manifest.protocol_version != SUPPORTED_ADAPTER_PROTOCOL:
        issues.append(f"unsupported_protocol_version:{manifest.protocol_version}")

    platform_name = current_platform()
    if "any" not in manifest.supported_platforms and platform_name not in manifest.supported_platforms:
        issues.append(f"unsupported_current_platform:{platform_name}")

    if check_observations and not issues:
        try:
            iterator = iter(adapter.observe())
            observations = []
            for _ in range(max_observations + 1):
                try:
                    observations.append(next(iterator))
                except StopIteration:
                    break
        except Exception as exc:
            issues.append(f"observation_error:{type(exc).__name__}")
        else:
            if len(observations) > max_observations:
                issues.append("observation_count_exceeds_limit")
            seen: set[str] = set()
            for item in observations[:max_observations]:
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
                if not isinstance(item.data, dict):
                    issues.append("observation_data_is_not_an_object")
                    break
                try:
                    serialized = json.dumps(
                        item.data,
                        ensure_ascii=False,
                        separators=(",", ":"),
                        allow_nan=False,
                    ).encode("utf-8")
                except (TypeError, ValueError, UnicodeEncodeError):
                    issues.append("observation_data_is_not_json_compatible")
                    break
                if len(serialized) > max_observation_bytes:
                    issues.append("observation_exceeds_size_limit")
                    break

    return AdapterValidationReport(not issues, tuple(issues))


def register_adapter(
    registry: "AdapterRegistry",
    adapter: EnvironmentAdapter,
    manifest: AdapterManifest,
    *,
    check_observations: bool = True,
) -> AdapterValidationReport:
    """Validate an explicitly supplied adapter before adding it to the registry."""
    report = validate_adapter(
        adapter,
        manifest,
        check_observations=check_observations,
    )
    if not report.valid:
        raise AdapterRegistrationError(report)
    registry.register(adapter)
    return report
