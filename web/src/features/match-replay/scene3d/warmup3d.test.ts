// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it, vi } from 'vitest'
import type { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import type { Avatar } from './avatar3d'
import { Outline3d } from './outline3d'
import * as THREE from 'three'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'
import { passMaterials, shadowProxies, shadowVariantCasters, shadowVariants, withCamouflage, withUnculled, withVisibleObjects, warmDrawnOf, warmUp3d, texturesOf } from './warmup3d'
import { warmDrawn } from './compileReady3d'
import { clearPlayerReflectionVariant, markProbeRecipient, setPlayerCompileProbes, setPlayerReflectionVariant } from './playerProbe3d'
import { BakedLight } from './bakedLightShader'
import { packAtlas } from './bakedLight'

it('shadowVariantCasters picks one drawable caster per shadow depth program', () => {
  const scene = new THREE.Scene()
  const plane = new THREE.Plane()
  const map = new THREE.Texture()
  const caster = (m: THREE.Material) => { const o = new THREE.Mesh(new THREE.BufferGeometry(), m); o.castShadow = true; return o }
  const plain = [caster(new THREE.MeshStandardMaterial()), caster(new THREE.MeshStandardMaterial())]
  const mapped = caster(new THREE.MeshStandardMaterial({ map }))
  const mappedCut = [caster(new THREE.MeshStandardMaterial({ map, clippingPlanes: [plane] })), caster(new THREE.MeshStandardMaterial({ map, clippingPlanes: [plane] }))]
  const noCast = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ alphaTest: 0.5, map }))
  const hidden = new THREE.Group()
  hidden.visible = false
  hidden.add(caster(new THREE.MeshStandardMaterial({ alphaMap: map, alphaTest: 0.5 })))
  scene.add(...plain, mapped, ...mappedCut, noCast, hidden)
  expect(shadowVariantCasters(scene)).toEqual([plain[0], mapped, mappedCut[0]])
  // The hidden group's kind (alpha-tested on an alpha map) is drawn through a proxy, then taken out.
  const { hidden: only } = shadowVariants(scene)
  expect(only).toEqual([hidden.children[0]])
  hidden.position.set(5, 0, 0)
  const before = scene.children.length
  const remove = shadowProxies(scene, only)
  const proxy = scene.children.at(-1) as THREE.Mesh
  expect([proxy.visible, proxy.castShadow, proxy.frustumCulled, proxy.material]).toEqual([true, true, false, (only[0] as THREE.Mesh).material])
  expect(new THREE.Vector3().setFromMatrixPosition(proxy.matrix).x).toBe(5)
  remove()
  expect(scene.children.length).toBe(before)
})

it('restores visibility and culling even if the render fails', () => {
  const parent = new THREE.Group()
  const child = new THREE.Group()
  parent.add(child)
  parent.visible = false
  child.visible = false
  child.frustumCulled = false
  expect(() => withVisibleObjects([parent, child], () => {
    expect(parent.visible && child.visible).toBe(true)
    expect(parent.frustumCulled || child.frustumCulled).toBe(false)
    throw new Error('render')
  })).toThrow('render')
  expect([parent.visible, child.visible, parent.frustumCulled, child.frustumCulled]).toEqual([false, false, true, false])
})

describe('texturesOf', () => {
  it('walks standard maps and painted armor uniforms, with no duplicates', () => {
    const root = new THREE.Group()
    const map = new THREE.Texture()
    const normalMap = new THREE.Texture()
    const standard = new THREE.MeshStandardMaterial({ map, normalMap })
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), standard))
    // Two meshes sharing the material: the texture counts only once.
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), standard))

    const asg = new THREE.Texture()
    const gradients = new THREE.Texture()
    const painted = new THREE.MeshStandardMaterial()
    painted.userData.armorUniforms = {
      uArmorAsg: { value: asg },
      uArmorGradients: { value: gradients },
      uPaint: { value: new Float32Array(4) },
    }
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), painted))

    const textures = texturesOf([root])
    expect(textures).toContain(map)
    expect(textures).toContain(normalMap)
    expect(textures).toContain(asg)
    expect(textures).toContain(gradients)
    // Uniforms that aren't textures don't go in.
    expect(textures).toHaveLength(4)
  })

  it('walks shader material uniforms', () => {
    const root = new THREE.Group()
    const texture = new THREE.Texture()
    const shader = new THREE.ShaderMaterial({ uniforms: { uImage: { value: texture }, uScale: { value: 1 } } })
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), shader))
    expect(texturesOf([root])).toEqual([texture])
  })
})

