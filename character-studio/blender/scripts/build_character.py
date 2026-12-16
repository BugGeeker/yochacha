import sys, os

sys.path.insert(0, os.path.dirname(__file__))
from geometry import *
import head, body, face, materials, render_preview, atlas

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.scene.world = bpy.data.worlds.new("Lavender")
head.sculpt()
body.body()
face.build()
mats = {k: materials.material(k) for k in sorted({o.mat for o in groups.values()})}
if "--review" not in sys.argv:
    atlas.bake(mats)
objects = [g.build(mats) for g in groups.values()]
print("Triangles:", sum(len(p.vertices) - 2 for ob in objects for p in ob.data.polygons))
s = render_preview.setup()
s.cycles.samples = 12
import rigging as rig, animations, export
from presets import faces, poses

arm = rig.skeleton()
rig.bind(objects, arm)
if "--review" not in sys.argv:
    animations.clips(arm)
materials.outlines(objects)
if "--review" in sys.argv:
    import review

    review.inspect(s, arm, objects, sys.argv[sys.argv.index("--review") + 1 :])
    sys.exit(0)


def render(*args):
    render_preview.preview(s, *args)


s.render.film_transparent = True
for i, p in enumerate(poses.values()):
    rig.pose(arm, p)
    rig.expression(objects, {"Seated": int(i == 12)})
    render("../public/poses/" + str(i), 0, 334 if i == 6 else 360, 820 if i == 6 else 763, 256)
rig.pose(arm, {})
for k, values in list(faces.items())[:16]:
    rig.expression(objects, values)
    render("../public/poses/" + k, 0, 240, 373, 192)
rig.expression(objects, {})
s.render.film_transparent = False
if "--proof" in sys.argv:
    for i, p in enumerate(poses.values()):
        rig.pose(arm, p)
        rig.expression(objects, {"Seated": int(i == 12)})
        render("pose%02d" % i, 20 if i in [9, 10, 12] else 0, 340, 910, 350)
    rig.pose(arm, {})
    for k, v in list(faces.items())[:16]:
        rig.expression(objects, v)
        render(k, 0, 259, 320, 340)
    rig.expression(objects, {})
for name, angle in [("back", 180), ("left", 90), ("right", -90), ("quarter", 45), ("front", 0)]:
    render(name, angle)
bpy.ops.object.select_all(action="DESELECT")
bpy.context.view_layer.objects.active = arm
bpy.context.preferences.filepaths.save_version = 0
# Open the source framed, with skin pigments visible in solid mode.
for screen in bpy.data.screens:
    for area in screen.areas:
        if area.type == "VIEW_3D":
            viewport = area.spaces.active
            viewport.shading.color_type = "VERTEX"
            viewport.shading.light = "FLAT"
            viewport.overlay.show_overlays = False
            viewport.region_3d.view_perspective = "CAMERA"
# Keep the project portable when the checkout moves.
s.render.filepath = "//../../previews/front.png"
for packed in bpy.data.images["dye.png"].packed_files:
    packed.filepath = "//../assets/dye.png"
bpy.ops.wm.save_as_mainfile(filepath=str(ROOT / "blender/output/character.blend"), compress=True)
export.save(objects, arm, mats)
