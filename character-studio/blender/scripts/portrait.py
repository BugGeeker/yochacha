"""The head, socket seats and lip loops share one smooth sagittal profile."""

from geometry import *

# height, breadth, front and back depths. A forward chin rolls under the lip.
profile = [
    (118, 4, 3, 21),
    (130, 59, -48, 61),
    (151, 99, -85, 94),
    (183, 124, -111, 114),
    (216, 132, -124, 127),
    (245, 134, -129, 130),
    (264, 134, -129, 128),
    (279, 131, -130, 121),
    (291, 125, -131, 111),
    (303, 113, -132, 94),
    (314, 99, -131, 72),
    (324, 81, -130, 47),
    (333, 57, -125, 19),
    (340, 36, -113, -16),
    (344, 17, -96, -32),
    (345.5, 5, -69, -52),
]


def smooth(t):
    t = sat(t)
    return t * t * (3 - 2 * t)


def section(z):
    j = next((i for i in range(len(profile) - 1) if z <= profile[i + 1][0]), len(profile) - 2)
    a, b, c, d = [profile[max(0, min(len(profile) - 1, l))] for l in [j - 1, j, j + 1, j + 2]]
    h = c[0] - b[0]
    u = sat((z - b[0]) / h)
    return [
        (1 - smooth(u)) * b[i]
        + smooth(u) * c[i]
        + h
        * u
        * (1 - u)
        * ((1 - u) * (c[i] - a[i]) / (c[0] - a[0]) - u * (d[i] - b[i]) / (d[0] - b[0]))
        for i in (1, 2, 3)
    ]


def relief(x, z):
    # A narrow bridge rolls into the nose, two muzzle pads and the chin.
    a = abs(x)

    def bell(px, pz, w, d):
        return math.exp(-(((a - px) / w) ** 2 + ((z - pz) / d) ** 2))

    return (
        14 * bell(0, 247, 28, 35)
        + 16.7 * bell(0, 293, 31, 19)
        + 5.2 * (bell(12, 305, 26, 14) + bell(-12, 305, 26, 14))
        + 6.8 * bell(0, 322, 31, 14)
        + 9.2 * bell(76, 293, 36, 21)
        - 3.6 * bell(54, 263, 34, 22)
    )


def socket_plane(x, z):
    w, f, b = section(z)
    # Roll the lower cheek toward the ear instead of carrying a flat plane
    # through to the underside of the head.
    e = 2.32 - 0.33 * smooth((z - 283) / 44)
    base = (b + f) / 2 - (b - f) / 2 * max(0, 1 - abs(x / w) ** e) ** (1 / e) - relief(x, z)
    r = ((abs(x) - 55) / 39) ** 2 + ((z - 268) / 32) ** 2
    blend = 0.9 + 0.31 * smooth((31 - abs(x)) / 14) * smooth((z - 252) / 18)
    return base + (cornea(x, z) + 2.2 - base) * (1 - smooth((r - 0.78) / blend))


def front(x, z):
    y = socket_plane(x, z)
    # A continuous bridge across the inner eye socket prevents a second
    # silhouette from forming alongside the nose in three-quarter view.
    t = abs(x) / 26
    if 0 < t < 1 and 272 < z < 306:
        weight = smooth((z - 272) / 11) * smooth((306 - z) / 9)
        center = socket_plane(0, z)
        edge = socket_plane(26, z)
        target = center + (edge - center) * (0.58 * smooth(t) + 0.42 * t)
        y += (target - y) * weight
    return y


def cornea(x, z):
    return (
        -127.5
        + 4.15 * smooth((35 - abs(x)) / 20)
        + (abs(x) - 55) * 0.412
        + (abs(x) - 55) ** 2 * 0.0034
        + (z - 268) ** 2 * 0.0039
    )