it('cloaks the real materials and restores their state even if the render fails', () => {
  const a = new THREE.MeshStandardMaterial({ opacity: 0.7, depthWrite: false })
  const b = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.3 })
  expect(() => withCamouflage([[a, b]], () => {
    expect(a.transparent && b.transparent).toBe(true)
    // Camo's opacity times the material's own (as the first-person rig's glass, camouflageRig3d).
    expect(a.opacity).toBeCloseTo(0.7 * 0.54)
    throw new Error('render')
  })).toThrow('render')
  expect([a.transparent, a.opacity, a.depthWrite]).toEqual([false, 0.7, false])
  expect([b.transparent, b.opacity, b.depthWrite]).toEqual([true, 0.3, true])
})

it('restores the target and the shadows after a compositor failure', async () => {
  const scene = new THREE.Scene()
  const root = new THREE.Group()
  const material = new THREE.MeshStandardMaterial()
  scene.add(root)
  const target = new THREE.WebGLRenderTarget()
  const readBuffer = new THREE.WebGLRenderTarget()
  let active: THREE.WebGLRenderTarget | null = target
  const renderer = {
    getRenderTarget: () => active,
    setRenderTarget: (v: THREE.WebGLRenderTarget | null) => { active = v },
    compile: () => new Set(), properties: { get: () => ({}) }, initTexture: () => {}, shadowMap: { needsUpdate: false },
  } as unknown as THREE.WebGLRenderer
  const outline = new Outline3d(new THREE.PerspectiveCamera())
  let calls = 0
  const composer = { readBuffer, render: () => {
    calls++
    if (calls === 2) {
      expect(material.transparent).toBe(true)
      throw new Error('render')
    }
  } } as unknown as EffectComposer
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await warmUp3d(renderer, scene, new THREE.PerspectiveCamera(), {
      roots: [root], detaches: [], composer, outline,
      avatars: [{ group: root, spartan: { materials: [material] } } as unknown as Avatar],
    })
    expect(calls).toBe(2)
    expect(active).toBe(target)
    expect(renderer.shadowMap.needsUpdate).toBe(false)
    expect(material.transparent).toBe(false)
    expect(outline.subjectsOf()).toEqual([])
  } finally { warn.mockRestore(); outline.dispose(); target.dispose(); readBuffer.dispose() }
})

it('draws the warmup passes only once the parallel compiles are done', async () => {
  const scene = new THREE.Scene()
  const root = new THREE.Group()
  scene.add(root)
  const readBuffer = new THREE.WebGLRenderTarget()
  let compiled = false
  const finish = (): void => { compiled = true }
  const order: string[] = []
  const renderer = {
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    compile: () => new Set([new THREE.MeshBasicMaterial()]),
    properties: { get: () => ({ currentProgram: { isReady: () => compiled } }) },
    initTexture: () => {}, shadowMap: { needsUpdate: false },
  } as unknown as THREE.WebGLRenderer
  const outline = new Outline3d(new THREE.PerspectiveCamera())
  const composer = { readBuffer, render: () => { order.push(compiled ? 'after' : 'before') } } as unknown as EffectComposer
  try {
    const warm = warmUp3d(renderer, scene, new THREE.PerspectiveCamera(), { roots: [root], detaches: [], composer, outline, avatars: [] })
    await new Promise((r) => setTimeout(r, 30))
    expect(order).toEqual([])
    finish()
    await warm
    expect(order).toEqual(['after', 'after'])
  } finally { outline.dispose(); readBuffer.dispose() }
})

