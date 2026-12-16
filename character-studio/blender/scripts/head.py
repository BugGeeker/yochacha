from geometry import *

from portrait import front, skull

import hair


def sculpt():
    skull()
    hair.sculpt()
    for s, side in [(1, ".L"), (-1, ".R")]:
        ear = Part("Velvet" + side, "Ear", "Ear" + side)
        # concave cup in local u / length space; raised lip, recessed lavender lining
        sections = [
            (107, 16, 222, 46, 34),
            (132, 13, 184, 64, 38),
            (151, 15, 141, 58, 33),
            (172, 19, 95, 43, 26),
            (192, 24, 52, 22, 15),
            (204, 27, 25, 6, 5),
            (205, 28, 21, 1, 1),
        ]

        def cup(q, a, t):
            depth = sin(a)
            return (s * q.x, q.y + max(0, -depth) ** 6 * 34 * sat((5 - t) / 2), q.z)

        ear.strand(
            sections,
            lambda u, v, p: (
                mix("63418a", "36214e", v)
                if not 0.642 < u < 0.798 or v > 0.74
                else mix("b888eb", "f6b4d9", sat(1 - v))
            ),
            52,
            6,
            warp=cup,
        )
        for line in [
            [(127, -11, 199, 22, 11), (149, -14, 152, 20, 11), (173, -12, 105, 0.5, 0.5)],
            [(139, -16, 186, 19, 10), (165, -17, 169, 14, 9), (189, -15, 158, 0.3, 0.4)],
            [(136, -12, 176, 16, 10), (161, -17, 197, 11, 10), (172, -12, 213, 0.4, 0.4)],
        ]:
            ear.strand(mirrored(s, line), cream)
        for v in ear.pts:
            v.y += 0.66 * (s * v.x - 121)
    clip = Part("Solstice", "Enamel", "Head")
    badge(clip, 97, -138, 161, 23, 39)
    for z in [201, 212]:
        clip.strand(
            [
                (90, -148, z, 1, 2),
                (94, -148, z, 4, 4),
                (127, -119, z - 12, 4, 5),
                (131, -114, z - 14, 1, 1),
            ],
            lambda u, v, p: mix("ff9822", "ffe698", sat(0.45 + cos(2 * pi * u) * 0.55)),
            12,
            4,
        )
