import tempfile
import unittest
from pathlib import Path

from uair.collaboration import (
    AgentVisibility,
    CollaborationService,
    RoomVisibility,
    TaskStatus,
    WorkspaceRole,
)
from uair.security import AccessDenied


class CollaborationServiceTests(unittest.TestCase):
    def setUp(self):
        self.service = CollaborationService()
        self.workspace = self.service.create_workspace(
            owner_user_id="alice", name="Example Studio"
        )
        self.service.add_workspace_member(
            actor_user_id="alice",
            workspace_id=self.workspace.id,
            user_id="bob",
            role=WorkspaceRole.MEMBER,
        )
        self.room = self.service.create_room(
            actor_user_id="alice",
            workspace_id=self.workspace.id,
            name="Software",
            kind="software",
            visibility=RoomVisibility.PRIVATE,
        )
        self.service.add_room_member(
            actor_user_id="alice",
            room_id=self.room.id,
            user_id="bob",
        )
        self.service.add_workspace_member(
            actor_user_id="alice",
            workspace_id=self.workspace.id,
            user_id="carol",
            role=WorkspaceRole.MEMBER,
        )

    def tearDown(self):
        self.service.close()

    def test_list_workspaces_returns_only_current_users_memberships(self):
        other = self.service.create_workspace(
            owner_user_id="carol",
            name="Carol's private workspace",
        )
        visible = self.service.list_workspaces(actor_user_id="bob")
        self.assertEqual(tuple(item.id for item in visible), (self.workspace.id,))
        self.assertNotIn(other.id, tuple(item.id for item in visible))

    def test_private_room_requires_explicit_membership(self):
        other = self.service.create_workspace(
            owner_user_id="carol", name="Other Studio"
        )
        with self.assertRaises(AccessDenied):
            self.service.get_room(actor_user_id="carol", room_id=self.room.id)
        self.assertEqual(
            self.service.list_rooms(actor_user_id="carol", workspace_id=other.id),
            (),
        )

    def test_workspace_room_creator_becomes_room_manager(self):
        room = self.service.create_room(
            actor_user_id="bob",
            workspace_id=self.workspace.id,
            name="Shared Research",
            kind="research",
            visibility=RoomVisibility.WORKSPACE,
        )
        self.service.add_room_member(
            actor_user_id="bob",
            room_id=room.id,
            user_id="carol",
        )
        self.assertEqual(
            self.service.get_room(actor_user_id="carol", room_id=room.id).name,
            "Shared Research",
        )

    def test_personal_agent_cannot_be_started_by_another_room_member(self):
        agent = self.service.register_agent(
            actor_user_id="alice",
            workspace_id=self.workspace.id,
            name="Alice Codex",
            provider_id="codex-cli",
            visibility=AgentVisibility.PERSONAL,
        )
        self.service.attach_agent_to_room(
            actor_user_id="alice", room_id=self.room.id, agent_id=agent.id
        )
        with self.assertRaises(AccessDenied):
            self.service.create_session(
                actor_user_id="bob", agent_id=agent.id, room_id=self.room.id
            )

    def test_room_agent_listing_hides_other_users_personal_agents(self):
        personal = self.service.register_agent(
            actor_user_id="alice",
            workspace_id=self.workspace.id,
            name="Private Codex",
            provider_id="codex-cli",
            visibility=AgentVisibility.PERSONAL,
        )
        shared = self.service.register_agent(
            actor_user_id="alice",
            workspace_id=self.workspace.id,
            name="Team Agent",
            provider_id="gemini-cli",
            visibility=AgentVisibility.SHARED,
            shared_execution=False,
        )
        for agent in (personal, shared):
            self.service.attach_agent_to_room(
                actor_user_id="alice", room_id=self.room.id, agent_id=agent.id
            )
        self.assertEqual(
            tuple(agent.id for agent in self.service.list_agents(
                actor_user_id="bob", room_id=self.room.id
            )),
            (shared.id,),
        )
        self.assertEqual(
            tuple(agent.id for agent in self.service.list_agents(
                actor_user_id="alice", room_id=self.room.id
            )),
            (personal.id, shared.id),
        )

    def test_non_owner_cannot_assign_shared_agent_without_execution_consent(self):
        agent = self.service.register_agent(
            actor_user_id="alice",
            workspace_id=self.workspace.id,
            name="Shared but not executable",
            provider_id="codex-cli",
            visibility=AgentVisibility.SHARED,
            shared_execution=False,
        )
        self.service.attach_agent_to_room(
            actor_user_id="alice", room_id=self.room.id, agent_id=agent.id
        )
        with self.assertRaises(AccessDenied):
            self.service.create_task(
                actor_user_id="bob",
                room_id=self.room.id,
                title="Should not be assignable",
                assigned_agent_id=agent.id,
            )

    def test_shared_agent_requires_explicit_shared_execution_consent(self):
        agent = self.service.register_agent(
            actor_user_id="alice",
            workspace_id=self.workspace.id,
            name="Team Gemini",
            provider_id="gemini-cli",
            visibility=AgentVisibility.SHARED,
            shared_execution=False,
        )
        self.service.attach_agent_to_room(
            actor_user_id="alice", room_id=self.room.id, agent_id=agent.id
        )
        with self.assertRaises(AccessDenied):
            self.service.create_session(
                actor_user_id="bob", agent_id=agent.id, room_id=self.room.id
            )
        session = self.service.create_session(
            actor_user_id="alice", agent_id=agent.id, room_id=self.room.id
        )
        self.assertEqual(session.account_owner_user_id, "alice")

    def test_task_lifecycle_publishes_room_scoped_events(self):
        task = self.service.create_task(
            actor_user_id="alice",
            room_id=self.room.id,
            title="Event task",
        )
        self.service.update_task_status(
            actor_user_id="bob",
            task_id=task.id,
            status=TaskStatus.IN_PROGRESS,
        )
        events = [
            event for event in self.service.events.recent()
            if event.payload.get("task_id") == task.id
        ]
        self.assertEqual(
            [event.payload["event_type"] for event in events],
            ["task.created", "task.updated"],
        )
        self.assertTrue(all(event.payload["room_id"] == self.room.id for event in events))
        self.assertEqual(events[-1].payload["status"], "in_progress")

    def test_room_agent_assignment_and_task_lifecycle(self):
        agent = self.service.register_agent(
            actor_user_id="alice",
            workspace_id=self.workspace.id,
            name="Team Builder",
            provider_id="codex-cli",
            visibility=AgentVisibility.SHARED,
            shared_execution=True,
        )
        self.service.attach_agent_to_room(
            actor_user_id="alice", room_id=self.room.id, agent_id=agent.id
        )
        task = self.service.create_task(
            actor_user_id="bob",
            room_id=self.room.id,
            title="Build the API",
            description="Implement the first endpoint.",
            assigned_agent_id=agent.id,
        )
        updated = self.service.update_task_status(
            actor_user_id="bob",
            task_id=task.id,
            status=TaskStatus.IN_PROGRESS,
        )
        self.assertEqual(updated.status, TaskStatus.IN_PROGRESS)

        done = self.service.update_task_status(
            actor_user_id="bob",
            task_id=task.id,
            status=TaskStatus.DONE,
        )
        self.assertEqual(done.status, TaskStatus.DONE)
        with self.assertRaises(ValueError):
            self.service.update_task_status(
                actor_user_id="bob",
                task_id=task.id,
                status=TaskStatus.TODO,
            )

    def test_agent_must_be_attached_to_target_room(self):
        agent = self.service.register_agent(
            actor_user_id="alice",
            workspace_id=self.workspace.id,
            name="Unassigned",
            provider_id="codex-cli",
            visibility=AgentVisibility.SHARED,
            shared_execution=True,
        )
        with self.assertRaises(ValueError):
            self.service.create_task(
                actor_user_id="alice",
                room_id=self.room.id,
                title="Task",
                assigned_agent_id=agent.id,
            )

    def test_workspace_agent_limit_defaults_to_fifty(self):
        for index in range(50):
            self.service.register_agent(
                actor_user_id="alice",
                workspace_id=self.workspace.id,
                name=f"Agent {index}",
                provider_id="codex-cli",
                visibility=AgentVisibility.PERSONAL,
            )
        with self.assertRaises(ValueError):
            self.service.register_agent(
                actor_user_id="alice",
                workspace_id=self.workspace.id,
                name="Agent 51",
                provider_id="codex-cli",
                visibility=AgentVisibility.PERSONAL,
            )

    def test_admin_cannot_promote_another_member_to_admin(self):
        self.service.add_workspace_member(
            actor_user_id="alice",
            workspace_id=self.workspace.id,
            user_id="admin",
            role=WorkspaceRole.ADMIN,
        )
        with self.assertRaises(AccessDenied):
            self.service.add_workspace_member(
                actor_user_id="admin",
                workspace_id=self.workspace.id,
                user_id="bob",
                role=WorkspaceRole.ADMIN,
            )

    def test_workspace_owner_role_cannot_be_changed_through_member_invites(self):
        with self.assertRaises(ValueError):
            self.service.add_workspace_member(
                actor_user_id="alice",
                workspace_id=self.workspace.id,
                user_id="alice",
                role=WorkspaceRole.ADMIN,
            )

    def test_database_persists_workspace_members_rooms_and_agents(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "workspace.sqlite3"
            first = CollaborationService(path)
            workspace = first.create_workspace(
                owner_user_id="owner", name="Persistent"
            )
            room = first.create_room(
                actor_user_id="owner",
                workspace_id=workspace.id,
                name="Research",
                kind="research",
            )
            agent = first.register_agent(
                actor_user_id="owner",
                workspace_id=workspace.id,
                name="Research Agent",
                provider_id="claude-code",
                visibility=AgentVisibility.PERSONAL,
            )
            first.attach_agent_to_room(
                actor_user_id="owner", room_id=room.id, agent_id=agent.id
            )
            first.close()

            second = CollaborationService(path)
            try:
                self.assertEqual(
                    second.get_workspace(
                        actor_user_id="owner", workspace_id=workspace.id
                    ).name,
                    "Persistent",
                )
                self.assertEqual(
                    second.list_rooms(
                        actor_user_id="owner", workspace_id=workspace.id
                    )[0].name,
                    "Research",
                )
            finally:
                second.close()


if __name__ == "__main__":
    unittest.main()
