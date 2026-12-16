from geometry import *
import paws


import coat


def body():
    coat.make()
    bib = Part("Folio", "Collar", "Chest")

    def throat(u, v, p):
        return mix("bc8191", cream, sat((p[2] - 342) / 19))

    bib.loft([(0, 0, 320, 32, 34), (0, 0, 349, 46, 49), (0, 0, 387, 63, 58)], throat, 24, 1)
    bib.loft(
        [(0, 3, 339, 58, 58), (0, 3, 347, 68, 66), (0, 3, 360, 77, 70), (0, 3, 382, 78, 70)],
        "281d41",
        32,
        2,
    )
    # Contrasting shirt front. Two fabric folds turn down into the clasp.
    bib.grid(
        [
            [(x * w, -y + abs(x) ** 2 * 5, z) for x in (-1, -0.5, 0, 0.5, 1)]
            for w, y, z in [
                (32, 53, 325),
                (29, 68, 351),
                (22, 70, 368),
                (11, 76, 389),
                (0.2, 85, 414),
            ]
        ],
        throat,
        False,
        False,
    )
    for z, y, w in [(363, -70, 21), (369, -72, 18)]:
        bib.strand(
            [(-w, y + 2, z, 1, 1), (0, y - 2, z + 7, 1.6, 1.6), (w, y + 2, z, 1, 1)], "d0a5df", 6, 2
        )
    jewel = Part("Sundial", "Enamel", "Chest")
    badge(jewel, 0, -90, 422, 20)
    for s, side in [(1, ".L"), (-1, ".R")]:
        silk = "8970ff" if s > 0 else "b6a6ff"

        def collar(p, a, t):
            x, y, z = p
            return (
                s * x,
                y,
                z + 32 * (1 - abs(sin(a))) ** 1.6 - 4 * abs(sin(a)) ** 3 + 4 * sin(2 * a) ** 2,
            )

        # Each lapel follows a half ellipse with a V-shaped fall.
        rows = []
        for z, w, h in [
            (336, 54, 50),
            (345, 71, 61),
            (365, 93, 74),
            (386, 112, 83),
            (391, 117, 85),
            (397, 120, 87),
            (401, 119, 86),
            (402, 112, 80),
            (398, 105, 77),
            (393, 100, 75),
            (389, 95, 71),
        ]:
            rows.append(
                [
                    collar((w * sin(i * pi / 44), -h * cos(i * pi / 44), z), i * pi / 44, 0)
                    for i in range(45)
                ]
            )
        bib.grid(rows, lambda u, v, p: mix(silk, "493575", sat((v - 0.4) * 3)), False, False)
        bib.strand([(*p, 2.6, 2.6) for p in rows[3]], "fff2dc", 7, 1, ref=(0, 0, 1))
        bib.strand([(*p, 3, 3) for p in rows[5]], "503c8e", 9, 1, ref=(0, 0, 1))
        bib.strand(
            [(x, y, z + 1.5, 1.6, 1.6) for x, y, z in rows[7]], "342149", 9, 1, ref=(0, 0, 1)
        )
        bib.strand(
            mirrored(
                s,
                [
                    (32, -48, 327, 3, 2),
                    (29, -65, 351, 3, 2),
                    (22, -67, 368, 3, 2),
                    (11, -74, 389, 3, 2),
                    (0, -85, 415, 1, 1),
                ],
            ),
            "402858",
            6,
            2,
        )
        paws.sleeve_and_paw(s, side)
        leg = Part(
            "Stocking" + side,
            "Coat",
            lambda p: blend("UpperLeg" + side, "LowerLeg" + side, (p[2] - 555) / 64),
        )
        leg.loft(
            [
                (s * x, y, z, r, r)
                for x, y, z, r in [
                    (38, 0, 489, 31),
                    (40, -4, 542, 35),
                    (44, -6, 574, 32),
                    (44, -6, 588, 30),
                    (45, -4, 608, 29),
                    (47, 0, 641, 26),
                    (48, 0, 673, 22),
                ]
            ],
            "38274e",
            28,
            3,
        )
        paws.boot(s, side)
    tail = Part("Plume", "Tail", lambda p: blend("Tail", "Tip", (p[0] - 112) / 80))
    # Offset the fur boundary along the tail, keeping the outer contour smooth.
    sweep = [
        (12, 73, 546, 24, 27),
        (78, 127, 589, 45, 42),
        (151, 145, 561, 69, 62),
        (184, 141, 487, 67, 61),
        (210, 129, 431, 44, 38),
        (247, 116, 412, 22, 19),
        (280, 104, 432, 0.32, 0.3),
    ]
    widths = [(w, h, 0) for x, y, z, w, h in sweep]

    def plume(u, t):
        phase = 2 * pi * u
        offset = (
            0.50 * powr(cos(5 * phase + 0.32), 0.64) + 0.23 * sin(3 * phase) - 0.20 * sin(phase * 2)
        )
        t += offset * math.exp(-(((t - 3.12) / 1.07) ** 2)) * sat(t) * sat(6 - t)
        point = sample(sweep, t)
        tangent = (sample(sweep, min(6, t + 0.01)) - sample(sweep, max(0, t - 0.01))).normalized()
        lateral = V((0, 1, 0)).cross(tangent).normalized()
        w, h, _ = sample(widths, t)
        a = phase + 0.33 * (t - 3)
        return point + lateral * (w * cos(a)) + tangent.cross(lateral) * (h * sin(a))

    def fur(u, v, p):
        if v < 0.517:
            return mix("583a83", "a669b6", sat(0.11 + 0.91 * v + 0.16 * sin(2 * pi * u)))
        return mix("edc6dd", "fff5de", sat(0.24 + 1.5 * (v - 0.52) + 0.27 * cos(2 * pi * u + 0.8)))

    samples = [k / 10 for k in range(61)] + [3.13]
    tail.grid([[plume(j / 60, t) for j in range(60)] for t in sorted(samples)], fur)
    bag = Part("Archive", "Bag", "Chest")

    def pouch(w, y, d, z, h, c):
        bag.loft(
            [
                (0, y, z + t, w - i, d - i)
                for t, i in [(-h, 8), (-h + 4, 2), (-h + 10, 0), (h - 10, 0), (h - 3, 2), (h, 8)]
            ],
            c,
            36,
            2,
            0.34,
        )

    pouch(86, 84, 34, 462, 65, "362343")
    pouch(80, 99, 24, 461, 60, "55376a")
    pouch(56, 122, 12, 476, 36, "382947")
    for s in [-1, 1]:
        bag.strand(
            [
                (s * x, y, z, w, 5)
                for x, y, z, w in [
                    (60, 60, 373, 10),
                    (64, 104, 399, 10),
                    (65, 121, 434, 10),
                    (65, 122, 468, 9),
                    (65, 122, 476, 0.2),
                ]
            ],
            "392545",
            10,
            3,
        )
        # Rounded wire buckle turns around the strap, with a centre tongue.
        buckle = [
            (
                s * (65 + 12 * powr(sin(j * pi / 16), 0.38)),
                130,
                432 + 10 * powr(cos(j * pi / 16), 0.38),
                2.35,
                2.35,
            )
            for j in range(33)
        ]
        bag.strand(
            buckle, lambda u, v, p: mix("cb621c", "ffd163", 0.5 + 0.5 * sin(2 * pi * u)), 10, 1
        )
        bag.strand(
            [(s * 65, 130, 422, 2, 2), (s * 65, 132, 427, 2, 2), (s * 65, 132, 433, 1, 1)],
            gold,
            10,
            3,
        )
        bag.seed((s * 65, 129, 448), (2.7, 1.65, 2.7), gold, 14, 7)
    label = Part("Postcard", "Logo", "Chest")

    def paper(points, y, c, tilt=0):
        rows = [[(x, depth, z + x * tilt) for x, z in points] for depth in [y - 1, y]]
        label.grid(rows, c)

    paper([(-46, 381), (46, 381), (46, 457), (-46, 457)], 127, "3e2345", 0.125)
    paper([(-44, 384), (44, 384), (44, 457), (-44, 457)], 129, cream, 0.125)
    paper(
        [(-43, 438), (-14, 411), (7, 433), (21, 421), (44, 441), (44, 457), (-43, 457)],
        131,
        "7254c4",
        0.125,
    )
    label.seed((24, 132, 412), (10, 2, 10), sun, 14)
    for s in [-1, 1]:
        paper(
            [(s * 52, 439), (s * 3, 470), (s * 3, 509), (s * 52, 504)],
            136,
            "906bf4" if s < 0 else "cfc0ff",
        )
        paper(
            [(s * 51, 502), (s * 2, 472), (s * 2, 474), (s * 51, 504)],
            138,
            "9e81df" if s > 0 else "6743a9",
        )
    label.seed((0, 137, 468), (10, 4, 10), "392043", 24, 9)
    label.seed((0, 140, 468), (8, 5, 8), sun, 24, 9)
    label.seed((2.5, 145, 465), (1.9, 0.7, 1.4), cream, 12, 5)