it("compiles the players' materials under the level probe too when its size differs, then gives each its own back", async () => {
  const scene = new THREE.Scene()
  const root = new THREE.Group()
  const captured = new THREE.Texture()
  const armor = new THREE.MeshStandardMaterial({ envMap: captured })
  const bare = new THREE.MeshStandardMaterial()
  root.add(new THREE.Mesh(new THREE.BufferGeometry(), armor), new THREE.Mesh(new THREE.BufferGeometry(), bare))
  scene.add(root)
  const level = new THREE.Texture()
  const readBuffer = new THREE.WebGLRenderTarget()
  const seen: (THREE.Texture | null)[][] = []
  const renderer = {
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    compile: () => { seen.push([armor.envMap, bare.envMap]); return new Set([new THREE.MeshBasicMaterial()]) },
    properties: { get: () => ({ currentProgram: { isReady: () => true } }) },
    initTexture: () => {}, shadowMap: { needsUpdate: false },
  } as unknown as THREE.WebGLRenderer
  const outline = new Outline3d(new THREE.PerspectiveCamera())
  const composer = { readBuffer, render: () => {} } as unknown as EffectComposer
  try {
    await warmUp3d(renderer, scene, new THREE.PerspectiveCamera(), { roots: [root], detaches: [], composer, outline, avatars: [], playerReflection: level })
    expect(seen).toContainEqual([captured, null])
    expect(seen).toContainEqual([level, level])
    expect([armor.envMap, bare.envMap]).toEqual([captured, null])
  } finally { outline.dispose(); readBuffer.dispose() }
})

it('selects the assigned reflection in the compile, both draws and meter, including late paint stand-ins', async () => {
  const scene = new THREE.Scene()
  const root = new THREE.Group()
  const light = new BakedLight([], packAtlas([]), 1)
  const material = () => new THREE.MeshStandardMaterial()
  const armor = material(), paint = material(), bare = material(), late = material(), gun = material()
  const level = new THREE.Texture(), atlas = new THREE.Texture()
  const read = () => level
  setPlayerReflectionVariant(read, () => atlas)
  setPlayerCompileProbes(read, { level, atlas })
  for (const m of [armor, paint, gun]) light.apply(m)
  markProbeRecipient(armor, 'world')
  markProbeRecipient(paint, 'first')
  markProbeRecipient(gun, 'held')
  root.add(new THREE.Mesh(new THREE.BoxGeometry(), [armor, paint, bare, gun]))
  scene.add(root)
  const avatar = { group: root, spartan: { materials: [armor] } } as unknown as Avatar
  const readBuffer = new THREE.WebGLRenderTarget()
  const state = () => [armor.envMap, paint.envMap, bare.envMap, gun.envMap, late.envMap, armor.transparent]
  const draws: unknown[][] = [], compiles: unknown[][] = []
  const renderer = {
    getRenderTarget: () => null, setRenderTarget: () => {},
    compile: (o: THREE.Object3D) => {
      if ((o === scene || o === root) && armor.envMap) compiles.push(state())
      return new Set()
    },
    properties: { get: () => ({}) }, initTexture: () => {}, shadowMap: { needsUpdate: false },
  } as unknown as THREE.WebGLRenderer
  const outline = new Outline3d(new THREE.PerspectiveCamera())
  const composer = { readBuffer, render: () => draws.push(state()) } as unknown as EffectComposer
  try {
    await warmUp3d(renderer, scene, new THREE.PerspectiveCamera(), {
      roots: [root], detaches: [], composer, outline, avatars: [avatar], playerReflection: level, playerAtlas: atlas,
      stateCompiles: [async () => {
        markProbeRecipient(late, 'first')
        root.add(new THREE.Mesh(new THREE.BoxGeometry(), late))
      }],
      meterWarm: () => { draws.push(state()) },
    })
    expect(compiles).toContainEqual([atlas, level, null, null, null, false])
    expect(compiles).toContainEqual([atlas, level, null, atlas, null, false])
    expect(compiles).toContainEqual([atlas, level, null, null, null, true])
    expect(compiles.every(([a, p, b]) => a === atlas && p === level && b === null)).toBe(true)
    expect(draws).toEqual([false, false, true].map((camo) => [atlas, level, null, null, level, camo]))
    expect(state()).toEqual([null, null, null, null, null, false])
  } finally { clearPlayerReflectionVariant(read); outline.dispose(); readBuffer.dispose(); light.dispose() }
})

