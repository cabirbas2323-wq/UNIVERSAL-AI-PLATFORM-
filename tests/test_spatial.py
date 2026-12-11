import unittest

from uair.spatial import (
    CoordinateFrame,
    CoordinateOrigin,
    CoordinatePoint,
    CoordinateRect,
    CoordinateSpace,
)


class CoordinateSpaceTests(unittest.TestCase):
    def test_converts_center_origin_viewport_point_to_physical_screen(self):
        space = CoordinateSpace()
        space.add_frame(CoordinateFrame(
            frame_id="screen",
            parent_id=None,
            units="physical_px",
            width=2560,
            height=1440,
        ))
        space.add_frame(CoordinateFrame(
            frame_id="browser.viewport",
            parent_id="screen",
            units="css_px",
            width=1280,
            height=720,
            origin=CoordinateOrigin.CENTER,
            offset_x_to_parent=100,
            offset_y_to_parent=80,
            scale_x_to_parent=2,
            scale_y_to_parent=2,
        ))

        result = space.to_root(CoordinatePoint("browser.viewport", 0, 0))
        self.assertEqual(result, CoordinatePoint("screen", 1380, 800))

    def test_converts_element_rect_through_viewport_to_screen(self):
        space = CoordinateSpace()
        space.add_frame(CoordinateFrame(
            "screen", None, "physical_px", 2560, 1440
        ))
        space.add_frame(CoordinateFrame(
            "viewport", "screen", "css_px", 1280, 720,
            offset_x_to_parent=40, offset_y_to_parent=60,
            scale_x_to_parent=2, scale_y_to_parent=2,
        ))
        space.add_frame(CoordinateFrame(
            "element.local", "viewport", "css_px", 200, 80,
            offset_x_to_parent=100, offset_y_to_parent=50,
        ))

        result = space.to_root_rect(CoordinateRect("element.local", 0, 0, 200, 80))
        self.assertEqual(result, CoordinateRect("screen", 240, 160, 400, 160))

    def test_converts_root_point_back_to_child_frame(self):
        space = CoordinateSpace()
        space.add_frame(CoordinateFrame("screen", None, "physical_px", 2000, 1000))
        space.add_frame(CoordinateFrame(
            "viewport", "screen", "css_px", 1000, 500,
            offset_x_to_parent=100, offset_y_to_parent=50,
            scale_x_to_parent=2, scale_y_to_parent=2,
        ))
        root_point = CoordinatePoint("screen", 300, 250)
        self.assertEqual(
            space.from_root(root_point, "viewport"),
            CoordinatePoint("viewport", 100, 100),
        )

    def test_converts_between_sibling_frames(self):
        space = CoordinateSpace()
        space.add_frame(CoordinateFrame("screen", None, "physical_px", 2000, 1000))
        space.add_frame(CoordinateFrame(
            "window.a", "screen", "physical_px", 800, 600,
            offset_x_to_parent=100, offset_y_to_parent=100,
        ))
        space.add_frame(CoordinateFrame(
            "window.b", "screen", "physical_px", 800, 600,
            offset_x_to_parent=500, offset_y_to_parent=200,
        ))
        self.assertEqual(
            space.convert_point(CoordinatePoint("window.a", 20, 30), "window.b"),
            CoordinatePoint("window.b", -380, -70),
        )

    def test_converts_rect_between_sibling_frames(self):
        space = CoordinateSpace()
        space.add_frame(CoordinateFrame("screen", None, "px", 2000, 1000))
        space.add_frame(CoordinateFrame(
            "window.a", "screen", "px", 800, 600,
            offset_x_to_parent=100, offset_y_to_parent=100,
        ))
        space.add_frame(CoordinateFrame(
            "window.b", "screen", "px", 800, 600,
            offset_x_to_parent=500, offset_y_to_parent=200,
        ))
        self.assertEqual(
            space.convert_rect(
                CoordinateRect("window.a", 20, 30, 100, 50),
                "window.b",
            ),
            CoordinateRect("window.b", -380, -70, 100, 50),
        )

    def test_rejects_unknown_parent_and_second_root(self):
        space = CoordinateSpace()
        with self.assertRaises(ValueError):
            space.add_frame(CoordinateFrame("child", "missing", "px", 10, 10))
        space.add_frame(CoordinateFrame("root", None, "px", 100, 100))
        with self.assertRaises(ValueError):
            space.add_frame(CoordinateFrame("another-root", None, "px", 10, 10))

    def test_rejects_invalid_dimensions_scale_and_non_finite_coordinates(self):
        with self.assertRaises(ValueError):
            CoordinateFrame("bad", None, "px", 0, 10)
        with self.assertRaises(ValueError):
            CoordinateFrame("bad", None, "px", 10, 10, scale_x_to_parent=0)
        space = CoordinateSpace()
        space.add_frame(CoordinateFrame("root", None, "px", 100, 100))
        with self.assertRaises(ValueError):
            space.to_root(CoordinatePoint("root", float("nan"), 0))
        with self.assertRaises(ValueError):
            space.to_root(CoordinateRect("root", 0, 0, -1, 4))

    def test_center_origin_rect_translates_top_left_and_preserves_extent(self):
        space = CoordinateSpace()
        space.add_frame(CoordinateFrame("screen", None, "px", 1000, 1000))
        space.add_frame(CoordinateFrame(
            "centered", "screen", "px", 200, 100,
            origin=CoordinateOrigin.CENTER,
            offset_x_to_parent=20, offset_y_to_parent=30,
        ))
        self.assertEqual(
            space.to_root_rect(CoordinateRect("centered", -50, -20, 100, 40)),
            CoordinateRect("screen", 70, 60, 100, 40),
        )


if __name__ == "__main__":
    unittest.main()
