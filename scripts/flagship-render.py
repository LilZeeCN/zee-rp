"""Render a named, packed Blender scene without enabling project scripts."""
import sys

import bpy

scene_name, width, height, output = sys.argv[sys.argv.index("--") + 1:]
scene = bpy.data.scenes.get(scene_name)
if scene is None or scene.camera is None:
    raise ValueError(f"Scene needs a render camera: {scene_name}")
bpy.context.window.scene = scene
scene.render.resolution_x, scene.render.resolution_y = int(width), int(height)
scene.render.resolution_percentage = 100
scene.render.pixel_aspect_x = scene.render.pixel_aspect_y = 1
scene.render.use_border = False
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGBA"
scene.render.filepath = output
bpy.ops.render.render(write_still=True, scene=scene.name)
