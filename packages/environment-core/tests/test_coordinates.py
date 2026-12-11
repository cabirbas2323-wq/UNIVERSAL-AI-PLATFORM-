import unittest

from uap_environment.coordinates import (
    AxisDirection,
    CoordinateFrame,
    CoordinateOrigin,
    CoordinateSpace,
    CoordinateUnit,
    Point2D,
    Rect,
)


class CoordinateFrameTests(unittest.TestCase):
    def test_top_left_frame_applies_scale_and_screen_offset(self):
        frame = CoordinateFrame(
            "browser-viewport",
            CoordinateSpace.VIEWPORT,
            width=800,
            height=600,
            unit=CoordinateUnit.DIP,
            scale_factor=2,
            screen_offset_x=100,
            screen_offset_y=50,
        )
        self.assertEqual(frame.to_screen_point(Point2D(20, 10)), Point2D(140, 70))

    def test_center_origin_maps_signed_coordinates_to_screen(self):
        frame = CoordinateFrame(
            "screen-center",
            CoordinateSpace.SCREEN,
            width=400,
            height=200,
            origin=CoordinateOrigin.CENTER,
        )
        self.assertEqual(frame.to_screen_point(Point2D(-200, -100)), Point2D(0, 0))
        self.assertEqual(frame.to_screen_point(Point2D(0, 0)), Point2D(200, 100))

    def test_axis_directions_are_respected(self):
        frame = CoordinateFrame(
            "inverted",
            CoordinateSpace.WINDOW,
            width=100,
            height=80,
            x_axis=AxisDirection.POSITIVE_LEFT,
            y_axis=AxisDirection.POSITIVE_UP,
        )
        self.assertEqual(frame.to_screen_point(Point2D(10, 5)), Point2D(-10, -5))

    def test_screen_conversion_round_trips(self):
        frame = CoordinateFrame(
            "scaled-window",
            CoordinateSpace.WINDOW,
            width=640,
            height=480,
            origin=CoordinateOrigin.CENTER,
            scale_factor=1.5,
            screen_offset_x=30,
            screen_offset_y=60,
        )
        original = Point2D(-45, 24)
        self.assertEqual(frame.from_screen_point(frame.to_screen_point(original)), original)

    def test_rectangle_is_normalized_for_inverted_axes(self):
        frame = CoordinateFrame(
            "inverted-window",
            CoordinateSpace.WINDOW,
            width=200,
            height=100,
            x_axis=AxisDirection.POSITIVE_LEFT,
            y_axis=AxisDirection.POSITIVE_UP,
        )
        self.assertEqual(frame.to_screen_rect(Rect(10, 5, 20, 10)), Rect(-30, -15, 20, 10))

    def test_world_coordinates_require_an_explicit_projection(self):
        frame = CoordinateFrame(
            "game-world",
            CoordinateSpace.GAME_WORLD,
            width=1000,
            height=1000,
            unit=CoordinateUnit.WORLD,
        )
        with self.assertRaisesRegex(ValueError, "camera/projection"):
            frame.to_screen_point(Point2D(10, 20))

    def test_viewport_without_window_geometry_cannot_claim_screen_coordinates(self):
        frame = CoordinateFrame(
            "browser-viewport",
            CoordinateSpace.VIEWPORT,
            width=1280,
            height=720,
            screen_offset_x=None,
            screen_offset_y=None,
        )
        with self.assertRaisesRegex(ValueError, "screen offset is unknown"):
            frame.to_screen_point(Point2D(100, 50))

    def test_screen_offsets_must_be_both_known_or_both_unknown(self):
        with self.assertRaisesRegex(ValueError, "both be known"):
            CoordinateFrame(
                "invalid-offset",
                CoordinateSpace.VIEWPORT,
                width=800,
                height=600,
                screen_offset_x=100,
                screen_offset_y=None,
            )

    def test_dimensions_must_be_positive(self):
        with self.assertRaises(ValueError):
            CoordinateFrame("bad", CoordinateSpace.SCREEN, width=0, height=10)

    def test_non_finite_coordinates_are_rejected(self):
        with self.assertRaises(ValueError):
            Point2D(float("nan"), 0)


if __name__ == "__main__":
    unittest.main()
