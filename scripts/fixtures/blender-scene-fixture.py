"""Disposable background Blender fixture, not a user scene or exporter UI."""
import bpy
import json
import math
import os
import sys
import uuid

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "integrations", "blender"))
from export_scene import BlenderSceneExporter

def cube():
    bpy.ops.mesh.primitive_cube_add(size=2)
    return bpy.context.object

primary = cube()
primary.name = "PRIVATE-NAME-PRIMARY"
primary.location = (3, 4, 5)
primary.rotation_euler = (0, 0, math.pi / 4)
primary.scale = (2, 1, 0.5)
second = cube()
second.name = "PRIVATE-NAME-SECOND"
second.location = (-7, 2, 1)
second.scale = (0.5, 2, 1)
unselected = cube()
unselected.name = "PRIVATE-UNSELECTED"
unselected.location = (1000, 1000, 1000)
instance, first_id, second_id = [uuid.uuid4().hex for _ in range(3)]
exporter = BlenderSceneExporter("fixture-blender", instance, [(first_id, primary), (second_id, second)])
try:
    BlenderSceneExporter("fixture-blender", instance, [(first_id, primary), (uuid.uuid4().hex, primary)])
except ValueError:
    pass
else:
    raise AssertionError("duplicate identity was not rejected")
empty = bpy.data.objects.new("PRIVATE-EMPTY", bpy.data.meshes.new("PRIVATE-EMPTY-MESH"))
bpy.context.collection.objects.link(empty)
invalid = BlenderSceneExporter("fixture-blender", uuid.uuid4().hex, [(uuid.uuid4().hex, empty)])
bpy.context.view_layer.update()
try:
    invalid.sample(bpy.context.evaluated_depsgraph_get())
except ValueError:
    pass
else:
    raise AssertionError("empty mesh was not rejected")
for phase in range(2):
    if phase:
        primary.location.x += 4
        primary.location.z += 2
    bpy.context.view_layer.update()
    sample = exporter.sample(bpy.context.evaluated_depsgraph_get())
    assert len(sample["objects"]) == 2 and sample["sequence"] == phase + 1
    first = sample["objects"][0]
    radius = 3 / math.sqrt(2)
    expected = [3 + 4 * phase - radius, 4.5 + 2 * phase, -4 - radius, 2 * radius, 1, 2 * radius]
    for field, v in zip(["x", "y", "z", "width", "height", "depth"], expected):
        assert math.isclose(first[field], v, abs_tol=1e-5), "transformed corner bound incorrect"
    assert sample["sourceUnit"] == "blender_unit"
    encoded = json.dumps(sample, allow_nan=False, separators=(",", ":"))
    assert "PRIVATE" not in encoded
    print("UAP_SCENE_FIXTURE " + encoded, flush=True)
