## Disposable acceptance fixture ONLY. No general executor or user game.
extends SceneTree
const StatePublisher = preload("res://uap_state_publisher.gd")
const READY = "UAP_FIXTURE_READY"
const ACK = "UAP_FIXTURE_ACK"
func _initialize():
    call_deferred("run")

func run():
    var node = Node2D.new()
    node.name = "private_synthetic_fixture_node"
    root.add_child(node)
    # Rect2's local offset means the anchor is not simply the Node2D position.
    node.position = Vector2(8, 7)
    var publisher = StatePublisher.new("fixture-destination", "private-dispatch-world", Vector2(100, 100))
    assert(publisher.register_entity("private-fixture-node", "player", node, Rect2(2, 3, 4, 4)))
    # Only the inherited child pipe is used. Synchronous single request at a time.
    # Parent owns startup/command deadlines and process cleanup.
    print(READY)
    for _i in range(32):
        var command = OS.read_string_from_stdin().strip_edges()
        match command:
            "READ":
                print(publisher.encode_sample(paused))
            "MOVE_EXACT":
                # Actual world AABB minimum (20, 30), not the node origin.
                node.position = Vector2(18, 27)
                print(ACK)
            "MOVE_SHORT":
                # Intentional fixture wrong destination: actual AABB minimum (24,34).
                node.position = Vector2(22, 31)
                print(ACK)
            "MOVE_REVOKED":
                node.position = Vector2(38, 47)
                print(ACK)
            "QUIT":
                quit()
                return
            _:
                # Fail closed. No raw input, dynamic script, scene/path or arbitrary target.
                quit(2)
                return
    quit(2)
