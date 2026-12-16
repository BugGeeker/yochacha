from rigging import *
from presets import *
import struct


def pose_map():
    # Blender uses extrinsic rotation order. The editor reads intrinsic ZYX.
    # Preserve all joint rotations (including parents of the wrists) by
    # expressing their quaternions in the equivalent extrinsic XYZ basis.
    def convert(degrees):
        if not isinstance(degrees, list) or sum(v != 0 for v in degrees) < 2:
            return degrees
        rotation = Euler([math.radians(v) for v in degrees], "ZYX").to_quaternion()
        return [round(math.degrees(v), 6) for v in rotation.to_euler("XYZ")]

    return {name: {key: convert(v) for key, v in data.items()} for name, data in poses.items()}


def save_settings(mats):
    path = ROOT / "public/models/character.glb"
    settings = dict(
        version="yuzu-1",
        joints=joints,
        poses=pose_map(),
        faces=faces,
        materials={
            k: dict(
                shade=shade_amount(k),
                outline=k not in ("Iris", "Ink", "Light", "Logo", "Collar"),
            )
            for k in mats
        },
    )
    (path.with_name("character.json")).write_text(
        json.dumps(settings, indent=2, ensure_ascii=False)
    )


def save(objects, arm, mats):
    path = ROOT / "public/models/character.glb"
    save_settings(mats)
    bpy.ops.object.select_all(action="DESELECT")
    for o in [*objects, arm]:
        o.select_set(True)
    # Store pigment as COLOR_0. Complex toon nodes stay in the editable source.
    for m in mats.values():
        m.use_nodes = False
        m.diffuse_color = (1, 1, 1, 1)
    bpy.ops.export_scene.gltf(
        filepath=str(path),
        export_format="GLB",
        use_selection=True,
        export_def_bones=True,
        export_vertex_color="ACTIVE",
        export_all_vertex_colors=True,
        export_morph=True,
        export_morph_normal=False,
        export_animations=True,
        export_animation_mode="ACTIONS",
        export_force_sampling=True,
    )
    data = path.read_bytes()
    gltf = json.loads(data[20 : 20 + struct.unpack_from("<I", data, 12)[0]])
    print("Actions:", [a["name"] for a in gltf.get("animations", [])])
    print("Attributes:", gltf["meshes"][0]["primitives"][0]["attributes"])
    assert (
        len(gltf["animations"]) >= 14
        and len(gltf["skins"])
        and all(
            "COLOR_0" in p["attributes"] and "WEIGHTS_0" in p["attributes"]
            for m in gltf["meshes"]
            for p in m["primitives"]
        )
    )
    assert any("targets" in p for m in gltf["meshes"] for p in m["primitives"])
