import unittest

from uair.collaboration import CollaborationService, RoomVisibility, WorkspaceRole
from uair.plugins import PluginManifest
from uair.security import AccessDenied


class RoomPluginTests(unittest.TestCase):
    def setUp(self):
        self.service = CollaborationService()
        self.workspace = self.service.create_workspace(
            owner_user_id="owner", name="Team"
        )
        self.service.add_workspace_member(
            actor_user_id="owner",
            workspace_id=self.workspace.id,
            user_id="member",
            role=WorkspaceRole.MEMBER,
        )
        self.room = self.service.create_room(
            actor_user_id="owner",
            workspace_id=self.workspace.id,
            name="Video",
            kind="video",
            visibility=RoomVisibility.PRIVATE,
        )
        self.service.add_room_member(
            actor_user_id="owner", room_id=self.room.id, user_id="member"
        )
        self.manifest = PluginManifest.from_dict({
            "id": "video-renderer",
            "name": "Video Renderer",
            "category": "video_editing",
            "tools": ["render"],
            "required_permissions": ["files.read", "video.render"],
        })

    def tearDown(self):
        self.service.close()

    def test_room_manager_can_attach_and_list_plugin_manifest(self):
        self.service.attach_plugin_to_room(
            actor_user_id="owner",
            room_id=self.room.id,
            manifest=self.manifest,
        )
        installed = self.service.list_room_plugins(
            actor_user_id="member", room_id=self.room.id
        )
        self.assertEqual(installed, (self.manifest,))

    def test_regular_room_member_cannot_enable_plugin_tools(self):
        with self.assertRaises(AccessDenied):
            self.service.attach_plugin_to_room(
                actor_user_id="member",
                room_id=self.room.id,
                manifest=self.manifest,
            )


if __name__ == "__main__":
    unittest.main()
