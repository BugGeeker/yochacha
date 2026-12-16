from geometry import *


def setup():
    s = bpy.context.scene
    s.render.engine = "CYCLES"
    s.cycles.samples = 4
    s.cycles.use_denoising = False
    s.view_settings.view_transform = "Standard"
    s.world.use_nodes = True
    s.world.node_tree.nodes.get("Background").inputs[0].default_value = (0.78, 0.75, 0.88, 1)
    s.world.node_tree.nodes.get("Background").inputs[1].default_value = 1
    bpy.ops.object.camera_add()
    s.camera = bpy.context.object
    s.camera.data.type = "ORTHO"
    return s


def preview(s, name, angle=0, v=360, span=790, size=800):
    cam = s.camera
    cam.data.ortho_scale = span / 200
    a = math.radians(angle)
    offset = V((sin(a), -cos(a), 0.035)) * 10
    cam.location = world((0, 0, v)) + offset
    cam.rotation_euler = (-offset).to_track_quat("-Z", "Y").to_euler()
    s.render.resolution_x = s.render.resolution_y = size
    s.render.filepath = str(ROOT / "previews" / f"{name}.png")
    bpy.ops.render.render(write_still=True)
