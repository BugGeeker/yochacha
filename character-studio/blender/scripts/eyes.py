"""Flush curved sclera and iris. Both lids slide, leaving the pupil at full height."""

from geometry import *
from portrait import cornea, front, cream, smooth


def iris_layer(ob, s, cx, cz, w, h, d, color, n=32, m=4, star=1):
    rows = []
    for i in range(m + 1):
        row = []
        for j in range(n):
            a = j * 2 * pi / n
            t = max(0.002, i / m)
            f = 1 - 0.18 * abs(sin(2 * a)) if star > 2 else 1
            x = s * (cx + w * t * f * powr(sin(a), star))
            z = cz + h * t * f * powr(cos(a), star)
            row.append((x, cornea(x, z) - d, z))
        rows.append(row)
    ob.grid(rows, color, False)


def lens(s, side):
    iris = Part("Iris." + side, "Iris", "Head")

    def curve(u, lower):
        arc = max(0, 1 - u * u) ** 0.56
        return 270 - 4 * u + (26.5 if lower else -31) * arc

    def x_at(u):
        return s * (55 + 36 * u)

    def globe(key):
        rows = []
        for i in range(13):
            v = i / 12
            row = []
            for j in range(33):
                u = sin((j / 32 - 0.5) * 3.13)
                x = x_at(u)
                z = curve(u, False) * (1 - v) + curve(u, True) * v
                if key == "Wide":
                    z += (v - 0.5) * 7 * (1 - u * u)
                closing = key.startswith(("Joy", "Wink"))
                row.append(
                    (
                        x - (u * s * 2 if closing else 0),
                        cornea(x, z) + (2 if closing else 0),
                        z + (268 - z) * 0.15 * closing,
                    )
                )
            rows.append(row)
        return rows

    whitepart = Part("Sclera." + side, "Iris", "Head")
    whitepart.grid(
        globe(""), lambda u, v, p: mix("b48ba5", "fffcf7", smooth(v * 1.94 + 0.01)), False, False
    )
    keys = ["Wink" + side, "Joy" + side, "Wide"]
    whitepart.indexed = {key: [p for row in globe(key) for p in row] for key in keys}
    # Limbus fades out to warm peach below the pupil.
    iris_layer(
        iris,
        s,
        51,
        268,
        24.6,
        28.55,
        0.5,
        lambda u, v, p: mix("391635", "fa9161", smooth((p[2] - 270) / 26)),
        48,
        6,
    )

    def tint(u, v, p):
        z = p[2]
        c = mix("371743", "7b388d", smooth((z - 240) / 22))
        curve = z + 0.012 * (abs(p[0]) - 51) ** 2 + 1.6 * sin((abs(p[0]) - 39) * 0.29)
        c = mix(c, "c94f8b", 0.55 * smooth((curve - 265) / 6))
        c = mix(c, "ff7949", smooth((curve - 272) / 16))
        return mix(c, "ffcf53", smooth((z - 281) / 12))

    iris_layer(iris, s, 51, 268, 22.7, 27.2, 0.98, tint, 52, 10)
    iris_layer(
        iris,
        s,
        51,
        268,
        7.55,
        11.55,
        1.4,
        lambda u, v, p: mix("35123f", "ab4d94", smooth((p[2] - 255) / 23) * (1 - 0.85 * v**4)),
        32,
        4,
    )
    iris_layer(
        iris,
        s,
        51,
        286.55,
        11.45,
        8.72,
        1.5,
        lambda u, v, p: mix("ffb632", "fff691", smooth((p[2] - 281) / 12)),
        32,
        3,
    )
    iris_layer(iris, s, 51, 289.6, 7.3, 5.36, 1.9, "ffe787", 26, 2)
    for x, z, w, h, c, star in [
        (51 - 11 * s, 257.2, 4.6, 5.45, "fffaff", 1),
        (51 + 11 * s, 255.3, 4.1, 5.3, "fff1ff", 2.42),
        (51 - 14 * s, 276, 2, 2.7, "ffa6bd", 1.4),
        (51 + 15.6 * s, 277.6, 5.5, 8.4, "fff9dd", 2.76),
        (51 - 17 * s, 283, 1.4, 2.1, "fff7cd", 1),
        (51 + 13 * s, 286, 1.6, 1.9, "fffdf5", 1),
        (51 + 16 * s, 266, 0.92, 2.15, "c576dc", 1.35),
    ]:
        iris_layer(iris, s, x, z, w, h, 2.15, c, 24, 2, star)

    def shift(x, y, z, dx, dz):
        # Dampen only the outer rim so the pupil can travel inside the aperture.
        k = 1 - 0.61 * smooth((abs(z - 268) - 16) / 12)
        a, b = x + dx * k, z + dz * k
        return a, y - cornea(x, z) + cornea(a, b), b

    for key, dx, dz in [
        ("LookLeft", 5.3, 0),
        ("LookRight", -5.3, 0),
        ("LookUp", 0, -4),
        ("LookDown", 0, 3.7),
    ]:
        iris.indexed[key] = [shift(*p, dx, dz) for p in iris.pts]
    for key in keys[:2]:
        iris.indexed[key] = [(x, y + 1.54, z) for x, y, z in iris.pts]

    # Eyelid skirt. The inner edges meet at a shared profile, the outer edges
    # sink into the head. Every shape has the same vertex order.
    def seam(u, key):
        return 272.5 - 4 * u + (-12.2 if key.startswith("Joy") else 1) * (1 - u * u)

    # Move the upper lid over the pupil asymmetrically. The two expressions
    # remain legible when the brow is occluded by the fringe.
    def drape(u, key):
        if key not in ("Frown", "Worry"):
            return 0
        sign = -1 if key == "Frown" else 1
        # Smooth falloff at the canthi. Share the profile with the lash line
        # so the two ends still agree with the wink channel when blended.
        extent = 13.7 if key == "Frown" else 9.4
        return extent * (1 + 0.93 * u * sign) * max(0, 1 - u * u) ** 0.61

    keys += ["Frown", "Worry"]

    def edge(u, lower, key):
        if key.startswith(("Joy", "Wink")):
            return seam(u, key)
        return (
            curve(u, lower)
            + (0 if lower else drape(u, key))
            + (3.5 if lower else -3.5) * (1 - u * u) * (key == "Wide")
        )

    def lid(lower, key):
        rows = []
        for j in range(10):
            v = j / 9
            row = []
            for i in range(41):
                u = sin((i / 40 - 0.5) * 3.14)
                x = x_at(u) + (0.8 * u * s if key.startswith(("Joy", "Wink")) else 0)
                z0 = edge(u, lower, key)
                z1 = curve(u, lower) + (15.8 if lower else -11)
                z = z0 + (z1 - z0) * v
                y = cornea(x, z) - 3.2
                # Compensate for chord error through the midpoint of lid travel.
                y -= 0.94 * (1 - v) ** 2
                y += 1.5 * (1 - smooth((abs(x) - 18) / 10))
                q = smooth((v - 0.58) / 0.42 if lower else (v - 0.43) / 0.57)
                row.append((x, y * (1 - q) + (front(x, z) + 1) * q, z))
            rows.append(row)
        return rows

    for lower in (True, False):
        cover = Part(("LowerLid." if lower else "UpperLid.") + side, "Ink", "Head")
        color = lambda u, v, p: (
            mix("fff2df", "f2c7bf", 0.83 * (1 - v) ** 3)
            if not lower
            else mix("fff2df", "e59997", 0.27 * (1 - v) ** 3 + 0.10 * v)
        )
        cover.grid(lid(lower, ""), color, False, False)
        cover.indexed = {k: [p for row in lid(lower, k) for p in row] for k in keys}
    liner = Part("Liner." + side, "Ink", "Head")

    def rim(key):
        rows = []
        closing = key.startswith(("Wink", "Joy"))
        for i in range(49):
            t = i / 48
            u = sin((t - 0.5) * 3.125)
            x = x_at(u)
            z = edge(u, False, key) + (0 if closing else 1.6 * (1 - u * u))
            w = (
                (0.68 + 4.18 * sin(pi * t) ** 0.72)
                if closing
                else (0.23 + 6.15 * sin(pi * t) ** 0.69 * (0.60 + 0.81 * t))
            )
            # Use an actual lid cross section, transitioning to the outer canthus.
            a = (
                math.atan2(
                    -4 * math.cos((t - 0.5) * 3.125) + 31 * u, 36 * math.cos((t - 0.5) * 3.125)
                )
                if not closing
                else 0
            )
            row = []
            for j in range(10):
                p = j * pi / 5
                xx = x + s * sin(a) * w * cos(p)
                zz = z - cos(a) * w * cos(p)
                row.append(
                    (
                        xx,
                        cornea(xx, zz)
                        - 5.42
                        + 1.32 * (1 - smooth((abs(xx) - 18) / 9))
                        + 1.12 * sin(p),
                        zz,
                    )
                )
            rows.append(row)
        return rows

    def lash_ink(u, v, p):
        return mix("30132e", "551932", smooth((p[2] - 246) / 32))

    liner.grid(rim(""), lash_ink)
    liner.indexed = {k: [p for row in rim(k) for p in row] for k in keys}

    # Flat sweeping points, fine outer corner and upper-lid crease.
    def lash(x, z, w, key):
        dx = 0
        if key.startswith(("Joy", "Wink")):
            u = (x - 55) / 36
            dx = -0.17 * (x - 65)
            z = (
                seam(min(1, (x + dx - 55) / 36), key)
                + 0.43 * (z - 258)
                - 4.4 * smooth((x - 86) / 27)
            )
            w *= 0.73
        if key == "Wide":
            z -= 2
        if key in ("Frown", "Worry"):
            # Outer lashes preserve the point at the canthus. The crease
            # tracks the lid across the top of the eye.
            shift = drape((min(84, x) - 55) / 36, key)
            z += shift * (1 - 0.38 * smooth((x - 85) / 21)) - (
                1.8 if key == "Frown" else 0
            ) * smooth((x - 85) / 20)
            if key == "Worry" and x > 84:
                w *= 0.79
        return (
            s * (x + dx),
            cornea(s * (x + dx), z) - 5.58 - 6.7 * smooth((x - 96) / 12),
            z,
            w,
            min(w, 1.15),
        )

    for k in ["", *keys]:
        strokes = Part("Wing." + side, "Ink", "Head")
        for ctrl in [
            [(76, 246, 3), (87, 255, 6), (94, 259, 5.0), (101, 259, 2.7), (108, 255, 0.13)],
            [(68, 239, 0.35), (78, 243, 3.3), (86, 243, 2.7), (92, 239, 0.17)],
            [(96, 258, 5.1), (93, 267, 3.15), (90, 275, 1.9), (84, 286, 0.11)],
            [(29, 242, 0.12), (45, 231, 1.05), (63, 230, 0.18)],
        ]:
            strokes.strand(
                [lash(*p, k) for p in ctrl], lash_ink if ctrl[0][0] != 29 else "b57680", 8, 4
            )
        if not k:
            base = strokes
        else:
            base.indexed[k] = strokes.pts
    groups[base.name] = base
