"""Build the local HP bar preview with Blender and Source 2 Viewer CLI."""

import os
from pathlib import Path
import subprocess
import sys
import tempfile

import bmesh
import bpy
import numpy as np
from mathutils import Vector


def export(viewer, game, folder, name, archive, resource, *options):
    path = folder / (name + ".glb")
    subprocess.run([
        viewer, "-i", game / archive, "-f", resource, "-o", path,
        "--game", game, "--gltf_export_format", "glb", "--gltf_export_materials",
        *options,
    ], check=True)
    bpy.ops.import_scene.gltf(filepath=str(path))


def crop_room():
    # Source 2 Viewer converts to metres. Blender uses Z up.
    origin = Vector((-156.25, -296.15, -8.65))
    for obj in list(bpy.context.scene.objects):
        if obj.type != "MESH":
            continue
        obj.matrix_world.translation -= origin
        mesh = obj.data
        points = np.empty((len(mesh.vertices), 3), dtype=np.float32)
        mesh.vertices.foreach_get("co", points.ravel())
        matrix = np.array(obj.matrix_world)
        points = points @ matrix[:3, :3].T + matrix[:3, 3]
        inside = (np.abs(points) < [10, 12, 7]).all(axis=1)
        if not inside.any():
            bpy.data.objects.remove(obj, do_unlink=True)
        elif not inside.all():
            if mesh.users > 1:
                obj.data = mesh.copy()
            bm = bmesh.new()
            bm.from_mesh(obj.data)
            outside = [f for f in bm.faces if not any(inside[v.index] for v in f.verts)]
            bmesh.ops.delete(bm, geom=outside, context="FACES")
            bm.to_mesh(obj.data)
            bm.free()


def prepare_textures():
    # Source 2 packs masks into alpha. WebKit loses RGB at zero alpha
    # when it premultiplies even opaque glTF textures during decoding.
    opaque, transparent = set(), set()
    for material in bpy.data.materials:
        if not material.node_tree:
            continue
        for node in material.node_tree.nodes:
            if node.type != "TEX_IMAGE" or not node.image:
                continue
            if node.outputs["Alpha"].is_linked:
                transparent.add(node.image)
            elif node.outputs["Color"].is_linked:
                opaque.add(node.image)
    for image in opaque - transparent:
        if image.channels != 4:
            continue
        pixels = np.empty(len(image.pixels), dtype=np.float32)
        image.pixels.foreach_get(pixels)
        if np.any(pixels[3::4] != 1):
            pixels[3::4] = 1
            image.pixels.foreach_set(pixels)
            image.update()


def build(viewer, game, folder, output):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    export(viewer, game, folder, "room", "maps/dl_hideout.vpk",
           "maps/dl_hideout/worldnodes/n0.vwnod_c")
    crop_room()
    for image in bpy.data.images:
        if max(image.size) > 512:
            image.scale(*(max(1, round(n * 512 / max(image.size))) for n in image.size))
    export(viewer, game, folder, "wraith", "pak01_dir.vpk",
           "models/heroes_staging/wraith/wraith.vmdl_c", "--gltf_animation_list", "ooc_stand_idle")
    prepare_textures()
    bpy.context.scene.frame_set(1)
    output.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=str(output), export_animations=False,
                              export_skins=False, export_apply=True, export_image_format="AUTO")


viewer, game = sys.argv[sys.argv.index("--") + 1:]
cache = Path(os.getenv("LOCALAPPDATA") or os.getenv("XDG_CACHE_HOME") or Path.home() / ".cache")
with tempfile.TemporaryDirectory(dir=cache) as folder:
    build(viewer, Path(game), Path(folder), cache / "com.rndaom.execs" / "hideout.glb")
