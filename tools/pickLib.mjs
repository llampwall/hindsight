// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// pickLib.mjs — `theater.mjs pick <x> <y>`: what the shown 3D view draws under a page pixel.
//
// The pure ray math (pixelToNdc, unproject, rayFromCamera, rayTriangle, raySphere) is unit tested
// (`node --test tools/pickLib.test.mjs`). `pickExpression` builds the one page expression the command
// evaluates: those helpers' own source plus `pickPage`, so the running app needs no hook of its own.
//
// pickPage never stringifies a material, a texture or userData, and does not walk hidden subtrees: it
// visits visible objects on the camera's layers, keeps meshes whose world bounding sphere the ray
// passes within `cap` units of the camera, then tests their triangles. The whole run stops at
// `budgetMs` (default 200) and says so (`cut`).

/** Client pixel -> normalized device coordinates of the canvas rect ([-1, 1], y up). */
export function pixelToNdc(x, y, rect) {
  return [((x - rect.left) / rect.width) * 2 - 1, -(((y - rect.top) / rect.height) * 2 - 1)]
}

/** Column-major 4x4 `e` (three's `elements`) applied to point `p` with the perspective divide. */
export function unproject(e, p) {
  const [x, y, z] = p
  const w = e[3] * x + e[7] * y + e[11] * z + e[15]
  return [(e[0] * x + e[4] * y + e[8] * z + e[12]) / w, (e[1] * x + e[5] * y + e[9] * z + e[13]) / w, (e[2] * x + e[6] * y + e[10] * z + e[14]) / w]
}

/**
 * The view ray through NDC `ndc`, as three's Raycaster.setFromCamera builds it: a perspective camera
 * starts at its own position, an orthographic one on its near plane; `dir` is unit length.
 */
export function rayFromCamera(ndc, projectionInverse, cameraWorld, perspective) {
  const toWorld = (z) => {
    const v = unproject(projectionInverse, [ndc[0], ndc[1], z])
    return unproject(cameraWorld, v)
  }
  const origin = perspective ? [cameraWorld[12], cameraWorld[13], cameraWorld[14]] : toWorld(-1)
  const far = toWorld(perspective ? 0.5 : 1)
  const d = [far[0] - origin[0], far[1] - origin[1], far[2] - origin[2]]
  const n = Math.hypot(d[0], d[1], d[2]) || 1
  return { origin, dir: [d[0] / n, d[1] / n, d[2] / n] }
}

/**
 * Moller-Trumbore, both faces: { t, u, v } (hit = o + t d, barycentrics of b and c) or null.
 * `o` and `d` need not be unit: t is in units of `d`.
 */
export function rayTriangle(o, d, a, b, c) {
  const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
  const p = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]]
  const det = e1[0] * p[0] + e1[1] * p[1] + e1[2] * p[2]
  if (Math.abs(det) < 1e-12) return null
  const inv = 1 / det
  const s = [o[0] - a[0], o[1] - a[1], o[2] - a[2]]
  const u = (s[0] * p[0] + s[1] * p[1] + s[2] * p[2]) * inv
  if (u < 0 || u > 1) return null
  const q = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]]
  const v = (d[0] * q[0] + d[1] * q[1] + d[2] * q[2]) * inv
  if (v < 0 || u + v > 1) return null
  const t = (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) * inv
  return t > 0 ? { t, u, v } : null
}

/** Unit ray vs sphere: { along, miss } (distance along the ray to the center's foot, and how far the ray passes from it). */
export function raySphere(o, d, center, radius) {
  const w = [center[0] - o[0], center[1] - o[1], center[2] - o[2]]
  const along = w[0] * d[0] + w[1] * d[1] + w[2] * d[2]
  const dist = Math.sqrt(Math.max(0, w[0] * w[0] + w[1] * w[1] + w[2] * w[2] - along * along))
  return { along, miss: dist - radius }
}

/**
 * Ray vs segment a-b: { t, s, dist } at the ray's closest approach to the segment (hit point o + t d,
 * the segment's point a + s (b - a), s in [0, 1], `dist` between them), null when that point is
 * behind the ray's origin. `d` need not be unit: t is in units of `d`, dist in the points' units.
 */
