import sys
import tempfile
import unittest
from pathlib import Path

from acp.schema import PermissionOption
from uap_acp_adapter import (
    ACPAdapterError,
    ACPAgentProcess,
    ACPLaunchConfig,
    get_provider_command,
    supported_provider_ids,
)
from uap_acp_adapter.process import _ACPClient

FAKE_AGENT = Path(__file__).with_name("fake_acp_agent.py")


class ACPAdapterTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.cwd = Path(self.tmp.name).resolve()

    async def asyncTearDown(self):
        self.tmp.cleanup()

    def config(self):
        return ACPLaunchConfig(
            command=sys.executable,
            args=("-u", str(FAKE_AGENT)),
            working_directory=self.cwd,
            environment={"UAP_FAKE_AGENT_LOG": str(self.cwd / "fake-agent.log")},
            startup_timeout=10,
            request_timeout=10,
            shutdown_timeout=3,
        )

    async def test_launch_handshake_new_session_stream_prompt_and_close(self):
        updates = []

        async def on_update(session_id, update):
            updates.append((session_id, update))
            with open(self.cwd / "fake-agent.log", "a", encoding="utf-8") as stream:
                stream.write("client_update:" + repr(update) + "\\n")

        async with await ACPAgentProcess.launch(
            self.config(), update_handler=on_update
        ) as runtime:
            self.assertTrue(runtime.is_running)
            self.assertIsNone(runtime.session_id)
            self.assertEqual(runtime.initialize_response.agent_info.name, "uap-test-agent")
            session_id = await runtime.new_session()
            self.assertEqual(session_id, "uap-fake-session")
            try:
                response = await runtime.prompt("Build a small test")
            except Exception as exc:
                log_path = self.cwd / "fake-agent.log"
                details = log_path.read_text(encoding="utf-8") if log_path.exists() else "<no fake-agent log>"
                self.fail(f"ACP prompt failed: {exc!r}; fake-agent trace: {details}")
            self.assertEqual(response.stop_reason, "end_turn")
            self.assertEqual(len(updates), 1)
            self.assertEqual(updates[0][0], session_id)
            self.assertEqual(updates[0][1].content.text, "echo:Build a small test")
        self.assertFalse(runtime.is_running)

    async def test_prompt_requires_session_and_rejects_empty_input(self):
        async with await ACPAgentProcess.launch(self.config()) as runtime:
            with self.assertRaises(ACPAdapterError):
                await runtime.prompt("hello")
            await runtime.new_session()
            with self.assertRaises(ValueError):
                await runtime.prompt("   ")

    async def test_rejects_missing_or_non_directory_working_directory(self):
        config = ACPLaunchConfig(
            command=sys.executable,
            args=(),
            working_directory=self.cwd / "missing",
        )
        with self.assertRaises(ValueError):
            await ACPAgentProcess.launch(config)
        config = ACPLaunchConfig(command=sys.executable, args=(), working_directory=Path(sys.executable))
        with self.assertRaises(ValueError):
            await ACPAgentProcess.launch(config)

    async def test_default_permission_policy_cancels_or_selects_one_time_reject(self):
        client = _ACPClient(update_handler=None, permission_handler=None)
        allow = PermissionOption(option_id="allow", name="Allow once", kind="allow_once")
        reject = PermissionOption(option_id="reject", name="Reject once", kind="reject_once")
        cancelled = await client.request_permission("s", object(), [allow])
        self.assertEqual(cancelled.outcome.outcome, "cancelled")
        denied = await client.request_permission("s", object(), [allow, reject])
        self.assertEqual(denied.outcome.outcome, "selected")
        self.assertEqual(denied.outcome.option_id, "reject")

    async def test_permission_callback_can_approve_only_explicit_one_time_option(self):
        client = _ACPClient(
            update_handler=None,
            permission_handler=lambda session_id, tool_call, options: "allow",
        )
        allow = PermissionOption(option_id="allow", name="Allow once", kind="allow_once")
        allowed = await client.request_permission("s", object(), [allow])
        self.assertEqual(allowed.outcome.option_id, "allow")
        persistent = PermissionOption(option_id="always", name="Always allow", kind="allow_always")
        blocked = await client.request_permission("s", object(), [persistent])
        self.assertEqual(blocked.outcome.outcome, "cancelled")

    async def test_provider_launch_profiles_are_explicit_and_do_not_install_software(self):
        self.assertEqual(supported_provider_ids(), ("claude", "codex", "gemini"))
        self.assertEqual(get_provider_command("gemini").args, ("--acp",))
        self.assertEqual(get_provider_command("codex").executable, "codex-acp")
        with self.assertRaises(ValueError):
            get_provider_command("unknown")

    async def test_close_is_idempotent_and_stops_child_process(self):
        runtime = await ACPAgentProcess.launch(self.config())
        process = runtime.process
        await runtime.close()
        await runtime.close()
        self.assertIsNotNone(process.returncode)
        self.assertFalse(runtime.is_running)


if __name__ == "__main__":
    unittest.main()
