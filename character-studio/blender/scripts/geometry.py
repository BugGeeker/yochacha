"""Sculpt in turnaround coordinates (x from centre, depth away, v down)."""

import bpy, bmesh, math, json
from math import sin, cos, pi, sqrt
from mathutils import Vector
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
V = Vector


def world(p):
    return V((p[0], p[1], 720 - p[2])) / 200


def rgb(hex):
    if not isinstance(hex, str):
        return hex
    return tuple((int(hex[i : i + 2], 16) / 255) ** 2.2 for i in (0, 2, 4))


def mix(a, b, t):
    return tuple(x + (y - x) * t for x, y in zip(rgb(a), rgb(b)))


def sat(t):
    return max(0, min(t, 1))


def powr(x, e):
    return math.copysign(abs(x) ** e, x)


def sample(ctrl, t):
    k = min(int(t), len(ctrl) - 2)
    u = t - k
    a, b, c, d = [V(ctrl[max(0, min(len(ctrl) - 1, i))][:3]) for i in (k - 1, k, k + 1, k + 2)]
    return (
        b
        + (c - a) * (0.5 * u)
        + (2 * a - 5 * b + 4 * c - d) * (0.5 * u * u)
        + (-a + 3 * b - 3 * c + d) * (0.5 * u**3)
    )


def interpolate(ctrl, t):
    k = min(int(t), len(ctrl) - 2)
    return [x + (y - x) * (t - k) for x, y in zip(ctrl[k], ctrl[k + 1])]


groups = {}


class Part:
    def __init__(self, name, mat, bone, deform=None):
        self.name, self.mat, self.bone, self.deform = name, mat, bone, deform
        self.pts, self.faces, self.colors, self.weights, self.uv = [], [], [], [], []
        self.panels, self.seams = [], {}
        self.indexed = {}
        groups[name] = self

    def weld(self, remap):
        self.faces = [tuple(remap.get(i, i) for i in face) for face in self.faces]
        # Keep the rectangular atlas parametrisation until after baking.
        self.used = sorted(set(i for f in self.faces for i in f))

    def grid(self, rows, color, caps=True, wrap=True):
        n = len(rows[0])
        first = len(self.pts)
        self.panels.append((first, n, len(rows), wrap))
        for j, row in enumerate(rows):
            for i, p in enumerate(row):
                u, v = i / n, j / (len(rows) - 1)
                self.pts.append(V(p))
                self.uv.append((u, 1 - v))
                self.weights.append(self.bone(p) if callable(self.bone) else {self.bone: 1})
                self.colors.append(rgb(color(u, v, p) if callable(color) else color))
                k = first + j * n + i
                h = k + 1 if i < n - 1 else k + 1 - n
                if j and (wrap or i < n - 1):
                    self.faces.append((k - n, h - n, h, k))
        if caps:
            self.faces.extend(
                [
                    tuple(range(first, first + n))[::-1],
                    tuple(range(len(self.pts) - n, len(self.pts))),
                ]
            )

    def loft(self, ctrl, color, n=20, steps=2, e=1, warp=None):
        # cross-sections x, depth, height, half-width, half-depth
        rows = []
        for i in range((len(ctrl) - 1) * steps + 1):
            t = i / steps
            x, y, z = sample(ctrl, t)
            w, h = interpolate(ctrl, t)[3:]
            row = []
            for j in range(n):
                a = 2 * pi * j / n
                p = (x + w * powr(sin(a), e), y - h * powr(cos(a), e), z)
                row.append(warp(p, a, t) if warp else p)
            rows.append(row)
        self.grid(rows, color)

    def strand(self, ctrl, color, n=10, steps=3, ref=(0, 1, 0), warp=None):
        rows = []
        for i in range((len(ctrl) - 1) * steps + 1):
            t = i / steps
            p = sample(ctrl, t)
            tangent = (
                sample(ctrl, min(t + 0.01, len(ctrl) - 1)) - sample(ctrl, max(0, t - 0.01))
            ).normalized()
            wide = V(ref).cross(tangent).normalized()
            deep = tangent.cross(wide)
            w, h, _ = sample([(r[3], r[4], 0) for r in ctrl], t)
            w = max(0.2, w)
            h = max(0.2, h)
            row = []
            for j in range(n):
                a = 2 * pi * j / n
                q = p + wide * (w * cos(a)) + deep * (h * sin(a))
                row.append(warp(q, a, t) if warp else q)
            rows.append(row)
        self.grid(rows, color)

    def seed(self, p, size, color, n=10, m=6):
        x, y, z = p
        w, d, h = size
        self.loft(
            [
                (
                    x,
                    y,
                    z - h * cos(i * pi / m),
                    w * max(0.012, sin(i * pi / m)),
                    d * max(0.012, sin(i * pi / m)),
                )
                for i in range(m + 1)
            ],
            color,
            n,
            1,
        )

    def build(self, materials):
        if hasattr(self, "used"):
            lookup = {old: i for i, old in enumerate(self.used)}
            self.faces = [tuple(lookup[i] for i in f) for f in self.faces]
            self.seams = {lookup[k]: v for k, v in self.seams.items() if k in lookup}
            for attr in ["pts", "uv", "colors", "weights"]:
                data = getattr(self, attr)
                setattr(self, attr, [data[i] for i in self.used])
            self.indexed = {k: [values[i] for i in self.used] for k, values in self.indexed.items()}
        me = bpy.data.meshes.new(self.name)
        me.from_pydata([world(p) for p in self.pts], [], self.faces)
        bm = bmesh.new()
        bm.from_mesh(me)
        bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
        bm.to_mesh(me)
        bm.free()
        uv = me.uv_layers.new(name="Pattern")
        col = me.color_attributes.new(name="Dye", type="FLOAT_COLOR", domain="POINT")
        for i, c in enumerate(self.colors):
            col.data[i].color = (*c, 1)
        for poly in me.polygons:
            poly.use_smooth = True
            for l in poly.loop_indices:
                idx = me.loops[l].vertex_index
                x, y = self.uv[idx]
                if (
                    idx in self.seams
                    and len(poly.vertices) == 4
                    and max(self.uv[v][0] for v in poly.vertices) - x > self.seams[idx] * 0.5
                ):
                    x += self.seams[idx]
                uv.data[l].uv = x, y
        ob = bpy.data.objects.new(self.name, me)
        bpy.context.collection.objects.link(ob)
        me.materials.append(materials[self.mat])
        for i, weights in enumerate(self.weights):
            for key, value in weights.items():
                if value > 0:
                    (ob.vertex_groups.get(key) or ob.vertex_groups.new(name=key)).add(
                        [i], value, "REPLACE"
                    )
        if self.deform or self.indexed:
            ob.shape_key_add(name="Basis")
        for k, points in self.indexed.items():
            assert len(points) == len(self.pts)
            shape = ob.shape_key_add(name=k)
            shape.data.foreach_set("co", [c for p in points for c in world(p)])
        if self.deform:
            for k, fn in self.deform.items():
                shape = ob.shape_key_add(name=k)
                for i, p in enumerate(self.pts):
                    shape.data[i].co = world(fn(*p))
        return ob


