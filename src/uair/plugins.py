"""Safe plugin manifest catalog and deterministic room recommendations.

This catalog records declared tool metadata only. It never imports or executes plugin
code. Installing or enabling a plugin in a room remains an explicit user action.
"""

from __future__ import annotations

import re
from dataclasses import dataclass


_ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9._-]{1,63}$")
_TOOL_PATTERN = re.compile(r"^[A-Za-z0-9_.:-]{1,100}$")

_ROOM_BY_CATEGORY = {
    "software": "software",
    "software_development": "software",
    "development": "software",
    "testing": "testing",
    "qa": "testing",
    "research": "research",
    "search": "research",
    "video": "video",
    "video_editing": "video",
    "design": "design",
    "image_design": "design",
    "management": "management",
    "project_management": "management",
}


@dataclass(frozen=True)
class PluginManifest:
    id: str
    name: str
    category: str
    version: str
    tools: tuple[str, ...]
    required_permissions: tuple[str, ...]

    @classmethod
    def from_dict(cls, data: dict[str, object]) -> "PluginManifest":
        if not isinstance(data, dict):
            raise ValueError("Plugin manifest must be an object.")
        plugin_id = data.get("id")
        name = data.get("name")
        category = data.get("category")
        version = data.get("version", "0.1.0")
        tools = data.get("tools", [])
        permissions = data.get("required_permissions", [])

        if not isinstance(plugin_id, str) or not _ID_PATTERN.fullmatch(plugin_id):
            raise ValueError("Plugin id must be a 2-64 character lowercase identifier.")
        if ".." in plugin_id or plugin_id.startswith("."):
            raise ValueError("Plugin id cannot contain path traversal segments.")
        if not isinstance(name, str) or not name.strip() or len(name) > 120:
            raise ValueError("Plugin name is required and must be at most 120 characters.")
        if not isinstance(category, str) or not category.strip() or len(category) > 64:
            raise ValueError("Plugin category is required and must be at most 64 characters.")
        if not isinstance(version, str) or not re.fullmatch(r"[0-9A-Za-z.+-]{1,32}", version):
            raise ValueError("Plugin version must be a short version identifier.")
        normalized_tools = cls._validate_names(tools, "tools")
        normalized_permissions = cls._validate_names(permissions, "required_permissions")
        return cls(
            id=plugin_id,
            name=name.strip(),
            category=category.strip().lower(),
            version=version,
            tools=normalized_tools,
            required_permissions=normalized_permissions,
        )

    @staticmethod
    def _validate_names(value: object, field_name: str) -> tuple[str, ...]:
        if not isinstance(value, list) or len(value) > 100:
            raise ValueError(f"{field_name} must be a list containing at most 100 entries.")
        names: list[str] = []
        for item in value:
            if not isinstance(item, str) or not _TOOL_PATTERN.fullmatch(item):
                raise ValueError(f"{field_name} contains an invalid identifier.")
            if item in names:
                raise ValueError(f"{field_name} cannot contain duplicate identifiers.")
            names.append(item)
        return tuple(names)


class PluginCatalog:
    def __init__(self) -> None:
        self._manifests: dict[str, PluginManifest] = {}

    def register(self, manifest: PluginManifest) -> None:
        if not isinstance(manifest, PluginManifest):
            raise TypeError("Only PluginManifest instances can be registered.")
        manifest = PluginManifest.from_dict({
            "id": manifest.id,
            "name": manifest.name,
            "category": manifest.category,
            "version": manifest.version,
            "tools": list(manifest.tools),
            "required_permissions": list(manifest.required_permissions),
        })
        if manifest.id in self._manifests:
            raise ValueError(f"Plugin already registered: {manifest.id}")
        self._manifests[manifest.id] = manifest

    def get(self, plugin_id: str) -> PluginManifest:
        try:
            return self._manifests[plugin_id]
        except KeyError as exc:
            raise KeyError(f"Unknown plugin: {plugin_id}") from exc

    def list_plugins(self) -> tuple[PluginManifest, ...]:
        return tuple(self._manifests[key] for key in sorted(self._manifests))

    def recommend_room_kinds(self, plugin_ids: list[str] | tuple[str, ...]) -> tuple[str, ...]:
        recommendations: list[str] = []
        for plugin_id in plugin_ids:
            manifest = self.get(plugin_id)
            kind = _ROOM_BY_CATEGORY.get(manifest.category, "general")
            if kind not in recommendations:
                recommendations.append(kind)
        return tuple(recommendations)
