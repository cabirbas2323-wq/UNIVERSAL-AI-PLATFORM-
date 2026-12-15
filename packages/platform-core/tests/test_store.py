import tempfile
import unittest
from pathlib import Path

from uap_platform import (
    AccessDeniedError,
    ConflictError,
    InvalidTransitionError,
    NotFoundError,
    RoomRole,
    SQLitePlatformStore,
    SessionStatus,
    WorkspaceRole,
)


class SQLitePlatformStoreTests(unittest.TestCase):
    def setUp(self):
        self.store = SQLitePlatformStore()
        self.workspace = self.store.create_workspace("Project Alpha", "alice")
        self.room = self.store.create_room(
            self.workspace.workspace_id, "alice", "Frontend", template_id="software-dev"
        )

    def tearDown(self):
        self.store.close()

    def test_workspace_creator_is_room_owner(self):
        room = self.store.get_room(self.room.room_id, "alice")
        self.assertEqual(room.owner_user_id, "alice")
        self.assertEqual(room.template_id, "software-dev")

    def test_workspace_editor_can_create_room_but_viewer_cannot(self):
        self.store.add_workspace_member(self.workspace.workspace_id, "alice", "bob", WorkspaceRole.EDITOR)
        self.store.add_workspace_member(self.workspace.workspace_id, "alice", "carol", WorkspaceRole.VIEWER)
        editor_room = self.store.create_room(self.workspace.workspace_id, "bob", "Backend")
        self.assertEqual(editor_room.owner_user_id, "bob")
        with self.assertRaises(AccessDeniedError):
            self.store.create_room(self.workspace.workspace_id, "carol", "Private room")

    def test_only_workspace_owner_can_add_workspace_members(self):
        self.store.add_workspace_member(self.workspace.workspace_id, "alice", "bob", WorkspaceRole.EDITOR)
        with self.assertRaises(AccessDeniedError):
            self.store.add_workspace_member(self.workspace.workspace_id, "bob", "mallory", WorkspaceRole.VIEWER)
        with self.assertRaises(ValueError):
            self.store.add_workspace_member(self.workspace.workspace_id, "alice", "alice", WorkspaceRole.EDITOR)

    def test_room_owner_controls_membership_and_room_members_must_belong_to_workspace(self):
        self.store.add_workspace_member(self.workspace.workspace_id, "alice", "bob", WorkspaceRole.EDITOR)
        self.store.add_room_member(self.room.room_id, "alice", "bob", RoomRole.EDITOR)
        self.assertEqual(self.store.get_room(self.room.room_id, "bob").room_id, self.room.room_id)
        with self.assertRaises(AccessDeniedError):
            self.store.add_room_member(self.room.room_id, "bob", "mallory", RoomRole.VIEWER)
        with self.assertRaises(AccessDeniedError):
            self.store.add_room_member(self.room.room_id, "alice", "eve", RoomRole.VIEWER)

    def test_non_member_cannot_read_room_or_create_session(self):
        with self.assertRaises(AccessDeniedError):
            self.store.get_room(self.room.room_id, "mallory")
        with self.assertRaises(AccessDeniedError):
            self.store.create_agent_session(self.room.room_id, "mallory", "codex", "Agent")

    def test_viewer_can_read_room_but_cannot_create_agent_session(self):
        self.store.add_workspace_member(self.workspace.workspace_id, "alice", "carol", WorkspaceRole.VIEWER)
        self.store.add_room_member(self.room.room_id, "alice", "carol", RoomRole.VIEWER)
        self.assertEqual(self.store.get_room(self.room.room_id, "carol").room_id, self.room.room_id)
        with self.assertRaises(AccessDeniedError):
            self.store.create_agent_session(self.room.room_id, "carol", "claude", "Read only")

    def test_multiple_sessions_are_independent_and_start_private_by_default(self):
        first = self.store.create_agent_session(self.room.room_id, "alice", "codex", "Frontend coder")
        second = self.store.create_agent_session(self.room.room_id, "alice", "claude", "Code reviewer")
        self.assertNotEqual(first.session_id, second.session_id)
        self.assertEqual(first.status, SessionStatus.CREATED)
        self.assertFalse(first.messaging_enabled)
        self.assertEqual(len(self.store.list_room_sessions(self.room.room_id, "alice")), 2)
        with self.assertRaises(AccessDeniedError):
            self.store.get_agent_session(first.session_id, "bob")

    def test_session_state_machine_rejects_invalid_transitions(self):
        session = self.store.create_agent_session(self.room.room_id, "alice", "codex", "Coder")
        with self.assertRaises(InvalidTransitionError):
            self.store.update_agent_session_status(session.session_id, "alice", SessionStatus.READY)
        session = self.store.update_agent_session_status(session.session_id, "alice", SessionStatus.CONNECTING)
        session = self.store.update_agent_session_status(session.session_id, "alice", SessionStatus.READY)
        session = self.store.update_agent_session_status(session.session_id, "alice", SessionStatus.BUSY)
        self.assertEqual(session.status, SessionStatus.BUSY)

    def test_room_owner_can_stop_another_members_session_but_editor_cannot(self):
        self.store.add_workspace_member(self.workspace.workspace_id, "alice", "bob", WorkspaceRole.EDITOR)
        self.store.add_room_member(self.room.room_id, "alice", "bob", RoomRole.EDITOR)
        alice_session = self.store.create_agent_session(self.room.room_id, "alice", "codex", "Alice agent")
        bob_session = self.store.create_agent_session(self.room.room_id, "bob", "gemini", "Bob worker")
        with self.assertRaises(AccessDeniedError):
            self.store.update_agent_session_status(alice_session.session_id, "bob", SessionStatus.STOPPED)
        with self.assertRaises(AccessDeniedError):
            self.store.update_agent_session_status(bob_session.session_id, "alice", SessionStatus.CONNECTING)
        self.store.update_agent_session_status(bob_session.session_id, "bob", SessionStatus.CONNECTING)
        self.store.update_agent_session_status(bob_session.session_id, "bob", SessionStatus.READY)
        stopped = self.store.update_agent_session_status(bob_session.session_id, "alice", SessionStatus.STOPPED)
        self.assertEqual(stopped.status, SessionStatus.STOPPED)

    def _ready_session(self, owner, label):
        session = self.store.create_agent_session(self.room.room_id, owner, "codex", label)
        self.store.update_agent_session_status(session.session_id, owner, SessionStatus.CONNECTING)
        return self.store.update_agent_session_status(session.session_id, owner, SessionStatus.READY)

    def test_messages_are_disabled_until_both_sessions_opt_in(self):
        self.store.add_workspace_member(self.workspace.workspace_id, "alice", "bob", WorkspaceRole.EDITOR)
        self.store.add_room_member(self.room.room_id, "alice", "bob", RoomRole.EDITOR)
        sender = self._ready_session("alice", "Sender")
        recipient = self._ready_session("bob", "Recipient")
        with self.assertRaises(AccessDeniedError):
            self.store.send_agent_message(sender.session_id, recipient.session_id, "alice", "Please review this.")
        self.store.set_agent_messaging(sender.session_id, "alice", True)
        with self.assertRaises(AccessDeniedError):
            self.store.send_agent_message(sender.session_id, recipient.session_id, "alice", "Please review this.")
        self.store.set_agent_messaging(recipient.session_id, "bob", True)
        message = self.store.send_agent_message(sender.session_id, recipient.session_id, "alice", "Please review this.")
        self.assertEqual(message.body, "Please review this.")
        self.assertEqual(self.store.list_agent_messages(recipient.session_id, "bob"), (message,))

    def test_messages_cannot_cross_rooms_or_be_sent_by_another_user(self):
        other_room = self.store.create_room(self.workspace.workspace_id, "alice", "Backend")
        sender = self._ready_session("alice", "Sender")
        recipient = self.store.create_agent_session(other_room.room_id, "alice", "claude", "Other room")
        self.store.update_agent_session_status(recipient.session_id, "alice", SessionStatus.CONNECTING)
        self.store.update_agent_session_status(recipient.session_id, "alice", SessionStatus.READY)
        self.store.set_agent_messaging(sender.session_id, "alice", True)
        self.store.set_agent_messaging(recipient.session_id, "alice", True)
        with self.assertRaises(AccessDeniedError):
            self.store.send_agent_message(sender.session_id, recipient.session_id, "alice", "Cross-room")
        with self.assertRaises(AccessDeniedError):
            self.store.send_agent_message(sender.session_id, recipient.session_id, "mallory", "Impersonated")

    def test_message_history_is_private_to_each_session_owner(self):
        self.store.add_workspace_member(self.workspace.workspace_id, "alice", "bob", WorkspaceRole.EDITOR)
        self.store.add_room_member(self.room.room_id, "alice", "bob", RoomRole.EDITOR)
        sender = self._ready_session("alice", "Sender")
        recipient = self._ready_session("bob", "Recipient")
        self.store.set_agent_messaging(sender.session_id, "alice", True)
        self.store.set_agent_messaging(recipient.session_id, "bob", True)
        self.store.send_agent_message(sender.session_id, recipient.session_id, "alice", "Shared result")
        with self.assertRaises(AccessDeniedError):
            self.store.list_agent_messages(recipient.session_id, "alice")
        self.assertEqual(self.store.list_agent_messages(sender.session_id, "alice")[0].body, "Shared result")
        self.assertEqual(self.store.list_agent_messages(recipient.session_id, "bob")[0].body, "Shared result")

    def test_failed_or_stopped_session_loses_messaging_consent(self):
        session = self._ready_session("alice", "Worker")
        self.store.set_agent_messaging(session.session_id, "alice", True)
        stopped = self.store.update_agent_session_status(session.session_id, "alice", SessionStatus.STOPPED)
        self.assertFalse(stopped.messaging_enabled)
        with self.assertRaises(ConflictError):
            self.store.set_agent_messaging(session.session_id, "alice", True)

    def test_provider_and_message_input_validation(self):
        with self.assertRaises(ValueError):
            self.store.create_agent_session(self.room.room_id, "alice", "Bad Provider!", "Agent")
        session = self._ready_session("alice", "Sender")
        self.store.set_agent_messaging(session.session_id, "alice", True)
        with self.assertRaises(ValueError):
            self.store.send_agent_message(session.session_id, session.session_id, "alice", "Self message")
        with self.assertRaises(ValueError):
            self.store.create_agent_session(self.room.room_id, "alice", "codex", "x" * 121)

    def test_persistence_survives_store_reopen(self):
        with tempfile.TemporaryDirectory() as directory:
            db_path = Path(directory) / "platform.sqlite3"
            with SQLitePlatformStore(db_path) as store:
                workspace = store.create_workspace("Persistent", "owner")
                room = store.create_room(workspace.workspace_id, "owner", "Saved room")
                session = store.create_agent_session(room.room_id, "owner", "claude", "Persistent agent")
            with SQLitePlatformStore(db_path) as reopened:
                rooms = reopened.list_rooms(workspace.workspace_id, "owner")
                sessions = reopened.list_room_sessions(room.room_id, "owner")
                self.assertEqual(rooms[0].room_id, room.room_id)
                self.assertEqual(sessions[0].session_id, session.session_id)

    def test_missing_resources_return_not_found(self):
        with self.assertRaises(NotFoundError):
            self.store.get_room("missing-room", "alice")
        with self.assertRaises(NotFoundError):
            self.store.get_agent_session("missing-session", "alice")


if __name__ == "__main__":
    unittest.main()
