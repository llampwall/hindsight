// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * scene.ts: a scene shaped like the Live Fire fight's scene pass (the census of 2026-12-22: 249 draws,
 * 185 materials, 50 programs; BatchedMesh 92, Mesh, SkinnedMesh, InstancedMesh, 36 depth-prepass draws of
 * one shared program; the map's own batches hold hundreds of placed objects each, cut by the depth test's
 * flags, and share their lists with their prepass), in a tree shaped like the live one (counted 2026-12-26: about 1,500 objects shown
 * beside 4,600 hidden ones, most of them under the map's root, the effects' group and the eight players). The lit materials carry a
 * graft like the map's own: many uniform objects shared by every material, and some of their own.
 */
import * as THREE from 'three'

import { AFTER_AO_LAYER, moveAfterAoObjects } from '../../src/features/match-replay/scene3d/afterAoLayer3d'
import { hideBareBones } from '../../src/features/match-replay/scene3d/bareBones3d'
import { batchedSibling } from '../../src/features/match-replay/scene3d/depthPrepass3d'
import { markStill } from '../../src/features/match-replay/scene3d/flatDraw3d'
import { LevelBatch } from '../../src/features/match-replay/scene3d/levelBatch3d'
import { mapCullState, registerCullBatch, withMainScenePass } from '../../src/features/match-replay/scene3d/mapCull3d'
import { withMatricesOnce } from '../../src/features/match-replay/scene3d/matrixWalk3d'
import { MERGED_PIECE_LAYER } from '../../src/features/match-replay/scene3d/playerHide3d'

export interface BenchScene { scene: THREE.Scene; camera: THREE.PerspectiveCamera; tick(frame: number): void; draw(renderer: THREE.WebGLRenderer): void; draws: number }

const SHARED = 60
const OWN = 12
/** What the tree holds that no pass draws: hidden objects under the map's root, the effects' group and each player, and each player's shown pieces that a merged mesh draws for them. */
const HIDDEN = { map: 1700, effects: 700, player: 270 }
const PLAYERS = 8
const MERGED_PIECES = 60
/** The map's own batches, and the placed objects of each (Live Fire's scene pass lists about 28,600 entries, 2026-12). */
const LEVELLED = 18
const PLACED = 800

function rng(seed: number): () => number {
  return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 }
}

