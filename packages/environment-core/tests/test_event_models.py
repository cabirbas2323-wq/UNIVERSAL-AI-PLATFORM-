import unittest
from datetime import datetime, timezone

from uap_environment.models import EnvironmentEvent


class EnvironmentEventSchemaTests(unittest.TestCase):
    def test_event_defaults_to_schema_version_one(self):
        event = EnvironmentEvent(
            event_id="browser:doc-a:1",
            event_type="dom.node.added",
            occurred_at=datetime.now(timezone.utc),
            payload={"target": {"tag": "button"}},
        )
        self.assertEqual(event.schema_version, 1)
        self.assertIsNone(event.sequence)

    def test_event_keeps_monotonic_sequence_when_provided(self):
        event = EnvironmentEvent(
            event_id="browser:doc-a:12",
            event_type="dom.attribute.changed",
            occurred_at=datetime.now(timezone.utc),
            sequence=12,
            schema_version=1,
        )
        self.assertEqual(event.sequence, 12)

    def test_event_rejects_unknown_schema_version(self):
        with self.assertRaisesRegex(ValueError, "schema_version"):
            EnvironmentEvent(
                event_id="browser:doc-a:1",
                event_type="dom.node.added",
                occurred_at=datetime.now(timezone.utc),
                schema_version=2,
            )

    def test_event_rejects_non_integer_schema_version(self):
        with self.assertRaisesRegex(ValueError, "schema_version"):
            EnvironmentEvent(
                event_id="browser:doc-a:1",
                event_type="dom.node.added",
                occurred_at=datetime.now(timezone.utc),
                schema_version=1.0,
            )

    def test_event_rejects_negative_sequence(self):
        with self.assertRaisesRegex(ValueError, "sequence"):
            EnvironmentEvent(
                event_id="browser:doc-a:1",
                event_type="dom.node.added",
                occurred_at=datetime.now(timezone.utc),
                sequence=-1,
            )

    def test_event_rejects_boolean_sequence(self):
        with self.assertRaisesRegex(ValueError, "sequence"):
            EnvironmentEvent(
                event_id="browser:doc-a:1",
                event_type="dom.node.added",
                occurred_at=datetime.now(timezone.utc),
                sequence=True,
            )


if __name__ == "__main__":
    unittest.main()