export function raySegment(o, d, a, b) {
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  const w = [o[0] - a[0], o[1] - a[1], o[2] - a[2]]
  const dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2]
  const du = d[0] * u[0] + d[1] * u[1] + d[2] * u[2]
  const uu = u[0] * u[0] + u[1] * u[1] + u[2] * u[2]
  const dw = d[0] * w[0] + d[1] * w[1] + d[2] * w[2]
  const uw = u[0] * w[0] + u[1] * w[1] + u[2] * w[2]
  const den = dd * uu - du * du
  let s = uu > 0 ? (den > 1e-12 * dd * uu ? (dd * uw - du * dw) / den : 0) : 0
  s = Math.min(1, Math.max(0, s))
  // The ray's parameter for that segment point, then the segment's for that ray point (clamped).
  const p = [a[0] + u[0] * s, a[1] + u[1] * s, a[2] + u[2] * s]
  const t = ((p[0] - o[0]) * d[0] + (p[1] - o[1]) * d[1] + (p[2] - o[2]) * d[2]) / dd
  if (!(t > 0)) return null
  const q = [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t]
  if (uu > 0) {
    s = Math.min(1, Math.max(0, ((q[0] - a[0]) * u[0] + (q[1] - a[1]) * u[1] + (q[2] - a[2]) * u[2]) / uu))
  }
  const r = [a[0] + u[0] * s - q[0], a[1] + u[1] * s - q[1], a[2] + u[2] * s - q[2]]
  return { t, s, dist: Math.hypot(r[0], r[1], r[2]) }
}

/**
 * isRibbon: a geometry the vertex shader widens (the shot tracers, the trail and contrail strips:
 * `aDir` and `aSeg`, aSeg.x the full width, each pair of vertices one CPU center). Its triangles have
 * no area on the CPU, so `pick` tests its centerline within half the width instead.
 */
export function isRibbon(attributes) {
  return !!(attributes?.aSeg && attributes?.aDir && attributes?.position)
}

/**
 * ribbonSphere: the live bounds of a ribbon (its bounding sphere is never recomputed as it moves):
 * { center, radius } over the vertices `ids` (positions by `at(i)`, widths by `width(i)`), the
 * radius widened by the largest half width; null for no vertex.
 */
export function ribbonSphere(ids, at, width) {
  if (ids.length === 0) return null
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
  let wide = 0
  for (const i of ids) {
    const p = at(i)
    for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], p[c]); hi[c] = Math.max(hi[c], p[c]) }
    wide = Math.max(wide, Math.abs(width(i)) / 2)
  }
  const center = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2]
  let r = 0
  for (const i of ids) {
    const p = at(i)
    r = Math.max(r, Math.hypot(p[0] - center[0], p[1] - center[1], p[2] - center[2]))
  }
  return { center, radius: r + wide }
}

/**
 * rayRibbonTriangle: a ribbon triangle's hit (`isRibbon`): the segment from its first center to its
 * other distinct one as the centerline, hit within the largest of its vertices' half widths:
 * { t, u, v } as rayTriangle's (u, v the barycentrics of the second and third vertices at the
 * segment point), plus `along` and `dist` (from the centerline); null otherwise.
 */
export function rayRibbonTriangle(o, d, p0, p1, p2, half0, half1, half2) {
  const same = (x, y) => x[0] === y[0] && x[1] === y[1] && x[2] === y[2]
  const pts = [p0, p1, p2], halves = [half0, half1, half2]
  let j = 1
  while (j < 3 && same(pts[j], p0)) j++
  if (j === 3) return null
  const hit = raySegment(o, d, p0, pts[j])
  if (!hit) return null
  const half = Math.max(...halves)
  if (!(hit.dist <= half)) return null
  // Barycentrics: weight on vertex j by s (vertex 0's side keeps 1 - s).
  return { t: hit.t, u: j === 1 ? hit.s : 0, v: j === 2 ? hit.s : 0, along: hit.s, dist: hit.dist }
}

