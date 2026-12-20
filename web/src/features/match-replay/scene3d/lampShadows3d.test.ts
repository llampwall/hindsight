// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { packAtlas } from './bakedLight'
import { appendLampData, buildLampGrid, fitShadowTiles, LAMP_RECORD_TEXELS } from './clusteredLights'
import {
  castsLampShadow,
  configureShadowSpot,
  dynamicShadowFade,
  lampShadowFade,
  shadowLampOrder,
  usesDynamicShadowFade,
  FORGE_SHADOW_NEAR_OF_RANGE,
  LAMP_SHADOW_DISC,
  shadowNearFar,
  staticGoboFade,
  FORGE_SHADOW_MIN_BRIGHTNESS,
  insideRender,
  lampFrustumUv,
  packShadowNeighbors,
  renderLampShadows,
  tileTexelOfPixel,
  unpackRGBAToDepth,
  windowDepth,
} from './lampShadows3d'
import { LAMP_HEAD as LAMP_SHADOW_APPLY_SOURCE } from './clusteredLightShader'
import type { PlacedLight } from './placedLights'

// Light 15 on Solitude in three's frame: beam the object's -Up, own up its Forward.
function light15(): PlacedLight {
  const halo = (x: number, y: number, z: number) => new THREE.Vector3(x, z, -y)
  return {
    kind: 'spot',
    position: halo(-0.68, -24.93, 85.79),
    direction: halo(0.6123528, -0.6123986, -0.499992).normalize(),
    up: halo(0.7071332, 0.7070803, 0).normalize(),
    color: new THREE.Color(1, 0.688, 0.5),
    energy: 1000,
    range: 15,
    cone: [0, 70],
    fogIntensity: 1,
    staticShadows: true,
    forge: true,
  }
}

// A native spot (Streets #152 34e2394a's switches: static 1, dynamic 0), low energy.
function nativeSpot(): PlacedLight {
  const { forge: _forge, up: _up, ...rest } = light15()
  return { ...rest, energy: 8, staticShadows: true, dynamicShadows: false }
}

// three's packDepthToRGBA (packing.glsl, r170), as bytes.
function packDepth(v: number): [number, number, number, number] {
  if (v <= 0) return [0, 0, 0, 0]
  if (v >= 1) return [255, 255, 255, 255]
  let vuf = Math.floor(v * 16777216)
  const af = v * 16777216 - vuf
  const bf = vuf / 256 - Math.floor(vuf / 256)
  vuf = Math.floor(vuf / 256)
  const gf = vuf / 256 - Math.floor(vuf / 256)
  vuf = Math.floor(vuf / 256)
  const byte = (x: number) => Math.round(Math.min(Math.max(x, 0), 1) * 255)
  return [byte(vuf / 255), byte(gf * (256 / 255)), byte(bf * (256 / 255)), byte(af)]
}

