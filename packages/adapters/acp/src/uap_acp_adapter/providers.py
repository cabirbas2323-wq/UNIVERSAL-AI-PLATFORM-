"""Known ACP launch commands. Executables are never installed automatically."""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class ProviderCommand:
    provider_id: str
    executable: str
    args: tuple[str, ...]
    install_hint: str


_PROVIDER_COMMANDS = {
    "gemini": ProviderCommand(
        provider_id="gemini",
        executable="gemini",
        args=("--acp",),
        install_hint="Install Google Gemini CLI and authenticate it for the current OS user.",
    ),
    "codex": ProviderCommand(
        provider_id="codex",
        executable="codex-acp",
        args=(),
        install_hint=(
            "Install the Agent Client Protocol Codex bridge using "
            "npm install -g @agentclientprotocol/codex-acp."
        ),
    ),
    "claude": ProviderCommand(
        provider_id="claude",
        executable="claude-agent-acp",
        args=(),
        install_hint=(
            "Install the Agent Client Protocol Claude bridge from "
            "agentclientprotocol/claude-agent-acp or use its standalone release."
        ),
    ),
}


def get_provider_command(provider_id: str) -> ProviderCommand:
    """Return a suggested executable tuple without checking or launching it."""
    if not isinstance(provider_id, str):
        raise ValueError("provider_id must be a string")
    normalized = provider_id.strip().lower()
    try:
        return _PROVIDER_COMMANDS[normalized]
    except KeyError as exc:
        raise ValueError(f"no built-in ACP command is defined for {normalized!r}") from exc


def supported_provider_ids() -> tuple[str, ...]:
    """List provider profiles supported by this initial ACP adapter."""
    return tuple(sorted(_PROVIDER_COMMANDS))
