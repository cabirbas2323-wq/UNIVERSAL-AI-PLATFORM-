## Explicit read-only geometry helper. Host supplies bounded selections; never traverses scene nodes.
extends RefCounted
const MAX_SELECTED = 64
const MAX_COORDINATE = 1.0e9
const MAX_VIEWPORT = 32768.0
var _viewport: Viewport
var _canvas: RID
var _selected: Array[Dictionary] = []
var _bound = false

func _finite_vec(value: Vector2) -> bool:
    return value.is_finite() and absf(value.x) <= MAX_COORDINATE and absf(value.y) <= MAX_COORDINATE

## One-time explicit binding. Any invalid or foreign reference denies the whole sample.
func bind(viewport: Viewport, selection: Array[Dictionary]) -> bool:
    if _bound or not is_instance_valid(viewport) or not viewport.is_inside_tree() or selection.is_empty() or selection.size() > MAX_SELECTED:
        return false
    var pattern = RegEx.new()
    pattern.compile("^[A-Za-z0-9:_-]{1,120}\\z")
    var ids = {}
    var canvas = RID()
    var candidate: Array[Dictionary] = []
    for entry in selection:
        if entry.size() != 3 or not entry.has_all(["id", "node", "rect"]):
            return false
        var id = entry["id"]
        var node = entry["node"]
        var rect = entry["rect"]
        if not id is String or pattern.search(id) == null or ids.has(id) or not node is Node2D or not is_instance_valid(node) or not rect is Rect2:
            return false
        if not node.is_inside_tree() or node.get_viewport() != viewport:
            return false
        if not _finite_vec(rect.position) or not _finite_vec(rect.size) or rect.size.x < 0 or rect.size.y < 0 or not _finite_vec(rect.end):
            return false
        if not node.get_canvas().is_valid() or (canvas.is_valid() and node.get_canvas() != canvas):
            return false
        canvas = node.get_canvas()
        ids[id] = true
        candidate.append({"id": id, "node": node, "rect": rect})
    _viewport = viewport
    _canvas = canvas
    _selected = candidate
    _bound = true
    return true

## Call on the engine main thread after the host has updated camera/canvas transforms.
## Empty dictionary denotes no valid geometry; no fallback or visibility determination.
func capture() -> Dictionary:
    if not _bound or not is_instance_valid(_viewport) or not _viewport.is_inside_tree():
        return {}
    var viewport_rect = _viewport.get_visible_rect()
    if viewport_rect.position != Vector2.ZERO or not _finite_vec(viewport_rect.size) or             viewport_rect.size.x < 1 or viewport_rect.size.y < 1 or             viewport_rect.size.x > MAX_VIEWPORT or viewport_rect.size.y > MAX_VIEWPORT:
        return {}
    var result: Array[Dictionary] = []
    for entry in _selected:
        var node = entry["node"]
        var rect: Rect2 = entry["rect"]
        if not is_instance_valid(node) or not node.is_inside_tree() or node.get_viewport() != _viewport or node.get_canvas() != _canvas:
            return {}
        var transform: Transform2D = node.get_global_transform_with_canvas()
        if not transform.is_finite():
            return {}
        # All corners account for rotation, reflection, nonuniform scale and camera zoom.
        var points = [
            transform * rect.position,
            transform * Vector2(rect.end.x, rect.position.y),
            transform * rect.end,
            transform * Vector2(rect.position.x, rect.end.y),
        ]
        var minimum: Vector2 = points[0]
        var maximum: Vector2 = points[0]
        for point: Vector2 in points:
            if not _finite_vec(point):
                return {}
            minimum = minimum.min(point)
            maximum = maximum.max(point)
        var size = maximum - minimum
        if not _finite_vec(size):
            return {}
        result.append({"id":entry["id"], "bounds":{"x":minimum.x,"y":minimum.y,"width":size.x,"height":size.y}})
    var unix_time = Time.get_unix_time_from_system()
    var captured_at = Time.get_datetime_string_from_unix_time(int(unix_time)) + ".%03dZ" % int(floor((unix_time - floor(unix_time)) * 1000))
    return {"capturedAt":captured_at,"viewport":{"width":viewport_rect.size.x,"height":viewport_rect.size.y},"bounds":result}