describe('lamp shadow camera (the game spot shadow camera 0x1405dd814)', () => {
  it('sits at the light, looks along its forward with its own up, the outer cone as the full fov, aspect 1, near range / 100 without a Shadow Start, far the range', () => {
    const lamp = light15()
    const spot = configureShadowSpot(new THREE.SpotLight(), lamp, 512)
    const cam = spot.shadow.camera as THREE.PerspectiveCamera
    expect(cam.position.distanceTo(lamp.position)).toBeLessThan(1e-6)
    const forward = cam.getWorldDirection(new THREE.Vector3())
    expect(forward.dot(lamp.direction)).toBeCloseTo(1, 6)
    const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion)
    expect(camUp.dot(lamp.up!)).toBeCloseTo(1, 6)
    expect(cam.fov).toBeCloseTo(70, 6)
    expect(cam.aspect).toBe(1)
    expect(cam.near).toBeCloseTo(15 * FORGE_SHADOW_NEAR_OF_RANGE, 6)
    expect(cam.far).toBe(15)
  })

  // Points off texel boundaries: a uv that lands exactly on one is decided by float noise.
  it('maps a point to the same tile texel as the gobo frustum, and to the same depth', () => {
    const lamp = light15()
    const side = 512
    const spot = configureShadowSpot(new THREE.SpotLight(), lamp, side)
    const cam = spot.shadow.camera as THREE.PerspectiveCamera
    const fwd = lamp.direction
    const right = new THREE.Vector3().crossVectors(lamp.up!, fwd).normalize()
    const up = new THREE.Vector3().crossVectors(fwd, right)
    for (const [a, b, z] of [[0.31, -0.213, 4], [-0.477, 0.409, 7.5], [0.123, 0.551, 2], [-0.593, -0.617, 12]]) {
      const half = Math.tan(THREE.MathUtils.degToRad(35)) * z
      const p = lamp.position.clone().addScaledVector(fwd, z).addScaledVector(right, a * half).addScaledVector(up, b * half)
      const f = lampFrustumUv(lamp, p)!
      const ndc = p.clone().project(cam)
      const px = Math.floor(((ndc.x + 1) / 2) * side)
      const py = Math.floor(((ndc.y + 1) / 2) * side)
      const fromUv = Math.floor(f.uv[1] * side) * side + Math.floor(f.uv[0] * side)
      expect(tileTexelOfPixel(px, py, side)).toBe(fromUv)
      expect(windowDepth(f.z, cam.near, cam.far)).toBeCloseTo(ndc.z * 0.5 + 0.5, 5)
    }
    expect(lampFrustumUv(lamp, lamp.position.clone().addScaledVector(fwd, -1))).toBeNull()
  })

  it("unpacks three's RGBA depth packing", () => {
    for (const v of [0.1, 0.5, 0.987654, 0.9999]) {
      expect(unpackRGBAToDepth(...packDepth(v))).toBeCloseTo(v, 6)
    }
    expect(unpackRGBAToDepth(255, 255, 255, 255)).toBeCloseTo(1, 6)
  })
})

