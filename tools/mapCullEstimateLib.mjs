// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// mapCullEstimateLib.mjs: the pure logic of tools/mapCullEstimate.mjs (no fs, no three, no DOM).
//
// It answers one question: would a spatial cell split of the map export cut DRAWS at a given
// camera, and at what cell size? For every drawn map primitive (one per node + material, the way
// the export writes them, himap/glb.go meshGroupeSondes) it bins the triangles by centroid into a
// cubic grid and keeps each cell's bounds. For a camera frustum it counts:
//   - today: primitives whose whole bounds touch the frustum (three's per-object culling now);
//   - per-cell meshes: (primitive, cell) pairs whose cell bounds touch the frustum;
//   - one BatchedMesh per material: primitives with at least one visible cell (one multi-draw
//     each; BatchedMesh culls per geometry, so the triangles are those of the visible cells).
//
// Frame: everything here is the GLB's own frame, three.js Y up, which the export writes as Halo
// (x, z, -y) (himap/glb.go ecritSommetsGroupe). `haloToGlb` converts a Halo (z up) point.

export const GLB_MAGIC = 0x46546c67
const CHUNK_JSON = 0x4e4f534a
const CHUNK_BIN = 0x004e4942
export const MESHOPT = 'EXT_meshopt_compression'

/** parseGlb splits a GLB into its JSON document and its binary chunk (a Uint8Array view). */
export function parseGlb(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)
  if (u8.byteLength < 20 || dv.getUint32(0, true) !== GLB_MAGIC) throw new Error('not a GLB (magic)')
  const jsonLen = dv.getUint32(12, true)
  if (dv.getUint32(16, true) !== CHUNK_JSON) throw new Error('not a GLB (first chunk is not JSON)')
  const json = JSON.parse(new TextDecoder().decode(u8.subarray(20, 20 + jsonLen)))
  let bin = new Uint8Array(0)
  const at = 20 + jsonLen
  if (at + 8 <= u8.byteLength) {
    const binLen = dv.getUint32(at, true)
    if (dv.getUint32(at + 4, true) !== CHUNK_BIN) throw new Error('not a GLB (second chunk is not BIN)')
    bin = u8.subarray(at + 8, at + 8 + binLen)
  }
  return { json, bin }
}

/**
 * viewReader returns `view(i)` -> { bytes, stride } for buffer view i: raw from the binary chunk,
 * or decoded through `decoder` (meshoptimizer's MeshoptDecoder: `decodeGltfBuffer(target, count,
 * size, source, mode, filter)`) when the view carries EXT_meshopt_compression. Decoded views are
 * cached. Only buffer 0 (the GLB's binary chunk) holds data; the meshopt fallback buffer has none.
 */
export function viewReader(json, bin, decoder = null) {
  const cache = new Map()
  return (i) => {
    if (cache.has(i)) return cache.get(i)
    const v = json.bufferViews[i]
    const ext = v.extensions?.[MESHOPT]
    let out
    if (ext) {
      if (!decoder) throw new Error(`buffer view ${i} is ${MESHOPT}-compressed and no decoder was given`)
      if ((ext.buffer ?? 0) !== 0) throw new Error(`buffer view ${i}: compressed data outside the GLB chunk`)
      const source = bin.subarray(ext.byteOffset ?? 0, (ext.byteOffset ?? 0) + ext.byteLength)
      const target = new Uint8Array(ext.count * ext.byteStride)
      decoder.decodeGltfBuffer(target, ext.count, ext.byteStride, source, ext.mode, ext.filter ?? 'NONE')
      out = { bytes: target, stride: v.byteStride ?? 0 }
    } else {
      if ((v.buffer ?? 0) !== 0) throw new Error(`buffer view ${i} is not in the GLB chunk`)
      const off = v.byteOffset ?? 0
      out = { bytes: bin.subarray(off, off + v.byteLength), stride: v.byteStride ?? 0 }
    }
    cache.set(i, out)
    return out
  }
}

const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }
const READERS = {
  5120: [1, 'getInt8'], 5121: [1, 'getUint8'], 5122: [2, 'getInt16'],
  5123: [2, 'getUint16'], 5125: [4, 'getUint32'], 5126: [4, 'getFloat32'],
}

