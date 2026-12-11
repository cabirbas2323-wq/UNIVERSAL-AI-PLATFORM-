import json
import tempfile
import unittest
from pathlib import Path
from subprocess import CompletedProcess

from uair.providers import CodexCliProvider, ProviderStartRequest


THREAD_ID = "0199a213-81c0-7800-8aa1-bbab2a035a53"


class FakeCodexRunner:
    def __init__(self, returncode=0, output="Task completed.", stdout=None):
        self.returncode = returncode
        self.output = output
        self.stdout = stdout or json.dumps({
            "type": "thread.started",
            "thread_id": THREAD_ID,
        }) + "\n"
        self.calls = []

    def __call__(self, args, **kwargs):
        self.calls.append((list(args), kwargs))
        output_path = Path(args[args.index("--output-last-message") + 1])
        output_path.write_text(self.output, encoding="utf-8")
        return CompletedProcess(args, self.returncode, self.stdout, "provider stderr")


class CodexCliProviderTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name) / "workspace"
        self.root.mkdir()
        (self.root / ".git").mkdir()
        self.runner = FakeCodexRunner()
        self.provider = CodexCliProvider(
            workspace_roots={"owner-1": [self.root]},
            runner=self.runner,
        )
        self.request = ProviderStartRequest(
            user_id="owner-1",
            initiated_by_user_id="member-2",
            workspace_id="workspace-1",
            room_id="room-1",
            agent_id="agent-1",
            instruction="Inspect the current project and report its structure.",
            working_directory=str(self.root),
        )

    def tearDown(self):
        self.temp.cleanup()

    def test_start_uses_read_only_sandbox_and_persists_thread_context(self):
        result = self.provider.start_session(self.request)
        args, kwargs = self.runner.calls[0]

        self.assertEqual(result.session_id, THREAD_ID)
        self.assertEqual(result.output, "Task completed.")
        self.assertEqual(result.status, "completed")
        self.assertEqual(result.metadata["working_directory"], str(self.root.resolve()))
        self.assertIn("--json", args)
        self.assertIn("--sandbox", args)
        self.assertEqual(args[args.index("--sandbox") + 1], "read-only")
        self.assertIn("--ask-for-approval", args)
        self.assertEqual(args[args.index("--ask-for-approval") + 1], "never")
        self.assertNotIn("--yolo", args)
        self.assertNotIn("--dangerously-bypass-approvals-and-sandbox", args)
        self.assertEqual(kwargs["cwd"], str(self.root.resolve()))
        self.assertTrue(kwargs["capture_output"])
        self.assertFalse(kwargs["shell"])

    def test_follow_up_resumes_same_codex_thread_after_provider_recreation(self):
        first = self.provider.start_session(self.request)
        restarted = CodexCliProvider(
            workspace_roots={"owner-1": [self.root]},
            runner=self.runner,
        )
        result = restarted.send_message(
            first.session_id,
            "Now summarize the important files.",
            first.metadata,
        )
        args, kwargs = self.runner.calls[-1]

        self.assertEqual(result.session_id, THREAD_ID)
        self.assertEqual(result.output, "Task completed.")
        self.assertEqual(args[args.index("resume") + 1], THREAD_ID)
        self.assertEqual(kwargs["cwd"], str(self.root.resolve()))
        self.assertEqual(args[args.index("--sandbox") + 1], "read-only")

    def test_workspace_write_requires_explicit_provider_configuration(self):
        writable = CodexCliProvider(
            workspace_roots={"owner-1": [self.root]},
            allow_workspace_write=True,
            runner=self.runner,
        )
        writable.start_session(self.request)
        args, _ = self.runner.calls[-1]
        self.assertEqual(args[args.index("--sandbox") + 1], "workspace-write")

    def test_rejects_path_outside_the_owner_workspace_allowlist(self):
        outside = Path(self.temp.name) / "outside"
        outside.mkdir()
        (outside / ".git").mkdir()
        request = ProviderStartRequest(
            user_id="owner-1",
            initiated_by_user_id="owner-1",
            workspace_id="workspace-1",
            room_id="room-1",
            agent_id="agent-1",
            instruction="Inspect.",
            working_directory=str(outside),
        )
        with self.assertRaises(PermissionError):
            self.provider.start_session(request)
        self.assertEqual(self.runner.calls, [])

    def test_rejects_non_git_workspace_before_calling_cli(self):
        no_git = Path(self.temp.name) / "not-a-repository"
        no_git.mkdir()
        no_git_provider = CodexCliProvider(
            workspace_roots={"owner-1": [no_git]},
            runner=self.runner,
        )
        request = ProviderStartRequest(
            user_id="owner-1",
            initiated_by_user_id="owner-1",
            workspace_id="workspace-1",
            room_id="room-1",
            agent_id="agent-1",
            instruction="Inspect.",
            working_directory=str(no_git),
        )
        with self.assertRaises(ValueError):
            no_git_provider.start_session(request)
        self.assertEqual(self.runner.calls, [])

    def test_nonzero_exit_does_not_return_a_successful_provider_result(self):
        failed = CodexCliProvider(
            workspace_roots={"owner-1": [self.root]},
            runner=FakeCodexRunner(returncode=9),
        )
        with self.assertRaises(RuntimeError):
            failed.start_session(self.request)

    def test_rejects_timeout_configuration_outside_safe_bounds(self):
        with self.assertRaises(ValueError):
            CodexCliProvider(
                workspace_roots={"owner-1": [self.root]},
                timeout_seconds=0,
                runner=self.runner,
            )

    def test_multi_account_provider_requires_separate_codex_homes(self):
        second_root = Path(self.temp.name) / "second-workspace"
        second_root.mkdir()
        (second_root / ".git").mkdir()
        with self.assertRaises(ValueError):
            CodexCliProvider(
                workspace_roots={
                    "owner-1": [self.root],
                    "owner-2": [second_root],
                },
                runner=self.runner,
            )

    def test_owner_specific_codex_home_is_passed_to_the_child_process(self):
        codex_home = Path(self.temp.name) / "owner-codex-home"
        codex_home.mkdir()
        isolated = CodexCliProvider(
            workspace_roots={"owner-1": [self.root]},
            codex_home_by_owner={"owner-1": codex_home},
            runner=self.runner,
        )
        isolated.start_session(self.request)
        _, kwargs = self.runner.calls[-1]
        self.assertEqual(kwargs["env"]["CODEX_HOME"], str(codex_home.resolve()))

    def test_rejects_follow_up_when_session_context_is_missing(self):
        with self.assertRaises(ValueError):
            self.provider.send_message(THREAD_ID, "Continue", None)


if __name__ == "__main__":
    unittest.main()
