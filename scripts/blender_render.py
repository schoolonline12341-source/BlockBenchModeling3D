"""
Headless Blender beauty renderer for bedrock-bb (Blender Python API only, zero pip deps).

Usage:
  blender --background --factory-startup --python scripts/blender_render.py -- \
    --input model.gltf --output shot.png --yaw 145 --pitch 22 --camera iso \
    --samples 32 --width 512 --height 512 --transparent 0 --world "#1c212a"
"""

import argparse
import math
import sys
import bpy
from mathutils import Vector


def parse_args():
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = []
    p = argparse.ArgumentParser()
    p.add_argument("--input", required=True)
    p.add_argument("--output", required=True)
    p.add_argument("--yaw", type=float, default=145.0)
    p.add_argument("--pitch", type=float, default=22.0)
    p.add_argument("--camera", default="iso")
    p.add_argument("--samples", type=int, default=32)
    p.add_argument("--width", type=int, default=512)
    p.add_argument("--height", type=int, default=512)
    p.add_argument("--transparent", type=int, default=0)
    p.add_argument("--world", default="#1c212a")
    return p.parse_args(argv)


def hex_to_linear_rgb(h):
    s = h.strip().lstrip("#")
    if len(s) != 6:
        return (0.04, 0.05, 0.08)
    vals = [int(s[i : i + 2], 16) / 255.0 for i in (0, 2, 4)]
    return tuple((v / 12.92) if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in vals)


def enforce_closest_textures():
    for mat in bpy.data.materials:
        if not mat.use_nodes or not mat.node_tree:
            continue
        for node in mat.node_tree.nodes:
            if node.type == "TEX_IMAGE":
                node.interpolation = "Closest"


def compute_bounds(objects):
    mins = Vector((1e9, 1e9, 1e9))
    maxs = Vector((-1e9, -1e9, -1e9))
    found = False
    for obj in objects:
        if obj.type != "MESH":
            continue
        found = True
        for corner in obj.bound_box:
            wc = obj.matrix_world @ Vector(corner)
            mins.x = min(mins.x, wc.x)
            mins.y = min(mins.y, wc.y)
            mins.z = min(mins.z, wc.z)
            maxs.x = max(maxs.x, wc.x)
            maxs.y = max(maxs.y, wc.y)
            maxs.z = max(maxs.z, wc.z)
    if not found:
        return Vector((0, 0, 0.5)), 1.0
    center = (mins + maxs) * 0.5
    radius = max(0.5, (maxs - mins).length * 0.55)
    return center, radius


def main():
    args = parse_args()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=args.input)
    enforce_closest_textures()

    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = max(1, args.samples)
    scene.render.resolution_x = max(32, args.width)
    scene.render.resolution_y = max(32, args.height)
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = bool(args.transparent)

    # Prefer AgX when available (Blender >= 4.0), else Filmic
    try:
        scene.view_settings.view_transform = "AgX"
    except Exception:
        scene.view_settings.view_transform = "Filmic"

    world = bpy.data.worlds.new("Studio")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        r, g, b = hex_to_linear_rgb(args.world)
        bg.inputs[0].default_value = (r, g, b, 1.0)
        bg.inputs[1].default_value = 0.85

    center, radius = compute_bounds(scene.objects)
    # Match bedrock-bb Y-up yaw/pitch convention converted to Blender Z-up
    yaw = math.radians(args.yaw)
    pitch = math.radians(max(-89.5, min(89.5, args.pitch)))
    dist = radius * 2.9
    eye = Vector((
        center.x + math.sin(yaw) * math.cos(pitch) * dist,
        center.y - math.cos(yaw) * math.cos(pitch) * dist,
        center.z + math.sin(pitch) * dist,
    ))

    cam_data = bpy.data.cameras.new("Camera")
    cam_data.lens_unit = "FOV"
    cam_data.angle = math.radians(40.0)
    cam = bpy.data.objects.new("Camera", cam_data)
    scene.collection.objects.link(cam)
    cam.location = eye
    direction = center - eye
    cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam

    # Key sun + soft rim light
    sun_data = bpy.data.lights.new("SunKey", type="SUN")
    sun_data.energy = 2.8
    sun = bpy.data.objects.new("SunKey", sun_data)
    scene.collection.objects.link(sun)
    sun.rotation_euler = (math.radians(42), math.radians(15), math.radians(35))

    fill_data = bpy.data.lights.new("Fill", type="AREA")
    fill_data.energy = max(25.0, radius * radius * 20.0)
    fill_data.size = radius * 2.5
    fill = bpy.data.objects.new("Fill", fill_data)
    scene.collection.objects.link(fill)
    fill.location = center + Vector((-radius * 2.0, radius * 2.0, radius * 1.5))
    fill.rotation_euler = (center - fill.location).to_track_quat("-Z", "Y").to_euler()

    scene.render.filepath = args.output
    bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    main()
