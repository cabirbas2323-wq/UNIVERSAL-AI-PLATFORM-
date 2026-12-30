## Read-only, fixed perspective Camera3D viewport geometry. No scene traversal or actions.
extends RefCounted
const MAX_SELECTED = 64
const MAX_COORDINATE = 1.0e9
const MAX_VIEWPORT = 32768.0
var _viewport: Viewport
var _camera: Camera3D
var _world: World3D
var _selected: Array[Dictionary] = []
var _bound = false
var _retired = false

func _finite_2d(value: Vector2) -> bool:
    return value.is_finite() and absf(value.x) <= MAX_COORDINATE and absf(value.y) <= MAX_COORDINATE

func _finite_3d(value: Vector3) -> bool:
    return value.is_finite() and absf(value.x) <= MAX_COORDINATE and absf(value.y) <= MAX_COORDINATE and absf(value.z) <= MAX_COORDINATE

func _valid_camera(viewport: Viewport, camera: Camera3D) -> bool:
    return is_instance_valid(viewport) and viewport.is_inside_tree() and is_instance_valid(camera) and         camera.is_inside_tree() and not camera.is_queued_for_deletion() and camera.get_viewport() == viewport and viewport.get_camera_3d() == camera and         camera.projection == Camera3D.PROJECTION_PERSPECTIVE and is_finite(camera.near) and is_finite(camera.far) and         camera.near > 0.0 and camera.far > camera.near and is_finite(camera.fov) and camera.fov > 0.0 and camera.fov < 180.0

## Explicit one-time host binding, exact viewport/world/current camera and 1..64 Node3D local AABBs.
func bind(viewport: Viewport, camera: Camera3D, selection: Array[Dictionary]) -> bool:
    if _bound or not _valid_camera(viewport,camera) or selection.is_empty() or selection.size() > MAX_SELECTED:
        return false
    var world = camera.get_world_3d()
    if not is_instance_valid(world):
        return false
    var pattern = RegEx.new()
    pattern.compile("^[A-Za-z0-9:_-]{1,120}\\z")
    var ids = {}
    var candidate: Array[Dictionary] = []
    for entry in selection:
        if entry.size() != 3 or not entry.has_all(["id","node","aabb"]):
            return false
        var id = entry["id"]
        var node = entry["node"]
        var local = entry["aabb"]
        if not id is String or pattern.search(id) == null or ids.has(id) or not node is Node3D or not is_instance_valid(node) or not local is AABB:
            return false
        if not node.is_inside_tree() or node.is_queued_for_deletion() or node.get_viewport() != viewport or node.get_world_3d() != world:
            return false
        if not _finite_3d(local.position) or not _finite_3d(local.size) or not _finite_3d(local.end) or                 local.size.x < 0 or local.size.y < 0 or local.size.z < 0:
            return false
        ids[id] = true
        candidate.append({"id":id,"node":node,"aabb":local})
    _viewport = viewport
    _camera = camera
    _world = world
    _selected = candidate
    _bound = true
    return true

## Execute only on trusted host's engine main thread after camera transforms update.
## Whole sample rejected if any selected corner is behind/on/outside near/far planes.
## No clipping calculation or visibility inference; geometric AABB can be offscreen.
func capture() -> Dictionary:
    if not _bound or _retired:
        return {}
    if not _valid_camera(_viewport,_camera) or not is_instance_valid(_world) or _camera.get_world_3d() != _world:
        _retired = true
        return {}
    var viewport_rect = _viewport.get_visible_rect()
    if viewport_rect.position != Vector2.ZERO or not _finite_2d(viewport_rect.size) or             viewport_rect.size.x < 1 or viewport_rect.size.y < 1 or             viewport_rect.size.x > MAX_VIEWPORT or viewport_rect.size.y > MAX_VIEWPORT:
        return {}
    var camera_transform = _camera.get_camera_transform()
    if not camera_transform.is_finite() or not is_finite(camera_transform.basis.determinant()) or absf(camera_transform.basis.determinant()) < 0.000001:
        return {}
    var inverse_camera = camera_transform.affine_inverse()
    if not inverse_camera.is_finite():
        return {}
    var result: Array[Dictionary] = []
    for entry in _selected:
        var node = entry["node"]
        var local: AABB = entry["aabb"]
        if not is_instance_valid(node) or not node.is_inside_tree() or node.is_queued_for_deletion() or node.get_viewport() != _viewport or node.get_world_3d() != _world:
            _retired = true
            return {}
        var transform: Transform3D = node.global_transform
        if not transform.is_finite():
            return {}
        var minimum = Vector2(INF,INF)
        var maximum = Vector2(-INF,-INF)
        for x in [local.position.x,local.end.x]:
            for y in [local.position.y,local.end.y]:
                for z in [local.position.z,local.end.z]:
                    var world_point: Vector3 = transform * Vector3(x,y,z)
                    if not _finite_3d(world_point):
                        return {}
                    var depth: float = -(inverse_camera * world_point).z
                    if not is_finite(depth) or depth <= _camera.near or depth >= _camera.far or _camera.is_position_behind(world_point):
                        return {}
                    var point = _camera.unproject_position(world_point)
                    if not _finite_2d(point):
                        return {}
                    minimum = minimum.min(point)
                    maximum = maximum.max(point)
        var size = maximum - minimum
        if not _finite_2d(size):
            return {}
        result.append({"id":entry["id"],"bounds":{"x":minimum.x,"y":minimum.y,"width":size.x,"height":size.y}})
    var unix_time = Time.get_unix_time_from_system()
    var captured_at = Time.get_datetime_string_from_unix_time(int(unix_time)) + ".%03dZ" % int(floor((unix_time - floor(unix_time)) * 1000))
    return {"projection":"godot_3d_viewport_aabb","capturedAt":captured_at,
        "viewport":{"width":viewport_rect.size.x,"height":viewport_rect.size.y},"bounds":result}
