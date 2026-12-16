"""Continuous outer coat and turned hem. Solve the seated cut in rest space."""

from geometry import *
from portrait import smooth
from mathutils import Matrix, Euler


def tailoring(p):
    x, y, z = p
    if z < 456:
        return blend("Chest", "Spine", (z - 406) / 50)
    if z < 501:
        return blend("Spine", "Hips", (z - 456) / 45)
    # A soft transition at the centre avoids splitting the garment as one leg lifts.
    w = 0.38 * smooth((z - 501) / 82)
    t = smooth((x + 50) / 100)
    return {"Hips": 1 - w, "UpperLeg.L": w * t, "UpperLeg.R": w * (1 - t)}


def seated(x, y, z):
    # The visible fold follows the lap; invert the weighted pose so Seated and
    # the leg bones do not lift the cloth twice.
    if z < 456:
        return x, y, z
    t = sat((z - 448) / 149)
    front = smooth((39 - y) / 105)
    target = V(
        (
            x
            * (
                1
                + 0.055 * front * t
                + 0.11 * math.exp(-(((t - 0.35) / 0.19) ** 2)) * sat((20 - y) / 50)
            ),
            y - front * (49 * t + 21 * sin(pi * t) + 19 * math.exp(-(((t - 0.32) / 0.206) ** 2))),
            z - front * 54 * t * t,
        )
    )
    weights = tailoring((x, y, z))
    m = Matrix.Identity(3)
    offset = V()
    for sign, side in ((1, ".L"), (-1, ".R")):
        w = weights.get("UpperLeg" + side, 0)
        if not w:
            continue
        pivot = V((sign * 38, 0, 500))
        axes = Matrix(((1, 0, 0), (0, 0, -1), (0, -1, 0)))
        rot = Euler((math.radians(-74), 0, math.radians(sign * 4)), "ZYX").to_matrix()
        diff = (axes @ rot @ axes - Matrix.Identity(3)) * w
        m += diff
        offset -= diff @ pivot
    return m.inverted() @ (target - offset)


def make():
    ob = Part("Bookbinder", "Coat", tailoring, {"Seated": seated})
    # v, width, depth, panel tag
    rows = [
        (321, 37, 36, 0),
        (352, 45, 44, 0),
        (378, 58, 54, 0),
        (401, 71, 63, 0),
        (420, 71, 63, 0),
        (433, 68, 61, 0),
        (442, 65, 59, 0),
        (444, 65, 59, 0),
        (445, 67, 61, 1),
        (447, 68, 62, 1),
        (456, 68, 63, 1),
        (458, 67, 62, 1),
        (459, 67, 61, 0),
        (464, 72, 64, 0),
        (475, 79, 70, 0),
        (490, 89, 78, 0),
        (505, 97, 84, 0),
        (520, 105, 89, 0),
        (534, 112, 94, 0),
        (547, 119, 98, 0),
        (560, 125, 101, 0),
        (573, 131, 104, 0),
        (584, 136, 106, 0),
        (585, 136.6, 106.3, 2),
        (593, 140, 108, 2),
        (594, 140.4, 108.3, 3),
        (597, 141, 109, 3),
        (599, 140, 108, 3),
        (600, 138, 106, 3),
        (599, 136, 104, 4),
        (593, 134, 102, 4),
        (585, 131, 100, 4),
        (573, 125, 98, 4),
        (560, 119, 95, 4),
        (547, 113, 92, 4),
        (534, 106, 88, 4),
        (520, 99, 83, 4),
        (505, 91, 78, 4),
        (490, 83, 72, 4),
        (475, 73, 64, 4),
    ]
    frontangle = 0.61

    def cut(spec, a):
        z, w, d, tag = spec
        fall = smooth((z - 454) / 145)
        fold = fall * (2.9 * cos(10 * a + 0.15) + 0.6 * cos(14 * a)) * smooth((abs(a) - 0.45) * 3)
        return (
            sin(a) * (w + fold),
            -cos(a) * (d + fold),
            z - 11 * fall * sin(a) ** 2 + 0.55 * fold,
        )

    def textile(u, v, p):
        tag = rows[round(v * (len(rows) - 1))][-1]
        if tag:
            return ["", "2a1c39", "ffe6ca", "281931", "271732"][tag]
        a = (u - 0.5) * 2 * pi
        return mix(
            "362240", "573555", 0.27 + 0.13 * cos(10 * a) + 0.28 * smooth((abs(a) - 0.55) * 12)
        )

    ob.grid([[cut(spec, j * pi / 48) for j in range(-48, 48)] for spec in rows], textile, False)
    for s in (-1, 1):
        # Piping follows the identical section and weight field as the dress.
        tape = []
        for spec in rows[3:25]:
            x, y, z = cut(spec, frontangle * s)
            tape.append([x + 0.45 * s, y - 0.8, z, 2.1, 1.55])
        ob.strand(tape, "ffebcb", 10, 2)
        for ix in (15, 19):
            x, y, z = cut(rows[ix], s * 0.337)
            ob.seed((x, y, z), (10.8, 5, 10.8), "2a182e", 18, 8)
            ob.seed((x, y - 3.2, z), (9, 5.6, 9), lambda u, v, p: mix("ff9b32", "ee5d27", v), 18, 9)
            ob.seed((x - 2.5, y - 8.3, z - 3.2), (2.3, 0.9, 2.2), white, 12, 5)
    return ob
