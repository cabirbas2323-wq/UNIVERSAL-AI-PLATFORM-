## Owned synthetic fixture, no actual user's game or screen.
extends SceneTree
const ProjectionReader = preload("res://uap_viewport_projection_2d.gd")
const PREFIX = "UAP_GODOT_VIEWPORT_FIXTURE "
func _initialize():
    call_deferred("run")

func emit_sample(helper: RefCounted):
    var sample = helper.capture()
    assert(not sample.is_empty())
    print(PREFIX + JSON.stringify(sample))

func run():
    var viewport = SubViewport.new()
    viewport.size = Vector2i(320,240)
    root.add_child(viewport)
    var camera = Camera2D.new()
    viewport.add_child(camera)
    camera.make_current()
    var node = Node2D.new()
    node.name = "private_node_name"
    viewport.add_child(node)
    node.position = Vector2(50,60)
    node.scale = Vector2(2,3)
    node.rotation = PI/2
    var offscreen = Node2D.new()
    viewport.add_child(offscreen)
    offscreen.position = Vector2(1000,1000)
    var entries: Array[Dictionary] = [
        {"id":"selected-a","node":node,"rect":Rect2(1,2,10,4)},
        {"id":"selected-b","node":offscreen,"rect":Rect2(0,0,4,5)},
    ]
    var helper = ProjectionReader.new()
    assert(helper.bind(viewport,entries))
    assert(not helper.bind(viewport,entries))
    await process_frame
    camera.force_update_scroll()
    emit_sample(helper)
    var world_transform = node.global_transform
    camera.position = Vector2(20,30)
    camera.zoom = Vector2(2,2)
    camera.force_update_scroll()
    await process_frame
    assert(node.global_transform == world_transform)
    emit_sample(helper)
    viewport.size = Vector2i(640,480)
    camera.force_update_scroll()
    await process_frame
    camera.force_update_scroll()
    assert(node.global_transform == world_transform)
    emit_sample(helper)

    var other = SubViewport.new()
    other.size = Vector2i(64,64)
    root.add_child(other)
    var foreign = Node2D.new()
    other.add_child(foreign)
    assert(not ProjectionReader.new().bind(viewport,[{"id":"foreign","node":foreign,"rect":Rect2(0,0,1,1)}]))
    var overlay = CanvasLayer.new()
    viewport.add_child(overlay)
    var layer_node = Node2D.new()
    overlay.add_child(layer_node)
    assert(not ProjectionReader.new().bind(viewport,[entries[0],{"id":"foreign","node":layer_node,"rect":Rect2(0,0,1,1)}]))
    assert(not ProjectionReader.new().bind(viewport,[entries[0],entries[0]]))
    # Moving a formerly selected node to a separate canvas invalidates existing binding.
    node.reparent(overlay)
    assert(helper.capture().is_empty())
    print("UAP_GODOT_VIEWPORT_NEGATIVES_PASS")
    quit()
