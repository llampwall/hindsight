// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { PICKUP_OUTLINE_STYLES, PICKUP_STENCIL, PickupHull, addPickupOutline, composite, outlineColorScale, outlineMaterial, releasePickupOutline, ringAlpha, ringCount } from './itemOutline3d'
import { CHARM_NAME } from './weaponCharm3d'

function item(material: THREE.Material): { root: THREE.Group; mesh: THREE.Mesh } {
  const root = new THREE.Group()
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material)
  root.add(mesh)
  return { root, mesh }
}

function hullsOf(mesh: THREE.Object3D): THREE.Mesh[] {
  return mesh.children.filter((c): c is THREE.Mesh => c instanceof THREE.Mesh && c.userData.pickupOutlineHull === true)
}

/** The merged rings under an item root. */
function mergedOf(root: THREE.Object3D): PickupHull[] {
  return root.children.filter((c): c is PickupHull => c instanceof PickupHull)
}

describe('addPickupOutline', () => {
  it('gives the item a hull and makes its material mark the stencil', () => {
    const { root, mesh } = item(new THREE.MeshStandardMaterial())
    // Blue weight 2 at 540 lines: one pixel, one ring.
    addPickupOutline(root, 'standard', 540)
    expect(hullsOf(mesh)).toHaveLength(0)
    expect(hullsOf(root)).toHaveLength(1)
    expect(mergedOf(root)).toHaveLength(1)
    const m = mesh.material as THREE.Material
    expect(m.stencilWrite).toBe(true)
    expect(m.stencilRef).toBe(PICKUP_STENCIL)
    expect(m.stencilFunc).toBe(THREE.AlwaysStencilFunc)
    expect(m.stencilZPass).toBe(THREE.ReplaceStencilOp)
  })

  it('gives a see-through part a stencil marker and no hull', () => {
    const glass = new THREE.MeshStandardMaterial({ transparent: true, depthWrite: false })
    const { root, mesh } = item(glass)
    addPickupOutline(root)
    const [marker, ...rest] = hullsOf(mesh)
    expect(rest).toHaveLength(0)
    const m = marker.material as THREE.Material
    expect(m.colorWrite).toBe(false)
    expect(m.depthWrite).toBe(false)
    expect(m.transparent).toBe(false)
    expect(m.stencilZPass).toBe(THREE.ReplaceStencilOp)
    expect(m.stencilRef).toBe(PICKUP_STENCIL)
    expect(marker.renderOrder).toBe(0)
  })

  it('marks a material whose userData came from an already marked one', () => {
    // A glow material shares its source's userData (pickups3d.glowMaterialOf): marking the source's
    // first glow must not leave a later copy with that userData unmarked.
    const first = new THREE.MeshStandardMaterial()
    addPickupOutline(item(first).root)
    const later = first.clone()
    later.stencilWrite = false
    later.stencilZPass = THREE.KeepStencilOp
    later.userData = first.userData
    const { root, mesh } = item(later)
    addPickupOutline(root)
    expect((mesh.material as THREE.Material).stencilWrite).toBe(true)
    expect((mesh.material as THREE.Material).stencilZPass).toBe(THREE.ReplaceStencilOp)
  })

  it('draws a power item in the gold outline type and every other in the blue one', () => {
    const blue = item(new THREE.MeshStandardMaterial())
    const gold = item(new THREE.MeshStandardMaterial())
    addPickupOutline(blue.root)
    addPickupOutline(gold.root, 'power')
    const blueHull = hullsOf(blue.root)[0].material as THREE.ShaderMaterial
    const goldHull = hullsOf(gold.root)[0].material as THREE.ShaderMaterial
    expect(blueHull).toBe(outlineMaterial('standard'))
    expect(goldHull).toBe(outlineMaterial('power'))
    expect(goldHull).not.toBe(blueHull)
    // One program: the same shaders, only the uniform values apart.
    expect(goldHull.vertexShader).toBe(blueHull.vertexShader)
    expect(goldHull.fragmentShader).toBe(blueHull.fragmentShader)
    expect(goldHull.uniforms.uWeight.value).toBe(PICKUP_OUTLINE_STYLES.power.weight)
    expect(blueHull.uniforms.uWeight.value).toBe(PICKUP_OUTLINE_STYLES.standard.weight)
    expect(goldHull.uniforms.uViewport).toBe(blueHull.uniforms.uViewport)
    // The resolve's C: the tag's linear color (no sRGB decode) times the style's intensity.
    const c = goldHull.uniforms.uColor.value as THREE.Color
    expect(c.r).toBeCloseTo(0.6375969 * 1.2, 6)
    expect(c.g).toBeCloseTo(0.462077 * 1.2, 6)
    expect(c.b).toBeCloseTo(0.1878208 * 1.2, 6)
    const bc = blueHull.uniforms.uColor.value as THREE.Color
    expect(bc.r).toBeCloseTo(0.2501583 * 1.5, 6)
    expect(bc.g).toBeCloseTo(0.5711249 * 1.5, 6)
    expect(bc.b).toBeCloseTo(0.8069523 * 1.5, 6)
  })

  it('draws one hull per ring, inner first, each marking what it draws', () => {
    const { root } = item(new THREE.MeshStandardMaterial())
    addPickupOutline(root, 'standard', 2160)
    // Blue weight 1.5 at 2160 lines: 3 px, three rings.
    const hulls = hullsOf(root)
    expect(hulls).toHaveLength(3)
    expect(hulls.map((h) => h.renderOrder)).toEqual([1, 2, 3])
    expect(hulls.map((h) => (h.material as THREE.ShaderMaterial).uniforms.uRing.value)).toEqual([0, 1, 2])
    const m = hulls[0].material as THREE.ShaderMaterial
    expect(m.stencilFunc).toBe(THREE.NotEqualStencilFunc)
    expect(m.stencilZPass).toBe(THREE.ReplaceStencilOp)
    expect(m.blending).toBe(THREE.CustomBlending)
    expect(m.blendSrc).toBe(THREE.OneFactor)
    expect(m.blendDst).toBe(THREE.OneMinusSrcAlphaFactor)
  })
})