def mirrored(s, points):
    return [(x * s, *rest) for x, *rest in points]


def blend(a, b, t):
    t = sat(t)
    t = t * t * (3 - 2 * t)
    return {a: 1 - t, b: t}


cream = "fff3df"
white = "fffaf1"
lilac = "ba9af5"
ink = "331e44"
violet = "7863ef"
gold = "ffb342"
sun = "ff792f"


def badge(ob, x, y, z, r, angle=0):
    """Raised enamel, chased border and gold rays, on the local tangent plane."""
    a = math.radians(angle)

    def point(u, d, v):
        return (x + r * (u * cos(a) + d * sin(a)), y + r * (u * sin(a) - d * cos(a)), z + r * v)

    bevel = [
        (0.13, -0.32, "582438"),
        (0.83, -0.12, "75394d"),
        (0.94, 0.04, "713544"),
        (0.955, 0.11, "da6b18"),
        (0.93, 0.18, gold),
        (0.88, 0.215, "fff39e"),
        (0.824, 0.206, "ffb732"),
        (0.802, 0.146, "a23b22"),
        (0.776, 0.164, "eb541c"),
        (0.72, 0.222, sun),
        (0.56, 0.289, sun),
        (0.32, 0.335, sun),
        (0.08, 0.354, sun),
    ]

    def enamel(u, v, p):
        n = round(v * (len(bevel) - 1))
        return bevel[n][2] if n < 9 else mix("ffb02e", "ff571b", sat((p[2] - z) / r * 0.72 + 0.52))

    ob.grid(
        [
            [point(w * cos(i * pi / 24), d, w * sin(i * pi / 24)) for i in range(48)]
            for w, d, _ in bevel
        ],
        enamel,
    )
    glow = Part(ob.name + "Gleam", "Light", ob.bone)
    glow.grid(
        [
            [
                point(
                    -0.31 + t * 0.108 * cos(i * pi / 10),
                    0.33 + h,
                    -0.36 + t * 0.154 * sin(i * pi / 10),
                )
                for i in range(20)
            ]
            for t, h in [(0.05, -0.08), (1, -0.02), (0.92, 0.016), (0.51, 0.033), (0.05, 0.04)]
        ],
        white,
    )
    for i in range(8):
        b = i * pi / 4
        ob.strand(
            [
                (*point(sin(b) * t, 0.025, cos(b) * t), w * r, w * r * 0.47)
                for t, w in [(0.79, 0.135), (0.98, 0.205), (1.24, 0.10), (1.49, 0.012)]
            ],
            lambda u, v, p: mix("ff9927", "ffea82", sat(v + 0.26)),
            10,
            3,
            ref=(-sin(a), cos(a), 0),
        )


def shade_amount(name):
    return {
        "Hair": 0.31,
        "Face": 0.124,
        "Paws": 0.29,
        "Iris": 0,
        "Ink": 0,
        "Logo": 0,
        "Light": 0,
    }.get(name, 1)
