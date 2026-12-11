"""Build the original FIELD/01 product and seven art-directed Blender scenes."""
import math
import os
import sys
import bpy
from mathutils import Vector

OUT = sys.argv[sys.argv.index("--") + 1]
bpy.ops.wm.read_factory_settings(use_empty=True)


def material(name, color, metal=0, rough=.4, glow=0, grain=0):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = (*color, 1)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    shader = nodes.get("Principled BSDF")
    for key, value in {"Base Color": (*color, 1), "Metallic": metal, "Roughness": rough,
                       "Emission Color": (*color, 1), "Emission Strength": glow}.items():
        shader.inputs[key].default_value = value
    if grain:
        noise = nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = 235
        bump = nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = grain
        bump.inputs["Distance"].default_value = .015
        mat.node_tree.links.new(noise.outputs["Fac"], bump.inputs["Height"])
        mat.node_tree.links.new(bump.outputs["Normal"], shader.inputs["Normal"])
    return mat


amber = material("Amber OLED", (.98, .265, .035), .1, .32, 1.5)
amber_dark = material("Orange accent", (.71, .12, .023), .44, .36)
black = material("Charcoal resin", (.026, .031, .033), .13, .33)
glass = material("Smoked glass", (.011, .017, .021), .57, .18)
ivory = material("Porcelain keys", (.74, .70, .62), .08, .31)
ink = material("Laser marking", (.075, .073, .064), .16, .56)
white = material("Parchment marking", (.82, .75, .63), .05, .5)
steel = material("Machined aluminum", (.47, .44, .385), .84, .31, grain=.17)
silver = material("Silver anodized shell", (.48, .44, .36), .71, .32, grain=.12)
moss = material("Moss anodized shell", (.192, .255, .134), .67, .33, grain=.17)
slate = material("Slate anodized shell", (.039, .058, .066), .68, .31, grain=.17)
floor = material("Warm set", (.178, .165, .139), .09, .58)
dark_floor = material("Charcoal set", (.022, .026, .024), .15, .6)
green_floor = material("Olive set", (.078, .101, .065), .07, .57)


def bevel(obj, radius, mat):
    mod = obj.modifiers.new("Rounded tooling", "BEVEL")
    mod.width, mod.segments = radius, 3
    obj.modifiers.new("Weighted highlights", "WEIGHTED_NORMAL")
    obj.data.materials.append(mat)
    return obj


def block(name, xyz, dims, mat, radius=.025):
    bpy.ops.mesh.primitive_cube_add(size=1, location=xyz)
    ob = bpy.context.object
    ob.name, ob.dimensions = name, dims
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    return bevel(ob, radius, mat)


def dial(name, xyz, rad, depth, mat):
    bpy.ops.mesh.primitive_cylinder_add(vertices=64, radius=rad, depth=depth, location=xyz)
    ob = bpy.context.object
    ob.name = name
    for p in ob.data.polygons:
        p.use_smooth = True
    return bevel(ob, min(.035, depth / 4), mat)


def text(label, xyz, size, mat):
    curve = bpy.data.curves.new(label, "FONT")
    curve.body, curve.size, curve.space_character = label, size, 1.13
    ob = bpy.data.objects.new(label, curve)
    bpy.context.scene.collection.objects.link(ob)
    ob.location = xyz
    curve.materials.append(mat)


def trace(name, coords, mat, diameter):
    curve = bpy.data.curves.new(name, 'CURVE')
    curve.dimensions, curve.bevel_depth, curve.bevel_resolution = '3D', diameter, 2
    line = curve.splines.new('POLY')
    line.points.add(len(coords) - 1)
    for p, xyz in zip(line.points, coords):
        p.co = (*xyz, 1)
    ob = bpy.data.objects.new(name, curve)
    bpy.context.scene.collection.objects.link(ob)
    curve.materials.append(mat)


