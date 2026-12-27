extends SceneTree
const Publisher = preload("res://uap_state_publisher.gd")
var _publisher: RefCounted
var _player: CharacterBody2D
var _wall: StaticBody2D
var _rotated: Node2D

func _initialize() -> void:
    call_deferred("_run")

func _shape(body: CollisionObject2D, size: Vector2) -> void:
    var shape := CollisionShape2D.new()
    var box := RectangleShape2D.new()
    box.size = size
    shape.shape = box
    body.add_child(shape)

func _emit(kinds: Array[String] = []) -> void:
    print(_publisher.encode_sample(paused,kinds))

func _run() -> void:
    _player = CharacterBody2D.new()
    _player.name = "private_player_name_not_exported"
    _player.position = Vector2(10,10)
    _shape(_player,Vector2(4,4))
    root.add_child(_player)
    _wall = StaticBody2D.new()
    _wall.position = Vector2(30,10)
    _shape(_wall,Vector2(4,16))
    root.add_child(_wall)
    _rotated = Node2D.new()
    _rotated.position = Vector2(50,30)
    _rotated.rotation = PI / 2.0
    _rotated.scale = Vector2(2,1)
    root.add_child(_rotated)
    _publisher = Publisher.new("godot-demo","world-1",Vector2(100,100))
    if not _publisher.register_entity("player","player",_player,Rect2(-2,-2,4,4)) or not _publisher.register_entity("wall","obstacle",_wall,Rect2(-2,-8,4,16)) or not _publisher.register_entity("rotated","object",_rotated,Rect2(0,0,4,2)):
        quit(2)
        return
    if _publisher.register_entity("player","npc",_player,Rect2()):
        quit(3)
        return
    await physics_frame
    await physics_frame
    _emit()
    await create_timer(0.06,true).timeout
    var collision := _player.move_and_collide(Vector2(6,0))
    if collision != null:
        quit(4)
        return
    _emit(["entity_moved"])
    await physics_frame
    await create_timer(0.06,true).timeout
    collision = _player.move_and_collide(Vector2(40,0))
    if collision == null or collision.get_collider() != _wall:
        quit(5)
        return
    _emit(["collision_reported"])
    await create_timer(0.06,true).timeout
    paused = true
    _emit(["game_paused"])
    await create_timer(0.06,true).timeout
    _emit()
    await create_timer(0.06,true).timeout
    paused = false
    _emit(["game_resumed"])
    await create_timer(0.06,true).timeout
    _rotated.queue_free()
    await process_frame
    await create_timer(0.06,true).timeout
    _emit()
    quit()