/**
 * The hull's vertex shader in JS: the clip position of vertex `p` (normal `n`) of ring `ring` drawn
 * with world matrix `world` (`modelMatrix`, and three's `normalMatrix` of `view x world`).
 */
function hullClip(camera: THREE.PerspectiveCamera, world: THREE.Matrix4, p: THREE.Vector3, n: THREE.Vector3, ring: number, viewport: THREE.Vector2): THREE.Vector4 {
  const mv = new THREE.Matrix4().multiplyMatrices(camera.matrixWorldInverse, world)
  const clip = new THREE.Vector4(p.x, p.y, p.z, 1).applyMatrix4(mv).applyMatrix4(camera.projectionMatrix)
  const nv = n.clone().applyMatrix3(new THREE.Matrix3().getNormalMatrix(mv)).normalize()
  const dir = new THREE.Vector4(nv.x, nv.y, nv.z, 0).applyMatrix4(camera.projectionMatrix)
  const len = Math.hypot(dir.x, dir.y)
  clip.x += (dir.x / len) * (ring + 1) * 2 / viewport.x * clip.w
  clip.y += (dir.y / len) * (ring + 1) * 2 / viewport.y * clip.w
  return clip
}

/** The screen winding of a triangle, as three's culling reads it (flipped when the world determinant is negative). */
function facing(a: THREE.Vector4, b: THREE.Vector4, c: THREE.Vector4, world: THREE.Matrix4): number {
  const area = (b.x / b.w - a.x / a.w) * (c.y / c.w - a.y / a.w) - (c.x / c.w - a.x / a.w) * (b.y / b.w - a.y / a.w)
  return Math.sign(area) * (world.determinant() < 0 ? -1 : 1)
}

/** An item of static pieces under nested, rotated, scaled and one mirrored transform. */
function piecesItem(): { root: THREE.Group; pieces: THREE.Mesh[] } {
  const material = new THREE.MeshStandardMaterial()
  const root = new THREE.Group()
  root.position.set(3, 1, -2)
  root.rotation.set(0.2, 0.9, -0.1)
  root.scale.setScalar(1.3)
  const a = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.2, 1), material)
  a.position.set(0.1, 0.2, 0)
  a.rotation.set(0.3, 0, 0.5)
  const holder = new THREE.Group()
  holder.position.set(-0.2, 0, 0.3)
  holder.scale.set(1, 2, 0.5)
  const b = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.5, 8), material)
  b.rotation.set(0, 0.7, 0.2)
  holder.add(b)
  const c = new THREE.Mesh(new THREE.SphereGeometry(0.2, 6, 4).toNonIndexed(), material)
  c.position.set(0, -0.3, 0.1)
  c.scale.set(-1, 1, 1)
  root.add(a, holder, c)
  return { root, pieces: [a, b, c] }
}

