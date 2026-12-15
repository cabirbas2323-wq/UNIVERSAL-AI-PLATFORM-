import sys
import tempfile
import unittest
from pathlib import Path

from uap_platform import (
    AccessDeniedError,
    RoomRole,
    SessionStatus,
    SQLitePlatformStore,
    WorkspaceRole,
)
from uap_acp_adapter import ACPPlatformSessionManager

FAKE_AGENT = Path(__file__).with_name("fake_acp_agent.py")


class ACPPlatformSessionManagerTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.cwd = Path(self.tmp.name).resolve()
        self.store = SQLitePlatformStore()
        workspace = self.store.create_workspace("ACP Test", "alice")
        self.workspace_id = workspace.workspace_id
        room = self.store.create_room(workspace.workspace_id, "alice", "Agent room")
        self.room_id = room.room_id
        self.manager = ACPPlatformSessionManager(self.store)

    async def asyncTearDown(self):
        await self.manager.close_all("alice")
        self.store.close()
        self.tmp.cleanup()

    async def _start(self, **kwargs):
        options = {
            "command": sys.executable,
            "args": ("-u", str(FAKE_AGENT)),
            "startup_timeout": 10,
            "request_timeout": 10,
            "shutdown_timeout": 3,
        }
        options.update(kwargs)
        return await self.manager.start_session(
            room_id=self.room_id,
            actor_user_id="alice",
            provider="gemini",
            label="Test agent",
            working_directory=self.cwd,
            **options,
        )

    async def test_start_prompt_and_stop_update_persistent_lifecycle(self):
        session = await self._start()
        self.assertEqual(session.status, SessionStatus.READY)
        self.assertEqual(
            await self.manager.managed_session_ids("alice"), (session.session_id,)
        )

        response = await self.manager.prompt(
            session.session_id, "alice", "Check this test project"
        )
        self.assertEqual(response.stop_reason, "end_turn")
        self.assertEqual(
            self.store.get_agent_session(session.session_id, "alice").status,
            SessionStatus.READY,
        )

        stopped = await self.manager.stop_session(session.session_id, "alice")
        self.assertEqual(stopped.status, SessionStatus.STOPPED)
        self.assertEqual(await self.manager.managed_session_ids("alice"), ())

    async def test_platform_session_is_busy_while_agent_emits_update(self):
        session_holder = []
        observed_statuses = []

        async def on_update(acp_session_id, update):
            platform_session = self.store.get_agent_session(session_holder[0], "alice")
            observed_statuses.append(platform_session.status)

        session = await self._start(update_handler=on_update)
        session_holder.append(session.session_id)
        await self.manager.prompt(session.session_id, "alice", "Observe this status")
        self.assertEqual(observed_statuses, [SessionStatus.BUSY])

    async def test_failed_launch_is_persisted_as_failed(self):
        with self.assertRaises(FileNotFoundError):
            await self._start(command="uap-command-that-does-not-exist")
        sessions = self.store.list_room_sessions(self.room_id, "alice")
        self.assertEqual(len(sessions), 1)
        self.assertEqual(sessions[0].status, SessionStatus.FAILED)
        self.assertEqual(await self.manager.managed_session_ids("alice"), ())

    async def test_session_owner_boundary_is_enforced(self):
        self.store.add_workspace_member(
            self.workspace_id, "alice", "bob", WorkspaceRole.EDITOR
        )
        self.store.add_room_member(self.room_id, "alice", "bob", RoomRole.EDITOR)
        session = await self._start()
        with self.assertRaises(AccessDeniedError):
            await self.manager.prompt(session.session_id, "bob", "Read my session")
        with self.assertRaises(AccessDeniedError):
            await self.manager.stop_session(session.session_id, "bob")

    async def test_close_all_stops_only_the_calling_users_processes(self):
        session = await self._start()
        closed = await self.manager.close_all("alice")
        self.assertEqual(closed, (session.session_id,))
        self.assertEqual(
            self.store.get_agent_session(session.session_id, "alice").status,
            SessionStatus.STOPPED,
        )


if __name__ == "__main__":
    unittest.main()