def synth(shell):
    legend = ink if shell == silver else white
    block("Cast lower case", (0, 0, .18), (6.35, 3.76, .29), black, .13)
    block("Anodized unibody", (0, .05, .40), (6.44, 3.82, .38), shell, .14)
    block("Recessed keybed", (0, -.827, .594), (5.88, 1.72, .038), black, .061)
    for i in range(15):
        x = (i - 7) * .37
        block(f"Natural key {i + 1:02}", (x, -.842, .643), (.343, 1.56, .106), ivory, .037)
        if i < 14 and i % 7 not in (2, 6):
            block(f"Accidental key {i + 1:02}", (x + .183, -.498, .725), (.205, .892, .19), black, .032)
    block("OLED recess", (-1.72, .971, .6), (1.83, .96, .064), black, .09)
    block("OLED cover", (-1.72, .971, .639), (1.7, .822, .021), glass, .055)
    for i in range(1, 6):
        block("Oscilloscope grid", (-2.50 + .254 * i, .944, .653), (.008,.45,.002), dark_floor, .002)
    for i in range(5):
        block("Oscilloscope grid", (-1.725, .72 + i * .104, .653), (1.54,.007,.002), dark_floor, .002)
    trace("Live waveform", [(-2.45 + i * .015, .94 + .153 * math.sin(i * .23) * (.85 + .15 * math.cos(i * .11)), .661)
          for i in range(96)], amber, .011)
    text("OSC 01   /   WAVE", (-2.46, 1.249, .66), .103, amber)
    text("FIELD / 01", (-2.63, 1.62, .594), .18, legend)
    text("PORTABLE ANALOG SYNTHESIZER", (-.83, 1.657, .594), .073, legend)
    for j, (x, cap) in enumerate(((-.36,"SHAPE"),(.36,"COLOR"),(1.08,"FILTER"),(1.80,"DRIVE"),(2.54,"LEVEL"))):
        radius = .255 if j == 4 else .187
        dial("Recess", (x, 1.06, .608), radius + .054, .061, black)
        dial(cap + " dial", (x, 1.06, .751), radius, .283, steel if j == 4 else black)
        for k in range(40 if j == 4 else 28):
            a = math.tau * k / (40 if j == 4 else 28)
            ob = block("Knurl", (x + radius * math.cos(a), 1.06 + radius * math.sin(a), .744),
                       (.021,.018,.196), steel if j == 4 else slate, .007)
            ob.rotation_euler.z = a
        dial("Dial cap", (x, 1.06, .897), radius - .032, .029, black)
        block("Dial index", (x, 1.06 + .081, .917), (.021,.085,.009), amber if j == 4 else white, .005)
        text(cap, (x - .15, .667, .595), .083, legend)
    for i in range(12):
        x = -.57 + i * .293
        block("Sequencer pad", (x, .328, .618), (.216,.185,.077), amber_dark if i in (0,4,8) else black, .042)
        if i in (0,4,8):
            block("Step LED", (x, .501, .604), (.083,.021,.019), amber, .009)
    for i in range(3):
        block("Transport switch", (-2.51 + .34 * i, .325, .619), (.23,.154,.066), black, .033)
    for row in range(2):
        for i in range(20):
            block("Case vent", (-2.66 + .28 * i, 1.921, .28 + row*.077), (.14,.021,.03), black, .009)


def point(ob, focus):
    ob.rotation_euler = (Vector(focus) - ob.location).to_track_quat('-Z', 'Y').to_euler()


def light(name, xyz, focus, power, color, size, span):
    lamp = bpy.data.lights.new(name, "AREA")
    lamp.energy, lamp.color, lamp.shape, lamp.size, lamp.size_y = power, color, "RECTANGLE", size, span
    ob = bpy.data.objects.new(name, lamp)
    bpy.context.scene.collection.objects.link(ob)
    ob.location = xyz
    point(ob, focus)


def shot(name, shell, backdrop, eye, focus, scale, *, transparent=False):
    scene = bpy.data.scenes.new(name)
    bpy.context.window.scene = scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 18
    scene.cycles.use_denoising = True
    scene.view_settings.view_transform = "AgX"
    scene.render.film_transparent = transparent
    scene.world = bpy.data.worlds.new("Soft ambient")
    scene.world.use_nodes = True
    scene.world.node_tree.nodes["Background"].inputs[0].default_value = (.40,.45,.52,1)
    scene.world.node_tree.nodes["Background"].inputs[1].default_value = .28
    synth(shell)
    if backdrop:
        block("Sweep", (0,0,-.075), (180,180,.12), backdrop, .015)
    cam = bpy.data.cameras.new("Product camera")
    ob = bpy.data.objects.new("Product camera", cam)
    scene.collection.objects.link(ob)
    scene.camera = ob
    ob.location = eye
    point(ob, focus)
    cam.type, cam.ortho_scale = "ORTHO", scale
    light("Softbox · main", (-3.8,-1.2,7), (0,0,0), 770, (1,.88,.73), 7, 4)
    light("Softbox · rim", (2,5.5,5.5), (0,0,0), 1050, (.73,.87,1), 6, 1.7)
    light("Strip · right", (5,-2,3), (0,0,0), 380, (1,.61,.33), 4, 1.3)
    light("Bounce", (0,-4,3.5), (0,0,.2), 310, (.86,.94,1), 5, 3)
    return scene


shots = (
    ("Hero", silver, None, (6.1,-7.6,8.2), (0,0,.38), 8.45),
    ("Keys", silver, green_floor, (-4.6,-5.3,4.9), (-.6,-.22,.51), 5.6),
    ("Oscilloscope", silver, dark_floor, (-2.9,-1.6,5.2), (-1.59,.98,.58), 2.9),
    ("Sequencer", moss, dark_floor, (1.5,-1.15,6.5), (1,.41,.58), 3.5),
    ("Metal", silver, dark_floor, (4.1,3.3,3.9), (2.39,1.29,.64), 2.15),
    ("Sand", silver, floor, (3,-4.9,5.8), (0,0,.40), 8.3),
    ("Moss", moss, floor, (3,-4.9,5.8), (0,0,.40), 8.3),
)

only = os.environ.get("FIELD_PROBE")
for name, *args in shots:
    if only and name != only:
        continue
    shot(name, *args, transparent=name == "Hero")
if only:
    scene = bpy.context.scene
    scene.render.resolution_x, scene.render.resolution_y = 720, 600
    scene.render.filepath = OUT
    bpy.ops.render.render(write_still=True)
else:
    bpy.context.window.scene = bpy.data.scenes["Hero"]
    bpy.ops.wm.save_as_mainfile(filepath=OUT)
