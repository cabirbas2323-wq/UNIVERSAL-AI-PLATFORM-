extends SceneTree
const Publisher = preload("res://uap_state_publisher_3d.gd")
var _publisher: RefCounted
var _player: CharacterBody3D
var _wall: StaticBody3D
var _rotated: Node3D

func _initialize() -> void:
    call_deferred("_run")

func _shape(body: CollisionObject3D, size: Vector3) -> void:
    var shape := CollisionShape3D.new()
    var box := BoxShape3D.new()
    box.size = size
    shape.shape = box
    body.add_child(shape)

func _emit(kinds: Array[String] = []) -> void:
    print(_publisher.encode_sample(paused,kinds))

func _run() -> void:
    _player = CharacterBody3D.new()
    _player.name = "private_player_name_not_exported"
    _player.position = Vector3(0,2,10)
    _shape(_player,Vector3(4,4,4))
    root.add_child(_player)
    _wall = StaticBody3D.new()
    _wall.position = Vector3(0,2,30)
    _shape(_wall,Vector3(16,16,4))
    root.add_child(_wall)
    # Parent transform and 90° yaw: x width and z depth exchange; y stays.
    var parent := Node3D.new()
    parent.position = Vector3(50,20,-30)
    root.add_child(parent)
    _rotated = Node3D.new()
    _rotated.rotation.y = PI / 2.0
    _rotated.scale = Vector3(2,1,1)
    parent.add_child(_rotated)
    # A real but unregistered node must never leave this owned fixture.
    var hidden := Node3D.new()
    hidden.name = "private_input_not_exported"
    hidden.position = Vector3(70,80,90)
    root.add_child(hidden)
    _publisher = Publisher.new("godot-3d-demo","world-1")
    if not _publisher.register_entity("player","player",_player,AABB(Vector3(-2,-2,-2),Vector3(4,4,4))) or not _publisher.register_entity("wall","obstacle",_wall,AABB(Vector3(-8,-8,-2),Vector3(16,16,4))) or not _publisher.register_entity("rotated","object",_rotated,AABB(Vector3.ZERO,Vector3(4,3,2))):
        quit(2)
        return
    if _publisher.register_entity("player","npc",_player,AABB()):
        quit(3)
        return
    await physics_frame
    await physics_frame
    _emit()
    await create_timer(0.06,true).timeout
    var action_start := floori(Time.get_unix_time_from_system() * 1000.0)
    var collision := _player.move_and_collide(Vector3(0,0,6))
    var action_end := floori(Time.get_unix_time_from_system() * 1000.0)
    # This timing record is fixture-only, separate from the read-only exporter.
    print("UAP_FIXTURE_MOVE_WINDOW %d %d" % [action_start, action_end])
    if collision != null:
        quit(4)
        return
    await create_timer(0.02,true).timeout
    _emit(["entity_moved"])
    await physics_frame
    await create_timer(0.06,true).timeout
    collision = _player.move_and_collide(Vector3(0,0,40))
    if collision == null or collision.get_collider() != _wall:
        quit(5)
        return
    _emit(["collision_reported"])
    await create_timer(0.06,true).timeout
    # Fixture-owned SceneTree pause, with a real before/after sample window.
    var pause_start := floori(Time.get_unix_time_from_system() * 1000.0)
    paused = true
    var pause_end := floori(Time.get_unix_time_from_system() * 1000.0)
    print("UAP_FIXTURE_PAUSE_WINDOW %d %d" % [pause_start, pause_end])
    await create_timer(0.02,true).timeout
    _emit(["game_paused"])
    await create_timer(0.06,true).timeout
    _emit()
    await create_timer(0.06,true).timeout
    var resume_start := floori(Time.get_unix_time_from_system() * 1000.0)
    paused = false
    var resume_end := floori(Time.get_unix_time_from_system() * 1000.0)
    print("UAP_FIXTURE_RESUME_WINDOW %d %d" % [resume_start, resume_end])
    await create_timer(0.02,true).timeout
    _emit(["game_resumed"])
    await create_timer(0.06,true).timeout
    var removal_start := floori(Time.get_unix_time_from_system() * 1000.0)
    _rotated.queue_free()
    await process_frame
    var removal_end := floori(Time.get_unix_time_from_system() * 1000.0)
    # Fixture-only timing; absence must not be converted into action success.
    print("UAP_FIXTURE_REMOVE_WINDOW %d %d" % [removal_start, removal_end])
    await create_timer(0.06,true).timeout
    _emit()
    quit()