/** readAccessor reads accessor `i` as a tightly packed Float64Array (or Uint32Array for indices). */
export function readAccessor(json, view, i, asIndex = false) {
  const a = json.accessors[i]
  const n = COMPONENTS[a.type]
  const [size, getter] = READERS[a.componentType] ?? []
  if (!n || !size) throw new Error(`accessor ${i}: unsupported ${a.type}/${a.componentType}`)
  if (a.bufferView === undefined) throw new Error(`accessor ${i}: no buffer view (sparse or empty)`)
  const { bytes, stride } = view(a.bufferView)
  const step = stride || n * size
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const out = asIndex ? new Uint32Array(a.count * n) : new Float64Array(a.count * n)
  const base = a.byteOffset ?? 0
  for (let e = 0; e < a.count; e++) {
    const at = base + e * step
    for (let c = 0; c < n; c++) out[e * n + c] = dv[getter](at + c * size, true)
  }
  return out
}

/** A node's local matrix (column-major 4x4) from `matrix` or TRS. */
export function localMatrix(node) {
  if (node.matrix) return Float64Array.from(node.matrix)
  const [tx, ty, tz] = node.translation ?? [0, 0, 0]
  const [qx, qy, qz, qw] = node.rotation ?? [0, 0, 0, 1]
  const [sx, sy, sz] = node.scale ?? [1, 1, 1]
  const xx = qx * qx, yy = qy * qy, zz = qz * qz, xy = qx * qy, xz = qx * qz, yz = qy * qz, wx = qw * qx, wy = qw * qy, wz = qw * qz
  return Float64Array.from([
    (1 - 2 * (yy + zz)) * sx, 2 * (xy + wz) * sx, 2 * (xz - wy) * sx, 0,
    2 * (xy - wz) * sy, (1 - 2 * (xx + zz)) * sy, 2 * (yz + wx) * sy, 0,
    2 * (xz + wy) * sz, 2 * (yz - wx) * sz, (1 - 2 * (xx + yy)) * sz, 0,
    tx, ty, tz, 1,
  ])
}

export function mul4(a, b) {
  const o = new Float64Array(16)
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0
    for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]
    o[c * 4 + r] = s
  }
  return o
}

const IDENTITY = Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
const isIdentity = (m) => m.every((v, i) => v === IDENTITY[i])

/** worldMatrices: every node's world matrix, walking the default scene (or every root). */
export function worldMatrices(json) {
  const nodes = json.nodes ?? []
  const out = new Array(nodes.length).fill(null)
  const visit = (i, parent) => {
    const m = mul4(parent, localMatrix(nodes[i]))
    out[i] = m
    for (const c of nodes[i].children ?? []) visit(c, m)
  }
  const scene = json.scenes?.[json.scene ?? 0]
  if (scene?.nodes) for (const r of scene.nodes) visit(r, IDENTITY)
  else {
    const child = new Set(nodes.flatMap((n) => n.children ?? []))
    nodes.forEach((_, i) => { if (!child.has(i)) visit(i, IDENTITY) })
  }
  return out
}

/** Whether a node is drawn as a map surface the estimate counts. */
export function nodeSkipReason(node) {
  if (node.mesh === undefined) return 'no mesh'
  if (node.extensions?.EXT_mesh_gpu_instancing) return 'instanced (plants, already one draw per level batch)'
  if (/^ombre/.test(node.name ?? '')) return 'ombre (projectors and shadow proxies, not drawn)'
  return null
}

/**
 * collectPrimitives: every counted triangle primitive as { node, name, material, positions (world,
 * Float64Array xyz), indices (Uint32Array) }, and what was skipped with why.
 */
export function collectPrimitives(json, view) {
  const world = worldMatrices(json)
  const prims = []
  const skipped = {}
  const posCache = new Map()
  ;(json.nodes ?? []).forEach((node, ni) => {
    const why = nodeSkipReason(node)
    if (why) {
      if (why !== 'no mesh') skipped[why] = (skipped[why] ?? 0) + (json.meshes[node.mesh]?.primitives.length ?? 0)
      return
    }
    const m = world[ni] ?? IDENTITY
    for (const p of json.meshes[node.mesh].primitives) {
      if ((p.mode ?? 4) !== 4 || p.indices === undefined || p.attributes?.POSITION === undefined) {
        skipped['not an indexed triangle list'] = (skipped['not an indexed triangle list'] ?? 0) + 1
        continue
      }
      const key = `${ni}:${p.attributes.POSITION}`
      let positions = posCache.get(key)
      if (!positions) {
        positions = readAccessor(json, view, p.attributes.POSITION)
        if (!isIdentity(m)) positions = transformPoints(positions, m)
        posCache.set(key, positions)
      }
      prims.push({ node: ni, name: node.name ?? `node ${ni}`, material: p.material ?? -1, positions, indices: readAccessor(json, view, p.indices, true) })
    }
  })
  return { prims, skipped }
}