def complexion(u, v, p):
    x, y, z = p
    if y >= 0:
        return cream
    blush = 0.85 * math.exp(-(((abs(x) - 72) / 27) ** 2 + ((z - 299) / 13) ** 2))
    occlusion = smooth((abs(x) - 86) / 40) * smooth((333 - z) / 47)
    fringe = sat((241 - z) / 32)
    socket = math.exp(-(((abs(x) - 55) / 40) ** 2 + ((z - 244) / 16) ** 2))
    c = mix(mix("fff0df", "ff9a91", blush), "d498ac", 0.4 * max(occlusion, fringe, socket))
    c = mix(c, "e78e96", 0.27 * math.exp(-((x / 12) ** 2 + ((z - 294) / 5) ** 2)))
    pad = math.exp(-(((abs(x) - 12) / 19) ** 2 + ((z - 304) / 8.5) ** 2))
    c = mix(c, "fffcf4", 0.55 * pad)
    c = mix(c, "d28280", 0.20 * math.exp(-((x / 15) ** 2 + ((z - 315) / 4.8) ** 2)))
    peach = smooth((z - 316 + abs(x) * 0.12) / 27)
    return mix(c, "f3c4ba", 0.28 * peach)


visemes = ["Open", "Grin", "Pout", "Round"]


def rim_sample(t):
    # Spend more of each loop on the steep return at the smile corners.
    return t * (1 + 0.365 * (1 - t * t))


def lip(t, lower, key=""):
    # Keep a soft double arc when closed. Both corners are shared by the
    # lips and the cheek even while several speech shapes are blended.
    a = abs(t)
    x = 18.5 * t
    wave = sin(pi * a) ** 1.36
    w = max(0, 1 - t * t)
    z = 307.2 + 3.54 * wave - 1.06 * a * a
    if key == "Open":
        x *= 0.925
        if lower:
            z += 26 * w**0.51 - 3.54 * wave
        else:
            z -= 2.46 * w + 0.82 * wave
    elif key == "Grin":
        x *= 1.135
        z -= 3.2 * a**4 + 0.23 * wave
    elif key == "Pout":
        x *= 0.78
        z += 9 * a * a - 2.2 - 2.25 * wave
    elif key == "Round":
        x *= 0.505
        z += 1.26 * a * a - (0 if lower else 2.72) * wave - 1.6 * w
    return x, z + (0.1 if lower else -0.1) * w


def rim(t, lower, key=""):
    x, z = lip(t, lower, key)
    y = front(x, z) + 0.32 * (1 - t * t)
    if key == "Open" and lower:
        y += 2.4 * (1 - t * t)
    if key == "Round":
        y -= 1.3 * (1 - t * t)
    return (x, y, z)


def shorten(p):
    x, y, z = p
    return x, y, z - 4.6 * smooth((z - 310) / 36)


