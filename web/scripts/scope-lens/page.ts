// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * page.ts — the page of `scripts/scope-lens-check.mjs`: the S7's hip scope lens (`scopeLens3d`) drawn
 * once on the GPU as the first-person view draws it, over a scene of two markers above the view's
 * axis, and where each marker lands on the lens read back from the pixels.
 */
import * as THREE from 'three'
import { SCOPE_LENS, SCOPE_LENS_MATERIAL, buildScopeLens, releaseScopeLens, setScopeLensSubjects } from '../../src/features/match-replay/scene3d/scopeLens3d'

/** A lens mesh's own geometry, x forward, y up, z right (the weapon models' axes). */
interface LensGeometry { position: number[]; uv: number[]; index: number[] }
type At = [number, number]
/** Where a marker is in the lens's crop of the view and where the lens drew it: across and up, 0 to 1. */
export interface Marker { view: At; lens: At | null; pixels: number }

const W = 640
const H = 360
/** The lens in camera space, off the view's center as the held rifle's is. */
const LENS = { x: 0.24, y: -0.15, z: -0.5, w: 0.4, h: 0.16 }

function lensMesh(real: LensGeometry | null): THREE.Mesh {
  const g = new THREE.BufferGeometry()
  if (real) {
    // Turned to the camera (forward x to -z, right z to x) and scaled into the LENS box.
    const p = real.position
    const at = (axis: number) => { const v = real.index.map((i) => p[i * 3 + axis]!); return [Math.min(...v), Math.max(...v)] as const }
    const [y0, y1] = at(1), [z0, z1] = at(2)
    const out: number[] = []
    for (let i = 0; i < p.length / 3; i++) out.push(((p[i * 3 + 2]! - z0) / (z1 - z0) - 0.5) * LENS.w, ((p[i * 3 + 1]! - y0) / (y1 - y0) - 0.5) * LENS.h, 0)
    g.setAttribute('position', new THREE.Float32BufferAttribute(out, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(real.uv, 2))
    g.setIndex(real.index)
  } else {
    // The game's mesh in small: v runs down, 0 at the lens's top edge (glTF's and D3D's convention).
    const x = LENS.w / 2, y = LENS.h / 2
    g.setAttribute('position', new THREE.Float32BufferAttribute([-x, y, 0, x, y, 0, -x, -y, 0, x, -y, 0], 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2))
    g.setIndex([0, 2, 1, 2, 3, 1])
  }
  g.computeVertexNormals()
  const m = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })
  m.name = SCOPE_LENS_MATERIAL
  const mesh = new THREE.Mesh(g, m)
  mesh.position.set(LENS.x, LENS.y, LENS.z)
  return mesh
}

/** The lens uv range the mesh covers, as [u0, u1, v0, v1]: the real lens leaves a margin of the picture out. */
function covered(real: LensGeometry | null): [number, number, number, number] {
  if (!real) return [0, 1, 0, 1]
  const u = real.index.map((i) => real.uv[i * 2]!), v = real.index.map((i) => real.uv[i * 2 + 1]!)
  return [Math.min(...u), Math.max(...u), Math.min(...v), Math.max(...v)]
}