export function makeScene(): BenchScene {
  const rand = rng(7)
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000)
  camera.position.set(0, 0, 60)
  camera.updateMatrixWorld()
  scene.add(new THREE.HemisphereLight(0xffffff, 0x222222, 1))
  scene.add(new THREE.DirectionalLight(0xffffff, 1))
  const shared: Record<string, { value: unknown }> = {}
  for (let i = 0; i < SHARED; i++) shared[`uShared${i}`] = { value: i % 3 === 0 ? i : i % 3 === 1 ? new THREE.Vector4(i, 1, 2, 3) : new THREE.Vector3(i, 1, 2) }
  const kindOf = (i: number) => (i % 3 === 0 ? 'float' : i % 3 === 1 ? 'vec4' : 'vec3')
  const read = (n: string, i: number) => (i % 3 === 0 ? n : `${n}.x`)
  const tex = () => { const t = new THREE.DataTexture(new Uint8Array(4), 1, 1); t.needsUpdate = true; return t }
  const textures = Array.from({ length: 220 }, tex)
  const pick = () => textures[Math.floor(rand() * textures.length)]
  const lit = (program: number): THREE.MeshStandardMaterial => {
    const m = new THREE.MeshStandardMaterial({ color: new THREE.Color(rand(), rand(), rand()), roughness: rand(), metalness: rand(), map: pick(), normalMap: pick(), roughnessMap: pick() })
    const own: Record<string, { value: unknown }> = {}
    for (let i = 0; i < OWN; i++) own[`uOwn${i}`] = { value: i % 3 === 0 ? rand() : i % 3 === 1 ? new THREE.Vector4(rand(), 1, 2, 3) : new THREE.Vector3(rand(), 1, 2) }
    own.uLayerA = { value: pick() }
    own.uLayerB = { value: pick() }
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, shared, own)
      const decl = [...Array.from({ length: SHARED }, (_, i) => `uniform ${kindOf(i)} uShared${i};`), ...Array.from({ length: OWN }, (_, i) => `uniform ${kindOf(i)} uOwn${i};`), 'uniform sampler2D uLayerA;', 'uniform sampler2D uLayerB;'].join('\n')
      const use = `float bench = ${program}.0 + ${[...Array.from({ length: SHARED }, (_, i) => read(`uShared${i}`, i)), ...Array.from({ length: OWN }, (_, i) => read(`uOwn${i}`, i)), 'texture2D(uLayerA, vec2(0.0)).r', 'texture2D(uLayerB, vec2(0.0)).r'].join(' + ')};`
      s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\n${decl}`).replace('#include <dithering_fragment>', `${use}\ngl_FragColor.r += bench * 1e-9;\n#include <dithering_fragment>`)
    }
    m.customProgramCacheKey = () => `bench-${program}`
    // The map's own materials hold still; the players' (the last eight programs) do not.
    if (program < 31) markStill(m)
    return m
  }
  const effect = (program: number): THREE.ShaderMaterial => new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uTint: { value: new THREE.Color(rand(), rand(), rand()) }, uMap: { value: pick() }, uFade: { value: rand() }, uRect: { value: new THREE.Vector4() } },
    vertexShader: `void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0) * ${program}.0; }`,
    fragmentShader: `uniform float uTime; uniform vec3 uTint; uniform sampler2D uMap; uniform float uFade; uniform vec4 uRect;\nvoid main() { gl_FragColor = texture2D(uMap, uRect.xy) * vec4(uTint, uFade) * uTime; }`,
    transparent: true, depthWrite: false,
  })
  const geometry = () => { const g = new THREE.BoxGeometry(1, 1, 1); g.computeBoundingSphere(); return g }
  const place = (o: THREE.Object3D) => { o.position.set(rand() * 40 - 20, rand() * 20 - 10, rand() * 40 - 20); o.updateMatrix(); return o }
  // The late pass draws the see-through ones in the app: here one render draws all.
  camera.layers.enable(AFTER_AO_LAYER)
  const root = new THREE.Group(), effects = new THREE.Group(), players = Array.from({ length: PLAYERS }, () => new THREE.Group())
  scene.add(root, effects, ...players)
  const hide = (parent: THREE.Object3D, n: number) => { for (let i = 0; i < n; i++) { const o = new THREE.Object3D(); o.visible = false; o.matrixAutoUpdate = false; parent.add(o) } }
  // The still parts of the world: their matrices are made once.
  const still = (o: THREE.Object3D) => { place(o); o.matrixAutoUpdate = false; root.add(o) }
  const depth = new THREE.MeshBasicMaterial({ colorWrite: false })
  for (let i = 0; i < 92; i++) {
    const g = geometry()
    const map = i < LEVELLED
    const placed = map ? PLACED : 20
    const b = map ? new LevelBatch(placed, 64, 128, lit(i % 14)) : new THREE.BatchedMesh(24, 64, 128, lit(i % 14))
    const id = b.addGeometry(g)
    for (let k = 0; k < placed; k++) b.setMatrixAt(b.addInstance(id), new THREE.Matrix4().makeTranslation(k, 0, 0))
    b.sortObjects = false
    b.perObjectFrustumCulled = false
    still(b)
    if (!map) continue
    const keys = Array.from({ length: placed }, (_, k) => `${i}#${k}`)
    ;(b as LevelBatch).cullUnitOf = registerCullBatch(b as LevelBatch, 'bench', { keys, triangles: new Uint32Array(placed).fill(12), boxes: new Float32Array(placed * 6) })
    const first = batchedSibling(b, depth)
    first.renderOrder = -1
    first.position.copy(b.position); first.updateMatrix(); first.matrixAutoUpdate = false
    first.sortObjects = false; first.perObjectFrustumCulled = false
    root.add(first)
  }
  for (let i = 0; i < 44; i++) still(new THREE.Mesh(geometry(), lit(14 + (i % 14))))
  for (let i = 0; i < 6; i++) { const m = new THREE.InstancedMesh(geometry(), lit(28 + (i % 3)), 10); m.count = 10; m.computeBoundingSphere(); still(m) }
  const moving: THREE.Object3D[] = []
  for (let i = 0; i < 36 - LEVELLED; i++) { const m = new THREE.Mesh(geometry(), depth); m.renderOrder = -1; still(m) }
  for (let i = 0; i < 24; i++) {
    const g = geometry()
    const n = g.attributes.position.count
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(n * 4), 4))
    g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(n * 4).fill(0.25), 4))
    const bones = Array.from({ length: 40 }, () => new THREE.Bone())
    for (let k = 1; k < bones.length; k++) bones[k - 1].add(bones[k])
    const m = new THREE.SkinnedMesh(g, lit(31 + (i % 8)))
    m.add(bones[0]); m.bind(new THREE.Skeleton(bones)); m.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2)
    hideBareBones(bones[0])
    players[i % PLAYERS].add(place(m)); moving.push(m)
  }
  const piece = geometry(), pieceMaterial = new THREE.MeshStandardMaterial()
  for (const p of players) {
    for (let i = 0; i < MERGED_PIECES; i++) { const m = new THREE.Mesh(piece, pieceMaterial); m.layers.set(MERGED_PIECE_LAYER); m.matrixAutoUpdate = false; p.add(m) }
    hide(p, HIDDEN.player)
  }
  const fades: THREE.ShaderMaterial[] = []
  for (let i = 0; i < 47; i++) { const mat = effect(1 + (i % 10)); fades.push(mat); const m = new THREE.Mesh(geometry(), mat); effects.add(place(m)); moving.push(m) }
  hide(root, HIDDEN.map); hide(effects, HIDDEN.effects)
  scene.updateMatrixWorld(true)
  // As in the app: the map is frozen, the frame's own walk goes through the rest once, three walks nothing.
  root.matrixWorldAutoUpdate = false
  dress(scene)
  return {
    scene, camera, draws: 249,
    draw(renderer) {
      mapCullState.enabled = true
      withMatricesOnce(scene, () => { moveAfterAoObjects(scene); withMainScenePass(() => renderer.render(scene, camera)) })
    },
    tick(frame) {
      for (let i = 0; i < moving.length; i++) moving[i].position.x += frame & 1 ? 0.01 : -0.01
      for (const f of fades) f.uniforms.uTime.value = frame * 0.016
      ;(shared.uShared3 as { value: number }).value = frame
    },
  }
}