export function transformPoints(p, m) {
  const o = new Float64Array(p.length)
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2]
    o[i] = m[0] * x + m[4] * y + m[8] * z + m[12]
    o[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13]
    o[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14]
  }
  return o
}

const K = 1 << 16
const HALF = K / 2
/** The numeric key of a grid cell (each index within +-2^15 cells; the key stays below 2^48). */
export const cellKey = (ix, iy, iz) => ((ix + HALF) * K + (iy + HALF)) * K + (iz + HALF)

/**
 * binPrimitive bins a primitive's triangles by centroid into cubes of side `cell`: returns its
 * whole bounds and triangle count, and per cell { key, min, max, tris } (the cell's bounds are its
 * triangles' own bounds, which may reach past the cube).
 */
export function binPrimitive(positions, indices, cell) {
  const all = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
  const cells = new Map()
  const tris = Math.floor(indices.length / 3)
  for (let t = 0; t < tris; t++) {
    const a = indices[3 * t] * 3, b = indices[3 * t + 1] * 3, c = indices[3 * t + 2] * 3
    const cx = (positions[a] + positions[b] + positions[c]) / 3
    const cy = (positions[a + 1] + positions[b + 1] + positions[c + 1]) / 3
    const cz = (positions[a + 2] + positions[b + 2] + positions[c + 2]) / 3
    const key = cellKey(Math.floor(cx / cell), Math.floor(cy / cell), Math.floor(cz / cell))
    let e = cells.get(key)
    if (!e) {
      e = { key, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity], tris: 0 }
      cells.set(key, e)
    }
    e.tris++
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) {
      const x = positions[v + k]
      if (x < e.min[k]) e.min[k] = x
      if (x > e.max[k]) e.max[k] = x
      if (x < all.min[k]) all.min[k] = x
      if (x > all.max[k]) all.max[k] = x
    }
  }
  return { min: all.min, max: all.max, tris, cells: [...cells.values()] }
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s]
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]); if (!(l > 0)) throw new Error('zero-length direction'); return scale(a, 1 / l) }

/** haloToGlb: a Halo (z up) point or direction in the GLB's frame (three.js Y up). */
export const haloToGlb = ([x, y, z]) => [x, z, -y]

/**
 * frustumOf: the six inward planes { n, d } (inside: n.p + d >= 0) of a perspective camera at
 * `cam` looking along `dir` (or at `look`), vertical `fov` degrees, `aspect` w/h, `near`/`far`,
 * world up +Y (the GLB frame).
 */
export function frustumOf({ cam, look, dir, fov, aspect, near = 0.02, far = Infinity }) {
  const f = norm(dir ?? sub(look, cam))
  let up = [0, 1, 0]
  if (Math.abs(dot(f, up)) > 0.999) up = [0, 0, -1]
  const r = norm(cross(f, up))
  const u = cross(r, f)
  const tv = Math.tan((fov * Math.PI) / 360)
  const th = tv * aspect
  const plane = (n) => ({ n, d: -dot(n, cam) })
  const planes = [
    plane(add(scale(f, th), scale(r, -1))),
    plane(add(scale(f, th), r)),
    plane(add(scale(f, tv), scale(u, -1))),
    plane(add(scale(f, tv), u)),
    { n: f, d: -dot(f, cam) - near },
  ]
  if (Number.isFinite(far)) planes.push({ n: scale(f, -1), d: dot(f, cam) + far })
  return planes
}

/** boxVisible: three's Frustum.intersectsBox test (the box's farthest corner along each plane). */
export function boxVisible(planes, min, max) {
  for (const { n, d } of planes) {
    const x = n[0] > 0 ? max[0] : min[0]
    const y = n[1] > 0 ? max[1] : min[1]
    const z = n[2] > 0 ? max[2] : min[2]
    if (n[0] * x + n[1] * y + n[2] * z + d < 0) return false
  }
  return true
}

/**
 * estimate: the three counts for binned primitives (`binPrimitive` results) and a frustum. Each
 * case is { draws, tris }; `total` is every primitive and cell, culled or not.
 */
