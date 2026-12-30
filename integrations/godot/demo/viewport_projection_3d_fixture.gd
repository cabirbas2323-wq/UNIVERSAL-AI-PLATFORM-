## Owned disposable Camera3D fixture, no actual user scene or screen.
extends SceneTree
const Reader = preload("res://uap_viewport_projection_3d.gd")
const PREFIX = "UAP_GODOT_VIEWPORT_3D_FIXTURE "
func _initialize():
    call_deferred("run")

func emit_sample(helper: RefCounted):
    var sample = helper.capture()
    assert(not sample.is_empty())
    print(PREFIX + JSON.stringify(sample))

func run():
    var viewport = SubViewport.new()
    viewport.size = Vector2i(320,240)
    viewport.own_world_3d = true
    root.add_child(viewport)
    var camera = Camera3D.new()
    camera.keep_aspect = Camera3D.KEEP_HEIGHT
    camera.fov = 75
    camera.near = 0.5
    camera.far = 100
    viewport.add_child(camera)
    camera.make_current()
    var node = Node3D.new()
    node.name = "private_3d_node_name"
    viewport.add_child(node)
    node.position = Vector3(2,1,-20)
    node.scale = Vector3(2,3,4)
    node.rotation = Vector3(0,0,PI/2)
    var offscreen = Node3D.new()
    viewport.add_child(offscreen)
    offscreen.position = Vector3(200,0,-20)
    var entries: Array[Dictionary] = [
        {"id":"selected-3d-a","node":node,"aabb":AABB(Vector3(1,2,0),Vector3(2,1,1))},
        {"id":"selected-3d-b","node":offscreen,"aabb":AABB(Vector3.ZERO,Vector3(1,1,1))},
    ]
    var helper = Reader.new()
    assert(helper.bind(viewport,camera,entries))
    assert(not helper.bind(viewport,camera,entries))
    await process_frame
    emit_sample(helper)
    var world_transform = node.global_transform

    camera.position = Vector3(1,2,0)
    camera.fov = 45
    await process_frame
    assert(node.global_transform == world_transform)
    emit_sample(helper)

    viewport.size = Vector2i(640,480)
    await process_frame
    assert(node.global_transform == world_transform)
    emit_sample(helper)

    var test_node = Node3D.new()
    viewport.add_child(test_node)
    test_node.position = camera.position + Vector3(0,0,-1)
    var near_helper = Reader.new()
    assert(near_helper.bind(viewport,camera,[entries[0],{"id":"near","node":test_node,"aabb":AABB(Vector3.ZERO,Vector3(1,1,0.6))}]))
    # Some corners remain in front, but others cross the near plane: reject all.
    assert(near_helper.capture().is_empty())
    test_node.position = camera.position + Vector3(0,0,1)
    assert(near_helper.capture().is_empty())
    test_node.position = camera.position + Vector3(0,0,-150)
    assert(near_helper.capture().is_empty())

    var other = SubViewport.new()
    other.size = Vector2i(64,64)
    other.own_world_3d = true
    root.add_child(other)
    var foreign_node = Node3D.new()
    var foreign_camera = Camera3D.new()
    other.add_child(foreign_node)
    other.add_child(foreign_camera)
    foreign_camera.make_current()
    assert(not Reader.new().bind(viewport,foreign_camera,entries))
    assert(not Reader.new().bind(viewport,camera,[entries[0],{"id":"foreign","node":foreign_node,"aabb":AABB(Vector3.ZERO,Vector3.ONE)}]))
    assert(not Reader.new().bind(viewport,camera,[entries[0],entries[0]]))
    var replacement_camera = Camera3D.new()
    viewport.add_child(replacement_camera)
    replacement_camera.make_current()
    assert(helper.capture().is_empty())
    assert(not Reader.new().bind(viewport,camera,entries))
    replacement_camera.projection = Camera3D.PROJECTION_ORTHOGONAL
    assert(not Reader.new().bind(viewport,replacement_camera,entries))
    camera.make_current()
    assert(helper.capture().is_empty())
    var replacement_helper = Reader.new()
    assert(replacement_helper.bind(viewport,camera,entries))
    assert(not replacement_helper.capture().is_empty())
    # The former selection's world/viewport changes invalidate the whole old binding.
    node.reparent(other)
    assert(replacement_helper.capture().is_empty())
    node.reparent(viewport)
    assert(replacement_helper.capture().is_empty())
    var world_helper = Reader.new()
    assert(world_helper.bind(viewport,camera,entries))
    assert(not world_helper.capture().is_empty())
    viewport.own_world_3d = false
    assert(world_helper.capture().is_empty())
    print("UAP_GODOT_VIEWPORT_3D_NEGATIVES_PASS")
    quit()
