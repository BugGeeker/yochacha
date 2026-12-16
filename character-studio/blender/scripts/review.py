"""Render matched orthographic crops without touching the deliverable or its atlas.
bash blender/build.sh --review 01 face profile eyes half smile turn rear
"""

from geometry import *
from presets import poses, faces
import rigging as rig
from mathutils.bvhtree import BVHTree

# angle, centre x/depth/v, span, approx camera elevation, pose index, expression
views = {
    "beauty": (0, (0, -98, 249), 358, 0, 0, {}),
    "cheek": (32, (0, -98, 252), 329, 0.01, 0, {}),
    "cheek2": (56, (0, -98, 252), 308, 0.03, 0, {}),
    "sidegrin": (66, (0, -116, 272), 249, -0.02, 0, faces["Laugh"]),
    "talk": (25, (0, -135, 283), 204, 0, 0, faces["E"]),
    "low": (-27, (0, -116, 264), 303, -0.29, 0, faces["Laugh"]),
    "high": (29, (0, -116, 264), 303, 0.34, 0, faces["Happy"]),
    "chinUp": (0, (0, -135, 295), 188, -0.42, 0, faces["MouthOpen"]),
    "jaw": (0, (0, -100, 245), 361, 0.02, 0, {}),
    "jaw3": (49, (0, -90, 247), 370, 0, 0, {}),
    "jawOpen": (49, (0, -90, 247), 370, 0, 0, faces["Laugh"]),
    "nape": (180, (0, 0, 219), 506, 0, 0, {}),
    "eye": (0, (-54, -130, 264), 117, 0, 0, {}),
    "lash": (64, (56, -123, 263), 141, 0.05, 0, {}),
    "grin": (0, (0, -140, 270), 275, 0.02, 0, faces["Laugh"]),
    "smirk": (0, (0, -142, 299), 99, -0.05, 0, {}),
    "temple": (74, (0, -50, 227), 345, 0, 0, {}),
    "other": (-90, (0, 0, 227), 399, 0, 0, {}),
    "round": (0, (0, -140, 310), 92, 0, 0, faces["Surprised"]),
    "inner": (79, (0, -121, 261), 161, 0, 0, {}),
    "squint": (-30, (0, -116, 264), 295, 0, 0, {"WinkLeft": 0.83, "WinkRight": 0.83}),
    "front": (0, (0, 0, 360), 782, 0.035, 0, {}),
    "turn": (42, (0, 0, 360), 782, 0.035, 0, {}),
    "side": (90, (0, 0, 360), 782, 0.035, 0, {}),
    "rear": (180, (0, 0, 360), 782, 0.035, 0, {}),
    "face": (0, (0, 0, 219), 506, 0, 0, {}),
    "profile": (90, (0, 0, 227), 399, 0, 0, {}),
    "angle": (51, (0, 0, 213), 456, 0, 0, {}),
    "eyes": (0, (0, -120, 265), 277, 0, 0, {}),
    "mouth": (37, (0, -151, 303), 91, 0.04, 0, faces["Laugh"]),
    "chin": (78, (0, -125, 300), 146, -0.27, 0, faces["MouthOpen"]),
    "blink": (0, (0, -116, 264), 300, 0, 0, faces["Blink"]),
    "wide": (0, (0, -116, 264), 300, 0, 0, faces["Surprised"]),
    "tilt": (-50, (0, -116, 264), 300, 0, 0, faces["WinkRight"]),
    "half": (12, (0, -116, 264), 290, 0, 0, {"WinkLeft": 0.55, "WinkRight": 0.55}),
    "smile": (-30, (0, -112, 266), 312, 0, 0, faces["Happy"]),
    "gaze": (30, (0, -110, 260), 298, 0, 0, {"LookLeft": 1, "LookUp": 0.8}),
    "locks": (-137, (0, 0, 231), 460, 0.18, 0, {}),
    "crown": (20, (0, 0, 189), 489, 0.61, 0, {}),
    "print": (170, (-168, -20, 523), 72, -0.34, 0, {}),
    "beans": (-158, (-170, -22, 525), 89, -0.28, 0, {}),
    "backhand": (0, (167, -22, 521), 92, 0.01, 0, {}),
    "tiptoe": (50, (174, -22, 526), 82, -0.68, 0, {}),
    "cuffside": (88, (155, -25, 516), 128, 0.01, 0, {}),
    "inside": (174, (170, -22, 525), 95, -0.29, 0, {}),
    "wavehand": (3, (193, -54, 328), 107, 0.02, 1, faces["Happy"]),
    "greet": (0, (200, -85, 363), 118, 0.03, 5, faces["Happy"]),
    "stronghand": (62, (200, -85, 363), 130, 0.03, 5, faces["Happy"]),
    "pairhands": (0, (0, -145, 419), 237, 0.02, 9, {}),
    "paw": (12, (158, -20, 507), 154, 0.02, 0, {}),
    "palm": (-157, (-159, -15, 519), 152, -0.24, 0, {}),
    "sleeve": (60, (145, -19, 513), 163, -1.65, 0, {}),
    "tread": (-8, (49, -18, 684), 186, -4.8, 0, {}),
    "pads": (152, (161, -15, 522), 148, -0.42, 0, {}),
    "boot": (41, (49, -10, 665), 176, 0.23, 0, {}),
    "sole": (22, (47, -15, 666), 184, -2.1, 0, {}),
    "coat": (12, (0, 0, 478), 399, 0.09, 0, {}),
    "sit": (57, (0, 0, 558), 408, 0.05, 12, {}),
    "balance": (34, (0, 0, 563), 404, 0.03, 14, {}),
    "underside": (12, (0, 0, 572), 450, -1.12, 0, {}),
    "sitside": (90, (0, 0, 547), 487, 0, 12, {}),
    "step": (74, (0, 0, 539), 423, 0.03, 10, {}),
    "cheer": (27, (0, 0, 381), 571, 0.07, 8, faces["Excited"]),
    "bow": (-30, (0, 0, 421), 459, 0.04, 2, {}),
    "wave": (7, (0, 0, 360), 806, 0.04, 1, faces["WinkLeft"]),
    "jump": (-14, (0, 0, 323), 803, 0.04, 6, faces["Happy"]),
    "sleep": (23, (0, 0, 278), 516, 0.08, 15, faces["Sleepy"]),
    "clasp": (15, (0, -96, 416), 182, 0.09, 0, {}),
    "clip": (32, (96, -133, 171), 163, 0.09, 0, {}),
    "laugh": (0, (0, -144, 302), 115, -0.1, 0, faces["Laugh"]),
    "bag": (160, (0, 90, 469), 347, 0.1, 0, {}),
}


