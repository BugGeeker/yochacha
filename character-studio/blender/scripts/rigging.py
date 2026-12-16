from geometry import *
from mathutils import Quaternion, Euler

joints = {}


def joint(name, parent, a, b, limit=(40, 45, 45)):
    joints[name] = dict(parent=parent, head=a, tail=b, limit=limit)


def skeleton():
    joint("Root", None, (0, 0, 720), (0, 0, 660), (180, 180, 180))
    joint("Hips", "Root", (0, 0, 501), (0, 0, 456))
    joint("Spine", "Hips", (0, 0, 456), (0, 0, 414))
    joint("Chest", "Spine", (0, 0, 414), (0, 0, 360))
    joint("Neck", "Chest", (0, 0, 360), (0, 0, 332), (20, 30, 20))
    joint("Head", "Neck", (0, 0, 332), (0, 0, 155), (33, 65, 32))
    joint("Curl", "Head", (0, 0, 125), (-16, 0, 65))
    joint("Tail", "Hips", (12, 73, 546), (146, 145, 567), (50, 55, 42))
    joint("Tip", "Tail", (146, 145, 567), (214, 128, 438))
    for s, side in [(1, ".L"), (-1, ".R")]:

        def add(key, par, a, b, lim):
            joint(
                key + side,
                par if par in ["Head", "Chest", "Hips"] else par + side,
                *mirrored(s, [a, b]),
                lim,
            )

        add("Ear", "Head", (111, 15, 186), (205, 28, 21), (32, 40, 32))
        add("Lock", "Head", (117, -58, 222), (105, -81, 324), (25, 28, 24))
        add("Shoulder", "Chest", (29, 0, 379), (66, 0, 390), (25, 28, 28))
        add("UpperArm", "Shoulder", (66, 0, 390), (109, -7, 448), (100, 90, 118))
        add("LowerArm", "UpperArm", (109, -7, 448), (157, -19, 510), (120, 110, 105))
        add("Hand", "LowerArm", (157, -19, 510), (181, -29, 543), (55, 65, 55))
        add("UpperLeg", "Hips", (38, 0, 500), (44, -7, 587), (100, 48, 52))
        add("LowerLeg", "UpperLeg", (44, -7, 587), (48, 0, 660), (115, 36, 34))
        add("Foot", "LowerLeg", (48, 0, 660), (48, -63, 688), (45, 36, 38))
    arm = bpy.data.armatures.new("Folio")
    ob = bpy.data.objects.new("Yuzu", arm)
    bpy.context.collection.objects.link(ob)
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.mode_set(mode="EDIT")
    for name, j in joints.items():
        b = arm.edit_bones.new(name)
        b.head = world(j["head"])
        b.tail = world(j["tail"])
        if j["parent"]:
            b.parent = arm.edit_bones[j["parent"]]
    for k in ("Hand.L", "Hand.R", "Foot.L", "Foot.R"):
        b = arm.edit_bones.new("IK_" + k)
        b.use_deform = False
        b.head = arm.edit_bones[k].head
        b.tail = b.head + V((0, -0.22, 0))
        b.parent = arm.edit_bones["Root"]
    bpy.ops.object.mode_set(mode="OBJECT")
    for k in ("Hand.L", "Hand.R", "Foot.L", "Foot.R"):
        p = ob.pose.bones[k].parent
        p.use_ik_limit_x = True
        p.ik_min_x = -1.95
        p.ik_max_x = 1.95
        p.use_ik_limit_z = True
        p.ik_min_z = -1.88
        p.ik_max_z = 1.88
        con = p.constraints.new("IK")
        con.target = ob
        con.subtarget = "IK_" + k
        con.chain_count = 2
        con.use_stretch = False
        con.influence = 0
        ob.pose.bones["IK_" + k].color.palette = "THEME04"
    arm.display_type = "OCTAHEDRAL"
    ob.show_in_front = True
    return ob


def bind(objects, arm):
    for o in objects:
        o.parent = arm
        o.modifiers.new("FK", "ARMATURE").object = arm
        assert all(abs(sum(g.weight for g in v.groups) - 1) < 1e-5 for v in o.data.vertices)


def pose(arm, angles):
    # XYZ editor rotations in the parent rest frame, independent of bone roll.
    basis = Quaternion((1, 0, 0), pi / 2)
    for k in joints:
        b = arm.pose.bones[k]
        bind = b.bone.matrix_local.to_quaternion()
        q = Euler([math.radians(v) for v in angles.get(k, (0, 0, 0))], "ZYX").to_quaternion()
        b.rotation_quaternion = bind.inverted() @ basis @ q @ basis.inverted() @ bind
    arm.pose.bones["Root"].location.z = 0
    arm.pose.bones["Root"].location.y = angles.get("lift", 0)
    bpy.context.view_layer.update()


def expression(objects, values):
    for o in objects:
        if o.data.shape_keys:
            for b in list(o.data.shape_keys.key_blocks)[1:]:
                b.value = values.get(b.name, 0)