describe('lamp shadow selection and record', () => {
  it('shadows a switched-on Forge spot asking for static shadows at the Brightness cut only', () => {
    expect(castsLampShadow(light15())).toBe(true)
    expect(castsLampShadow({ ...light15(), energy: FORGE_SHADOW_MIN_BRIGHTNESS - 1 })).toBe(false)
    expect(castsLampShadow({ ...light15(), staticShadows: false })).toBe(false)
    expect(castsLampShadow({ ...light15(), staticShadows: undefined })).toBe(false)
    expect(castsLampShadow({ ...light15(), kind: 'omni' })).toBe(false)
    // Forge unchanged: its dynamic switch alone does not cast.
    expect(castsLampShadow({ ...light15(), staticShadows: false, dynamicShadows: true })).toBe(false)
  })

  it("shadows a native spot by its record's static switch only, with no energy cut", () => {
    expect(castsLampShadow(nativeSpot())).toBe(true)
    // +0x159 is the dynamic-OBJECT shadow (RenderDOShadow), not geometry: a dynamic-only native
    // lamp gets no tile (Streets #153 left the Old Town Bar floor dark on Y).
    expect(castsLampShadow({ ...nativeSpot(), staticShadows: false, dynamicShadows: true })).toBe(false)
    expect(castsLampShadow({ ...nativeSpot(), staticShadows: true, dynamicShadows: true })).toBe(true)
    expect(castsLampShadow({ ...nativeSpot(), staticShadows: false })).toBe(false)
    expect(castsLampShadow({ ...nativeSpot(), staticShadows: undefined, dynamicShadows: undefined })).toBe(false)
    expect(castsLampShadow({ ...nativeSpot(), kind: 'omni' })).toBe(false)
    expect(castsLampShadow({ ...nativeSpot(), cone: [0, 180] })).toBe(false)
  })

  it('fades a static shadow 35..45 u and a dynamic-only native one 10..15 u, unshadowed past the end', () => {
    const dynamic: PlacedLight = { ...nativeSpot(), staticShadows: false, dynamicShadows: true }
    expect(usesDynamicShadowFade(dynamic)).toBe(true)
    expect(usesDynamicShadowFade(nativeSpot())).toBe(false)
    expect(usesDynamicShadowFade({ ...nativeSpot(), dynamicShadows: true })).toBe(false)
    expect(usesDynamicShadowFade({ ...light15(), staticShadows: false, dynamicShadows: true })).toBe(false)
    expect(dynamicShadowFade(10)).toBe(0)
    expect(dynamicShadowFade(12.5)).toBeCloseTo(0.5, 6)
    expect(dynamicShadowFade(15)).toBe(1)
    expect(lampShadowFade(dynamic, 12.5)).toBeCloseTo(0.5, 6)
    expect(lampShadowFade(dynamic, 20)).toBe(1)
    expect(lampShadowFade(nativeSpot(), 20)).toBe(0)
    expect(lampShadowFade(nativeSpot(), 40)).toBeCloseTo(0.5, 6)
    expect(lampShadowFade(light15(), 45)).toBe(1)
    expect(LAMP_SHADOW_APPLY_SOURCE).toContain('const vec2 LAMP_DYNAMIC_SHADOW_FADE = vec2(10.0, 15.0);')
  })

  it('gives a dynamic-only native lamp no tile; its record still carries the dynamic flag', () => {
    const at = (x: number, l: PlacedLight): PlacedLight => ({ ...l, position: l.position.clone().add(new THREE.Vector3(x, 0, 0)) })
    const dynamic = at(1, { ...nativeSpot(), staticShadows: false, dynamicShadows: true })
    const lamps = [dynamic, at(2, nativeSpot()), at(3, { ...nativeSpot(), staticShadows: false })]
    expect(shadowLampOrder(lamps)).toEqual([1])
    const atlas = packAtlas([])
    const offsets = appendLampData(atlas, buildLampGrid(lamps), lamps)
    const data = atlas.irradiance.image.data as unknown as Float32Array
    expect(offsets.shadows.map((t) => t.lamp)).toEqual([1])
    expect(data[(offsets.records + 4) * 4 + 3]).toBe(4)
    expect(data[(offsets.records + LAMP_RECORD_TEXELS + 4) * 4 + 3]).toBe(0)
    atlas.irradiance.dispose()
  })

  it('keeps every tile when a side fits them all, else the head of the ranked list at 64', () => {
    const width = 1024
    // Streets' 85 static tiles fit at 128 in a 1024 x 2048 atlas.
    expect(fitShadowTiles(100_000, width, 85)).toEqual({ side: 128, count: 85 })
    // 600 tiles do not fit even at 64: as many 64-texel tiles as the atlas holds.
    const held = Math.floor((width * 2048 - 100_000) / (64 * 64))
    expect(fitShadowTiles(100_000, width, 600)).toEqual({ side: 64, count: held })
    expect(fitShadowTiles(0, width, 0)).toEqual({ side: 0, count: 0 })
  })

  it("reserves a tile after the lamp records, filled lit, and writes [offset, side, near, far] in the record's sixth texel", () => {
    const shadowed = light15()
    const plain: PlacedLight = { ...light15(), staticShadows: false, position: shadowed.position.clone().add(new THREE.Vector3(1, 0, 0)) }
    const lamps = [plain, shadowed]
    const atlas = packAtlas([])
    const offsets = appendLampData(atlas, buildLampGrid(lamps), lamps)
    const data = atlas.irradiance.image.data as unknown as Float32Array
    expect(offsets.shadows).toHaveLength(1)
    const tile = offsets.shadows[0]
    expect(tile.lamp).toBe(1)
    expect(tile.side).toBe(512)
    expect(tile.offset).toBe(offsets.records + lamps.length * LAMP_RECORD_TEXELS)
    const rec = (i: number) => Array.from(data.slice((offsets.records + i * LAMP_RECORD_TEXELS + 5) * 4, (offsets.records + i * LAMP_RECORD_TEXELS + 6) * 4))
    expect(rec(0)).toEqual([0, 0, 0, 0])
    // The range's sign is the shader's flag: positive without a tile, negative with one.
    expect(data[offsets.records * 4 + 3]).toBe(15)
    expect(data[(offsets.records + LAMP_RECORD_TEXELS) * 4 + 3]).toBe(-15)
    expect(rec(1)).toEqual([tile.offset, 512, Math.fround(15 * FORGE_SHADOW_NEAR_OF_RANGE), 15])
    expect(data[tile.offset * 4]).toBe(1)
    expect(data[(tile.offset + 512 * 512 - 1) * 4]).toBe(1)
    // An undrawn tile is lit in all four packed channels.
    expect(Array.from(data.slice(tile.offset * 4, tile.offset * 4 + 4))).toEqual([1, 1, 1, 1])
    expect(Array.from(data.slice((tile.offset + 512 * 512 - 1) * 4, (tile.offset + 512 * 512) * 4))).toEqual([1, 1, 1, 1])
    atlas.irradiance.dispose()
  })

  it('packs each tile texel with its +x, +y, +x+y neighbours, so one fetch is the four-fetch tap (packShadowNeighbors)', () => {
    const side = 7
    const offset = 3
    const data = new Float32Array((offset + side * side + 2) * 4).fill(-9)
    let seed = 1
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    // Depths with ties: a few distinct values, so equality comparisons are exercised.
    for (let t = 0; t < side * side; t++) data[(offset + t) * 4] = [0.2, 0.5, 0.5, 0.9, 1][Math.floor(rnd() * 5)]
    const r = Array.from({ length: side * side }, (_, t) => data[(offset + t) * 4])
    packShadowNeighbors(data, offset, side)
    // r unchanged, the texels outside the tile untouched.
    expect(Array.from({ length: side * side }, (_, t) => data[(offset + t) * 4])).toEqual(r)
    expect(data[(offset - 1) * 4 + 1]).toBe(-9)
    expect(data[(offset + side * side) * 4 + 1]).toBe(-9)
    const step = (edge: number, x: number) => (x < edge ? 0 : 1)
    const mix = (a: number, b: number, t: number) => a * (1 - t) + b * t
    // The shader's tap both ways (lampShadowTap), at random uv and depth, edges included.
    for (let k = 0; k < 4000; k++) {
      const uv = [rnd() * 1.2 - 0.1, rnd() * 1.2 - 0.1]
      const d = [0.2, 0.5, 0.9, rnd()][k % 4]
      const p = uv.map((u) => Math.min(Math.max(u, 0), 1) * side - 0.5)
      const f = p.map((v) => Math.min(Math.max(v - Math.floor(v), 0), 1))
      const p0 = p.map((v) => Math.min(Math.max(Math.floor(v), 0), side - 1))
      const p1 = p0.map((v) => Math.min(v + 1, side - 1))
      const at = (x: number, y: number) => offset + y * side + x
      const four = mix(mix(step(d, r[at(p0[0], p0[1]) - offset]), step(d, r[at(p1[0], p0[1]) - offset]), f[0]), mix(step(d, r[at(p0[0], p1[1]) - offset]), step(d, r[at(p1[0], p1[1]) - offset]), f[0]), f[1])
      const o = at(p0[0], p0[1]) * 4
      const s = [0, 1, 2, 3].map((c) => step(d, data[o + c]))
      const one = mix(mix(s[0], s[1], f[0]), mix(s[2], s[3], f[0]), f[1])
      expect(one).toBe(four)
    }
  })
})