export function estimate(binned, planes) {
  const today = { draws: 0, tris: 0 }
  const perCell = { draws: 0, tris: 0 }
  const batched = { draws: 0, tris: 0 }
  const total = { prims: binned.length, cells: 0, tris: 0 }
  for (const b of binned) {
    total.tris += b.tris
    total.cells += b.cells.length
    if (!boxVisible(planes, b.min, b.max)) continue
    today.draws++
    today.tris += b.tris
    let any = false
    for (const c of b.cells) {
      if (!boxVisible(planes, c.min, c.max)) continue
      any = true
      perCell.draws++
      perCell.tris += c.tris
    }
    if (any) batched.draws++
  }
  batched.tris = perCell.tris
  return { today, perCell, batched, total }
}

/** parseVec: "x,y,z" -> [x, y, z] (throws on anything else). */
export function parseVec(s, what) {
  const v = String(s ?? '').split(',').map(Number)
  if (v.length !== 3 || v.some((x) => !Number.isFinite(x))) throw new Error(`${what} needs x,y,z (got ${JSON.stringify(s)})`)
  return v
}

/**
 * parsePoses reads the pose flags in order: each --cam starts a pose; --look or --dir, --fov,
 * --aspect, --near, --far apply to the latest one (--fov/--aspect/--near/--far given before any
 * --cam are defaults for all). With `halo`, --cam, --look and --dir are Halo coordinates (z up).
 */
export function parsePoses(argv) {
  const poses = []
  const defaults = { fov: 70, aspect: 16 / 9, near: 0.02, far: 700 }
  let halo = false
  const cells = []
  let glb = null
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`)
      return argv[++i]
    }
    const cur = () => {
      if (!poses.length) throw new Error(`${a} before any --cam`)
      return poses[poses.length - 1]
    }
    switch (a) {
      case '--glb': glb = next(); break
      case '--cell': cells.push(...next().split(',').map(Number)); break
      case '--halo': halo = true; break
      case '--cam': poses.push({ cam: parseVec(next(), '--cam') }); break
      case '--look': cur().look = parseVec(next(), '--look'); break
      case '--dir': cur().dir = parseVec(next(), '--dir'); break
      case '--fov': case '--aspect': case '--near': case '--far': {
        const v = Number(next())
        if (!Number.isFinite(v) || v <= 0) throw new Error(`${a} needs a positive number`)
        const k = a.slice(2)
        if (poses.length) cur()[k] = v
        else defaults[k] = v
        break
      }
      default: throw new Error(`unknown argument ${a}`)
    }
  }
  if (cells.some((c) => !Number.isFinite(c) || c <= 0)) throw new Error('--cell needs positive sizes')
  for (const p of poses) {
    if (!p.look && !p.dir) throw new Error('every --cam needs a --look or a --dir')
    for (const k of Object.keys(defaults)) p[k] ??= defaults[k]
    if (halo) {
      p.cam = haloToGlb(p.cam)
      if (p.look) p.look = haloToGlb(p.look)
      if (p.dir) p.dir = haloToGlb(p.dir)
    }
  }
  return { glb, cells, poses }
}

export const fmtTris = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n))
const fmtVec = (v) => v.map((x) => +x.toFixed(2)).join(',')

/** poseLine: one line naming a pose (GLB frame). */
export function poseLine(p, i) {
  const aim = p.dir ? `dir ${fmtVec(p.dir)}` : `look ${fmtVec(p.look)}`
  return `pose ${i + 1}: cam ${fmtVec(p.cam)} ${aim} fov ${p.fov} aspect ${+p.aspect.toFixed(3)} near ${p.near} far ${p.far} (GLB frame)`
}

/** reportLines: the lines for one pose: today once, then one line per cell size. */
export function reportLines(results) {
  const out = []
  const first = results[0]?.est
  if (first) out.push(`  today (whole primitive culled):  ${first.today.draws} draws, ${fmtTris(first.today.tris)} tris  (of ${first.total.prims} primitives, ${fmtTris(first.total.tris)} tris)`)
  for (const { cell, est } of results) {
    out.push(`  cell ${cell}: ${est.total.cells} cells | per-cell meshes ${est.perCell.draws} draws, ${fmtTris(est.perCell.tris)} tris | BatchedMesh per material ${est.batched.draws} draws, ${fmtTris(est.batched.tris)} tris`)
  }
  return out
}