it('draws the scene\'s empty effect pools once, at one degenerate instance, and puts them back', async () => {
  const scene = new THREE.Scene()
  const quad = new THREE.PlaneGeometry(1, 1)
  const particles = new THREE.InstancedMesh(quad, new THREE.MeshBasicMaterial(), 8)
  particles.count = 0
  particles.visible = false
  const g = new THREE.InstancedBufferGeometry()
  g.setAttribute('position', quad.getAttribute('position'))
  g.instanceCount = 0
  const generator = new THREE.Mesh(g, new THREE.MeshBasicMaterial())
  generator.visible = false
  const other = new THREE.InstancedMesh(quad, new THREE.MeshBasicMaterial(), 4)
  other.count = 0 // not a pool: left alone
  const holder = new THREE.Group()
  holder.add(particles, generator)
  scene.add(holder, other)
  warmDrawn.add(particles)
  warmDrawn.add(generator)
  const readBuffer = new THREE.WebGLRenderTarget()
  const renderer = {
    getRenderTarget: () => null, setRenderTarget: () => {},
    compile: () => new Set(), properties: { get: () => ({}) }, initTexture: () => {}, shadowMap: { needsUpdate: false },
  } as unknown as THREE.WebGLRenderer
  const outline = new Outline3d(new THREE.PerspectiveCamera())
  const seen: unknown[][] = []
  const m = new THREE.Matrix4()
  const composer = { readBuffer, render: () => {
    particles.getMatrixAt(0, m)
    seen.push([particles.visible, particles.count, m.determinant(), m.elements[0], generator.visible, g.instanceCount, other.count])
  } } as unknown as EffectComposer
  try {
    await warmUp3d(renderer, scene, new THREE.PerspectiveCamera(), { roots: [], detaches: [], composer, outline, avatars: [] })
    // The scene pass draws them; the camouflage pass after it does not need them again.
    expect(seen[0]).toEqual([true, 1, 0, 0, true, 1, 0])
    expect([particles.visible, particles.count, generator.visible, g.instanceCount]).toEqual([false, 0, false, 0])
    expect(warmDrawnOf(scene)).toEqual([particles, generator])
  } finally { outline.dispose(); readBuffer.dispose() }
})

describe('passMaterials', () => {
  it("finds a pass's own materials, its quad's, and those in its arrays and plain objects, not the scene's", () => {
    const own = new THREE.ShaderMaterial()
    const quadMaterial = new THREE.ShaderMaterial()
    const listed = new THREE.ShaderMaterial()
    const nested = new THREE.ShaderMaterial()
    const inScene = new THREE.MeshStandardMaterial()
    const scene = new THREE.Scene()
    scene.add(new THREE.Mesh(new THREE.BufferGeometry(), inScene))
    const pass = { enabled: false, own, quad: new FullScreenQuad(quadMaterial), steps: [listed], parts: { blur: { nested } }, scene }
    const found = passMaterials([pass])
    expect(new Set(found)).toEqual(new Set([own, quadMaterial, listed, nested]))
  })
})

describe('withUnculled', () => {
  it('draws every visible object whatever the camera sees, leaves hidden subtrees alone, restores the flags', () => {
    const root = new THREE.Group()
    const shown = new THREE.Mesh()
    const hidden = new THREE.Group()
    hidden.visible = false
    const underHidden = new THREE.Mesh()
    hidden.add(underHidden)
    const alreadyOff = new THREE.Mesh()
    alreadyOff.frustumCulled = false
    root.add(shown, hidden, alreadyOff)
    let during: boolean[] = []
    withUnculled(root, () => { during = [shown.frustumCulled, hidden.visible, underHidden.frustumCulled, alreadyOff.frustumCulled] })
    expect(during).toEqual([false, false, true, false])
    expect([shown.frustumCulled, underHidden.frustumCulled, alreadyOff.frustumCulled]).toEqual([true, true, false])
  })
})
