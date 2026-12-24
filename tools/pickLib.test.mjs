// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// pickLib.test.mjs — node --test tools/pickLib.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pickExpression, pixelToNdc, rayFromCamera, rayRibbonTriangle, raySegment, raySphere, rayTriangle, ribbonSphere, unproject } from './pickLib.mjs'
import * as THREE from '../web/node_modules/three/build/three.module.js'

const close = (a, b, eps = 1e-6) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < eps, `${a} vs ${b}`))

test('pixelToNdc maps the canvas rect, not the window, to [-1, 1] with y up', () => {
  const rect = { left: 100, top: 50, width: 800, height: 400 }
  close(pixelToNdc(100, 50, rect), [-1, 1])
  close(pixelToNdc(900, 450, rect), [1, -1])
  close(pixelToNdc(500, 250, rect), [0, 0])
})

// A perspective camera at (1, 2, 3) looking down -Z, vertical fov 90, aspect 2, near 0.1, far 100.
function perspective() {
  const near = 0.1, far = 100, f = 1 / Math.tan(Math.PI / 4), aspect = 2
  const p = [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, -(far + near) / (far - near), -1, 0, 0, (-2 * far * near) / (far - near), 0]
  // Inverse of that projection (column-major), as three's projectionMatrixInverse holds it.
  const inv = [aspect / f, 0, 0, 0, 0, 1 / f, 0, 0, 0, 0, 0, (near - far) / (2 * far * near), 0, 0, -1, (far + near) / (2 * far * near)]
  const world = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 2, 3, 1]
  return { p, inv, world }
}

test('unproject inverts the projection', () => {
  const { p, inv } = perspective()
  const v = unproject(p, [0.3, -0.2, -5])
  close(unproject(inv, v), [0.3, -0.2, -5])
})

test('rayFromCamera: center goes straight ahead from the camera, a corner along the frustum edge', () => {
  const { inv, world } = perspective()
  const c = rayFromCamera([0, 0], inv, world, true)
  close(c.origin, [1, 2, 3])
  close(c.dir, [0, 0, -1])
  // NDC (1, 1) at fov 90, aspect 2: direction (2, 1, -1) normalized.
  const k = rayFromCamera([1, 1], inv, world, true)
  const n = Math.hypot(2, 1, 1)
  close(k.dir, [2 / n, 1 / n, -1 / n])
})

test('rayTriangle hits both faces with barycentrics, misses outside', () => {
  const a = [0, 0, -5], b = [1, 0, -5], c = [0, 1, -5]
  const hit = rayTriangle([0.25, 0.25, 0], [0, 0, -1], a, b, c)
  assert.ok(hit)
  close([hit.t, hit.u, hit.v], [5, 0.25, 0.25])
  assert.ok(rayTriangle([0.25, 0.25, -10], [0, 0, 1], a, b, c))
  assert.equal(rayTriangle([0.8, 0.8, 0], [0, 0, -1], a, b, c), null)
  assert.equal(rayTriangle([0.25, 0.25, -10], [0, 0, -1], a, b, c), null)
})

test('raySphere gives the foot distance and the pass distance', () => {
  const s = raySphere([0, 0, 0], [0, 0, -1], [3, 0, -10], 1)
  close([s.along, s.miss], [10, 2])
})

test('pickExpression is one self-contained expression', () => {
  const expr = pickExpression(10, 20, { cap: 30 })
  assert.doesNotThrow(() => new Function(`return ${expr}`))
  assert.match(expr, /"cap":30/)
  assert.match(expr, /"budgetMs":200/)
})


test('raySegment: closest approach of a ray to a segment, clamped to its ends', () => {
  const hit = raySegment([0, 0.1, 0], [0, 0, -1], [-1, 0, -5], [1, 0, -5])
  close([hit.t, hit.s, hit.dist], [5, 0.5, 0.1])
  const end = raySegment([3, 0, 0], [0, 0, -1], [-1, 0, -5], [1, 0, -5])
  close([end.s, end.dist], [1, 2])
  assert.equal(raySegment([0, 0, -10], [0, 0, -1], [-1, 0, -5], [1, 0, -5]), null)
})

test('rayRibbonTriangle hits a zero-area strip triangle within its half width', () => {
  // A trail's triangle (2i, 2i+1, 2i+2): two vertices on one center, the third on the next.
  const a = [-1, 0, -5], b = [1, 0, -5]
  assert.equal(rayTriangle([0, 0.05, 0], [0, 0, -1], a, a, b), null) // no CPU area
  const hit = rayRibbonTriangle([0, 0.05, 0], [0, 0, -1], a, a, b, 0.1, 0.1, 0.1)
  assert.ok(hit)
  close([hit.t, hit.along, hit.dist], [5, 0.5, 0.05])
  assert.equal(rayRibbonTriangle([0, 0.2, 0], [0, 0, -1], a, a, b, 0.1, 0.1, 0.1), null)
  assert.equal(rayRibbonTriangle([0, 0, 0], [0, 0, -1], a, a, a, 1, 1, 1), null) // one center: nothing laid
})