def skull():
    face = Part("Porcelain", "Face", "Head")
    # Nested, nonuniform rings. Two dedicated rows around a slit are free to
    # separate. The corners stay welded to both cheeks through the fan quads.
    heights = (
        [118, 120, 124, 130, 138, 148, 158, 168, 178, 188, 198, 205, 212, 219]
        + list(range(224, 283, 3))
        + list(range(284, 306, 2))
        + [307, 307, *range(309, 332, 2), 333, 335, 337, 339, 341, 343, 344.5, 345.5]
    )
    seam = heights.index(307)
    mid = 12

    # Avoid wasting loops behind the nape. Dense regular samples around the lips.
    def ribbon(key=""):
        rows = []
        for j, h in enumerate(heights):
            lower = j > seam
            q = smooth((h - 285) / 22) if not lower else smooth((343 - h) / 10)
            w, f, b = section(h)
            row = []
            for i in range(-mid, mid + 1):
                t = rim_sample(i / mid)
                x, z = lip(t, lower, key)
                x = x * q + w * 0.16 * t * (1 - q)
                base = lip(t, lower)[1]
                # Pull lip neighbours apart while leaving the nose and chin stable.
                # Stop the mouth deformation before the rings narrow under
                # the chin. Otherwise the lower corner can fold over itself.
                if lower:
                    z = h + (z - 307) * (1 - sat((h - 307) / (27.6 - 4 * t * t)))
                else:
                    z = h + (base - 307) * q + (z - base) * smooth((h - 292) / 15)
                delta = abs(h - 307)
                seat = (rim(t, lower, key)[1] - front(*lip(t, lower, key))) * (
                    1 - smooth(delta / 5)
                )
                roll = (
                    0.45 * math.exp(-(((delta - 2.4) / 1.6) ** 2)) * smooth(delta / 2) * (1 - t * t)
                )
                row.append((x, front(x, z) + seat - roll, z))
            left = []
            for i in range(1, 46):
                step = i / 45
                a = math.asin(0.16) + (pi / 2 - math.asin(0.16)) * (0.65 * step + 0.35 * step**1.6)
                influence = 1 - smooth(i / 29)
                x = w * sin(a) + (row[-1][0] - w * 0.16) * influence
                z = h + (row[-1][2] - h) * influence
                left.append((x, front(x, z), z))
            # Continue around the back.
            back = [
                (w * cos(pi * i / 32), (b + f) / 2 + (b - f) / 2 * sin(pi * i / 32), h)
                for i in range(1, 32)
            ]
            ring = row + left + back + [(-x, y, z) for x, y, z in left[::-1]]
            if lower and key == "Open":

                def hinge(x, y, z):
                    drop = 5.6 * smooth((h - 307) / 30) * smooth((20 - y) / 78)
                    return x, y + 0.31 * drop, z + drop

                ring = [hinge(*p) for p in ring]
            # Compress the underside smoothly, without changing the socket seats.
            rows.append([shorten(p) for p in ring])
        return rows

    base = ribbon()
    count = len(base[0])
    face.grid(base, complexion)
    offset = seam * count
    # The two rim rows coincide everywhere except the mouth. Weld the rest.
    remap = {offset + count + i: offset + i for i in [0, *range(2 * mid, count)]}
    del face.faces[offset : offset + count]
    face.indexed = {key: [p for row in ribbon(key) for p in row] for key in visemes}
    face.weld(remap)