for label in ["Sad", "Angry", "Shy", "Confused", "Sleepy"]:
    views[label] = (0, (0, -120, 265), 298, 0, 0, faces[label])
views["FrownBlink"] = (0, (0, -120, 265), 298, 0, 0, {**faces["Angry"], **faces["Blink"]})
views["SadTurn"] = (-42, (0, -120, 265), 298, 0, 0, faces["Sad"])
views["AngryTurn"] = (38, (0, -120, 265), 298, 0, 0, faces["Angry"])


def contacts(dg):
    trees = {}

    def tree(name):
        if name not in trees:
            trees[name] = BVHTree.FromObject(bpy.data.objects[name], dg)
        return trees[name]

    skirt = tree("Bookbinder")
    row = {}
    for side in (".L", ".R"):
        for name in ["Stocking", "Mochi", "Bell"]:
            hits = skirt.overlap(tree(name + side))
            if name == "Bell":
                # Ignore the sleeve cap attached to the shoulder. Test from the elbow down.
                panel = groups[name + side]
                hits = [
                    (i, j) for i, j in hits if min(panel.pts[v].z for v in panel.faces[j]) > 445
                ]
            row[name + side] = len(hits)
    for side in (".L", ".R"):
        row["Lock" + side] = len(tree("Folio").overlap(tree("SideLock" + side)))
        row["Cuff" + side] = len(tree("Bell" + side).overlap(tree("Mochi" + side)))
        for item in ("Bookbinder", "Bell" + side, "Mantle"):
            row["Beans" + side + " vs " + item] = len(tree("Beans" + side).overlap(tree(item)))
        row["Cheek" + side] = len(tree("Mochi" + side).overlap(tree("Mantle")))
    return row


def motion_check(s, arm, dst):
    reports = {}
    arm.animation_data_create()
    dg = bpy.context.evaluated_depsgraph_get()
    for action in bpy.data.actions:
        arm.animation_data.action = action
        hits = {}
        for frame in range(1, int(action.frame_range[1]) + 1):
            s.frame_set(frame)
            dg.update()
            if (action.name, frame) in [("Happy", 8), ("Jump", 29), ("Walk", 5)]:
                camera(s, views["coat"])
                s.render.filepath = str(dst / f"{action.name}-{frame}.png")
                bpy.ops.render.render(write_still=True)
            hits[frame] = {k: v for k, v in contacts(dg).items() if v}
        reports[action.name] = hits
    arm.animation_data.action = None
    s.frame_set(1)
    return reports


def dress_check(arm, objects):
    """Count intersecting triangle pairs on evaluated meshes, never the rest cages."""
    result = {}
    dg = bpy.context.evaluated_depsgraph_get()
    for i, p in enumerate(poses.values()):
        rig.pose(arm, p)
        rig.expression(objects, {"Seated": int(i == 12)})
        dg.update()
        row = contacts(dg)
        result[list(poses)[i]] = row
    return result


