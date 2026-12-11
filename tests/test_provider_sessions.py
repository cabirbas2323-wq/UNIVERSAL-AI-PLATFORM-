import unittest

from uair.collaboration import AgentVisibility, CollaborationService, RoomVisibility, WorkspaceRole
from uair.providers import (
    ProviderRegistry,
    ProviderResult,
    ProviderSessionCoordinator,
)


class FakeProvider:
    provider_id = "fake"

    def __init__(self):
        self.requests = []
        self.messages = []

    def start_session(self, request):
        self.requests.append(request)
        return ProviderResult(session_id="native-1", output="started", status="running")

    def send_message(self, session_id, message, context=None):
        self.messages.append((session_id, message, context))
        return ProviderResult(
            session_id=session_id, output="reply", status="running", metadata=context
        )

    def stop_session(self, session_id, context=None):
        self.stopped = session_id
        self.stopped_context = context

    def resume_session(self, session_id, context=None):
        return ProviderResult(
            session_id=session_id, output="resumed", status="running", metadata=context
        )


class ProviderSessionCoordinatorTests(unittest.TestCase):
    def setUp(self):
        self.store = CollaborationService()
        self.workspace = self.store.create_workspace(
            owner_user_id="owner", name="Team"
        )
        self.store.add_workspace_member(
            actor_user_id="owner",
            workspace_id=self.workspace.id,
            user_id="member",
            role=WorkspaceRole.MEMBER,
        )
        self.room = self.store.create_room(
            actor_user_id="owner",
            workspace_id=self.workspace.id,
            name="Engineering",
            kind="software",
            visibility=RoomVisibility.WORKSPACE,
        )
        self.agent = self.store.register_agent(
            actor_user_id="owner",
            workspace_id=self.workspace.id,
            name="Shared Agent",
            provider_id="fake",
            visibility=AgentVisibility.SHARED,
            shared_execution=True,
        )
        self.store.attach_agent_to_room(
            actor_user_id="owner",
            room_id=self.room.id,
            agent_id=self.agent.id,
        )
        self.registry = ProviderRegistry()
        self.provider = FakeProvider()
        self.registry.register(self.provider)
        self.coordinator = ProviderSessionCoordinator(self.store, self.registry)

    def tearDown(self):
        self.store.close()

    def test_start_routes_to_provider_using_owner_account_and_audits_initiator(self):
        session, provider_result = self.coordinator.start_session(
            actor_user_id="member",
            agent_id=self.agent.id,
            room_id=self.room.id,
            instruction="Review the API",
        )
        self.assertEqual(session.status.value, "running")
        self.assertEqual(session.account_owner_user_id, "owner")
        self.assertEqual(session.started_by_user_id, "member")
        self.assertEqual(provider_result.session_id, "native-1")
        self.assertEqual(self.provider.requests[0].user_id, "owner")
        self.assertEqual(self.provider.requests[0].initiated_by_user_id, "member")

    def test_message_stop_and_resume_use_the_registered_provider(self):
        session, _ = self.coordinator.start_session(
            actor_user_id="owner",
            agent_id=self.agent.id,
            room_id=self.room.id,
            instruction="Start",
        )
        response = self.coordinator.send_message(
            actor_user_id="owner",
            session_id=session.id,
            message="Continue",
        )
        self.assertEqual(response.output, "reply")
        stopped = self.coordinator.stop_session(
            actor_user_id="owner", session_id=session.id
        )
        self.assertEqual(stopped.status.value, "stopped")
        resumed, response = self.coordinator.resume_session(
            actor_user_id="owner", session_id=session.id
        )
        self.assertEqual(resumed.status.value, "running")
        self.assertEqual(response.output, "resumed")

    def test_provider_context_is_persisted_with_owner_identity(self):
        session, _ = self.coordinator.start_session(
            actor_user_id="owner",
            agent_id=self.agent.id,
            room_id=self.room.id,
            instruction="Start",
            working_directory="/srv/workspaces/project",
        )
        self.assertEqual(session.provider_metadata["owner_user_id"], "owner")
        self.assertEqual(
            session.provider_metadata["working_directory"],
            "/srv/workspaces/project",
        )
        response = self.coordinator.send_message(
            actor_user_id="member",
            session_id=session.id,
            message="Continue",
        )
        self.assertEqual(response.output, "reply")
        self.assertEqual(
            self.provider.messages[-1][2]["owner_user_id"],
            "owner",
        )

    def test_shared_initiator_can_control_only_when_explicitly_enabled(self):
        session, _ = self.coordinator.start_session(
            actor_user_id="member",
            agent_id=self.agent.id,
            room_id=self.room.id,
            instruction="Start",
        )
        result = self.coordinator.send_message(
            actor_user_id="member",
            session_id=session.id,
            message="Continue",
        )
        self.assertEqual(result.output, "reply")


if __name__ == "__main__":
    unittest.main()
