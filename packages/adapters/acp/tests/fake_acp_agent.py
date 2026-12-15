"""Minimal ACP process used by integration tests; not a production agent."""

import asyncio
import os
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


def _log(message: str) -> None:
    log_path = os.environ.get("UAP_FAKE_AGENT_LOG")
    if log_path:
        with open(log_path, "a", encoding="utf-8") as stream:
            stream.write(message + "\\n")


class FakeAgent:
    def __init__(self) -> None:
        self.connection = None

    def on_connect(self, connection) -> None:
        self.connection = connection
        _log('connected')

    async def initialize(self, protocol_version: int, **kwargs):
        _log('initialize')
        return InitializeResponse(
            protocol_version=protocol_version,
            agent_info=Implementation(name="uap-test-agent", version="0.0.1"),
        )

    async def new_session(self, cwd: str, **kwargs):
        _log('new_session:' + cwd)
        assert Path(cwd).is_dir()
        return NewSessionResponse(session_id="uap-fake-session")

    async def prompt(self, session_id: str, prompt: list, **kwargs):
        _log('prompt:' + session_id)
        text = "".join(block.text for block in prompt if isinstance(block, TextContentBlock))
        _log('before_session_update')
        try:
            chunk = AgentMessageChunk.model_validate({
                "sessionUpdate": "agent_message_chunk",
                "content": {"type": "text", "text": f"echo:{text}"},
            })
            _log("chunk:" + repr(chunk.model_dump(mode="json", by_alias=True)))
            await self.connection.session_update(session_id, chunk)
        except BaseException as exc:
            _log("session_update_error:" + repr(exc))
            raise
        _log("after_session_update")
        return PromptResponse(stop_reason="end_turn")

    async def cancel(self, session_id: str, **kwargs):
        return None


async def main() -> None:
    await run_agent(FakeAgent())


if __name__ == "__main__":
    asyncio.run(main())
