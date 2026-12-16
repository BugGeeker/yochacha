"""Flowing locks with a lenticular cross-section, a painted ridge and a rolled tip."""

from geometry import *
from portrait import smooth


def lock(part, keys, ref=(0, 1, 0), tone=0, steps=5, n=18, shine=(), paint=None):
    keys = list(keys)
    radii = [(r[3], r[4], 0) for r in keys]
    length = len(keys) - 1

    def at(t, a):
        center = sample(keys, t)
        tangent = (
            sample(keys, min(t + 0.005, length)) - sample(keys, max(0, t - 0.005))
        ).normalized()
        side = V(ref).cross(tangent).normalized()
        normal = tangent.cross(side)
        w, h, _ = sample(radii, t)
        u = cos(a)
        depth = sin(a) * (1 - 0.19 * u * u + 0.07 * u)
        return center + side * (max(0.12, w) * u) + normal * (max(0.12, h) * depth)

    def silk(u, v, p):
        # Pale peach crown. A staggered violet underside and narrow arc of
        # reflected light on the bend replace the cylindrical central gloss.
        x = cos(2 * pi * u)
        flank = abs(x)
        warm = mix("fff5e7", "ffe4d8", smooth(v * 1.25))
        c = mix(warm, "efbecd", 0.24 * tone + 0.16 * smooth((flank - 0.55) * 2.6))
        streak = 0.065 * cos(5 * x + v * 3) + 0.04 * sin(9 * x - v * 2)
        edge = 0.91 - 0.34 * tone - 0.13 * flank + 0.055 * x + streak
        amount = (0.19 * smooth((v - 0.35) * 2) + 0.68 * smooth((v - edge) * 11)) * sat(0.25 + tone)
        c = mix(c, "ad7ee0" if tone > 0.85 else "c994d6", amount)
        c = mix(c, "9864c3", smooth((flank - 0.88) / 0.12) * (0.37 + 0.24 * v))
        return mix(c, "fff3df", 0.32 * smooth((v - 0.84) * 6) * (1 - tone))

    cage = [[at(t / steps, j * 2 * pi / n) for j in range(n)] for t in range(length * steps + 1)]
    part.grid(cage, silk)

    # Brush paths in the local coordinates of this lock. Interpolate on its
    # actual mesh to keep the tapered colour accents seated even at grazing angles.
    def pigment(angle, t):
        a = (angle / (2 * pi) % 1) * n
        j = int(a)
        f = a - j
        i = min(int(t * steps), len(cage) - 2)

        def row(k):
            return cage[k][j].lerp(cage[k][(j + 1) % n], f)

        p = row(i).lerp(row(i + 1), t * steps - i)
        return p + (p - sample(keys, t)).normalized() * 0.43

    def brush(u, t, w, h, color, slant=0, base=1.5 * pi):
        target = groups["Silk" + (part.bone[4:] if part.bone.startswith("Lock") else "")]
        rows = []
        count = max(6, round(3 * h * steps))
        for k in range(count + 1):
            f = 2 * k / count - 1
            taper = max(0.003, 1 - abs(f) ** 1.32) ** 0.81
            rows.append(
                [pigment(base + u + f * slant + j * w * taper, t + h * f) for j in (-1, 0, 1)]
            )
        target.grid(rows, color, False, False)

    for i, (u, t, w, h) in enumerate(shine):
        brush(u, t, w, h, "fffefa" if i % 3 != 1 else "fff9ef", 0.028)
    if part.name == "Fringe" and shine:
        brush(-0.69, 2.75, 0.036, 1.42, "eec7ce", 0.08)
        brush(-0.85, 1.64, 0.071, 1.42, "d89fb3", -0.21)
        brush(0.62, 1.25, 0.068, 1.04, "e4b6c2", 0.28)
        brush(-0.58, 3.99, 0.022, 0.78, "ffefdf", 0.05)
        brush(0.91, 3.8, 0.052, 1.31, "d29abd", -0.18)
        brush(0.63, 2.68, 0.013, 0.24, "fffbf6", 0.024)
        brush(-0.25, 2.78, 0.058, 0.14, "fff9f2", 0.035)
        brush(-0.14, 2.74, 0.019, 0.071, "fffbf6", 0.014)
    if paint == "temple":
        s = 1 if keys[-1][0] > 0 else -1
        brush(-0.9 * s, 2.83, 0.058, 1.68, "d495b5", 0.13 * s)
        brush(-0.72 * s, 3.45, 0.022, 0.69, "fff8eb", 0.08 * s)
        brush(0.78 * s, 2.39, 0.022, 0.93, "efc3cb", -0.12 * s)
        brush(s * 0.34, 1.38, 0.045, 1.12, "d5a4ba", s * 0.35)
        brush(s * 0.58, 1.91, 0.031, 0.49, "fffbf1", s * 0.14)
    if paint == "wing":
        s = 1 if keys[-1][0] > 0 else -1
        brush(-0.61 * s, 3.5, 0.134, 1.1, "dbadcf", s * 0.14)
        brush(-0.42 * s, 3.9, 0.045, 0.63, "fbe1e1", s * 0.12)
        brush(0.39 * s, 3.51, 0.04, 0.76, "fff5eb", s * 0.066)
    if paint == "back":
        for a in (-1, 1):
            brush(a * 0.85, 2.53, 0.036, 1.94, "d399b8", -0.09 * a, pi / 2)
        for i in range(4):
            brush(
                -0.66 + i * 0.13,
                1.72 + i * 0.018,
                0.05 if i % 2 == 0 else 0.025,
                0.08 + 0.038 * (i % 3),
                "fff8ee",
                0.017,
                pi / 2,
            )
    if paint == "cheek":
        s = 1 if keys[-1][0] > 0 else -1
        for i in range(2):
            brush(
                s * (0.37 + 0.2 * i),
                2.69 - i * 0.23,
                0.085 - i * 0.04,
                0.72 - i * 0.27,
                "e2b9fc",
                s * 0.12,
            )