describe('the merged hull', () => {
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 100)
  camera.position.set(5, 3, 4)
  camera.lookAt(3, 1, -2)
  camera.updateMatrixWorld()
  const viewport = new THREE.Vector2(3840, 2160)

  it('draws one hull per ring over every static piece, at the clip positions and facing of the pieces own hulls', () => {
    const { root, pieces } = piecesItem()
    addPickupOutline(root, 'standard', 2160)
    root.updateMatrixWorld(true)
    const hulls = mergedOf(root)
    expect(hulls).toHaveLength(3)
    for (const p of pieces) expect(hullsOf(p)).toHaveLength(0)
    expect(hulls.map((h) => h.renderOrder)).toEqual([1, 2, 3])
    for (const [ring, hull] of hulls.entries()) {
      expect(hull.material).toBe(outlineMaterial('standard', ring))
      expect(hull.castShadow).toBe(false)
      expect(hull.receiveShadow).toBe(false)
      const g = hull.geometry
      const pos = g.getAttribute('position')
      const nrm = g.getAttribute('normal')
      const index = g.index!
      let vertex = 0
      let at = 0
      for (const piece of pieces) {
        const pg = piece.geometry
        const ppos = pg.getAttribute('position')
        const pnrm = pg.getAttribute('normal')
        // Every vertex: the same clip position (widened along the same screen normal).
        for (let k = 0; k < ppos.count; k++) {
          const before = hullClip(camera, piece.matrixWorld, new THREE.Vector3().fromBufferAttribute(ppos, k), new THREE.Vector3().fromBufferAttribute(pnrm, k), ring, viewport)
          const after = hullClip(camera, hull.matrixWorld, new THREE.Vector3().fromBufferAttribute(pos, vertex + k), new THREE.Vector3().fromBufferAttribute(nrm, vertex + k), ring, viewport)
          for (const c of ['x', 'y', 'z', 'w'] as const) expect(after[c]).toBeCloseTo(before[c], 4)
        }
        // Every triangle: the same vertices, facing the same way for three's culling.
        const count = pg.index ? pg.index.count : ppos.count
        for (let t = 0; t < count; t += 3) {
          const old = [0, 1, 2].map((j) => (pg.index ? pg.index.getX(t + j) : t + j))
          const now = [0, 1, 2].map((j) => index.getX(at + t + j) - vertex)
          expect([...now].sort()).toEqual([...old].sort())
          const clip = (w: THREE.Matrix4, a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, n: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, i: number, off: number) =>
            hullClip(camera, w, new THREE.Vector3().fromBufferAttribute(a, off + i), new THREE.Vector3().fromBufferAttribute(n, off + i), ring, viewport)
          const fo = facing(clip(piece.matrixWorld, ppos, pnrm, old[0], 0), clip(piece.matrixWorld, ppos, pnrm, old[1], 0), clip(piece.matrixWorld, ppos, pnrm, old[2], 0), piece.matrixWorld)
          const fn = facing(clip(hull.matrixWorld, pos, nrm, now[0], vertex), clip(hull.matrixWorld, pos, nrm, now[1], vertex), clip(hull.matrixWorld, pos, nrm, now[2], vertex), hull.matrixWorld)
          expect(fn).toBe(fo)
        }
        vertex += ppos.count
        at += count
      }
      expect(at).toBe(index.count)
      // The bounds cover every piece.
      const sphere = g.boundingSphere!
      for (let k = 0; k < pos.count; k++) expect(sphere.distanceToPoint(new THREE.Vector3().fromBufferAttribute(pos, k))).toBeLessThanOrEqual(1e-5)
    }
  })

  it('drops exactly a hidden piece and restores it when shown, a copy on its own', () => {
    const { root, pieces } = piecesItem()
    addPickupOutline(root, 'standard', 1080)
    const [hull] = mergedOf(root)
    const full = hull.geometry.index!
    const triangles = (h: PickupHull) => {
      const out: string[] = []
      const idx = h.geometry.index!
      const end = Math.min(idx.count, h.geometry.drawRange.start + h.geometry.drawRange.count)
      for (let t = h.geometry.drawRange.start; t < end; t += 3) out.push(`${idx.getX(t)},${idx.getX(t + 1)},${idx.getX(t + 2)}`)
      return out
    }
    const all = triangles(hull)
    expect(hull.sync()).toBe(false)
    // The second piece hangs under a holder: hiding the holder hides it too.
    const span = pieces[1].geometry.index!.count
    const start = pieces[0].geometry.index!.count
    const own = all.slice(start / 3, (start + span) / 3)
    const copy = root.clone()
    const [copyHull] = mergedOf(copy)
    pieces[1].parent!.visible = false
    expect(hull.sync()).toBe(true)
    expect(triangles(hull)).toEqual(all.filter((_, i) => i < start / 3 || i >= (start + span) / 3))
    for (const t of own) expect(triangles(hull)).not.toContain(t)
    // The copy has its own pieces and its own geometry: still whole.
    expect(copyHull.geometry).not.toBe(hull.geometry)
    expect(copyHull.sync()).toBe(false)
    expect(triangles(copyHull)).toEqual(all)
    // Shown again: the full shared index.
    pieces[1].parent!.visible = true
    expect(hull.sync()).toBe(true)
    expect(hull.geometry.index).toBe(full)
    expect(triangles(hull)).toEqual(all)
    // Every piece hidden: nothing drawn.
    for (const p of pieces) p.visible = false
    hull.sync()
    expect(hull.geometry.drawRange.count).toBe(0)
  })

  it('leaves a moving piece its own hulls', () => {
    const { root, pieces } = piecesItem()
    const charm = new THREE.Group()
    charm.name = CHARM_NAME
    const swinging = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), new THREE.MeshStandardMaterial())
    charm.add(swinging)
    root.add(charm)
    addPickupOutline(root, 'standard', 2160)
    expect(hullsOf(swinging)).toHaveLength(3)
    expect(hullsOf(swinging).every((h) => !(h instanceof PickupHull) && h.geometry === swinging.geometry)).toBe(true)
    const [hull] = mergedOf(root)
    const merged = pieces.reduce((s, p) => s + (p.geometry.index ? p.geometry.index.count : p.geometry.getAttribute('position').count), 0)
    expect(hull.geometry.index!.count).toBe(merged)
  })

  it('releases a copy without the buffers others draw, and frees them once with the last', () => {
    // Three's dispose path (`WebGLGeometries.onGeometryDispose`, r170): a geometry three drew frees
    // the buffer of its index and of every attribute it carries.
    const freed: THREE.BufferAttribute[] = []
    const known = new Set<THREE.BufferGeometry>()
    const draw = (h: PickupHull) => {
      if (!known.has(h.geometry)) {
        known.add(h.geometry)
        const g = h.geometry
        g.addEventListener('dispose', () => {
          if (g.index) freed.push(g.index)
          for (const a of Object.values(g.attributes)) freed.push(a as THREE.BufferAttribute)
        })
      }
      h.onBeforeRender()
    }
    const { root } = piecesItem()
    addPickupOutline(root, 'standard', 540)
    const a = root.clone()
    const b = root.clone()
    const c = root.clone()
    const [hr, ha, hb, hc] = [root, a, b, c].map((o) => mergedOf(o)[0])
    const base = hr.base!
    const shared = [base.geometry.getAttribute('position'), base.geometry.getAttribute('normal'), base.geometry.index!] as THREE.BufferAttribute[]
    let baseDisposed = 0
    base.geometry.addEventListener('dispose', () => { baseDisposed++ })
    expect(base.users).toBe(4)
    // b draws with a piece hidden: its own index.
    b.children[0].visible = false
    for (const h of [hr, ha, hb]) draw(h)
    const ownB = hb.geometry.index!
    expect(shared).not.toContain(ownB)

    releasePickupOutline(a)
    releasePickupOutline(b)
    // The others' buffers are untouched; b's own index went with its geometry.
    for (const s of shared) expect(freed).not.toContain(s)
    expect(freed).toContain(ownB)
    expect(hr.geometry.getAttribute('position')).toBe(shared[0])
    expect(hr.geometry.index).toBe(shared[2])
    expect(hc.geometry.getAttribute('normal')).toBe(shared[1])
    releasePickupOutline(b)
    expect(base.users).toBe(2)

    releasePickupOutline(root)
    for (const s of shared) expect(freed).not.toContain(s)
    // The last never drew: the buffers go with the kept drawn geometry, each once.
    releasePickupOutline(c)
    expect(base.users).toBe(0)
    for (const s of shared) expect(freed.filter((f) => f === s)).toHaveLength(1)
    expect(baseDisposed).toBe(1)
  })

  it('is made once: a second call adds nothing', () => {
    const { root } = piecesItem()
    addPickupOutline(root, 'standard', 2160)
    const n = root.children.length
    addPickupOutline(root, 'standard', 2160)
    expect(root.children.length).toBe(n)
    expect(mergedOf(root)).toHaveLength(3)
  })
})