def mouth():
    # All interior panels follow the same four visemes as the cut in the face.
    def surface(name, generate, color, closed=False):
        part = Part(name, "Ink", "Head")
        part.grid([[shorten(p) for p in row] for row in generate("")], color, closed, closed)
        part.indexed = {k: [shorten(p) for row in generate(k) for p in row] for k in visemes}

    def chamber(t, r, depth, key):
        x, yt, zt = rim(t, False, key)
        _, yb, zb = rim(t, True, key)
        return x, yt + (yb - yt) * r + depth, zt + (zb - zt) * r

    # Section around the inner lip, roof, throat and floor. The two boundaries
    # meet the facial rim exactly, including when Open and Grin are combined.
    arc = [
        (0, 0, "a54357"),
        (0.016, 1.3, "812543"),
        (0.03, 4, "661838"),
        (0.05, 8, "712240"),
        (0.12, 14, "671a38"),
        (0.27, 20, "85203d"),
        (0.51, 23, "a43c55"),
        (0.74, 20, "932643"),
        (0.88, 15, "aa2b4a"),
        (0.95, 9, "9a2b4a"),
        (0.975, 4, "d04d61"),
        (1, 0, "e16b70"),
    ]

    def lining(key):
        return [
            [
                chamber(t, r, d * (1 - t * t) ** 0.65 * (1 if key == "Open" else 0.25), key)
                for t in (rim_sample(i / 12) for i in range(-12, 13))
            ]
            for r, d, c in arc
        ]

    def velvet(u, v, p):
        a = abs(u * 25 / 12 - 1)
        return mix(arc[round(v * (len(arc) - 1))][2], "52142c", 0.68 * a**2)

    surface("Palate", lining, velvet)

    # A closed series of cross sections from the free tip to the root.
    # (depth setback, half width, vertical centre, radius)
    sections = [
        (2, 0.05, 0.885, 0.018),
        (2.2, 0.28, 0.848, 0.081),
        (2.65, 0.44, 0.817, 0.153),
        (3.25, 0.55, 0.789, 0.214),
        (4.2, 0.628, 0.75, 0.272),
        (5.6, 0.685, 0.73, 0.316),
        (6.45, 0.701, 0.721, 0.333),
        (7.3, 0.71, 0.715, 0.344),
        (8.2, 0.716, 0.711, 0.351),
        (9.1, 0.717, 0.71, 0.355),
        (10, 0.714, 0.711, 0.356),
        (11, 0.705, 0.715, 0.354),
        (13, 0.67, 0.728, 0.33),
        (15, 0.6, 0.758, 0.27),
        (17, 0.48, 0.80, 0.213),
        (19, 0.31, 0.85, 0.132),
    ]

    def muscle(key):
        rings = []
        for depth, width, center, height in sections:
            row = []
            for i in range(44):
                a = i * pi / 22
                t = width * cos(a)
                crown = max(0, sin(a))
                groove = 0.017 * math.exp(-(((depth - 6) / 4) ** 2) - (t / 0.135) ** 2) * crown
                r = center - height * sin(a) + groove
                x, y, z = chamber(t, r, depth, key)
                # Bending the lips into a grin should not pull the tongue
                # corners up with them. Loft around the central mouth axis.
                _, yc, zc = chamber(0, r, depth, key)
                z = zc * 0.95 + z * 0.05
                y = yc * 0.8 + y * 0.2 + 3 * t * t
                if key == "Open":
                    y += 1.25 * (1 - smooth((depth - 2) / 6))
                    z += t * t * (7.8 - 7 * (1 - crown)) - 3.9 * crown + 1.2 * (1 - crown)
                else:
                    y += 4 - depth * 0.52
                    if key == "Round":
                        # Retract the tip on a rounded vowel.
                        z += 3.45 * crown**3
                        y += 1.4 * crown
                row.append((x, y, z))
            rings.append(row)
        return rings

    def rose(u, v, p):
        side = cos(2 * pi * u)
        up = sin(2 * pi * u)
        shade = (
            0.57 * smooth((v - 0.51) / 0.54)
            + (0.39 * side**2 + 0.42 * smooth((0.36 - up) / 0.8)) * smooth(v / 0.25)
            + 0.37 * (1 - smooth(v / 0.25))
        )
        c = mix("ffaba3", "c63e60", sat(shade))
        c = mix(
            c,
            "e35b73",
            0.27 * math.exp(-((side / 0.14) ** 2) - ((v - 0.48) / 0.26) ** 2) * max(0, up),
        )
        glow = math.exp(-(((side + 0.39) / 0.18) ** 2) - ((v - 0.34) / 0.081) ** 2)
        return mix(c, "ffe2c4", 0.83 * glow * max(0, up))

    surface("Tongue", muscle, rose, True)

    # Paint the inner fold separately from the fine outer calligraphic edge.
    for lower in (True, False):
        contour = [
            (-1.28, 0.04),
            (-1, 0.72),
            (-0.45, 1),
            (0.28, 0.63),
            (0.75, 0),
            (0.39, -0.76),
            (-0.15, -1),
            (-0.95, -0.73),
        ]
        tint = (
            ["da6370", "eb8c82", "fbb298", "e57875", "b33950", "a13951", "ae4057", "c04b5e"]
            if lower
            else ["903651", "b14e60", "c36a6b", "af4359", "84213e", "701734", "701735", "812645"]
        )

        def border(key):
            rows = []
            for i in range(-24, 25):
                t = rim_sample(i / 24)
                x, y, z = rim(t, lower, key)
                width = (0.68 if lower else 0.78) * (
                    0.86
                    + 0.15 * (1 - t * t)
                    + 0.19 * smooth((abs(t) - 0.69) / 0.19)
                    - 0.81 * smooth((abs(t) - 0.91) / 0.09)
                )
                depth = 1 - 0.83 * smooth((abs(t) - 0.52) / 0.48)
                side = 0.46 * t**3 * smooth((1 - abs(t)) / 0.115) if lower and key == "Open" else 0
                rows.append(
                    [
                        (x + side * dz, y + dy * depth, z + dz * width * (1 if lower else -1))
                        for dy, dz in contour
                    ]
                )
            return rows

        def rouge(u, v, p):
            return mix(tint[round(8 * u)], "812143", 0.86 * abs(2 * v - 1) ** 3)

        surface("LowerLip" if lower else "UpperLip", border, rouge, True)