def sculpt():
    Part("Silk", "Light", "Head")
    for side in (".L", ".R"):
        Part("Silk" + side, "Light", "Lock" + side)
    hair = Part("Mantle", "Hair", "Head")

    # The base cap has a low nape. All fan roots emerge tangentially from the cap.
    def cap(p, a, t):
        x, y, z = p
        return x, y, z - (z - 116) * 0.61 * smooth((cos(a) + 0.19) / 0.86)

    hair.loft(
        [
            (0, 10, 113, 3, 4),
            (0, 10, 115, 34, 36),
            (0, 10, 124, 64, 62),
            (0, 10, 140, 93, 92),
            (0, 10, 166, 118, 114),
            (0, 10, 197, 138, 132),
            (0, 10, 232, 150, 144),
            (0, 11, 276, 152, 142),
            (0, 10, 310, 140, 129),
            (0, 9, 332, 115, 105),
            (0, 8, 344, 75, 63),
            (0, 6, 347, 42, 33),
        ],
        lambda u, v, p: mix("fff3e3", "dca5cb", 0.76 * smooth((p[2] - 229) / 130)),
        56,
        3,
        1,
        cap,
    )

    for s, side in [(1, ".L"), (-1, ".R")]:
        # Lower-layer nape follows the skull. Three different directions of curl.
        def fan(keys, tone=0.7, ref=(0, 1, 0), **kwargs):
            lock(hair, mirrored(s, keys), ref, tone, **kwargs)

        # Fan out across the cheek, then bend back in depth. Each lock
        # should read as an arc in both the profile and the front view.
        fan(
            [
                (62, 36, 175, 12, 10),
                (105, 62, 234, 49, 55),
                (133, 89, 289, 50, 46),
                (161, 118, 316, 26, 29),
                (202, 173, 309, 0.2, 0.25),
            ],
            0.91,
            (-0.72 * s, 0.69, 0),
        )
        fan(
            [
                (66, 12, 203, 12, 15),
                (107, 25, 265, 41, 51),
                (108, 61, 317, 32, 34),
                (121, 104, 340, 14, 19),
                (141, 147, 350, 0.2, 0.3),
            ],
            0.91,
            (-0.57 * s, 0.82, 0),
        )
        fan(
            [
                (86, 12, 175, 10, 13),
                (123, -12, 217, 36, 40),
                (144, -5, 260, 43, 43),
                (177, 31, 278, 31, 32),
                (211, 71, 276, 17, 19),
                (235, 116, 256, 0.25, 0.26),
            ],
            0.32,
            (-0.7 * s, 0.71, 0),
            n=22,
            steps=6,
            paint="wing",
        )
        fan(
            [
                (96, 2, 176, 9, 9),
                (127, 1, 212, 24, 27),
                (156, 23, 234, 20, 20),
                (190, 94, 225, 0.2, 0.4),
            ],
            0.71,
            (-0.68 * s, 0.74, 0),
        )
        fan(
            [
                (69, 33, 165, 9, 6),
                (99, 67, 201, 31, 19),
                (118, 104, 251, 45, 25),
                (143, 138, 287, 30, 20),
                (178, 184, 275, 0.3, 0.2),
            ],
            0.49,
            (-0.85 * s, 0.52, 0),
        )
        fan(
            [
                (32, 54, 213, 14, 15),
                (48, 97, 272, 48, 32),
                (58, 115, 321, 34, 26),
                (71, 136, 341, 14, 16),
                (85, 167, 344, 0.2, 0.2),
            ],
            0.83,
        )
        fan(
            [
                (17, 32, 134, 5, 4),
                (41, 101, 170, 38, 17),
                (65, 137, 230, 48, 23),
                (94, 143, 272, 34, 17),
                (124, 133, 292, 13, 10),
                (155, 141, 280, 0.24, 0.22),
            ],
            0.38,
            (0.5 * s, 1, 0),
        )
        fan(
            [
                (37, 86, 160, 9, 6),
                (66, 126, 204, 29, 17),
                (102, 126, 243, 31, 23),
                (138, 130, 256, 16, 15),
                (182, 156, 236, 0.2, 0.2),
            ],
            0.31,
            (0.26 * s, 1, 0),
        )
        fan(
            [
                (20, 86, 193, 7, 4),
                (41, 144, 255, 31, 16),
                (62, 151, 288, 15, 11),
                (97, 152, 310, 0.22, 0.2),
            ],
            0.61,
            (0.21 * s, 1, 0),
        )
        # Tapered outer cheek, violet underlock and a smaller countercurl.
        cheek = Part("SideLock" + side, "Hair", "Lock" + side)
        for keys, tone in [
            (
                [
                    (110, -33, 192, 6, 6),
                    (138, -42, 236, 23, 23),
                    (132, -35, 285, 24, 29),
                    (119, -6, 315, 15, 15),
                    (112, 31, 317, 0.14, 0.16),
                ],
                0.59,
            ),
            (
                [
                    (108, -39, 210, 12, 14),
                    (124, -65, 262, 22, 24),
                    (118, -75, 308, 22, 24),
                    (97, -88, 335, 14, 15),
                    (66, -108, 355, 0.2, 0.21),
                ],
                0.94,
            ),
            (
                [
                    (110, -52, 215, 8, 9),
                    (120, -82, 255, 19, 19),
                    (111, -99, 293, 16, 17),
                    (94, -109, 308, 9, 9),
                    (68, -120, 313, 0.15, 0.2),
                ],
                0.33,
            ),
        ]:
            lock(
                cheek,
                mirrored(s, keys),
                ref=(0.52 * s, 0.86, 0),
                tone=tone,
                n=20,
                steps=6,
                paint="cheek" if tone == 0.94 else None,
            )
        # A fine undercurl and an outer flick frame the painted violet tips.
        lock(
            cheek,
            mirrored(
                s,
                [
                    (135, -53, 247, 3, 4),
                    (138, -68, 282, 10, 10),
                    (136, -69, 315, 6, 6),
                    (121, -70, 338, 3, 3),
                    (112, -74, 344, 0.1, 0.12),
                ],
            ),
            ref=(s * 0.23, 0.97, 0),
            tone=0.83,
            n=12,
            steps=4,
        )
        fan(
            [
                (127, 3, 238, 4, 5),
                (155, 13, 279, 13, 14),
                (174, 38, 300, 9, 7),
                (203, 74, 304, 0.15, 0.14),
            ],
            0.65,
            (-0.72 * s, 0.69, 0),
            steps=4,
            n=12,
        )
        fan(
            [
                (109, -28, 191, 8, 8),
                (135, -52, 231, 20, 25),
                (147, -39, 263, 22, 24),
                (159, -12, 284, 10, 13),
                (173, 26, 289, 0.13, 0.1),
            ],
            0.45,
            (-0.85 * s, 0.52, 0),
            steps=5,
            n=16,
        )
        fan(
            [
                (33, 135, 215, 9, 8),
                (55, 155, 252, 24, 15),
                (76, 157, 281, 14, 12),
                (98, 149, 295, 0.18, 0.16),
            ],
            0.53,
            steps=4,
            n=14,
        )
        # A thin split follows the curve of the heavy lock, leaving a wedge
        # of negative space under its tip in the front silhouette.
        fan(
            [
                (158, 14, 272, 4, 4),
                (181, 41, 295, 8, 8),
                (201, 62, 298, 5, 5),
                (218, 84, 291, 2.4, 2.4),
                (227, 101, 282, 0.13, 0.12),
            ],
            0.54,
            (-0.71 * s, 0.7, 0),
            steps=4,
            n=10,
        )
        fan(
            [
                (94, -77, 181, 5, 5),
                (125, -96, 207, 7.2, 6),
                (150, -90, 219, 5, 5),
                (170, -65, 220, 1.9, 2.5),
                (180, -47, 215, 0.16, 0.16),
            ],
            0.36,
            (-0.44 * s, 0.9, 0),
            steps=4,
            n=10,
        )
        lock(
            cheek,
            mirrored(
                s,
                [
                    (105, -78, 227, 4, 3),
                    (114, -98, 265, 5, 5),
                    (108, -113, 293, 3.7, 4),
                    (96, -122, 301, 1.68, 2.35),
                    (80, -130, 307, 0.12, 0.12),
                ],
            ),
            tone=0.53,
            n=10,
            steps=4,
        )
        # Two arcs sweep away from the central part; their ends turn up in profile.
        fan(
            [
                (3, -3, 116, 4, 3),
                (52, -49, 137, 25, 23),
                (96, -67, 174, 31, 32),
                (133, -66, 204, 25, 27),
                (164, -39, 212, 15, 16),
                (191, 8, 202, 0.2, 0.2),
            ],
            0.57,
            (-0.57 * s, 0.82, 0),
            steps=6,
            n=22,
        )
        fan(
            [
                (2, -5, 117, 3, 4),
                (33, -74, 132, 25, 21),
                (58, -114, 166, 32, 24),
                (84, -125, 205, 21, 18),
                (115, -113, 232, 12, 12),
                (149, -76, 245, 0.16, 0.2),
            ],
            0.21,
            paint="temple",
            n=24,
            steps=7,
            shine=[]
            if s == 1
            else [
                (0.09, 2.27, 0.081, 0.13),
                (0.27, 2.26, 0.052, 0.075),
                (0.43, 2.25, 0.038, 0.079),
            ],
        )
        fan(
            [
                (55, -36, 142, 4, 6),
                (92, -83, 174, 12, 15),
                (135, -92, 205, 11, 12),
                (163, -67, 211, 6, 7),
                (187, -43, 204, 0.14, 0.14),
            ],
            0.16,
        )
    lock(
        hair,
        [
            (0, 14, 116, 5, 6),
            (0, 85, 143, 35, 15),
            (0, 137, 193, 51, 21),
            (0, 157, 245, 47, 23),
            (0, 157, 282, 25, 17),
            (3, 139, 318, 0.23, 0.25),
        ],
        tone=0.31,
        paint="back",
        steps=7,
        n=24,
    )
    fringe = Part("Fringe", "Hair", "Head")
    lock(
        fringe,
        [
            (2, -18, 119, 6, 4),
            (-15, -91, 146, 20, 13),
            (-31, -133, 185, 18, 14),
            (-33, -143, 220, 11, 9),
            (-17, -145, 251, 0.2, 0.12),
        ],
        tone=0.57,
        n=18,
    )
    lock(
        fringe,
        [
            (4, -18, 119, 5, 7),
            (22, -88, 145, 24, 14),
            (32, -130, 187, 19, 16),
            (30, -142, 223, 11, 8),
            (16, -140, 248, 0.2, 0.12),
        ],
        tone=0.44,
        n=18,
    )
    lock(
        fringe,
        [
            (-1, 0, 114, 1.5, 2),
            (-5, -65, 127, 24, 16),
            (-6, -118, 157, 36, 21),
            (-6, -145, 195, 35, 19),
            (-1, -151, 226, 22, 15),
            (9, -146, 250, 10, 8),
            (16, -144, 262, 0.18, 0.12),
        ],
        tone=0.3,
        n=30,
        steps=7,
        shine=[
            (-0.56, 2.5, 0.072, 0.196),
            (-0.43, 2.57, 0.029, 0.12),
            (-0.32, 2.59, 0.043, 0.082),
            (0.14, 2.69, 0.028, 0.126),
            (0.26, 2.72, 0.064, 0.152),
            (0.42, 2.69, 0.047, 0.09),
        ],
    )
    lock(
        fringe,
        [
            (-15, -90, 140, 4, 4),
            (-29, -135, 180, 9, 8),
            (-35, -155, 214, 6, 6),
            (-30, -160, 236, 2.7, 3),
            (-23, -158, 247, 0.13, 0.13),
        ],
        tone=0.43,
        steps=5,
        n=12,
    )
    lock(
        fringe,
        [
            (0, -108, 153, 3, 4),
            (4, -149, 188, 7, 9),
            (7, -166, 218, 5, 4),
            (14, -163, 243, 2.4, 2),
            (17, -153, 253, 0.15, 0.16),
        ],
        tone=0.22,
        steps=5,
        n=12,
    )
    curl = Part("Bookmark", "Hair", "Curl")
    lock(
        curl,
        [
            (1, 1, 124, 1, 1),
            (-21, -23, 96, 8, 7),
            (-28, -34, 69, 14, 11),
            (-14, -15, 51, 16, 12),
            (10, 8, 47, 10, 10),
            (29, 32, 53, 5, 6),
            (36, 42, 69, 3, 3.5),
            (31, 45, 83, 0.14, 0.16),
        ],
        ref=(-0.64, 0.77, 0),
        tone=0.32,
        n=18,
    )
