"""Minimal ACP process used by integration tests; not a production agent."""

import asyncio
from pathlib import Path

from acp import run_agent
from acp.schema import (
    AgentMessageChunk,
    InitializeResponse,
    Implementation,
    NewSessionResponse,
    PromptResponse,
    TextContentBlock,
)


class FakeAgent:
    def __init__(self) -> None:
        self.connection = None

    def on_connect(self, connection) -> None:
        self.connection = connection

    async def initialize(self, protocol_version: int, **kwargs):
        return InitializeResponse(
            protocol_version=protocol_version,
            agent_info=Implementation(name="uap-test-agent", version="0.0.1"),
        )

    async def new_session(self, cwd: str, **kwargs):
        assert Path(cwd).is_dir()
        return NewSessionResponse(session_id="uap-fake-session")

    async def prompt(self, session_id: str, prompt: list, **kwargs):
        text = "".join(block.text for block in prompt if isinstance(block, TextContentBlock))
        await self.connection.session_update(
            session_id,
            AgentMessageChunk(content=TextContentBlock(type="text", text=f"echo:{text}")),
        )
        return PromptResponse(stop_reason="end_turn")

    async def cancel(self, session_id: str, **kwargs):
        return None


async def main() -> None:
    await run_agent(FakeAgent())


if __name__ == "__main__":
    asyncio.run(main())
