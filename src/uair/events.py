"""Small in-process event bus; persistent and network transports are future work."""

from __future__ import annotations

from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from threading import RLock
from typing import Any
from uuid import uuid4

from uair.models import utc_now


@dataclass(frozen=True)
class RuntimeEvent:
    topic: str
    environment_id: str
    payload: dict[str, Any] = field(default_factory=dict)
    event_id: str = field(default_factory=lambda: str(uuid4()))
    created_at: datetime = field(default_factory=utc_now)


EventHandler = Callable[[RuntimeEvent], None]


class EventBus:
    def __init__(self, history_limit: int = 500) -> None:
        if history_limit < 1:
            raise ValueError("History limit must be at least one.")
        self._history: deque[RuntimeEvent] = deque(maxlen=history_limit)
        self._handlers: dict[str, list[EventHandler]] = {}
        self._lock = RLock()

    def subscribe(self, topic: str, handler: EventHandler) -> None:
        if not topic.strip():
            raise ValueError("Event topic cannot be empty.")
        with self._lock:
            self._handlers.setdefault(topic, []).append(handler)

    def publish(self, event: RuntimeEvent) -> None:
        with self._lock:
            self._history.append(event)
            handlers = tuple(self._handlers.get(event.topic, ()))
        for handler in handlers:
            handler(event)

    def recent(self, limit: int = 50) -> tuple[RuntimeEvent, ...]:
        if limit < 0:
            raise ValueError("Limit cannot be negative.")
        with self._lock:
            return tuple(self._history)[-limit:] if limit else ()
