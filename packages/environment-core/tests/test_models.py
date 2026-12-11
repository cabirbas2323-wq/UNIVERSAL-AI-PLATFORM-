import unittest
from datetime import datetime, timezone

from uap_environment.coordinates import CoordinateFrame, CoordinateSpace, Rect
from uap_environment.models import (
    ActionExecutionResult,
    ActionStatus,
    ElementSnapshot,
    EnvironmentObservation,
    Evidence,
    EvidenceSource,
)


class EnvironmentModelTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime.now(timezone.utc)

    def test_succeeded_action_requires_verification_evidence(self):
        with self.assertRaisesRegex(ValueError, "verification evidence"):
            ActionExecutionResult(
                action_id="click-1",
                environment_id="browser-1",
                status=ActionStatus.SUCCEEDED,
                started_at=self.now,
                completed_at=self.now,
            )

    def test_final_action_result_requires_completion_timestamp(self):
        with self.assertRaisesRegex(ValueError, "completed_at"):
            ActionExecutionResult(
                action_id="click-pending",
                environment_id="browser-1",
                status=ActionStatus.UNVERIFIED,
                started_at=self.now,
                completed_at=None,
            )

    def test_unverified_action_can_be_reported_without_claiming_success(self):
        result = ActionExecutionResult(
            action_id="click-2",
            environment_id="browser-1",
            status=ActionStatus.UNVERIFIED,
            started_at=self.now,
            completed_at=self.now,
        )
        self.assertEqual(result.status, ActionStatus.UNVERIFIED)

    def test_succeeded_action_accepts_evidence(self):
        evidence = Evidence(EvidenceSource.STRUCTURAL, "Target element is now selected")
        result = ActionExecutionResult(
            action_id="click-3",
            environment_id="browser-1",
            status=ActionStatus.SUCCEEDED,
            started_at=self.now,
            completed_at=self.now,
            verification_evidence=(evidence,),
        )
        self.assertEqual(len(result.verification_evidence), 1)

    def test_observation_rejects_element_with_unknown_frame(self):
        element = ElementSnapshot(
            element_id="search",
            role="textbox",
            bounds=Rect(1, 2, 30, 10),
            frame_id="missing-frame",
        )
        with self.assertRaisesRegex(ValueError, "unknown frame"):
            EnvironmentObservation(
                observation_id="obs-1",
                environment_id="browser-1",
                adapter_id="playwright",
                captured_at=self.now,
                elements=(element,),
            )

    def test_observation_accepts_elements_in_declared_frame(self):
        frame = CoordinateFrame("viewport", CoordinateSpace.VIEWPORT, 800, 600)
        element = ElementSnapshot(
            element_id="search",
            role="textbox",
            bounds=Rect(10, 20, 200, 32),
            frame_id="viewport",
            visible=True,
        )
        observation = EnvironmentObservation(
            observation_id="obs-2",
            environment_id="browser-1",
            adapter_id="playwright",
            captured_at=self.now,
            frames=(frame,),
            elements=(element,),
        )
        self.assertEqual(observation.elements[0].element_id, "search")

    def test_naive_datetimes_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "timezone-aware"):
            Evidence(EvidenceSource.API, "response received", captured_at=datetime(2026, 1, 1))

    def test_completion_cannot_precede_start(self):
        with self.assertRaisesRegex(ValueError, "earlier"):
            ActionExecutionResult(
                action_id="action-4",
                environment_id="desktop-1",
                status=ActionStatus.FAILED,
                started_at=self.now,
                completed_at=datetime(2020, 1, 1, tzinfo=timezone.utc),
            )


if __name__ == "__main__":
    unittest.main()
