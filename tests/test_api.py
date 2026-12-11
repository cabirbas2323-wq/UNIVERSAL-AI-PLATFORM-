import unittest

from fastapi.testclient import TestClient

from uair.api import create_api_app
from uair.collaboration import CollaborationService


def resolve_test_identity(request):
    authorization = request.headers.get("authorization")
    if authorization == "Bearer owner-token":
        return "owner"
    if authorization == "Bearer member-token":
        return "member"
    raise ValueError("Invalid test credential")


class CollaborationApiTests(unittest.TestCase):
    def setUp(self):
        self.store = CollaborationService()
        self.app = create_api_app(self.store, resolve_test_identity)
        self.client = TestClient(self.app)
        self.owner_headers = {"Authorization": "Bearer owner-token"}
        self.member_headers = {"Authorization": "Bearer member-token"}

    def tearDown(self):
        self.client.close()
        self.store.close()

    def test_dashboard_and_workspace_list_require_authenticated_session(self):
        anonymous_dashboard = self.client.get("/dashboard")
        self.assertEqual(anonymous_dashboard.status_code, 401)

        workspace = self.client.post(
            "/v1/workspaces",
            headers=self.owner_headers,
            json={"name": "Dashboard workspace"},
        ).json()
        listed = self.client.get(
            "/v1/workspaces",
            headers=self.owner_headers,
        )
        self.assertEqual(listed.status_code, 200)
        self.assertEqual([item["id"] for item in listed.json()], [workspace["id"]])

        dashboard = self.client.get("/dashboard", headers=self.owner_headers)
        self.assertEqual(dashboard.status_code, 200)
        self.assertIn("Universal AI Platform", dashboard.text)
        self.assertIn("/v1/workspaces", dashboard.text)

    def test_provider_catalog_reports_only_registered_adapters(self):
        response = self.client.get("/v1/providers", headers=self.owner_headers)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"providers": []})

    def test_api_requires_trusted_identity_resolver_result(self):
        response = self.client.post(
            "/v1/workspaces",
            json={"name": "Private"},
        )
        self.assertEqual(response.status_code, 401)

    def test_workspace_room_and_task_flow_uses_authenticated_identity(self):
        workspace_response = self.client.post(
            "/v1/workspaces",
            headers=self.owner_headers,
            json={"name": "Example Team"},
        )
        self.assertEqual(workspace_response.status_code, 201)
        workspace_id = workspace_response.json()["id"]

        member_response = self.client.post(
            f"/v1/workspaces/{workspace_id}/members",
            headers=self.owner_headers,
            json={"user_id": "member", "role": "member"},
        )
        self.assertEqual(member_response.status_code, 201)

        room_response = self.client.post(
            f"/v1/workspaces/{workspace_id}/rooms",
            headers=self.owner_headers,
            json={"name": "Private Room", "kind": "software", "visibility": "private"},
        )
        self.assertEqual(room_response.status_code, 201)
        room_id = room_response.json()["id"]

        denied = self.client.get(
            f"/v1/rooms/{room_id}",
            headers=self.member_headers,
        )
        self.assertEqual(denied.status_code, 403)

        invite = self.client.post(
            f"/v1/rooms/{room_id}/members",
            headers=self.owner_headers,
            json={"user_id": "member", "role": "member"},
        )
        self.assertEqual(invite.status_code, 201)

        visible = self.client.get(
            f"/v1/rooms/{room_id}",
            headers=self.member_headers,
        )
        self.assertEqual(visible.status_code, 200)
        self.assertEqual(visible.json()["name"], "Private Room")

        task = self.client.post(
            f"/v1/rooms/{room_id}/tasks",
            headers=self.member_headers,
            json={"title": "Check API", "description": "Review the route contract."},
        )
        self.assertEqual(task.status_code, 201)
        task_id = task.json()["id"]

        update = self.client.patch(
            f"/v1/tasks/{task_id}",
            headers=self.member_headers,
            json={"status": "in_progress"},
        )
        self.assertEqual(update.status_code, 200)
        self.assertEqual(update.json()["status"], "in_progress")

    def test_room_event_stream_requires_access_and_delivers_live_task_updates(self):
        workspace = self.client.post(
            "/v1/workspaces",
            headers=self.owner_headers,
            json={"name": "Events"},
        ).json()
        room = self.client.post(
            f"/v1/workspaces/{workspace['id']}/rooms",
            headers=self.owner_headers,
            json={"name": "Events room", "kind": "general", "visibility": "private"},
        ).json()

        denied = self.client.get(
            f"/v1/rooms/{room['id']}/events",
            headers=self.member_headers,
        )
        self.assertEqual(denied.status_code, 403)

        with self.client.stream(
            "GET",
            f"/v1/rooms/{room['id']}/events",
            headers=self.owner_headers,
        ) as response:
            self.assertEqual(response.status_code, 200)
            lines = response.iter_lines()
            self.assertEqual(next(lines), ": connected")
            task = self.store.create_task(
                actor_user_id="owner",
                room_id=room["id"],
                title="Live task",
            )
            event_lines = []
            for line in lines:
                if line:
                    event_lines.append(line)
                if len(event_lines) >= 3:
                    break
            self.assertIn("event: task.created", event_lines)
            self.assertIn(f'"task_id":"{task.id}"', event_lines)

    def test_invalid_identity_resolver_configuration_fails_closed(self):
        with self.assertRaises(ValueError):
            create_api_app(self.store, None)


if __name__ == "__main__":
    unittest.main()
