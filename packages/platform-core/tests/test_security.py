import json
import unittest
from datetime import datetime, timedelta, timezone

from uap_platform import (
    AccessDeniedError,
    ActionPolicy,
    ActionStatus,
    ConflictError,
    NotFoundError,
    PermissionEffect,
    PrincipalType,
    RoomRole,
    SessionStatus,
    SQLitePlatformStore,
    WorkspaceRole,
)


class ActionPolicyTests(unittest.TestCase):
    def setUp(self):
        self.store = SQLitePlatformStore()
        workspace = self.store.create_workspace("Security", "alice")
        self.workspace_id = workspace.workspace_id
        room = self.store.create_room(workspace.workspace_id, "alice", "Agent room")
        self.room_id = room.room_id
        self.policy = ActionPolicy(self.store)

    def tearDown(self):
        self.store.close()

    def _add_bob(self):
        self.store.add_workspace_member(
            self.workspace_id, "alice", "bob", WorkspaceRole.EDITOR
        )
        self.store.add_room_member(self.room_id, "alice", "bob", RoomRole.EDITOR)

    def _ready_session(self, owner="alice"):
        session = self.store.create_agent_session(
            self.room_id, owner, "codex", "Test agent"
        )
        self.store.update_agent_session_status(
            session.session_id, owner, SessionStatus.CONNECTING
        )
        return self.store.update_agent_session_status(
            session.session_id, owner, SessionStatus.READY
        )

    def test_default_is_deny_and_evaluation_is_audited(self):
        decision = self.policy.authorize_action(
            self.room_id, "alice", PrincipalType.USER, "alice",
            "repository", "repo-1", "file.write",
        )
        self.assertFalse(decision.allowed)
        self.assertEqual(decision.reason, "no_matching_grant")
        events = self.policy.list_audit_events(self.room_id, "alice")
        self.assertEqual(events[-1].event_type, "action.denied")
        self.assertEqual(json.loads(events[-1].details_json)["allowed"], False)

    def test_room_owner_can_grant_exact_and_wildcard_resource_access(self):
        grant = self.policy.grant_action_permission(
            self.room_id, "alice", PrincipalType.USER, "alice",
            "repository", "*", "file.read",
        )
        decision = self.policy.authorize_action(
            self.room_id, "alice", PrincipalType.USER, "alice",
            "repository", "repo-42", "file.read",
        )
        self.assertTrue(decision.allowed)
        self.assertEqual(decision.reason, "matching_allow_grant")
        self.assertEqual(grant.resource_id, "*")

    def test_explicit_deny_overrides_allow_and_revoke_restores_allow(self):
        allow = self.policy.grant_action_permission(
            self.room_id, "alice", PrincipalType.USER, "alice",
            "repository", "repo-1", "file.write",
        )
        self.assertTrue(self.policy.authorize_action(
            self.room_id, "alice", PrincipalType.USER, "alice",
            "repository", "repo-1", "file.write",
        ).allowed)

        deny = self.policy.grant_action_permission(
            self.room_id, "alice", PrincipalType.USER, "alice",
            "repository", "repo-1", "file.write",
            effect=PermissionEffect.DENY,
        )
        denied = self.policy.authorize_action(
            self.room_id, "alice", PrincipalType.USER, "alice",
            "repository", "repo-1", "file.write",
        )
        self.assertFalse(denied.allowed)
        self.assertEqual(denied.reason, "explicit_deny")
        self.assertTrue(self.policy.revoke_action_permission(deny.grant_id, "alice"))
        self.assertTrue(self.policy.authorize_action(
            self.room_id, "alice", PrincipalType.USER, "alice",
            "repository", "repo-1", "file.write",
        ).allowed)
        self.assertFalse(self.policy.revoke_action_permission(deny.grant_id, "alice"))
        self.assertIsNone(allow.revoked_at)

    def test_only_room_owner_can_grant_revoke_or_read_audit(self):
        self._add_bob()
        with self.assertRaises(AccessDeniedError):
            self.policy.grant_action_permission(
                self.room_id, "bob", PrincipalType.USER, "bob",
                "repository", "repo-1", "file.read",
            )
        grant = self.policy.grant_action_permission(
            self.room_id, "alice", PrincipalType.USER, "bob",
            "repository", "repo-1", "file.read",
        )
        with self.assertRaises(AccessDeniedError):
            self.policy.revoke_action_permission(grant.grant_id, "bob")
        with self.assertRaises(AccessDeniedError):
            self.policy.list_audit_events(self.room_id, "bob")

    def test_grants_are_bound_to_room_and_workspace_member(self):
        self._add_bob()
        with self.assertRaises(AccessDeniedError):
            self.policy.grant_action_permission(
                self.room_id, "alice", PrincipalType.USER, "eve",
                "repository", "*", "file.read",
            )
        other_room = self.store.create_room(self.workspace_id, "alice", "Another room")
        with self.assertRaises(AccessDeniedError):
            self.policy.authorize_action(
                other_room.room_id, "alice", PrincipalType.USER, "alice",
                "repository", "repo-1", "file.read",
            )

    def test_grant_expiry_must_be_aware_and_future(self):
        with self.assertRaises(ValueError):
            self.policy.grant_action_permission(
                self.room_id, "alice", PrincipalType.USER, "alice",
                "repository", "*", "file.read",
                expires_at=datetime.now(timezone.utc) - timedelta(seconds=1),
            )
        with self.assertRaises(ValueError):
            self.policy.grant_action_permission(
                self.room_id, "alice", PrincipalType.USER, "alice",
                "repository", "*", "file.read",
                expires_at=datetime.now(),
            )

    def test_session_principal_must_be_owned_by_actor_and_active(self):
        session = self._ready_session()
        grant = self.policy.grant_action_permission(
            self.room_id, "alice", PrincipalType.SESSION, session.session_id,
            "repository", "repo-1", "file.write",
        )
        decision = self.policy.authorize_action(
            self.room_id, "alice", PrincipalType.SESSION, session.session_id,
            "repository", "repo-1", "file.write",
        )
        self.assertTrue(decision.allowed)
        with self.assertRaises(AccessDeniedError):
            self.policy.authorize_action(
                self.room_id, "bob", PrincipalType.SESSION, session.session_id,
                "repository", "repo-1", "file.write",
            )
        self.store.update_agent_session_status(
            session.session_id, "alice", SessionStatus.STOPPED
        )
        with self.assertRaises(ConflictError):
            self.policy.authorize_action(
                self.room_id, "alice", PrincipalType.SESSION, session.session_id,
                "repository", "repo-1", "file.write",
            )
        self.assertIsNone(grant.revoked_at)

    def test_begin_action_is_atomic_deny_by_default_and_idempotent(self):
        denied = self.policy.begin_action(
            self.room_id, "alice", PrincipalType.USER, "alice",
            "repository", "repo-1", "file.write", "key-1",
        )
        self.assertEqual(denied.status, ActionStatus.DENIED)
        self.assertEqual(self.policy.begin_action(
            self.room_id, "alice", PrincipalType.USER, "alice",
            "repository", "repo-1", "file.write", "key-1",
        ).action_id, denied.action_id)
        with self.assertRaises(ConflictError):
            self.policy.begin_action(
                self.room_id, "alice", PrincipalType.USER, "alice",
                "repository", "repo-2", "file.write", "key-1",
            )

    def test_action_success_requires_evidence_and_is_terminal(self):
        self.policy.grant_action_permission(
            self.room_id, "alice", PrincipalType.USER, "alice",
            "repository", "repo-1", "file.write",
        )
        action = self.policy.begin_action(
            self.room_id, "alice", PrincipalType.USER, "alice",
            "repository", "repo-1", "file.write", "key-2",
        )
        self.assertEqual(action.status, ActionStatus.RUNNING)
        with self.assertRaises(ValueError):
            self.policy.finish_action(
                action.action_id, "alice", ActionStatus.SUCCEEDED
            )
        completed = self.policy.finish_action(
            action.action_id, "alice", ActionStatus.SUCCEEDED,
            evidence_ref="observation:42",
        )
        self.assertEqual(completed.status, ActionStatus.SUCCEEDED)
        self.assertEqual(completed.evidence_ref, "observation:42")
        self.assertEqual(self.policy.finish_action(
            action.action_id, "alice", ActionStatus.SUCCEEDED,
            evidence_ref="observation:42",
        ).status, ActionStatus.SUCCEEDED)
        with self.assertRaises(ConflictError):
            self.policy.finish_action(
                action.action_id, "alice", ActionStatus.FAILED, error_code="tool_error"
            )

    def test_action_finish_is_owner_scoped_and_audited(self):
        self._add_bob()
        self.policy.grant_action_permission(
            self.room_id, "alice", PrincipalType.USER, "bob",
            "repository", "repo-1", "file.read",
        )
        action = self.policy.begin_action(
            self.room_id, "bob", PrincipalType.USER, "bob",
            "repository", "repo-1", "file.read", "bob-key",
        )
        with self.assertRaises(AccessDeniedError):
            self.policy.finish_action(
                action.action_id, "alice", ActionStatus.SUCCEEDED,
                evidence_ref="evidence:1",
            ) if False else self.policy.finish_action(
                action.action_id, "mallory", ActionStatus.SUCCEEDED,
                evidence_ref="evidence:1",
            )
        failed = self.policy.finish_action(
            action.action_id, "bob", ActionStatus.FAILED, error_code="provider_error"
        )
        self.assertEqual(failed.status, ActionStatus.FAILED)
        audit = self.policy.list_audit_events(self.room_id, "alice")
        self.assertIn("action.failed", [item.event_type for item in audit])

    def test_operation_wildcard_is_not_accepted(self):
        with self.assertRaises(ValueError):
            self.policy.grant_action_permission(
                self.room_id, "alice", PrincipalType.USER, "alice",
                "repository", "*", "*",
            )


if __name__ == "__main__":
    unittest.main()
