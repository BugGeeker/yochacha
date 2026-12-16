"""Bell cuff and paw in the same forearm frame, plus stitched leather gaiters."""

from geometry import *
from portrait import smooth


def sleeve_and_paw(s, side):
    shoulder = V((66 * s, 0, 390))
    wrist = V((157 * s, -19, 510))
    axis = (wrist - shoulder).normalized()
    span = V((0, 1, 0)).cross(axis).normalized() * s
    inner = axis.cross(span) * s
    length = (wrist - shoulder).length

    def along(p):
        return (V(p) - shoulder).dot(axis)

    def sleeveskin(p):
        t = along(p)
        return blend("UpperArm" + side, "LowerArm" + side, (t - 43) / 56)

    arm = Part("Bell" + side, "Coat", sleeveskin)
    # The fabric turns inward over a rounded binding and continues up the arm.
    # No cap spans the cuff or the cream stripe. All rings form one surface.
    rings = [
        (-21, 3, "34213e"),
        (-19, 13, "382842"),
        (-11, 24, "402749"),
        (0, 28, "463052"),
        (15, 29, "482949"),
        (35, 28, "472844"),
        (46, 27.6, "402446"),
        (58, 28.2, "462a50"),
        (68, 28.8, "392444"),
        (76, 29.5, "422848"),
        (85, 31, "432849"),
        (96, 34, "482e52"),
        (115, 39.2, "4b3154"),
        (132, 44.1, "4e3154"),
        (133.2, 44.4, "34213c"),
        (134, 44.8, "ffe0c5"),
        (141.5, 46.6, "fff3d9"),
        (142.2, 46.7, "342242"),
        (147, 47.7, "4e304a"),
        (150, 48, "42233f"),
        (152, 47.6, "39203a"),
        (153, 46, "271937"),
        (153, 43, "59314e"),
        (151, 41.4, "543052"),
        (146, 40.8, "4c274b"),
        (137, 38.4, "412144"),
        (126, 35.8, "2e1932"),
        (105, 30.4, "211227"),
        (91, 26.8, "201228"),
        (78, 24.4, "1c1027"),
    ]

    def at(t, r, a):
        fold = (0.54 * cos(5 * a + 0.016 * t) + 0.6 * sin(3 * a)) * (0.9 + 0.015 * max(t - 100, 0))
        # Bias the sleeve's inner curve away from the skirt.
        w = r + fold - 8 * max(0, -cos(a)) ** 3 * smooth((t - 90) / 52)
        return shoulder + axis * t + (span * cos(a) + inner * 0.97 * sin(a)) * w

    arm.grid(
        [[at(t, r, j * 2 * pi / 36) for j in range(36)] for t, r, c in rings],
        lambda u, v, p: rings[round(v * (len(rings) - 1))][2],
        False,
    )

    # Fastener is sewn to the outer surface, with a recessed seat.
    def stud(t, r, d, c):
        pos = at(t, 40, -1.34)
        arm.seed(pos - inner * d, (r, 3.4, r), c, 16, 7)

    stud(115, 10, 0, "392242")
    stud(115, 8.2, 2, "cd5029")
    stud(115, 6.9, 3.2, "ff9832")
    arm.seed(at(115, 40, -1.34) - inner * 6.4 + span * 1.3 - axis * 2.4, (2, 1, 1.5), white, 10, 4)
    # Skin the heel into the forearm inside the bell. Keep the tips rigid
    # with the hand, so the grooves and pads cannot slide during wrist flexion.
    paw = Part(
        "Mochi" + side,
        "Paws",
        lambda p: (
            sleeveskin(p)
            if along(p) < 100
            else blend("LowerArm" + side, "Hand" + side, (along(p) - length + 29) / 29)
        ),
    )

    # The dorsal surface turns over the tips onto the palm. Local t runs
    # down the forearm, q across the knuckles and d towards the pads.
    def local(u, d, t):
        a = 0.37 * smooth((t + 39) / 39)
        u0 = u * cos(a) - d * sin(a)
        d0 = u * sin(a) + d * cos(a)
        curl = smooth((t - 13) / 27)
        t -= 4 * smooth((t + 13) / 50)
        return (
            wrist
            + span * (u0 * 0.935 - 2.2 * curl)
            + inner * (d0 * 0.955 - 1.3 + 3 * curl)
            + axis * t
        )

    # Heel, thenar eminence, knuckles. Thumb is part of the silhouette.
    heel = [
        (-58, 15.5, 15.2, 0),
        (-44, 17.2, 16.7, 0),
        (-25, 16.9, 16.2, 0),
        (-5, 17.1, 15.7, 0),
        (-1, 17.6, 15.8, 0.2),
        (4, 18.7, 16.4, 0.6),
        (9, 20, 16.9, 1.6),
        (13, 20.8, 17.2, 2.3),
        (19, 21.4, 17.3, 2.05),
    ]

    def shell(q, a):
        # a runs in radians from the back through the fingertips to the palm.
        v = 1 if a > 0 else -1
        f = max(0, 1 - q * q) ** 0.49
        if abs(a) > pi / 2:
            t = 19 - 20 * (abs(a) - pi / 2)
            i = next((i for i in range(1, len(heel)) if t <= heel[i][0]), len(heel) - 1)
            _, w, h, thumb = interpolate(
                heel, i - 1 + sat((t - heel[i - 1][0]) / (heel[i][0] - heel[i - 1][0]))
            )
            return local(q * w - thumb * smooth(-q), v * h * f, t)
        # A single round mitten with a slight bend towards the palm.
        arc = cos(a) * f
        t = 19 + (19.8 - q) * arc
        d = 17.3 * f * sin(a)
        u = 21.4 * q - 2.05 * smooth(-q) * (1 - arc) - arc * (1.55 - 1.45 * sin(a))
        return local(u, d, t)

    # A pair of tapered brush marks is enough to suggest the curled fingers.
    half = [0, 0.115, 0.215, 0.28, 0.325, 0.37, 0.46, 0.57, 0.68, 0.79, 0.88, 0.948, 0.987, 1]
    columns = [-q for q in half[:0:-1]] + half
    angles = [pi / 2 + (19 - t) / 20 for t, *_ in heel[:-1]]
    arc = [-a for a in angles] + [pi * i / 20 for i in range(-10, 11)] + angles[::-1]

    def fur(u, v, p):
        i = round(u * len(columns))
        j = round(v * (len(arc) - 1))
        a = arc[j]
        q = columns[i]
        c = mix("dfb5b6", "fff6e7", smooth((2.56 - abs(a)) / 0.69))
        c = mix(c, "3a1f35", smooth((abs(a) - 2.41) / 1.88))
        c = mix(c, "fffdf4", 0.61 * math.exp(-(((a + 0.95) / 0.78) ** 2)))
        edge = smooth((a + 1.1 + 0.25 * q) / 0.61) * (1 - smooth((a + 0.24) / 0.54))
        return mix(c, "905576", 0.89 * edge if abs(q) == 0.325 else 0)

    paw.grid([[shell(q, a) for q in columns] for a in arc], fur, False, False)

    # Join the two sides of the heel, collapsing the fan at either pole.
    n = len(columns)
    count = len(arc)
    remap = {}
    for k in [0, n - 1]:
        for i in range(len(angles)):
            remap[(count - 1 - i) * n + k] = i * n + k
        for i in range(len(angles) + 1, count - len(angles)):
            remap[i * n + k] = len(angles) * n + k
    paw.faces.append(tuple(range(n)) + tuple(range((count - 1) * n + n - 2, (count - 1) * n, -1)))
    paw.weld(remap)
    paw.faces = [tuple(dict.fromkeys(f)) for f in paw.faces]

    # Pads are inset into the same curved surface and follow the wrist roll.
    pads = Part("Beans" + side, "Ink", "Hand" + side)

    def pad(x, t, w, h, rotation, main=False):
        sections = [
            (0.76, -0.69, "cb818e"),
            (1, 0.19, "d48497"),
            (0.87, 0.46, "f6a7ac"),
            (0.34, 0.65, "ffb3b0"),
        ]
        rows = []
        steps = 28 if main else 16
        for r, z, c in sections:
            row = []
            for i in range(steps):
                b = 2 * pi * i / steps
                heart = 1 + 0.141 * cos(3 * b) if main else 1
                dx = w * r * sin(b) * heart
                dt = h * r * cos(b) * heart
                if main:
                    dt += 1.65 * r * math.exp(-(((b - pi) / 0.38) ** 2))
                    dx *= 1 - 0.035 * cos(b)
                u = x + dx * cos(rotation) - dt * sin(rotation)
                y = t + dx * sin(rotation) + dt * cos(rotation)
                q = u / 21.4
                a = pi / 2 - (y - 19) / 20
                pt = shell(q, a)
                tangent = shell(q + 0.004, a) - shell(q - 0.004, a)
                across = shell(q, a + 0.01) - shell(q, a - 0.01)
                normal = tangent.cross(across).normalized()
                if normal.dot(inner) < 0:
                    normal = -normal
                row.append(pt + normal * z)
            rows.append(row)

        pads.grid(rows, lambda u, v, p: sections[round(v * (len(sections) - 1))][2])

    for sign in [-1, 1]:
        pad(4.56 * sign, 31.7, 3.54, 5.22, -0.14 * sign)
        pad(12.05 * sign, 23.61, 3.23, 4.17, -0.23 * sign)
    pad(0.38, 14.6, 8.54, 7.58, 0, True)


