from rigging import *
from presets import poses


def clips(arm):
    p = list(poses.values())
    wave = p[1]
    clips = {
        "Idle": [
            {},
            {"Chest": [-2, 0, 0], "Head": [1, 4, 2], "Tail": [0, 0, 5]},
            {},
            {"Chest": [-1, 0, 0], "Head": [0, -4, -2], "Tail": [0, 0, -4]},
            {},
        ],
        "Wave": [{}, wave, {**wave, "Hand.L": [0, 0, 30], "LowerArm.L": [0, -8, 53]}, wave, {}],
        "Happy": [{}, p[9], p[8], p[5], {}],
        "Thinking": [{}, p[7], {**p[7], "Head": [-7, 9, 11]}, p[7], {}],
        "Nod": [{}, {"Head": [-6, 0, 0]}, {"Head": [15, 0, 0]}, {}],
        "ShakeHead": [{}, {"Head": [0, 23, 0]}, {"Head": [0, -23, 0]}, {}],
        "Jump": [{}, {**p[9], "lift": -0.07}, p[6], {**p[2], "lift": -0.06}, {}],
        "Sleep": [p[15], {**p[15], "Head": [19, 0, -12]}, p[15]],
        "WakeUp": [p[15], p[13], p[5], {}],
        "Talk": [{}, p[4], {"Head": [6, 0, -4]}, p[3], {}],
        "Walk": [
            {},
            p[10],
            {},
            {
                k.replace(".L", ".T").replace(".R", ".L").replace(".T", ".R"): [v[0], -v[1], -v[2]]
                for k, v in p[10].items()
            },
            {},
        ],
        "Loading": [{}, p[7], {"Head": [2, 14, -13], "Tip": [0, 0, 13]}, {}],
        "Success": [{}, p[2], p[8], wave, {}],
        "Error": [{}, {"Head": [-8, 0, 0]}, p[15], p[15], {}],
    }
    # Move the elbows out before the paws meet in front of the skirt.
    # Preserve clip duration and the poses at both ends of each swing.
    approach = {
        "UpperArm.L": [-22, -7, 15],
        "UpperArm.R": [-22, 7, -15],
        "LowerArm.L": [-17, -14, 4],
        "LowerArm.R": [-17, 14, -4],
    }
    arcs = {
        "Happy": {0.5: approach},
        "Jump": {0.5: {**approach, "lift": -0.035}, 3.5: {**approach, "lift": -0.03}},
        "Success": {0.5: approach},
    }
    arm.animation_data_create()
    for name, frames in clips.items():
        action = bpy.data.actions.new(name)
        action.use_fake_user = True
        arm.animation_data.action = action
        spacing = (
            23
            if name in ("Idle", "Sleep")
            else 8
            if name in ("Jump", "Walk", "Nod", "ShakeHead")
            else 13
        )
        timing = dict(enumerate(frames))
        timing.update(arcs.get(name, {}))
        for i, f in sorted(timing.items()):
            time = 1 + round(i * spacing)
            pose(arm, {**f, "Curl": [0, 0, 7 * sin(i * pi / 2) if i < len(frames) - 1 else 0]})
            for k in joints:
                arm.pose.bones[k].keyframe_insert("rotation_quaternion", frame=time)
            arm.pose.bones["Root"].keyframe_insert("location", frame=time)
        arm.animation_data.action = None
    pose(arm, {})
