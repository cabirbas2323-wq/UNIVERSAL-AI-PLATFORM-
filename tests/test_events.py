import unittest

from uair.events import EventBus, RuntimeEvent


class EventBusTests(unittest.TestCase):
    def test_publish_notifies_subscriber_and_keeps_history(self):
        bus = EventBus(history_limit=2)
        received = []
        bus.subscribe("environment.changed", received.append)

        first = RuntimeEvent("environment.changed", "demo", {"version": 1})
        second = RuntimeEvent("environment.changed", "demo", {"version": 2})
        third = RuntimeEvent("environment.changed", "demo", {"version": 3})
        bus.publish(first)
        bus.publish(second)
        bus.publish(third)

        self.assertEqual(received, [first, second, third])
        self.assertEqual(bus.recent(), (second, third))

    def test_zero_limit_returns_empty_history(self):
        bus = EventBus()
        bus.publish(RuntimeEvent("tick", "demo"))
        self.assertEqual(bus.recent(0), ())

    def test_unsubscribe_stops_future_notifications(self):
        bus = EventBus()
        received = []
        handler = received.append
        bus.subscribe("task.changed", handler)
        self.assertTrue(bus.unsubscribe("task.changed", handler))
        bus.publish(RuntimeEvent("task.changed", "collaboration", {"status": "done"}))
        self.assertEqual(received, [])
        self.assertFalse(bus.unsubscribe("task.changed", handler))

    def test_negative_history_query_is_rejected(self):
        bus = EventBus()
        with self.assertRaises(ValueError):
            bus.recent(-1)


if __name__ == "__main__":
    unittest.main()
