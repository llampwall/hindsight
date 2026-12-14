// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// mapCullEstimate.mjs: would a spatial cell split of the map export cut draws at a camera?
//
// Reads a map GLB as the app serves it (GET /api/matches/<matchId>/mesh.glb, add ?quality=high for
// the high build), bins every drawn map primitive's triangles into cubes per --cell size, and for
// each camera pose prints the draws and triangles of: today (one primitive per node + material,
// culled whole), per-cell meshes, and one BatchedMesh per material. Logic: mapCullEstimateLib.mjs.
//
// The served GLB is EXT_meshopt_compression (internal/geocompress): the views are decoded with
// meshoptimizer's own decoder from web/node_modules (the same codec three's GLTFLoader uses).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  binPrimitive, collectPrimitives, estimate, fmtTris, frustumOf, MESHOPT, parseGlb, parsePoses, poseLine, reportLines, viewReader,
} from './mapCullEstimateLib.mjs'

const USAGE = `usage: node tools/mapCullEstimate.mjs --glb <map.glb> --cell <size>[,<size>...] [--halo]
         [--fov <deg>] [--aspect <w/h>] [--near <u>] [--far <u>]
         --cam x,y,z (--look x,y,z | --dir x,y,z) [--fov ..] [--aspect ..] [--near ..] [--far ..]
         [--cam ... more poses]

  Frame: --cam/--look/--dir are in the GLB's own frame, three.js Y up, which is the viewer's scene
  frame: GLB (x, y, z) = Halo (x, z, -y). theater.mjs goto prints Halo coordinates (z up): pass
  them as they are and add --halo, which converts every pose. Each --cam starts a pose; flags
  after it apply to it; --fov/--aspect/--near/--far before the first --cam are defaults for all
  (70 deg, 16/9, 0.02, 700: the viewer camera's near and its minimum far, CAMERA_FAR_MIN).
  Cell sizes are world units (1 wu = 1 Halo unit). Counted: every node with a mesh except
  EXT_mesh_gpu_instancing nodes (the plants) and 'ombre*' nodes (not drawn).`

function fail(msg) {
  console.error(msg)
  console.error(USAGE)
  process.exit(1)
}

async function meshoptDecoder() {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const file = path.join(here, '..', 'web', 'node_modules', 'meshoptimizer', 'meshopt_decoder.module.js')
  if (!fs.existsSync(file)) fail(`the GLB is ${MESHOPT}-compressed and ${file} is missing (npm install in web/)`)
  const { MeshoptDecoder } = await import(pathToFileURL(file).href)
  await MeshoptDecoder.ready
  return MeshoptDecoder
}

async function main() {
  const argv = process.argv.slice(2)
  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    console.log(USAGE)
    return
  }
  let opts
  try { opts = parsePoses(argv) } catch (e) { fail(e.message) }
  if (!opts.glb) fail('--glb is required')
  if (!opts.cells.length) fail('--cell is required')
  if (!opts.poses.length) fail('at least one --cam is required')

  const t0 = Date.now()
  const { json, bin } = parseGlb(fs.readFileSync(opts.glb))
  const compressed = (json.extensionsUsed ?? []).includes(MESHOPT)
  const view = viewReader(json, bin, compressed ? await meshoptDecoder() : null)
  const { prims, skipped } = collectPrimitives(json, view)
  const nodes = new Map()
  for (const p of prims) nodes.set(p.name, (nodes.get(p.name) ?? 0) + 1)
  console.log(`${path.basename(opts.glb)}: ${prims.length} primitives counted (${[...nodes].map(([n, c]) => `${n} ${c}`).join(', ')})${compressed ? `, ${MESHOPT} decoded` : ''}`)
  for (const [why, n] of Object.entries(skipped)) console.log(`  skipped ${n} primitives: ${why}`)

  const binnedBy = new Map()
  for (const cell of opts.cells) {
    const binned = prims.map((p) => binPrimitive(p.positions, p.indices, cell))
    binnedBy.set(cell, binned)
    const tris = binned.reduce((s, b) => s + b.tris, 0)
    const cells = binned.reduce((s, b) => s + b.cells.length, 0)
    console.log(`  cell ${cell}: ${cells} (primitive, cell) pieces, ${fmtTris(tris)} tris`)
  }
  console.log(`  read and binned in ${((Date.now() - t0) / 1000).toFixed(1)} s`)

  opts.poses.forEach((pose, i) => {
    console.log(poseLine(pose, i))
    const planes = frustumOf(pose)
    const results = opts.cells.map((cell) => ({ cell, est: estimate(binnedBy.get(cell), planes) }))
    for (const line of reportLines(results)) console.log(line)
  })
}

main().catch((e) => { console.error(e?.stack ?? e); process.exit(1) })
