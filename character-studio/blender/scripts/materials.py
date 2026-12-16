from geometry import *


def material(name):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    tree = m.node_tree
    tree.nodes.clear()

    def node(kind, x, y=0):
        n = tree.nodes.new("ShaderNode" + kind)
        n.location = (x, y)
        return n

    link = tree.links.new
    attr = node("VertexColor", -300, 270)
    attr.layer_name = "Dye"
    geo = node("NewGeometry", -1050)
    dot = node("VectorMath", -830)
    dot.operation = "DOT_PRODUCT"
    dot.inputs[1].default_value = (-0.46, -0.52, 0.72)
    link(geo.outputs["Normal"], dot.inputs[0])
    ramp = node("ValToRGB", -600)
    link(dot.outputs["Value"], ramp.inputs[0])
    r = ramp.color_ramp
    r.interpolation = "EASE"
    r.elements[0].color = (0.54, 0.44, 0.70, 1)
    r.elements[1].color = (1, 0.99, 1, 1)
    for t, c in [
        (0.12, (0.58, 0.49, 0.73, 1)),
        (0.19, (0.86, 0.79, 0.94, 1)),
        (0.52, (0.89, 0.83, 0.96, 1)),
        (0.68, (1, 0.99, 1, 1)),
    ]:
        r.elements.new(t).color = c
    mul = node("MixRGB", -80, 120)
    mul.blend_type = "MULTIPLY"
    mul.inputs[0].default_value = shade_amount(name)
    link(attr.outputs[0], mul.inputs[1])
    link(ramp.outputs[0], mul.inputs[2])
    emit = node("Emission", 140)
    link(mul.outputs[0], emit.inputs[0])
    out = node("OutputMaterial", 360)
    link(emit.outputs[0], out.inputs[0])
    return m


def outlines(objects):
    edge = bpy.data.materials.new("Outline")
    edge.use_nodes = True
    t = edge.node_tree
    t.nodes.clear()
    node = lambda name: t.nodes.new("ShaderNode" + name)
    shader = node("MixShader")
    ink = node("Emission")
    ink.inputs[0].default_value = (*rgb("372047"), 1)
    t.links.new(node("NewGeometry").outputs["Backfacing"], shader.inputs[0])
    t.links.new(node("BsdfTransparent").outputs[0], shader.inputs[1])
    t.links.new(ink.outputs[0], shader.inputs[2])
    t.links.new(shader.outputs[0], node("OutputMaterial").inputs[0])
    for ob in objects:
        if ob.data.materials[0].name in ("Ink", "Iris", "Light", "Logo", "Collar"):
            continue
        shell = ob.copy()
        shell.data = ob.data.copy()
        shell.name = "Outline · " + ob.name
        bpy.context.collection.objects.link(shell)
        shell.data.materials[0] = edge
        # Follow the skin keys even when posing by hand in the .blend file.
        if shell.data.shape_keys:
            for key in list(shell.data.shape_keys.key_blocks)[1:]:
                driver = key.driver_add("value").driver
                driver.type = "AVERAGE"
                var = driver.variables.new()
                var.type = "SINGLE_PROP"
                target = var.targets[0]
                target.id_type = "KEY"
                target.id = ob.data.shape_keys
                target.data_path = key.path_from_id("value")
        d = shell.modifiers.new("Ink width", "DISPLACE")
        d.direction = "NORMAL"
        d.strength = 0.008
        # The mouth has dedicated ink rims. A full silhouette offset here
        # can fold through very narrow rounded phonemes.
        if ob.name == "Porcelain":
            fade = shell.vertex_groups.new(name="Contour")
            for v in shell.data.vertices:
                x, y, z = groups[ob.name].pts[v.index]
                width = (
                    1 if y > -75 else sat((((x / 36) ** 2 + ((z - 307) / 11) ** 2) - 0.38) * 1.25)
                )
                fade.add([v.index], 0.34 + 0.66 * width, "REPLACE")
            d.vertex_group = fade.name
        d.mid_level = 0
        shell.hide_set(True)
