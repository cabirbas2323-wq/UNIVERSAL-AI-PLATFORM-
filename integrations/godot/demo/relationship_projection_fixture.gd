## Owned synthetic fixture using existing real Godot 2D viewport helper.
extends SceneTree
const Reader = preload("res://uap_viewport_projection_2d.gd")
const PREFIX = "UAP_RELATION_VIEWPORT "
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
    var first = Node2D.new()
    first.name = "private_reference_name"
    viewport.add_child(first)
    first.position = Vector2(-50,-20)
    var second = Node2D.new()
    second.name = "private_target_name"
    viewport.add_child(second)
    second.position = Vector2(0,10)
    var offscreen = Node2D.new()
    viewport.add_child(offscreen)
    offscreen.position = Vector2(1000,1000)
    var selections: Array[Dictionary] = [
        {"id":"reference","node":first,"rect":Rect2(0,0,20,20)},
        {"id":"target","node":second,"rect":Rect2(0,0,20,20)},
        {"id":"offscreen","node":offscreen,"rect":Rect2(0,0,10,10)},
    ]
    var helper = Reader.new()
    assert(helper.bind(viewport,selections))
    await process_frame
    camera.force_update_scroll()
    emit_sample(helper)
    var world_first = first.global_transform
    var world_second = second.global_transform
    camera.zoom = Vector2(2,2)
    camera.force_update_scroll()
    await process_frame
    assert(first.global_transform == world_first and second.global_transform == world_second)
    emit_sample(helper)
    camera.position = Vector2(40,0)
    camera.force_update_scroll()
    await process_frame
    assert(first.global_transform == world_first and second.global_transform == world_second)
    emit_sample(helper)
    quit()