describe('the lamp shadow pass runs inside a render', () => {
  // three r170's renderer as the stock shadow pass needs it: its render state exists only inside
  // `render` (WebGLRenderer.js:1165 to :1303), and every caster the pass draws reads it in
  // `setProgram` (:1816 `currentRenderState.state.lights`): outside a render that is a TypeError.
  function stubRenderer() {
    const state = { current: null as { lights: object } | null, renders: 0 }
    const renderer = {
      autoClear: true,
      shadowMap: { enabled: true, autoUpdate: true, needsUpdate: false },
      render(scene: THREE.Scene, camera: THREE.Camera) {
        state.renders++
        state.current = { lights: {} }
        try { scene.onAfterRender(renderer as unknown as THREE.WebGLRenderer, scene, camera, null as unknown as THREE.BufferGeometry, null as unknown as THREE.Material, null as unknown as THREE.Group) } finally { state.current = null }
      },
      readRenderTargetPixels(_t: unknown, _x: number, _y: number, w: number, h: number, out: Uint8Array) {
        for (let i = 0; i < w * h; i++) out.set(packDepth(0.25), i * 4)
      },
    }
    const stock = (lights: THREE.Light[]) => {
      if (!state.current) throw new TypeError("Cannot read properties of null (reading 'state')")
      const shadow = (lights[0] as THREE.SpotLight).shadow
      shadow.map = new THREE.WebGLRenderTarget(shadow.mapSize.x, shadow.mapSize.y)
    }
    return { renderer, stock, state }
  }

  it('draws the tiles without the TypeError that aborted the variant attach, and leaves the renderer as it was', () => {
    const lamp = light15()
    const atlas = packAtlas([])
    const { shadows: [tile] } = appendLampData(atlas, buildLampGrid([lamp]), [lamp])
    const texture = atlas.irradiance as THREE.DataTexture
    const { renderer, stock, state } = stubRenderer()
    const drawn = renderLampShadows(renderer as unknown as THREE.WebGLRenderer, stock, [new THREE.Group()], [lamp], [tile], texture, new THREE.Layers())
    expect(drawn).toBe(1)
    expect(state.renders).toBe(1)
    const data = texture.image.data as unknown as Float32Array
    expect(data[tile.offset * 4]).toBeCloseTo(0.25, 5)
    expect(renderer.autoClear).toBe(true)
    expect(renderer.shadowMap).toEqual({ enabled: true, autoUpdate: true, needsUpdate: false })
    // The same pass called directly, as the merged change did from the load code.
    expect(() => stock([configureShadowSpot(new THREE.SpotLight(), lamp, tile.side)])).toThrow(TypeError)
    texture.dispose()
  })

  it('hands back an error of the pass after restoring the renderer', () => {
    const { renderer } = stubRenderer()
    expect(() => insideRender(renderer as unknown as THREE.WebGLRenderer, new THREE.Camera(), () => { throw new Error('pass') })).toThrow('pass')
    expect(renderer.autoClear).toBe(true)
    expect(renderer.shadowMap.autoUpdate).toBe(true)
  })
})

