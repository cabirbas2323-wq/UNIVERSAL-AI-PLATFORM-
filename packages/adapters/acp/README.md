# ACP Process Adapter (0.1.0)

A process-level ACP client for bringing existing AI agents into Universal AI Platform without creating another planner.

## Provider launch profiles

| Provider | Command | Integration type |
|---|---|---|
| Gemini CLI | gemini --acp | Native ACP mode |
| Codex CLI | codex-acp | Agent Client Protocol bridge around Codex App Server |
| Claude Code | claude-agent-acp | Agent Client Protocol bridge around the official Claude Agent SDK |

Install and authenticate the selected provider separately. The adapter never downloads or installs provider executables automatically.

## Usage

~~~python
from pathlib import Path
from uap_acp_adapter import ACPAgentProcess, ACPLaunchConfig, get_provider_command

provider = get_provider_command("gemini")
config = ACPLaunchConfig(
    command=provider.executable,
    args=provider.args,
    working_directory=Path("./my-project").resolve(),
)

async with await ACPAgentProcess.launch(config) as agent:
    await agent.new_session()
    result = await agent.prompt("Inspect the current project structure")
    print(result.stop_reason)
~~~

For a different installation path, provide a custom executable and argument tuple. The executable and arguments are passed directly to the OS process API; a shell string is never evaluated.

## Security defaults

- ACP file-system and terminal client capabilities are not advertised.
- No MCP servers or additional workspace directories are attached automatically.
- Permission requests are cancelled by default (or a one-time reject option is selected when available).
- A host may supply an explicit permission callback, but it may select only allow_once or reject_once; persistent allow_always grants are blocked.
- Environment variables are inherited from the local process and can be explicitly overridden. They are not stored in the platform database.
- Standard error is drained to prevent pipe deadlocks but is not retained because it may contain secrets.
- Each ACP process owns one independent ACP session in this initial implementation.

## Important limitation

This is a local subprocess adapter, not an OS sandbox. A provider CLI may still access files or execute commands according to its own tool and sandbox settings. A working directory is a context, not a security boundary. Do not expose it to untrusted remote users until a host adds authenticated access, isolated workspaces/containers, resource limits, audit records, and a real permission UI.

The automated tests use a local fake ACP agent process. They verify the handshake, session creation, update streaming, prompt response, process cleanup, and permission policy. They do not claim that a real Codex/Claude/Gemini installation or account login was tested in CI.