def inspect(s, arm, objects, args):
    dst = ROOT / "previews/refine" / args[0]
    dst.mkdir(exist_ok=True, parents=True)
    print("Panels", [(o.name, sum(len(p.vertices) - 2 for p in o.data.polygons)) for o in objects])
    s.cycles.samples = 12
    for name in args[1:] or views:
        if name == "clips":
            import animations

            rig.expression(objects, {})
            animations.clips(arm)
            (dst / "clips.json").write_text(json.dumps(motion_check(s, arm, dst), indent=2))
            continue
        if name == "check":
            (dst / "muzzle.json").write_text(json.dumps(muzzle_check(), indent=2))
            (dst / "tongue.json").write_text(json.dumps(tongue_check(objects), indent=2))
            (dst / "paws.json").write_text(json.dumps(paw_check(), indent=2))
            (dst / "wrists.json").write_text(
                json.dumps(wrist_positions(arm), indent=2, ensure_ascii=False)
            )
            data = dress_check(arm, objects)
            (dst / "contacts.json").write_text(json.dumps(data, ensure_ascii=False, indent=2))
            continue
        # Show the jaw unobstructed for silhouette and cheek checks.
        for obj in objects:
            if obj.data.materials[0].name in ("Hair", "Light", "Ear", "Enamel"):
                obj.hide_render = name.startswith("jaw")
                outline = bpy.data.objects.get("Outline · " + obj.name)
                if outline:
                    outline.hide_render = obj.hide_render
        angle, center, span, tilt, i, expression = views[name]
        rig.pose(arm, list(poses.values())[i])
        rig.expression(objects, {**expression, "Seated": int(i == 12)})
        camera(s, views[name])
        if name == "print":
            s.camera.rotation_euler.rotate_axis("Z", math.radians(-145))
        s.render.filepath = str(dst / (name + ".png"))
        bpy.ops.render.render(write_still=True)


def camera(s, definition):
    angle, center, span, tilt, *_ = definition
    cam = s.camera
    cam.data.ortho_scale = span / 200
    angle = math.radians(angle)
    ray = V((sin(angle), -cos(angle), tilt)).normalized() * 10
    cam.location = world(center) + ray
    cam.rotation_euler = (-ray).to_track_quat("-Z", "Y").to_euler()
    s.render.resolution_x = s.render.resolution_y = 720


def muzzle_check():
    """Test the signed area at all four corners of each quad on the muzzle."""
    import numpy as np
    from portrait import visemes

    panel = groups["Porcelain"]
    rest = np.asarray(panel.pts)
    quads = np.array([row for row in panel.faces if len(row) == 4])
    points = rest[quads]
    region = (
        (points[:, :, 1].max(axis=1) < -65)
        & (abs(points[:, :, 0]).max(axis=1) < 54)
        & (points[:, :, 2].min(axis=1) > 276)
    )
    result = {}
    for name, values in faces.items():
        coords = rest.copy()
        for key in visemes:
            if key in values:
                coords += (np.asarray(panel.indexed[key]) - rest) * values[key]
        x = coords[quads[region]][:, :, [0, 2]]
        e = np.roll(x, -1, axis=1) - x
        h = np.roll(e, -1, axis=1)
        area = (e[:, :, 0] * h[:, :, 1] - e[:, :, 1] * h[:, :, 0]).min(axis=1)
        result[name] = int((area <= 0).sum())
    return result


def tongue_check(objects):
    """The root merges into the floor. The free tongue must clear the face and lips."""
    dg = bpy.context.evaluated_depsgraph_get()
    result = {}
    for name, values in faces.items():
        rig.expression(objects, values)
        dg.update()
        tongue = BVHTree.FromObject(bpy.data.objects["Tongue"], dg)
        result[name] = {
            part: len(tongue.overlap(BVHTree.FromObject(bpy.data.objects[part], dg)))
            for part in ("Porcelain", "UpperLip", "LowerLip")
        }
    rig.expression(objects, {})
    return result


def paw_check():
    """Check the actual welded shell, and that each individual pad seats in it."""
    report = {}
    for side in (".L", ".R"):
        trees = {}
        for part in ("Mochi", "Beans"):
            name = part + side
            bm = bmesh.new()
            bm.from_mesh(bpy.data.objects[name].data)
            bm.faces.ensure_lookup_table()
            tree = BVHTree.FromBMesh(bm)
            trees[part] = tree
            report[name] = {
                "non_manifold_edges": sum(not edge.is_manifold for edge in bm.edges),
                "zero_area": sum(f.calc_area() < 1e-10 for f in bm.faces),
                "self_intersections": sum(
                    1
                    for i, j in tree.overlap(tree)
                    if i < j and not set(bm.faces[i].verts).intersection(bm.faces[j].verts)
                ),
            }
            bm.free()
        pads = groups["Beans" + side]
        contacts = [0] * len(pads.panels)
        for _, j in trees["Mochi"].overlap(trees["Beans"]):
            start = min(pads.faces[j])
            panel = max(i for i, p in enumerate(pads.panels) if p[0] <= start)
            contacts[panel] += 1
        report["pad_root_contacts" + side] = contacts
    return report


def wrist_positions(arm):
    # Reference positions in the GLB's Y-up basis for the runtime pose check.
    result = {}
    for name, data in poses.items():
        rig.pose(arm, data)
        result[name] = {}
        for side in ("Hand.L", "Hand.R"):
            x, y, z = arm.pose.bones[side].head
            result[name][side] = [x, z, -y]
    return result