describe('the Forge spot shadow settings (Library forge-light-bag.md "Spot shadows", aaf54e36)', () => {
  it('takes Shadow Start Distance as the near plane, range / 100 when it is 0 or absent', () => {
    const lamp = light15()
    expect(shadowNearFar(lamp)).toEqual([0.15, 15])
    expect(shadowNearFar({ ...lamp, shadowStart: 1 })).toEqual([1, 15])
    expect(configureShadowSpot(new THREE.SpotLight(), { ...lamp, shadowStart: 1 }).shadow.camera.near).toBe(1)
  })

  it('fades the static shadow and the gobo from 35 to 45 units of camera distance', () => {
    expect(staticGoboFade(0)).toBe(0)
    expect(staticGoboFade(35)).toBe(0)
    expect(staticGoboFade(40)).toBeCloseTo(0.5, 6)
    expect(staticGoboFade(45)).toBe(1)
    expect(staticGoboFade(90)).toBe(1)
  })

  it("filters with the game's six-tap disc (036dcaa0), drawn into the lamp shader", () => {
    expect(LAMP_SHADOW_DISC).toHaveLength(6)
    expect(LAMP_SHADOW_APPLY_SOURCE).toContain('lampShadowTap(base, side, uv + vec2(0.573 * rc.x - (0.331) * rc.y, 0.573 * rc.y + (0.331) * rc.x), d)')
    expect(LAMP_SHADOW_APPLY_SOURCE.match(/s \+= lampShadowTap/g)).toHaveLength(6)
    expect(LAMP_SHADOW_APPLY_SOURCE).toContain('return s / 6.0;')
    expect(LAMP_SHADOW_APPLY_SOURCE).toContain('const float LAMP_SHADOW_RADIUS = 0.00585938;')
  })

  it('flags a Forge light in the up texel so only Forge lamps fade', () => {
    const forge = { ...light15(), forge: true }
    const native: PlacedLight = { ...nativeSpot(), staticShadows: undefined, position: forge.position.clone().add(new THREE.Vector3(2, 0, 0)) }
    const lamps = [forge, native]
    const atlas = packAtlas([])
    const offsets = appendLampData(atlas, buildLampGrid(lamps), lamps)
    const data = atlas.irradiance.image.data as unknown as Float32Array
    expect(data[(offsets.records + 4) * 4 + 3]).toBe(3)
    expect(data[(offsets.records + LAMP_RECORD_TEXELS + 4) * 4 + 3]).toBe(0)
    atlas.irradiance.dispose()
  })
})