def boot(s, side):
    shoe = Part("Gaiter" + side, "Boot", "Foot" + side)

    # One last with a heel, a lifted rounded toebox, piped welt and tread.
    def surface(y, z, w, h, a):
        toe = max(0, cos(a))
        return (
            s * (49 + w * powr(sin(a), 0.83) * (1 - 0.08 * max(0, -cos(a))) + toe**2 * 2.4),
            y - h * powr(cos(a), 0.83),
            z - 3.8 * toe**6 * smooth((z - 692) / 15),
        )

    last = [
        (0, 636, 29, 29, "301c46"),
        (0, 647, 31, 33, "543366"),
        (0, 659, 32, 35, "613774"),
        (-2, 665, 32.5, 38, "704788"),
        (-6, 669, 33, 42, "7f5198"),
        (-11, 672, 34.5, 48, "845598"),
        (-16, 676, 36.4, 54, "905da7"),
        (-18, 681, 37.5, 57, "915aa4"),
        (-18, 687, 38.5, 59, "88569d"),
        (-18, 695, 39.2, 60, "825097"),
        (-18, 699, 39.6, 60.5, "633976"),
        (-18, 700, 40.6, 61, "ffe3ce"),
        (-18, 703.7, 41, 61.4, "fff3df"),
        (-18, 704.7, 41, 61.3, "311e40"),
        (-18, 707, 41.9, 62.3, "40274c"),
        (-18, 713, 41.6, 62, "382547"),
        (-18, 716, 40.8, 61, "281b38"),
        (-18, 717, 38.6, 59, "25182f"),
    ]
    shoe.grid(
        [[surface(y, z, w, h, j * pi / 20) for j in range(40)] for y, z, w, h, c in last],
        lambda u, v, p: last[round(v * (len(last) - 1))][-1],
    )
    # Panel is shaped to the outside quarter and joined at the welt.
    rows = []
    for y, z, w, h, c in last[2:11]:
        arc = 1.55 - 0.28 * smooth((z - 660) / 35)
        rows.append(
            [surface(y, z, w + 0.85, h + 0.88, arc + j * (pi - arc) / 16) for j in range(17)]
        )
    shoe.grid(rows, lambda u, v, p: mix("d6a3ec", "a674ca", v), False, False)
    shoe.strand([(*row[0], 1.22, 1.22) for row in rows], "422551", 8, 2)
    # Cuff turns over and reveals a dark, recessed sock opening.
    edge = [
        (0, 662, 32, 35),
        (0, 661, 36, 38),
        (0, 659, 37, 39),
        (0, 640, 38.5, 40),
        (0, 638, 38, 39),
        (0, 637, 36, 37),
        (0, 637, 31, 32),
        (0, 640, 29, 30),
        (0, 650, 28, 29),
    ]
    shoe.grid(
        [[surface(y, z, w, h, j * pi / 16) for j in range(32)] for y, z, w, h in edge],
        lambda u, v, p: mix("654479", "351e43", smooth((v - 0.5) * 3)),
        False,
    )

    def plate(cx, y, z, w, h, depth, color):
        shoe.loft(
            [
                (s * 49 + cx, y, z + t, w - r, depth - r * 0.41)
                for t, r in [(-h, 3), (-h + 1, 1), (-h + 3, 0), (h - 3, 0), (h - 1, 1), (h, 3)]
            ],
            color,
            16,
            1,
            0.42,
        )

    plate(0, -38.7, 650, 22, 11, 3.6, "c795e9")
    plate(0, -42, 648, 10.2, 16, 4, "56294c")
    plate(0, -44, 648, 8.8, 14.6, 4, "ff8033")
    plate(0, -48.1, 655, 5.4, 1.8, 1.65, "ffdb76")
    shoe.seed((s * 49, -48.7, 655), (1.6, 1, 0.86), "ae5041", 10, 4)
    shoe.seed((s * 49 - 10, -74.6, 682), (5.6, 1.1, 1.84), "d9abe0", 16, 5)
    for j, (y, w) in enumerate(
        [(-66, 21), (-52, 31), (-37, 35), (-22, 36), (-7, 35), (10, 33), (25, 29), (36, 21)]
    ):
        base = 720 - 2 * (j == 0)
        for sign in [-1, 1]:
            shoe.loft(
                [
                    (s * 49 + sign * (w * 0.5 + 1.25), y, z, w * 0.5 - r, 5.7 - r * 0.5)
                    for z, r in [(714, 0), (base - 1, 0), (base, 1)]
                ],
                "30203b",
                12,
                1,
                0.35,
                lambda p, a, t: (p[0], p[1] - 2 * sign * sin(a), p[2]),
            )
