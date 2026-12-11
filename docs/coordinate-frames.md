# Coordinate frames and spatial data

Different environments use different origins and units. A browser element may report CSS pixels relative to a viewport, an operating system may report physical pixels relative to a display, and a game may report world/block coordinates. These values must not be compared as though they shared one origin.

The `uair.spatial` module provides a small frame tree for translating points and rectangles between these spaces.

## Model

A `CoordinateFrame` declares:

- A stable `frame_id` and optional `parent_id`.
- Width, height and a descriptive unit label (for example `physical_px`, `css_px`, `block`, or `world_unit`).
- A `top_left` or `center` origin.
- An offset and X/Y scale from the frame into its parent.

For example, a browser viewport can be a child of a physical display. If the browser reports CSS pixels and the display uses physical pixels, the child frame's scale can represent the device-pixel ratio. A nested element frame can then be offset within the viewport.

## Example

```python
from uair import (
    CoordinateFrame,
    CoordinateOrigin,
    CoordinatePoint,
    CoordinateRect,
    CoordinateSpace,
)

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

screen_point = space.to_root(
    CoordinatePoint("browser.viewport", x=0, y=0)
)
screen_bounds = space.to_root_rect(
    CoordinateRect("browser.viewport", x=-100, y=-50, width=200, height=100)
)
```

The example maps the viewport center to physical display coordinates and translates a rectangle while preserving its extent. The same API can convert from the root frame back to a child frame, or between sibling frames with `convert_point` and `convert_rect`.

## Rules and limitations

- Each coordinate space has exactly one root frame; a child can only be added after its parent.
- The root frame uses a top-left origin. Cycles and unknown parents are rejected.
- Dimensions and scales must be finite and positive; point/rectangle coordinates must be finite.
- `units` is descriptive. The adapter author must set scale factors correctly when converting between units; the library does not guess device-pixel ratios or game-unit conversions.
- A frame's `offset_*_to_parent` is expressed in parent units, while scale converts child units to parent units.
- A coordinate mapping proves mathematical placement only. It does not prove that an element is visible, unobscured, enabled, or clickable.
- Adapters should publish only transforms they can measure. Do not infer a browser chrome offset, display position, or world-to-screen projection when the environment does not expose it.

The coordinate module is a shared SDK utility. Existing adapters still need to publish measured frame metadata and bounds before those transformations can be used automatically in their observations.
