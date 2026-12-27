extends RefCounted
## Opt-in exporter: the game owner supplies specific Node2D references and local
## rectangles. Never traverses the scene, invokes input, or opens a network port.
const MAX_ENTITIES := 512
const KINDS := ["entity_moved", "game_paused", "game_resumed", "collision_reported"]
const ROLES := ["player", "npc", "obstacle", "object", "zone"]
const PREFIX := "UAP_GAME_V1 "
var _environment_id: String
var _instance_id: String
var _size: Vector2
var _tick: int = -1
var _entries: Dictionary = {}
var _token := RegEx.new()

func _init(environment_id: String, instance_id: String, world_size: Vector2) -> void:
    _environment_id = environment_id
    _instance_id = instance_id
    _size = world_size
    _token.compile("^[A-Za-z0-9:_-]{1,120}$")

func _valid_id(value: String) -> bool:
    return _token.search(value) != null

func register_entity(opaque_id: String, role: String, node: Node2D, local_bounds: Rect2) -> bool:
    if not _valid_id(opaque_id) or not role in ROLES or not is_instance_valid(node) or node.is_queued_for_deletion():
        return false
    if _entries.has(opaque_id) or _entries.size() >= MAX_ENTITIES:
        return false
    if not local_bounds.position.is_finite() or not local_bounds.size.is_finite() or local_bounds.size.x < 0 or local_bounds.size.y < 0:
        return false
    _entries[opaque_id] = {"node": weakref(node), "role": role, "bounds": local_bounds}
    return true

func unregister_entity(opaque_id: String) -> void:
    _entries.erase(opaque_id)

func _utc_now() -> String:
    var seconds := Time.get_unix_time_from_system()
    var whole := floori(seconds)
    var ms := clampi(floori((seconds - whole) * 1000.0), 0, 999)
    return Time.get_datetime_string_from_unix_time(whole) + ".%03dZ" % ms

## Call on the main thread after physics/state updates. Each call is a new
## observation tick, not necessarily the engine physics frame number.
## Events are reported by the host, not independently inferred by the exporter.
func sample(paused: bool, reported_events: Array[String] = []) -> Dictionary:
    if not _valid_id(_environment_id) or not _valid_id(_instance_id) or not _size.is_finite() or _size.x <= 0 or _size.y <= 0:
        return {}
    if reported_events.size() > 128 or _tick >= 9007199254740990:
        return {}
    for kind in reported_events:
        if not kind in KINDS:
            return {}
    var entities: Array[Dictionary] = []
    var truncated := false
    for opaque_id in _entries.keys():
        var entry: Dictionary = _entries[opaque_id]
        var node := entry.node.get_ref() as Node2D
        if not is_instance_valid(node) or not node.is_inside_tree() or node.is_queued_for_deletion():
            truncated = true
            continue
        var local: Rect2 = entry.bounds
        # Transform all four corners. The exported bounds are the world AABB,
        # not the raw local rectangle or a camera/screen projection.
        var corners := PackedVector2Array([local.position, Vector2(local.end.x,local.position.y),local.end,Vector2(local.position.x,local.end.y)])
        var low := node.to_global(corners[0])
        var high := low
        var valid := low.is_finite()
        for corner in corners:
            var world := node.to_global(corner)
            if not world.is_finite():
                valid = false
                break
            low = low.min(world)
            high = high.max(world)
        if not valid:
            truncated = true
            continue
        entities.append({"id": opaque_id, "role": entry.role, "x": low.x, "y": low.y, "width": high.x-low.x, "height": high.y-low.y})
    _tick += 1
    var instant := _utc_now()
    var events: Array[Dictionary] = []
    for i in range(reported_events.size()):
        events.append({"id":"event:%d:%d" % [_tick,i], "kind":reported_events[i], "tick":_tick, "occurredAt":instant})
    return {"schemaVersion":1,"environmentId":_environment_id,"instanceId":_instance_id,"tick":_tick,"capturedAt":instant,
        "width":_size.x,"height":_size.y,"paused":paused,"truncated":truncated,"entities":entities,"events":events}

func encode_sample(paused: bool, reported_events: Array[String] = []) -> String:
    var payload := sample(paused,reported_events)
    if payload.is_empty():
        return ""
    return PREFIX + JSON.stringify(payload)