/**
 * pickPage runs in the page (its source is injected, so it uses nothing outside its arguments): the
 * nearest `n` hits under client pixel (x, y) of the shown 3D view, with what draws them.
 */
export function pickPage(x, y, opts, h) {
  const start = performance.now()
  const view = window.__it3dView
  if (!view?.camera || !view?.renderer || !view?.scene) return { error: 'no 3D view (window.__it3dView)' }
  const cam = view.camera
  const r = view.renderer.domElement.getBoundingClientRect()
  if (x < r.left || y < r.top || x > r.right || y > r.bottom) return { error: `pixel outside the 3D canvas (${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)})` }
  cam.updateMatrixWorld()
  const ray = h.rayFromCamera(h.pixelToNdc(x, y, r), cam.projectionMatrixInverse.elements, cam.matrixWorld.elements, Boolean(cam.isPerspectiveCamera))
  const M4 = cam.matrixWorld.constructor
  const cap = opts.cap
  let cut = false
  const late = () => performance.now() - start > opts.budgetMs
  const hits = []
  let meshes = 0
  let tested = 0
  const scaleOf = (e) => Math.max(Math.hypot(e[0], e[1], e[2]), Math.hypot(e[4], e[5], e[6]), Math.hypot(e[8], e[9], e[10]))
  const xform = (e, p, w) => [e[0] * p[0] + e[4] * p[1] + e[8] * p[2] + e[12] * w, e[1] * p[0] + e[5] * p[1] + e[9] * p[2] + e[13] * w, e[2] * p[0] + e[6] * p[1] + e[10] * p[2] + e[14] * w]
  // One placement of `geo` (vertex range `range`) under world matrix `world`: its triangles.
  const testPlacement = (mesh, geo, world, range, instance) => {
    if (h.isRibbon(geo.attributes)) return testRibbon(mesh, geo, world, instance)
    let bs = range?.sphere ?? geo.boundingSphere
    if (!bs) {
      geo.computeBoundingSphere()
      bs = geo.boundingSphere
    }
    if (!bs) return
    const e = world.elements
    const c = xform(e, [bs.center.x, bs.center.y, bs.center.z], 1)
    const s = h.raySphere(ray.origin, ray.dir, c, bs.radius * scaleOf(e))
    if (s.miss > 0 || s.along + bs.radius * scaleOf(e) < 0 || s.along - bs.radius * scaleOf(e) > cap) return
    const inv = new M4().copy(world).invert().elements
    const o = xform(inv, ray.origin, 1)
    const d = xform(inv, ray.dir, 0)
    const pos = geo.attributes.position
    const index = geo.index
    const first = range ? (index ? range.indexStart : range.vertexStart) : Math.max(0, geo.drawRange.start)
    const total = index ? index.count : pos.count
    const count = range ? (index ? range.indexCount : range.vertexCount) : Math.min(total - first, geo.drawRange.count)
    const vert = (i) => [pos.getX(i), pos.getY(i), pos.getZ(i)]
    for (let k = first; k + 2 < first + count; k += 3) {
      if (++tested % 1024 === 0 && late()) {
        cut = true
        return
      }
      const ia = index ? index.getX(k) : k
      const ib = index ? index.getX(k + 1) : k + 1
      const ic = index ? index.getX(k + 2) : k + 2
      const t = h.rayTriangle(o, d, vert(ia), vert(ib), vert(ic))
      if (!t || t.t > cap) continue
      hits.push({ mesh, geo, t: t.t, u: t.u, v: t.v, tri: [ia, ib, ic], k, instance })
    }
  }
  // A skinned mesh is tested where its bones put it now (three's getVertexPosition), and only when
  // the ray passes near one of them: its own bounds and vertices are the resting pose.
  const testSkinned = (mesh) => {
    const geo = mesh.geometry
    const near = mesh.skeleton.bones.some((b) => {
      const s = h.raySphere(ray.origin, ray.dir, [b.matrixWorld.elements[12], b.matrixWorld.elements[13], b.matrixWorld.elements[14]], h.boneReach)
      return s.miss <= 0 && s.along + h.boneReach > 0 && s.along - h.boneReach < cap
    })
    if (!near) return
    const inv = new M4().copy(mesh.matrixWorld).invert().elements
    const o = xform(inv, ray.origin, 1)
    const d = xform(inv, ray.dir, 0)
    const V3 = cam.position.constructor
    const seen = new Map()
    const vert = (i) => {
      let p = seen.get(i)
      if (!p) { const q = mesh.getVertexPosition(i, new V3()); seen.set(i, (p = [q.x, q.y, q.z])) }
      return p
    }
    const index = geo.index
    const total = index ? index.count : geo.attributes.position.count
    const first = Math.max(0, geo.drawRange.start)
    const end = Math.min(total, first + geo.drawRange.count)
    for (let k = first; k + 2 < end; k += 3) {
      if (++tested % 1024 === 0 && late()) { cut = true; return }
      const tri = [0, 1, 2].map((j) => (index ? index.getX(k + j) : k + j))
      const t = h.rayTriangle(o, d, vert(tri[0]), vert(tri[1]), vert(tri[2]))
      if (t && t.t <= cap) hits.push({ mesh, geo, t: t.t, u: t.u, v: t.v, tri, k, instance: -1 })
    }
  }
  // A ribbon (`isRibbon`): its live triangles (the draw range), bounded by their own live points
  // (`ribbonSphere`), each tested as its centerline within its half width (`rayRibbonTriangle`).
  const testRibbon = (mesh, geo, world, instance) => {
    const pos = geo.attributes.position
    const seg = geo.attributes.aSeg
    const index = geo.index
    const total = index ? index.count : pos.count
    const first = Math.max(0, geo.drawRange.start)
    const count = Math.min(total - first, geo.drawRange.count)
    if (!(count > 0)) return
    const id = (k) => (index ? index.getX(k) : k)
    const ids = []
    for (let k = first; k < first + count; k++) ids.push(id(k))
    const vert = (i) => [pos.getX(i), pos.getY(i), pos.getZ(i)]
    const width = (i) => seg.getX(i)
    const bs = h.ribbonSphere(ids, vert, width)
    if (!bs) return
    const e = world.elements
    const c = xform(e, bs.center, 1)
    const radius = bs.radius * scaleOf(e)
    const s = h.raySphere(ray.origin, ray.dir, c, radius)
    if (s.miss > 0 || s.along + radius < 0 || s.along - radius > cap) return
    const inv = new M4().copy(world).invert().elements
    const o = xform(inv, ray.origin, 1)
    const d = xform(inv, ray.dir, 0)
    for (let k = first; k + 2 < first + count; k += 3) {
      if (++tested % 1024 === 0 && late()) {
        cut = true
        return
      }
      const ia = id(k), ib = id(k + 1), ic = id(k + 2)
      const t = h.rayRibbonTriangle(o, d, vert(ia), vert(ib), vert(ic), Math.abs(width(ia)) / 2, Math.abs(width(ib)) / 2, Math.abs(width(ic)) / 2)
      if (!t || t.t > cap) continue
      hits.push({ mesh, geo, t: t.t, u: t.u, v: t.v, tri: [ia, ib, ic], k, instance, ribbon: { along: t.along, offset: t.dist } })
    }
  }
  // Rigged meshes first: they are what stands in front of the map, and the time cap must not eat them.
  const visit = (o, skinned) => {
    if (cut) return
    if (!o.visible) return
    if (late()) {
      cut = true
      return
    }
    if ((o.isMesh || o.isInstancedMesh || o.isBatchedMesh) && o.geometry?.attributes?.position && o.layers.test(cam.layers) && Boolean(o.isSkinnedMesh && o.skeleton) === skinned) {
      meshes++
      if (skinned) testSkinned(o)
      else if (o.isBatchedMesh) {
        const n = (o._instanceInfo ?? o._drawInfo ?? []).length
        const m = new M4()
        for (let i = 0; i < n && !cut; i++) {
          if (o.getVisibleAt && !o.getVisibleAt(i)) continue
          const id = o.getGeometryIdAt(i)
          if (id < 0) continue
          const range = o.getGeometryRangeAt(id)
          const SphereC = o.geometry.boundingSphere?.constructor ?? o.boundingSphere?.constructor
          const sphere = o.getBoundingSphereAt && SphereC ? o.getBoundingSphereAt(id, new SphereC()) : null
          o.getMatrixAt(i, m)
          testPlacement(o, o.geometry, new M4().multiplyMatrices(o.matrixWorld, m), { ...range, sphere }, i)
        }
      } else if (o.isInstancedMesh) {
        const m = new M4()
        for (let i = 0; i < o.count && !cut; i++) {
          o.getMatrixAt(i, m)
          testPlacement(o, o.geometry, new M4().multiplyMatrices(o.matrixWorld, m), null, i)
        }
      } else testPlacement(o, o.geometry, o.matrixWorld, null, -1)
    }
    for (const c of o.children) visit(c, skinned)
  }
  visit(view.scene, true)
  visit(view.scene, false)
  hits.sort((a, b) => a.t - b.t)
  // A ray through a shared edge hits both triangles: one hit per placement and distance.
  const kept = hits.filter((hit, i) => !hits.slice(0, i).some((o) => o.mesh === hit.mesh && o.instance === hit.instance && Math.abs(o.t - hit.t) < 1e-4))
  const short = (v) => (typeof v === 'string' ? (v.length <= 40 ? v : undefined) : typeof v === 'number' || typeof v === 'boolean' ? v : undefined)
  const keysOf = (u) => {
    if (!u || typeof u !== 'object') return []
    return Object.keys(u).slice(0, 30).map((k) => {
      const s = short(u[k])
      return s === undefined ? k : `${k}=${s}`
    })
  }
  const texName = (t) => `${t.name || t.userData?.key || t.source?.data?.src?.split('/').pop()?.slice(0, 60) || '(unnamed)'} ${t.image?.width ?? '?'}x${t.image?.height ?? '?'}${t.isDataArrayTexture || t.isCompressedArrayTexture ? ' array' : ''} aniso ${t.anisotropy ?? 1}`
  const SLOTS = ['map', 'normalMap', 'alphaMap', 'emissiveMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'lightMap', 'bumpMap', 'displacementMap', 'specularMap', 'envMap']
  const uvAt = (geo, name, tri, u, v) => {
    const a = geo.attributes[name]
    if (!a) return null
    const w0 = 1 - u - v
    return [0, 1].map((c) => {
      const g = c === 0 ? 'getX' : 'getY'
      return +(a[g](tri[0]) * w0 + a[g](tri[1]) * u + a[g](tri[2]) * v).toFixed(4)
    })
  }
  const out = kept.slice(0, opts.n).map((hit) => {
    const mesh = hit.mesh
    const chain = []
    for (let p = mesh.parent, i = 0; p && i < 6; p = p.parent, i++) chain.push(p.name || p.type)
    let mat = mesh.material
    if (Array.isArray(mat)) {
      const g = (hit.geo.groups ?? []).find((gr) => hit.k >= gr.start && hit.k < gr.start + gr.count)
      mat = mat[g?.materialIndex ?? 0]
    }
    const textures = []
    for (const s of SLOTS) {
      const t = mat?.[s]
      if (t?.isTexture) textures.push(`${s}: ${texName(t)} ch${t.channel ?? 0}${t.repeat && (t.repeat.x !== 1 || t.repeat.y !== 1 || t.offset.x !== 0 || t.offset.y !== 0) ? ` repeat ${t.repeat.x.toFixed(3)},${t.repeat.y.toFixed(3)} offset ${t.offset.x.toFixed(3)},${t.offset.y.toFixed(3)}` : ''}`)
    }
    // A built-in material's added textures (the coating's masks) are only in its program's uniforms.
    const own = new Set(SLOTS.map((s) => mat?.[s]).filter(Boolean))
    const uniforms = mat?.uniforms ?? (mat ? view.renderer.properties?.get(mat)?.uniforms : null) ?? {}
    for (const k of Object.keys(uniforms)) {
      const t = uniforms[k]?.value
      if (t?.isTexture && !own.has(t) && textures.length < 40) textures.push(`uniform ${k}: ${texName(t)}`)
    }
    // Every one- and two-component attribute at the hit (uv sets, the merge's cMacro/cUv/cCoh, cRow,
    // decalRow): interpolated, and a per-vertex id also as its first vertex's value.
    const uvs = {}
    const scalars = {}
    for (const [name, a] of Object.entries(hit.geo.attributes)) {
      if (a.itemSize === 2) uvs[name] = uvAt(hit.geo, name, hit.tri, hit.u, hit.v)
      else if (a.itemSize === 1) {
        const w0 = 1 - hit.u - hit.v
        const at = a.getX(hit.tri[0]) * w0 + a.getX(hit.tri[1]) * hit.u + a.getX(hit.tri[2]) * hit.v
        scalars[name] = +at.toFixed(3)
      }
    }
    // The merged layered row's source (layeredMerge3d records `window.__it3dLayerRows`, names only).
    const rowSource = 'cRow' in scalars ? (window.__it3dLayerRows?.[Math.round(scalars.cRow)] ?? 'no row table (a build before __it3dLayerRows)') : undefined
    const merged = Array.isArray(mat?.userData?.textures) ? mat.userData.textures.length : undefined
    const point = [ray.origin[0] + ray.dir[0] * hit.t, ray.origin[1] + ray.dir[1] * hit.t, ray.origin[2] + ray.dir[2] * hit.t].map((v) => +v.toFixed(3))
    return {
      distance: +hit.t.toFixed(3),
      // three's world axes (glTF): Halo (x, y, z) = (x, -z, y).
      point,
      halo: [point[0], -point[2], point[1]].map((v) => +v.toFixed(3)),
      rowSource,
      mergedTextures: merged,
      object: `${mesh.name || '(no name)'} [${mesh.isBatchedMesh ? 'BatchedMesh' : mesh.isInstancedMesh ? 'InstancedMesh' : mesh.type}]`,
      parents: chain,
      // A ribbon hit (`isRibbon`): where along its hit segment (0..1) and how far off its centerline.
      ribbon: hit.ribbon ? { along: +hit.ribbon.along.toFixed(3), offset: +hit.ribbon.offset.toFixed(4) } : undefined,
      instanced: mesh.isInstancedMesh || mesh.isBatchedMesh ? `${mesh.isBatchedMesh ? 'BatchedMesh' : 'InstancedMesh'} instance ${hit.instance}` : 'no',
      material: mat ? `${mat.name || '(no name)'} [${mat.type}]${mat.userData?.shader !== undefined ? ` shader ${short(mat.userData.shader)}` : ''}` : '(none)',
      textures,
      uv: uvs,
      attributes: scalars,
      objectUserData: keysOf(mesh.userData),
      materialUserData: keysOf(mat?.userData),
    }
  })
  return { ms: Math.round(performance.now() - start), cut, meshes, triangles: tested, cap, hits: out }
}

/**
 * How far from a bone (u) a rigged mesh's surface may lie for `pick` to test it: longer than a held
 * rifle, whose vertices all hang on one grip bone. Too long only costs time.
 */
export const PICK_BONE_REACH = 1.5

/** The page expression `pick` evaluates: the helpers' own source and pickPage, run on (x, y). */
export function pickExpression(x, y, opts = {}) {
  const o = { cap: opts.cap ?? 60, budgetMs: opts.budgetMs ?? 200, n: opts.n ?? 3 }
  const helpers = [pixelToNdc, unproject, rayFromCamera, rayTriangle, raySphere, raySegment, isRibbon, ribbonSphere, rayRibbonTriangle].map((f) => `${f.name}: ${f.toString()}`).join(',\n')
  return `(() => { const unproject = ${unproject.toString()}; const raySegment = ${raySegment.toString()}; const h = {\n${helpers}\n}; h.boneReach = ${PICK_BONE_REACH}; return (${pickPage.toString()})(${Number(x)}, ${Number(y)}, ${JSON.stringify(o)}, h) })()`
}
