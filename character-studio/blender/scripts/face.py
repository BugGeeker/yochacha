from portrait import front, mouth
from geometry import *


def project(fn):
    def morph(x, y, z):
        a, b = fn(x, z)
        return a, y + front(a, b) - front(x, z), b

    return morph


def bulge(x, z):
    return 4 * sat(1 - ((abs(x) - 55) / 42) ** 2 - ((z - 268) / 35) ** 2)


def line(ob, s, ctrl, d, color, n=8):
    ob.strand(
        [(s * x, front(x, z) - d - bulge(x, z), z, w, min(w, 1.6)) for x, z, w in ctrl], color, n, 3
    )


def build():
    nose = Part("Nose", "Ink", "Head")
    nose.loft(
        [
            (0, -154, 287, 4, 2),
            (0, -154, 288, 7, 4),
            (0, -154, 289.5, 8, 5),
            (0, -155, 291, 7.3, 5.2),
            (0, -155, 294, 3.8, 4),
            (0, -155, 295.6, 1.24, 2),
        ],
        lambda u, v, p: mix("502537", "a34f4f", 0.74 * max(0, 1 - abs(v - 0.48) * 2)),
        32,
        3,
    )
    nose.seed((-2, -159.1, 290), (1.4, 0.46, 0.72), "ffccb1")
    # Seat the nose into the new nasal plane without burying its lower edge.
    for point in nose.pts:
        point.y += front(0, 291) + 153.45

    from eyes import lens

    def eye_side(s, side):
        lens(s, side)
        brow = Part(
            "Brow." + side,
            "Ink",
            "Head",
            {
                "Frown": project(lambda x, z: (x, z + (56 - abs(x)) * 0.65 + 14)),
                "Worry": project(lambda x, z: (x, z + (abs(x) - 48) * 0.67 + 7)),
                "Raise" + side: project(lambda x, z: (x, z - 10)),
            },
        )
        line(brow, s, [(29, 226, 0.3), (42, 218, 3.7), (53, 216, 3), (71, 219, 0.3)], 2.5, "76496b")
        cheek = Part(
            "Rouge." + side,
            "Ink",
            "Head",
            {"Blush": project(lambda x, z: (x, 301 + (z - 301) * 2))},
        )
        for i in range(3):
            line(
                cheek,
                s,
                [
                    (67 + i * 7, 304 - i, 0.6),
                    (70 + i * 7, 301 - i, 1.65),
                    (73 + i * 7, 298 - i, 0.3),
                ],
                1.6,
                "ff9194",
                6,
            )

    eye_side(1, "Left")
    eye_side(-1, "Right")

    mouth()