test('ribbonSphere bounds the live points, widened by the half width', () => {
  const pts = [[0, 0, 0], [0, 0, 0], [4, 0, 0], [4, 0, 0], [99, 99, 99]]
  const s = ribbonSphere([0, 1, 2, 3], (i) => pts[i], () => 1)
  close([...s.center, s.radius], [2, 0, 0, 2.5])
})

test('pickPage hits a strip whose width is in its vertex shader, with a stale bounding sphere', () => {
  const cap = 4
  const g = new THREE.BufferGeometry()
  const center = new Float32Array(cap * 2 * 3)
  const xs = [-2, -0.5, 0.5, 2]
  xs.forEach((x, i) => { for (let side = 0; side < 2; side++) center.set([x, 0, -5], (2 * i + side) * 3) })
  const pos = new THREE.BufferAttribute(center, 3)
  g.setAttribute('aCenter', pos)
  g.setAttribute('position', pos)
  g.setAttribute('aDir', new THREE.BufferAttribute(new Float32Array(cap * 2 * 3).fill(1), 3))
  const seg = new Float32Array(cap * 2 * 4)
  for (let v = 0; v < cap * 2; v++) seg[v * 4] = 0.2
  g.setAttribute('aSeg', new THREE.BufferAttribute(seg, 4))
  const index = []
  for (let i = 0; i + 1 < cap; i++) { const a = 2 * i; index.push(a, a + 1, a + 2, a + 2, a + 1, a + 3) }
  g.setIndex(index)
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(100, 100, 100), 0.1) // stale: never recomputed
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial())
  mesh.name = 'trail flight:ab1598f8:0:7:100'
  mesh.frustumCulled = false
  const scene = new THREE.Scene()
  scene.add(mesh)
  scene.updateMatrixWorld(true)
  const camera = new THREE.PerspectiveCamera(60, 2, 0.1, 100)
  camera.updateMatrixWorld(true)
  const rect = { left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100 }
  globalThis.window = { __it3dView: { camera, scene, renderer: { domElement: { getBoundingClientRect: () => rect } } } }
  try {
    const out = new Function(`return ${pickExpression(100, 50)}`)()
    assert.equal(out.error, undefined)
    assert.equal(out.hits.length > 0, true)
    assert.match(out.hits[0].object, /^trail flight:ab1598f8/)
    close([out.hits[0].distance], [5], 1e-3)
    assert.ok(out.hits[0].ribbon)
    // Off the strip (above its half width at 5 units): no hit.
    const miss = new Function(`return ${pickExpression(100, 40)}`)()
    assert.equal(miss.hits.length, 0)
  } finally {
    delete globalThis.window
  }
})

test('pickPage hits a rigged mesh where its bones put it, not in its resting pose', () => {
  const geo = new THREE.PlaneGeometry(1, 1)
  const n = geo.attributes.position.count
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Array(n * 4).fill(0), 4))
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(Array.from({ length: n * 4 }, (_, i) => (i % 4 ? 0 : 1)), 4))
  const mask = new THREE.DataTexture(new Uint8Array(4 * 8 * 4), 8, 4)
  const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial({ name: 'grip' }))
  mesh.name = 'rig'
  const bone = new THREE.Bone()
  mesh.add(bone)
  mesh.bind(new THREE.Skeleton([bone]))
  bone.position.set(5, 0, -3) // the pose moves it 5 to the right and 3 away
  const scene = new THREE.Scene()
  scene.add(mesh)
  scene.updateMatrixWorld(true)
  const camera = new THREE.PerspectiveCamera(90, 1, 0.1, 100)
  camera.updateMatrixWorld()
  const pick = (atX) => {
    camera.position.set(atX, 0, 2)
    camera.updateMatrixWorld()
    const renderer = { domElement: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }) }, properties: { get: () => ({ uniforms: { uMask: { value: mask } } }) } }
    globalThis.window = { __it3dView: { scene, camera, renderer } }
    try { return new Function(`return ${pickExpression(50, 50, { budgetMs: 5000 })}`)() } finally { delete globalThis.window }
  }
  const hit = pick(5)
  assert.equal(hit.hits.length, 1)
  assert.match(hit.hits[0].object, /^rig /)
  assert.equal(hit.hits[0].distance, 5)
  assert.deepEqual(hit.hits[0].textures, ['uniform uMask: (unnamed) 8x4 aniso 1'])
  assert.equal(pick(0).hits.length, 0) // where it rested
})
