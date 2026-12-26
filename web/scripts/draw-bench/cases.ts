// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * cases.ts: a small scene of everything that can make a remembered draw wrong: shared textures under two
 * programs, one vertex array for two instanced meshes, a render hook that changes a shared value or renders
 * to a target mid-pass, ranges that open later, swapped geometry, textures, materials and lights, groups,
 * mirrored and two-sided meshes, fog, shadows, a second camera. `tick` changes one thing per frame.
 */
import * as THREE from 'three'

import { markStill } from '../../src/features/match-replay/scene3d/flatDraw3d'

export interface Cases { step(renderer: THREE.WebGLRenderer, frame: number): void; frames: number }

export function makeCases(renderer: THREE.WebGLRenderer): Cases {
  renderer.shadowMap.enabled = true
  const scene = new THREE.Scene()
  scene.fog = new THREE.Fog(0x112233, 1, 100)
  const sun = new THREE.DirectionalLight(0xffffff, 1)
  sun.position.set(5, 5, 5); sun.castShadow = true
  scene.add(sun, new THREE.HemisphereLight(0xffffff, 0x222222, 1))
  const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 1000)
  camera.position.z = 30
  const ortho = new THREE.OrthographicCamera(-20, 20, 20, -20, 0.1, 100)
  ortho.position.z = 40
  const tex = () => { const t = new THREE.DataTexture(new Uint8Array(4), 1, 1); t.needsUpdate = true; return t }
  const box = () => new THREE.BoxGeometry(1, 1, 1)
  const uAtlas = { value: tex() as THREE.Texture | null }
  const uPulse = { value: 1 }
  let nth = 0
  const grafted = (key: number) => {
    const mine = { value: ++nth }
    const m = new THREE.MeshStandardMaterial({ map: tex() })
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, { uAtlas, uPulse, uMine: mine })
      s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D uAtlas; uniform float uPulse; uniform float uMine;')
        .replace('#include <dithering_fragment>', `gl_FragColor.r += texture2D(uAtlas, vec2(0.0)).r * uPulse * uMine * ${key}.0;\n#include <dithering_fragment>`)
    }
    m.customProgramCacheKey = () => `case-${key}`
    // Two of them never change: marked still, drawn from what was kept.
    if (nth === 4 || nth === 5) markStill(m)
    return m
  }
  const order: THREE.Mesh[] = []
  const add = (o: THREE.Object3D) => { o.renderOrder = order.length; o.position.set((order.length % 8) - 4, Math.floor(order.length / 8) - 3, 0); order.push(o as THREE.Mesh); scene.add(o); return o }
  // Two programs in turn, one shared texture and one shared number between them.
  const pair = [grafted(1), grafted(2), grafted(1), grafted(2), grafted(1)]
  const meshes = pair.map((m) => add(new THREE.Mesh(box(), m)) as THREE.Mesh)
  // Three meshes of one material, then a hook that changes the shared number for the rest of the pass.
  for (let i = 0; i < 3; i++) add(new THREE.Mesh(meshes[0].geometry, pair[0]))
  const hooked = add(new THREE.Mesh(box(), pair[2])) as THREE.Mesh
  hooked.onBeforeRender = () => { uPulse.value += 1 }
  for (let i = 0; i < 4; i++) add(new THREE.Mesh(box(), pair[i]))
  // A hook that renders something else in the middle of the pass.
  const target = new THREE.WebGLRenderTarget(4, 4)
  const main = new THREE.WebGLRenderTarget(16, 16)
  const inside = new THREE.Scene()
  inside.add(new THREE.Mesh(box(), pair[0]), new THREE.Mesh(box(), new THREE.MeshBasicMaterial({ map: tex() })))
  const mirror = add(new THREE.Mesh(box(), grafted(1))) as THREE.Mesh
  mirror.onBeforeRender = (r) => { const was = r.getRenderTarget(); r.setRenderTarget(target); r.render(inside, camera); r.setRenderTarget(was) }
  for (let i = 0; i < 3; i++) add(new THREE.Mesh(box(), pair[i]))
  // Instances sharing one geometry and one material: one vertex array between them.
  const ig = box(), im = new THREE.MeshStandardMaterial()
  const inst = [0, 1, 2].map((k) => { const m = new THREE.InstancedMesh(ig, im, 3); for (let i = 0; i < 3; i++) m.setMatrixAt(i, new THREE.Matrix4().makeTranslation(i, k, 0)); m.frustumCulled = false; return add(m) as THREE.InstancedMesh })
  // A range that starts empty, on a geometry whose neighbor is drawn just before.
  const late = add(new THREE.Mesh(box(), pair[1])) as THREE.Mesh
  late.geometry.setDrawRange(40, 0)
  const plain = new THREE.MeshStandardMaterial({ color: 0x336699 })
  const flipped = add(new THREE.Mesh(box(), plain)); flipped.scale.x = -1
  add(new THREE.Mesh(box(), new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, transparent: true, opacity: 0.5 })))
  const groups = add(new THREE.Mesh(box(), [0, 1, 2, 3, 4, 5].map((i) => pair[i % 5]))) as THREE.Mesh
  const shader = (fade: number) => new THREE.ShaderMaterial({ uniforms: { uFade: { value: fade }, uAtlas, uNone: { value: null } }, vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }', fragmentShader: 'uniform float uFade; uniform sampler2D uAtlas; uniform sampler2D uNone; void main() { gl_FragColor = texture2D(uAtlas, vec2(0.0)) * texture2D(uNone, vec2(0.0)) * uFade; }' })
  const fx = [shader(0.1), shader(0.2)]
  for (let i = 0; i < 5; i++) { const m = add(new THREE.Mesh(box(), fx[i < 3 ? 0 : 1])); m.onBeforeRender = () => { fx[0].uniforms.uFade.value = i; fx[0].uniformsNeedUpdate = i === 2 } }
  // One program, and a uniform only the second material carries a value for.
  const sparse = (withIt: boolean) => new THREE.ShaderMaterial({ uniforms: withIt ? { uBase: { value: 3 }, uExtra: { value: 7 } } : { uBase: { value: 2 } }, vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }', fragmentShader: 'uniform float uBase; uniform float uExtra; void main() { gl_FragColor = vec4(uBase, uExtra, 0.0, 1.0); }' })
  const full = sparse(true)
  add(new THREE.Mesh(box(), sparse(false))); add(new THREE.Mesh(box(), full))
  // One still material before and after another on the same units, then before and after a hook that draws elsewhere.
  for (const k of [4, 0, 4]) add(new THREE.Mesh(box(), pair[k]))
  const between = add(new THREE.Mesh(box(), pair[0])) as THREE.Mesh
  between.onBeforeRender = mirror.onBeforeRender
  add(new THREE.Mesh(box(), pair[4]))
  const direct = add(new THREE.Mesh(box(), pair[4])) as THREE.Mesh
  direct.onBeforeRender = mirror.onBeforeRender
  // A line, which three always draws itself: a shared number holds another value just while it does, and its program goes on after it.
  const calm = [grafted(1), grafted(1)]
  add(new THREE.Mesh(box(), calm[0]))
  const line = add(new THREE.Line(box(), calm[1]))
  line.onBeforeRender = () => { uPulse.value += 40 }
  line.onAfterRender = () => { uPulse.value -= 40 }
  add(new THREE.Mesh(box(), calm[0]))
  // Indices written again before every picture, part of them or all, under two materials: a trail's strip.
  const strip = box()
  strip.index!.setUsage(THREE.DynamicDrawUsage)
  add(new THREE.Mesh(strip, fx[0])); add(new THREE.Mesh(strip, pair[0]))
  const rewrite = (frame: number) => {
    const index = strip.index!
    index.setX(frame % 36, frame % 24)
    if (frame % 3 !== 0) index.addUpdateRange(frame % 36, 1)
    index.needsUpdate = true
    strip.setDrawRange(0, 6 + (frame % 5) * 6)
  }
  for (const m of order) { m.castShadow = order.indexOf(m) % 2 === 0; m.receiveShadow = order.indexOf(m) % 3 === 0 }
  const spare = tex(), extra = new THREE.PointLight(0xff0000, 1)
  const changes: (() => void)[] = [
    () => {}, () => { late.geometry.setDrawRange(0, 12) }, () => { plain.color.set(0xff0000); pair[0].roughness = 0.3 }, () => { uAtlas.value = spare }, () => { uAtlas.value = null },
    () => { meshes[1].geometry = box() }, () => { meshes[2].material = pair[1] }, () => { inst[1].instanceMatrix = inst[0].instanceMatrix.clone() }, () => { inst[2].count = 1 },
    () => { pair[3].map = null; pair[3].needsUpdate = true }, () => { groups.geometry.index!.setX(0, 5); groups.geometry.index!.needsUpdate = true }, () => { scene.add(extra) }, () => { extra.intensity = 3 }, () => { scene.remove(extra) },
    () => { meshes[0].receiveShadow = !meshes[0].receiveShadow }, () => { (scene.fog as THREE.Fog).far = 50 }, () => { (scene.fog as THREE.Fog).far = 60 }, () => { (scene.fog as THREE.Fog).color.set(0x445566) }, () => { renderer.toneMappingExposure = 2 }, () => { plain.side = THREE.BackSide; plain.depthWrite = false },
    // A still material's own texture: its picture changed, then freed and made again.
    () => { pair[4].map!.needsUpdate = true }, () => { pair[4].map!.dispose() }, () => {},
    () => { meshes[3].geometry.setAttribute('uv', box().attributes.uv) }, () => { meshes[4].geometry.dispose() }, () => { pair[4].dispose() }, () => { late.visible = false }, () => { late.visible = true; scene.fog = null },
    () => { spare.needsUpdate = true; uAtlas.value = spare },
  ]
  return {
    frames: changes.length * 2 + 2,
    step(r, frame) {
      uPulse.value = 1
      full.uniforms.uExtra.value = frame
      rewrite(frame)
      if (frame % 2 === 1 && changes[frame >> 1]) changes[frame >> 1]()
      for (const m of order) m.rotation.y = frame * 0.01 * (m.renderOrder % 3)
      // The screen has its own color space, so its own programs: most frames stay on targets, as the app's do.
      r.setRenderTarget(frame % 8 === 7 ? null : main); r.render(scene, camera)
      r.setRenderTarget(main); r.render(scene, ortho); r.setRenderTarget(null)
    },
  }
}
