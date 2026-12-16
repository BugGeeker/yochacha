"""Secondary editable paint source. The runtime uses the equivalent linear point colors."""

import numpy as np
from geometry import ROOT, bpy, groups, math


def bake(materials, size=2048):
    panels = sum(len(g.panels) for g in groups.values())
    stride = size // math.ceil(math.sqrt(panels))
    texture = np.ones((size, size, 4), dtype=np.float32)
    texture[:, :, :3] = 0.04
    tile = 0
    pad = 4
    span = stride - 2 * pad - 1
    ramp = np.clip((np.arange(stride) - pad) / span, 0, 1)

    def lookup(length):
        idx = ramp * (length - 1)
        lower = np.minimum(idx.astype(int), length - 2)
        return lower, (idx - lower)[:, None]

    for g in groups.values():
        for first, n, m, loop in g.panels:
            x = (tile % (size // stride)) * stride
            y = (tile // (size // stride)) * stride
            tile += 1
            dye = np.asarray(g.colors[first : first + n * m]).reshape(m, n, 3)[::-1]
            if loop:
                dye = np.concatenate((dye, dye[:, :1, :]), axis=1)
            u, a = lookup(dye.shape[1])
            v, b = lookup(m)
            scan = dye[:, u, :] * (1 - a) + dye[:, u + 1, :] * a
            texture[y : y + stride, x : x + stride, :3] = (
                scan[v] * (1 - b[:, None, :]) + scan[v + 1] * b[:, None, :]
            )
            for i in range(first, first + n * m):
                j, k = divmod(i - first, n)
                g.uv[i] = (
                    (x + pad + 0.5 + span * k / (n if loop else n - 1)) / size,
                    (y + pad + 0.5 + span * (1 - j / (m - 1))) / size,
                )
            if loop:
                for j in range(m):
                    g.seams[first + j * n] = span / size

    path = ROOT / "blender/assets/dye.png"
    image = bpy.data.images.new("Dye · base color", width=size, height=size, float_buffer=True)
    image.pixels.foreach_set(texture.ravel())
    image.filepath_raw = str(path)
    image.file_format = "PNG"
    image.save()
    bpy.data.images.remove(image)
    image = bpy.data.images.load(str(path))
    image.pack()
    for material in materials.values():
        paint = material.node_tree.nodes.new("ShaderNodeTexImage")
        paint.image = image
        paint.label = "Optional paint layer · replace Dye"
        paint.location = (-620, 450)