/**
 * dress puts on the objects what the app's passes put on them, each on some and in several orders (a snapshot of Live Fire
 * had plain meshes in 38 layouts, skinned ones in 17, materials in 26, geometry in 25): the engine's slow path for reading
 * a field starts when one line of code meets more than four.
 */
function dress(scene: THREE.Scene): void {
  const none = () => {}, depth = new THREE.MeshDepthMaterial(), mark = (o: object, name: string, v: unknown) => { (o as Record<symbol, unknown>)[Symbol.for(name)] = v }
  const ON_OBJECT: ((o: THREE.Object3D) => void)[] = [
    (o) => mark(o, 'afterAoMoved', false), (o) => mark(o, 'it3dWalkReached', 0), (o) => { o.raycast = none }, (o) => { o.customDepthMaterial = depth }, (o) => o.addEventListener('removed', none),
  ]
  const ON_GEOMETRY: ((g: THREE.BufferGeometry) => void)[] = [(g) => g.addEventListener('dispose', none), (g) => { (g as unknown as { boundsTree: unknown }).boundsTree = undefined }]
  const ON_MATERIAL: ((m: THREE.Material) => void)[] = [(m) => { m.customProgramCacheKey = THREE.Material.prototype.customProgramCacheKey }, (m) => { (m as unknown as { defaultAttributeValues: unknown }).defaultAttributeValues ??= {} }, (m) => m.addEventListener('dispose', none)]
  const put = <T>(o: T, marks: ((o: T) => void)[], n: number) => { for (let k = 0; k < marks.length; k++) { const at = (k + n) % marks.length; if ((n * 7) >> at & 1) marks[at](o) } }
  const seen = new Set<object>()
  let n = 0
  scene.traverse((o) => {
    const m = o as THREE.Mesh
    if (!m.isMesh) return
    put<THREE.Object3D>(o, ON_OBJECT, n++)
    if (!seen.has(m.geometry)) { seen.add(m.geometry); put(m.geometry, ON_GEOMETRY, n) }
    const mat = m.material as THREE.Material
    if (!seen.has(mat)) { seen.add(mat); put(mat, ON_MATERIAL, n) }
  })
}