describe('the resolve formula (b928f0b9)', () => {
  const blue = PICKUP_OUTLINE_STYLES.standard
  const gold = PICKUP_OUTLINE_STYLES.power

  it('ramps alpha linearly over the width, unsaturated', () => {
    // Gold at 1080 lines: w 1.5 px; ring 0 full, ring 1 a third, ring 2 past the width.
    expect(ringAlpha(gold, 0, 1080, 0)).toBeCloseTo(1, 6)
    expect(ringAlpha(gold, 1, 1080, 0)).toBeCloseTo(1 / 3, 6)
    expect(ringAlpha(gold, 2, 1080, 0)).toBe(0)
    // Blue (35126fa3) at 1080 lines: w 1.5 px, opacity 1: 1 then a third.
    expect(ringAlpha(blue, 0, 1080, 0)).toBeCloseTo(1, 6)
    expect(ringAlpha(blue, 1, 1080, 0)).toBeCloseTo(1 / 3, 6)
    expect(ringAlpha(blue, 2, 1080, 0)).toBe(0)
    // Under one pixel the alpha takes the width too (540 lines: gold w 0.75).
    expect(ringAlpha(gold, 0, 540, 0)).toBeCloseTo(0.75, 6)
  })

  it('fades with distance as each style says', () => {
    // Blue, the passive ping's 35126fa3: 1 at the eye to 0.2 at 20 u, never gone (it once read
    // 229d13f3's 3 to 4 u fade to 0, a hairline gone a few steps from the pad).
    expect(ringAlpha(blue, 0, 1080, 10)).toBeCloseTo(0.6, 6)
    expect(ringAlpha(blue, 0, 1080, 4)).toBeGreaterThan(0.8)
    expect(ringAlpha(blue, 0, 1080, 200)).toBeCloseTo(0.2, 6)
    // Gold: 1 at the eye to 0.2 at 20 u.
    expect(ringAlpha(gold, 0, 1080, 10)).toBeCloseTo(0.6, 6)
    expect(ringAlpha(gold, 0, 1080, 30)).toBeCloseTo(0.2, 6)
  })

  it('composites C a + scene sat(1 - a (1 - additiveness))', () => {
    expect(composite(gold, 0, 1, 0.5)).toBeCloseTo(0.6375969 * 1.2 + 0.5 * 0.2, 6)
    // Blue's inner ring (a 1) is 1.5 x its color over a fifth of the scene.
    expect(composite(blue, 2, 1, 0.5)).toBeCloseTo(0.8069523 * 1.5 + 0.5 * 0.2, 6)
  })

  it('counts the rings a target needs', () => {
    expect(ringCount(gold, 1080)).toBe(2)
    expect(ringCount(blue, 1080)).toBe(2)
    expect(ringCount(blue, 2160)).toBe(3)
    expect(ringCount(gold, 540)).toBe(1)
  })
})

describe('the outline in the game exposed units', () => {
  it('divides the color by the view exposure the output applies after (the game adds C to an exposed scene)', () => {
    expect(outlineColorScale(4)).toBeCloseTo(0.25)
    expect(outlineColorScale(0.5)).toBeCloseTo(2)
    // So the displayed outline is C x scale x view = C, whatever the view's exposure.
    for (const view of [0.1, 1, 7.5]) expect(PICKUP_OUTLINE_STYLES.power.color[0] * outlineColorScale(view) * view).toBeCloseTo(PICKUP_OUTLINE_STYLES.power.color[0])
    expect(outlineColorScale(0)).toBe(1)
    expect(outlineColorScale(Number.NaN)).toBe(1)
  })

  it('every ring material shares one color scale uniform', () => {
    const a = outlineMaterial('power', 0).uniforms.uColorScale
    const b = outlineMaterial('standard', 1).uniforms.uColorScale
    expect(a).toBe(b)
  })
})