function run(real: LensGeometry | null): { gpu: string; body: Marker; depth: Marker } {
  const canvas = document.createElement('canvas')
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, stencil: true })
  renderer.setPixelRatio(1)
  renderer.setSize(W, H, false)
  const gl = renderer.getContext()
  const info = gl.getExtension('WEBGL_debug_renderer_info')
  const gpu = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER))
  // The main scene pass's target (`buildPostFx`): half float, a depth texture with stencil.
  const depthTexture = new THREE.DepthTexture(W, H, THREE.UnsignedInt248Type, undefined, undefined, undefined, undefined, undefined, undefined, THREE.DepthStencilFormat)
  const target = new THREE.WebGLRenderTarget(W, H, { type: THREE.HalfFloatType, stencilBuffer: true, depthTexture })
  const scene = new THREE.Scene()
  // A camera that is neither at the origin nor level: "up" is the view's own.
  const camera = new THREE.PerspectiveCamera(60, W / H, 0.05, 500)
  camera.position.set(3, 2, 5)
  camera.rotation.set(0.3, 0.8, 0, 'YXZ')
  scene.add(camera)
  const box = (x: number, y: number, z: number, size: number) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(size, size, size * 0.1), new THREE.MeshBasicMaterial())
    m.position.set(x, y, z)
    camera.add(m)
    return m
  }
  const wall = box(0, 0, -14, 60)
  // Both above the axis, one on each side, at different heights: a player's body and a plain near object.
  const body = box(-0.5, 0.16, -8, 0.2)
  const near = box(0.25, 0.1, -4, 0.1)
  const rig = new THREE.Group()
  rig.add(lensMesh(real))
  camera.add(rig)
  const overlays = buildScopeLens(rig)
  setScopeLensSubjects(() => [body])
  scene.updateMatrixWorld(true)
  renderer.setRenderTarget(target)
  renderer.clear()
  renderer.render(scene, camera)
  const half = new Uint16Array(W * H * 4)
  renderer.readRenderTargetPixels(target, 0, 0, W, H, half)
  const px = (x: number, y: number, c: number) => THREE.DataUtils.fromHalfFloat(half[(y * W + x) * 4 + c]!)

  // The lens's rectangle on the target; readRenderTargetPixels' rows run up, as the lens's "up" does.
  const corner = (sx: number, sy: number) => new THREE.Vector3(LENS.x + sx * LENS.w / 2, LENS.y + sy * LENS.h / 2, LENS.z).applyMatrix4(camera.projectionMatrix)
  const a = corner(-1, -1), b = corner(1, 1)
  const x0 = (a.x * 0.5 + 0.5) * W, x1 = (b.x * 0.5 + 0.5) * W, y0 = (a.y * 0.5 + 0.5) * H, y1 = (b.y * 0.5 + 0.5) * H
  const [u0, u1, v0, v1] = covered(real)
  const found = (is: (g: number, b: number) => boolean): { at: At | null; n: number } => {
    let n = 0, sx = 0, sy = 0
    for (let y = Math.ceil(y0) + 1; y < y1 - 1; y++) for (let x = Math.ceil(x0) + 1; x < x1 - 1; x++) {
      if (!is(px(x, y, 1), px(x, y, 2))) continue
      n++
      sx += u0 + (u1 - u0) * ((x + 0.5 - x0) / (x1 - x0))
      sy += (1 - v1) + (v1 - v0) * ((y + 0.5 - y0) / (y1 - y0))
    }
    return { at: n ? [sx / n, sy / n] : null, n }
  }
  // Where a marker is in the crop, from the camera's own projection.
  const inView = (o: THREE.Object3D): At => {
    const p = o.getWorldPosition(new THREE.Vector3()).project(camera)
    const [cx0, cy0] = SCOPE_LENS.screenMin, [cx1, cy1] = SCOPE_LENS.screenMax
    return [(p.x * 0.5 + 0.5 - cx0) / (cx1 - cx0), (p.y * 0.5 + 0.5 - (1 - cy1)) / (cy1 - cy0)]
  }
  // The body takes cvw_color (green over blue). A surface 4 units off is brighter blue than one at 8, which
  // the body's edge pixels show where the mask and the depth copy round differently, and than the wall.
  const k = SCOPE_LENS
  const blue = (d: number) => (k.blackOutput + (k.whiteOutput - k.blackOutput) * (1 - d)) * k.tintColor[2] * (1 + k.emissiveIntensity) * (1 - k.scanOpacity)
  const level = (blue(4) + blue(8)) / 2
  const g = found((green, b2) => green > 2 * b2 && green > 0.05)
  const d = found((green, b2) => green < b2 && b2 > level)
  const out = { gpu, body: { view: inView(body), lens: g.at, pixels: g.n }, depth: { view: inView(near), lens: d.at, pixels: d.n } }
  setScopeLensSubjects(null)
  releaseScopeLens(overlays)
  wall.geometry.dispose()
  target.dispose()
  renderer.dispose()
  return out
}

;(window as unknown as { scopeLensCheck: typeof run }).scopeLensCheck = run
