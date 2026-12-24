// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js'
import type { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'

import { BLOOM_EXCESS_MAX, BLOOM_RADIUS, BLOOM_STRENGTH, BLOOM_THRESHOLD, GlowBloomPass } from './bloom3d'
import { GameBloomPass } from './gameBloom3d'
import { DofPass } from './dof3d'
import { FILM_LOOK_DEFAULTS, filmSeed, seedOffset, warmthGain } from './filmLook3d'
import { HighlightMeter3d } from './highlightMeter3d'
import { buildPostFx, FILM_AGX_TONE_MAPPING, graftHighlightCeiling, graftEvery, graftRigExclusion, gtaoNoiseOffset, PASS_NAMES, type CeilingUniforms, type PostFx3d } from './postFx3d'
import type { Outline3d } from './outline3d'
import { AtmospherePass } from './atmosphere3d'

/** Fake renderer: the compositor only reads its pixel ratio from it (the target is supplied). */
function rendererFactice(): THREE.WebGLRenderer {
  return { getPixelRatio: () => 1 } as unknown as THREE.WebGLRenderer
}

/** Where the bloom pass sits: its index, the ambient occlusion's, the after-occlusion pass's and the output's. */
function places(fx: PostFx3d) {
  const passes = fx.composer.passes
  return {
    bloom: passes.findIndex((p) => p instanceof GlowBloomPass),
    ao: passes.findIndex((p) => p instanceof GTAOPass),
    afterAo: passes.findIndex((p) => p === fx.afterAo),
    output: passes.findIndex((p) => p instanceof OutputPass),
  }
}

describe('buildPostFx — the bloom pass', () => {
  afterEach(() => vi.restoreAllMocks())

  it('sits on the HDR image, between the ambient occlusion and the output (tone mapping), when on', () => {
    const fx = buildPostFx(rendererFactice(), new THREE.Scene(), new THREE.PerspectiveCamera())
    try {
      const at = places(fx)
      expect(fx.bloom).toBeInstanceOf(GlowBloomPass)
      // The Bruneton haze (on the lit surfaces, from the depth), then the after-occlusion pass (the
      // particles drawn on the occluded image), between the ambient occlusion and the bloom.
      expect(fx.composer.passes[at.ao + 1]).toBeInstanceOf(AtmospherePass)
      // The TAA resolves the HDR image before the particles draw (taa3d).
      expect(fx.composer.passes[at.ao + 2]).toBe(fx.taa)
      expect(at.afterAo).toBe(at.ao + 3)
      expect(at.bloom).toBe(at.afterAo + 1)
      expect(at.output).toBe(at.bloom + 1)
      expect(fx.composer.passes[at.bloom]).toBe(fx.bloom)
      expect(PASS_NAMES.indexOf('taa')).toBe(PASS_NAMES.indexOf('ao') + 1)
      expect(PASS_NAMES.indexOf('afterAo')).toBe(PASS_NAMES.indexOf('taa') + 1)
      expect(PASS_NAMES.indexOf('volumetric')).toBe(PASS_NAMES.indexOf('afterAo') + 1)
      expect(PASS_NAMES.indexOf('bloom')).toBe(PASS_NAMES.indexOf('volumetric') + 1)
      expect(PASS_NAMES.indexOf('output')).toBe(PASS_NAMES.indexOf('bloom') + 1)
    } finally {
      fx.dispose()
    }
  })

  it('is absent from the chain when off, and comes back in the same place', () => {
    const fx = buildPostFx(rendererFactice(), new THREE.Scene(), new THREE.PerspectiveCamera(), false)
    try {
      const count = fx.composer.passes.length
      expect(fx.bloom).toBeNull()
      expect(places(fx).bloom).toBe(-1)
      fx.setBloom(true)
      const pass = fx.bloom!
      expect(fx.composer.passes.length).toBe(count + 1)
      expect(places(fx).bloom).toBe(places(fx).afterAo + 1)
      const release = vi.spyOn(pass, 'dispose')
      fx.setBloom(false)
      expect(fx.bloom).toBeNull()
      expect(fx.composer.passes).not.toContain(pass)
      expect(fx.composer.passes.length).toBe(count)
      expect(release).toHaveBeenCalledTimes(1) // its render targets are released
      fx.setBloom(false) // idempotent
      expect(fx.composer.passes.length).toBe(count)
    } finally {
      fx.dispose()
    }
  })

  it('carries the named constants, adds its halo ONE/ONE and keys on the brightest channel', () => {
    const pass = new GlowBloomPass()
    try {
      expect(pass.threshold).toBe(BLOOM_THRESHOLD)
      expect(pass.strength).toBe(BLOOM_STRENGTH)
      expect(pass.radius).toBe(BLOOM_RADIUS)
      expect(pass.materialHighPassFilter.uniforms.excessMax.value).toBe(BLOOM_EXCESS_MAX)
      expect(pass.materialHighPassFilter.fragmentShader).toContain('max(c.r, max(c.g, c.b))')
      const add = pass.blendMaterial
      expect(add.blending).toBe(THREE.CustomBlending)
      expect([add.blendSrc, add.blendDst, add.blendSrcAlpha, add.blendDstAlpha]).toEqual([THREE.OneFactor, THREE.OneFactor, THREE.ZeroFactor, THREE.OneFactor])
      expect(add.depthTest).toBe(false)
      expect(add.depthWrite).toBe(false)
    } finally {
      pass.dispose()
    }
  })

  it("meters its draws as 'bloom' and enters and leaves the pass timer as 'bloom'", () => {
    const info = { render: { calls: 0, triangles: 0 } }
    const renderer = { getPixelRatio: () => 1, info } as unknown as THREE.WebGLRenderer
    vi.spyOn(UnrealBloomPass.prototype, 'render').mockImplementation(() => { info.render.calls += 13; info.render.triangles += 13 })
    const fx = buildPostFx(renderer, new THREE.Scene(), new THREE.PerspectiveCamera())
    try {
      const enter = vi.spyOn(fx.gpu, 'enter')
      const leave = vi.spyOn(fx.gpu, 'leave')
      const draw = () => (fx.bloom!.render as (...a: unknown[]) => void)(renderer, null, null, 0, false)
      draw()
      expect(fx.costs.bloom).toEqual({ calls: 13, triangles: 13 })
      expect(enter.mock.calls).toEqual([['bloom']])
      expect(leave.mock.calls).toEqual([['bloom']])
      // No timer extension on a stand-in renderer: the pass times nothing.
      expect(fx.gpu.ms('bloom')).toBeUndefined()
      fx.resetCosts()
      expect(fx.costs.bloom).toEqual({ calls: 0, triangles: 0 })
    } finally {
      fx.dispose()
    }
  })
})

describe('buildPostFx — dispose', () => {
  it("frees every pass's view-size buffer: SMAA's, the atmosphere's and the no-bloom sparks'", () => {
    const fx = buildPostFx(rendererFactice(), new THREE.Scene(), new THREE.PerspectiveCamera())
    const scenePass = fx.composer.passes[0] as unknown as { noBloomTargets: Map<THREE.DepthTexture, THREE.WebGLRenderTarget> }
    const sceneDepth = new THREE.DepthTexture(4, 4)
    const depthFreed = vi.fn()
    sceneDepth.addEventListener('dispose', depthFreed)
    const noBloom = new THREE.WebGLRenderTarget(4, 4, { depthTexture: sceneDepth })
    scenePass.noBloomTargets.set(sceneDepth, noBloom)
    const smaa = fx.smaa
    const atmosphere = fx.composer.passes.find((p) => p instanceof AtmospherePass) as unknown as { out: THREE.WebGLRenderTarget; material: THREE.Material }
    const buffers = { noBloom, out: atmosphere.out, edges: smaa.edgesRT, weights: smaa.weightsRT }
    const freed: string[] = []
    for (const [name, t] of Object.entries(buffers)) t.addEventListener('dispose', () => freed.push(name))
    // The programs stay for the next match: a material's dispose would drop them.
    const dropped = vi.fn()
    for (const m of [atmosphere.material, smaa.materialEdges, smaa.materialWeights, smaa.materialBlend]) m.addEventListener('dispose', dropped)
    fx.dispose()
    expect(freed.sort()).toEqual(['edges', 'noBloom', 'out', 'weights'])
    expect(noBloom.depthTexture).toBeNull() // the scene's own depth is not freed with it
    expect(depthFreed).not.toHaveBeenCalled()
    expect(dropped).not.toHaveBeenCalled()
  })
})

describe('buildPostFx — the depth of field pass', () => {
  const lens = { focusDistance: 2, aperture: 1.4 }
  const dofAt = (fx: PostFx3d) => fx.composer.passes.findIndex((p) => p instanceof DofPass)

  it('is out of the chain until a lens is set: the default chain is unchanged', () => {
    const fx = buildPostFx(rendererFactice(), new THREE.Scene(), new THREE.PerspectiveCamera())
    try {
      expect(fx.dof).toBeNull()
      expect(dofAt(fx)).toBe(-1)
      expect(places(fx).output).toBe(places(fx).bloom + 1)
    } finally {
      fx.dispose()
    }
  })

  it('enters after the bloom and before the output, takes the lens, and leaves released', () => {
    const fx = buildPostFx(rendererFactice(), new THREE.Scene(), new THREE.PerspectiveCamera())
    try {
      const count = fx.composer.passes.length
      fx.setLens(lens)
      const pass = fx.dof!
      expect(pass).toBeInstanceOf(DofPass)
      expect(dofAt(fx)).toBe(places(fx).bloom + 1)
      expect(places(fx).output).toBe(dofAt(fx) + 1)
      expect([pass.focusDistance, pass.aperture]).toEqual([2, 1.4])
      fx.setLens({ focusDistance: 7, aperture: 4 }) // a new frame's lens: the same pass
      expect(fx.dof).toBe(pass)
      expect(fx.composer.passes.length).toBe(count + 1)
      expect([pass.focusDistance, pass.aperture]).toEqual([7, 4])
      const release = vi.spyOn(pass, 'dispose')
      fx.setLens(null)
      expect(fx.dof).toBeNull()
      expect(fx.composer.passes).not.toContain(pass)
      expect(fx.composer.passes.length).toBe(count)
      expect(release).toHaveBeenCalledTimes(1)
      fx.setLens(null) // idempotent
      expect(fx.composer.passes.length).toBe(count)
    } finally {
      fx.dispose()
    }
  })

  it('keeps the bloom before it whatever the order they are turned on in', () => {
    const fx = buildPostFx(rendererFactice(), new THREE.Scene(), new THREE.PerspectiveCamera(), false)
    try {
      fx.setLens(lens)
      expect(dofAt(fx)).toBe(places(fx).afterAo + 1)
      fx.setBloom(true)
      expect(places(fx).bloom).toBe(places(fx).afterAo + 1)
      expect(dofAt(fx)).toBe(places(fx).bloom + 1)
      expect(places(fx).output).toBe(dofAt(fx) + 1)
    } finally {
      fx.dispose()
    }
  })

  it('with a film look too: bloom, then the lens, then output ... SMAA, the film pass, the outline line', () => {
    const fx = buildPostFx(rendererFactice(), new THREE.Scene(), new THREE.PerspectiveCamera(), false)
    try {
      fx.setLens(lens)
      fx.setFilmLook({ preset: 'film' }, 0) // forces the bloom in: it must land before the lens
      const passes = fx.composer.passes
      expect(places(fx).bloom).toBe(places(fx).afterAo + 1)
      expect(dofAt(fx)).toBe(places(fx).bloom + 1)
      expect(places(fx).output).toBe(dofAt(fx) + 1)
      expect(passes.indexOf(fx.filmPass!)).toBe(passes.indexOf(fx.smaa) + 1)
      expect(passes[passes.length - 2]).toBe(fx.outline.linePass)
      expect(passes[passes.length - 1]).toBe(fx.hudLight) // the HUD's light over the finished image
      fx.setFilmLook(null)
      fx.setLens(null)
      expect(fx.bloom).toBeNull()
      expect(fx.dof).toBeNull()
      expect(fx.filmPass).toBeNull()
    } finally {
      fx.dispose()
    }
  })
})

describe('buildPostFx — the film look', () => {
  afterEach(() => vi.restoreAllMocks())

  /** A fake renderer with the view's own tone mapping; `seen` records what the output pass drew with. */
  function filmRig(bloom: boolean) {
    const seen: [THREE.ToneMapping, number][] = []
    vi.spyOn(OutputPass.prototype, 'render').mockImplementation(function (this: OutputPass, r: THREE.WebGLRenderer) {
      seen.push([r.toneMapping, r.toneMappingExposure])
    })
    const renderer = {
      getPixelRatio: () => 1,
      info: { render: { calls: 0, triangles: 0 } },
      toneMapping: THREE.ACESFilmicToneMapping as THREE.ToneMapping,
      toneMappingExposure: 1.15,
    } as unknown as THREE.WebGLRenderer
    const fx = buildPostFx(renderer, new THREE.Scene(), new THREE.PerspectiveCamera(), bloom)
    const drawOutput = () => (fx.output.render as (...a: unknown[]) => void)(renderer, null, null, 0, false)
    return { fx, renderer, seen, drawOutput }
  }

  it("keeps the view's ACES by default and only changes the exposure, for the output pass alone", () => {
    const { fx, renderer, seen, drawOutput } = filmRig(false)
    try {
      drawOutput()
      fx.setFilmLook({ preset: 'film', exposure: 1 }, 1000)
      expect(fx.film?.tone).toBe('aces')
      drawOutput()
      expect(renderer.toneMapping).toBe(THREE.ACESFilmicToneMapping)
      expect(renderer.toneMappingExposure).toBe(1.15)
      fx.setFilmLook(null)
      drawOutput()
      expect(seen).toEqual([
        [THREE.ACESFilmicToneMapping, 1.15],
        [THREE.ACESFilmicToneMapping, 2.3],
        [THREE.ACESFilmicToneMapping, 1.15],
      ])
    } finally {
      fx.dispose()
    }
  })

  it("tone maps with AgX only when the look asks (tone: 'agx'), and gives the renderer its settings back", () => {
    const { fx, renderer, seen, drawOutput } = filmRig(false)
    try {
      fx.setFilmLook({ preset: 'film', tone: 'agx' }, 0)
      drawOutput()
      expect(renderer.toneMapping).toBe(THREE.ACESFilmicToneMapping)
      expect(renderer.toneMappingExposure).toBe(1.15)
      expect(seen).toEqual([[FILM_AGX_TONE_MAPPING, 1.15]])
      expect(FILM_AGX_TONE_MAPPING).toBe(THREE.AgXToneMapping)
    } finally {
      fx.dispose()
    }
  })

  it('after setFilmLook alone (no knobs applied), composer.render runs the film pass, enabled, between SMAA and the line, with the look uniforms', () => {
    const { fx } = filmRig(false)
    try {
      fx.setFilmLook({ preset: 'film', vignette: 0.6, contrast: 1.6, grain: 0.3 }, 2500)
      const film = fx.filmPass!
      expect(fx.composer.passes).toContain(film)
      expect(film.enabled).toBe(true)
      expect(film.uniforms.uVignette.value).toBe(0.6)
      expect(film.uniforms.uContrast.value).toBe(1.6)
      expect(film.uniforms.uGrain.value).toBe(0.3)
      // Every pass's draw stubbed: the composer's own loop decides which run, in which order, from which buffer.
      const ran: { pass: unknown; read: unknown; write: unknown; screen: boolean }[] = []
      for (const pass of fx.composer.passes) {
        vi.spyOn(pass, 'render').mockImplementation(function (this: typeof pass, _r: unknown, write: unknown, read: unknown) {
          ran.push({ pass: this, read, write, screen: this.renderToScreen })
        } as never)
      }
      const composerRenderer = fx.composer.renderer as unknown as Record<string, unknown>
      composerRenderer.getRenderTarget = () => null
      composerRenderer.setRenderTarget = () => {}
      fx.composer.render(0)
      const order = ran.map((r) => r.pass)
      const at = order.indexOf(film)
      expect(at).toBe(order.indexOf(fx.smaa) + 1)
      expect(order[at + 1]).toBe(fx.outline.linePass)
      expect(ran[at].screen).toBe(false)
      expect(ran[at].read).toBe(ran[at - 1].write) // it reads what SMAA wrote
      expect(ran[at + 1].read).toBe(ran[at].write) // and the line reads what it wrote
    } finally {
      fx.dispose()
    }
  })

  it('forces bloom on at the look strength, puts the film pass between SMAA and the outline line, and clearing restores the exact chain', () => {
    const { fx } = filmRig(false)
    try {
      const before = [...fx.composer.passes]
      fx.setFilmLook({ preset: 'film', bloom: 0.8 }, 0)
      const passes = fx.composer.passes
      expect(fx.bloom).toBeInstanceOf(GlowBloomPass)
      expect((fx.bloom as GlowBloomPass).strength).toBe(0.8)
      expect(passes.indexOf(fx.bloom!)).toBe(passes.findIndex((p) => p instanceof OutputPass) - 1)
      const film = fx.filmPass!
      expect(passes.indexOf(film)).toBe(passes.indexOf(fx.smaa) + 1)
      expect(passes[passes.length - 2]).toBe(fx.outline.linePass)
      expect(passes[passes.length - 1]).toBe(fx.hudLight) // grain and vignette never touch the line or the HUD's light
      expect(film.material.depthTest).toBe(false)
      expect(film.material.depthWrite).toBe(false)
      // The drawer turning bloom off while the look plays changes nothing until the look ends.
      fx.setBloom(false)
      expect(fx.bloom).not.toBeNull()
      const release = vi.spyOn(film, 'dispose')
      fx.setFilmLook(null)
      expect(release).toHaveBeenCalledTimes(1)
      expect(fx.film).toBeNull()
      expect(fx.filmPass).toBeNull()
      expect(fx.bloom).toBeNull()
      expect(fx.composer.passes.length).toBe(before.length)
      fx.composer.passes.forEach((p, i) => expect(p).toBe(before[i]))
      fx.setFilmLook(null) // idempotent
      expect(fx.composer.passes.length).toBe(before.length)
    } finally {
      fx.dispose()
    }
  })

  it("draws the level's bloom in place of the glow while one is set, and the glow again under a film look", () => {
    const { fx } = filmRig(true)
    try {
      const passes = fx.composer.passes
      const at = passes.indexOf(fx.bloom!)
      const level = { highlight: 1, threshold: 2, ambient: 0, intensity: 0.5, layers: [1, 0.5, 0.25] as [number, number, number], tint: [1, 1, 1] as [number, number, number] }
      fx.setLevelBloom(level)
      expect(fx.bloom).toBeInstanceOf(GameBloomPass)
      expect(passes.indexOf(fx.bloom!)).toBe(at)
      fx.setFilmLook({ preset: 'film' }, 0)
      expect(fx.bloom).toBeInstanceOf(GlowBloomPass)
      fx.setFilmLook(null)
      expect(fx.bloom).toBeInstanceOf(GameBloomPass)
      fx.setBloom(false)
      expect(fx.bloom).toBeNull()
      fx.setBloom(true)
      fx.setLevelBloom(null)
      expect(fx.bloom).toBeInstanceOf(GlowBloomPass)
      expect(passes.indexOf(fx.bloom!)).toBe(at)
    } finally {
      fx.dispose()
    }
  })

  it("with the drawer's bloom on, the same pass is kept and goes back to the view's strength", () => {
    const { fx } = filmRig(true)
    try {
      const pass = fx.bloom as GlowBloomPass
      expect(pass.strength).toBe(BLOOM_STRENGTH)
      fx.setFilmLook({ preset: 'film' }, 0)
      expect(fx.bloom).toBe(pass)
      expect(pass.strength).toBe(FILM_LOOK_DEFAULTS.bloom)
      fx.setFilmLook(null)
      expect(fx.bloom).toBe(pass)
      expect(pass.strength).toBe(BLOOM_STRENGTH)
    } finally {
      fx.dispose()
    }
  })

  it('sets the film uniforms from the look, and seeds the grain from the script time of each frame', () => {
    const { fx } = filmRig(false)
    try {
      const look = { preset: 'film' as const, contrast: 1.4, saturation: 0.7, vignette: 0.5, grain: 0.6, warmth: 1 }
      fx.setFilmLook(look, 1000)
      const u = fx.filmPass!.uniforms
      expect(u.uContrast.value).toBe(1.4)
      expect(u.uSaturation.value).toBe(0.7)
      expect(u.uVignette.value).toBe(0.5)
      expect(u.uGrain.value).toBe(0.6)
      expect((u.uWarmth.value as THREE.Vector3).toArray()).toEqual(warmthGain(1))
      const offset = () => (u.uSeedOffset.value as THREE.Vector2).toArray()
      const seed = offset()
      expect(seed).toEqual(seedOffset(filmSeed(1000)))
      fx.setFilmLook(look, 1000)
      expect(offset()).toEqual(seed) // the same frame, the same grain
      fx.setFilmLook(look, 1016.7)
      expect(offset()).not.toEqual(seed)
      const pass = fx.filmPass
      fx.setFilmLook({ ...look, grain: 0 }, 1016.7) // a new look object: values follow, the pass stays
      expect(fx.filmPass).toBe(pass)
      expect(u.uGrain.value).toBe(0)
    } finally {
      fx.dispose()
    }
  })
})

describe('buildPostFx — the compositor chain', () => {
  it("grading follows output, precedes SMAA, and the outline's line stays last", () => {
    const fx = buildPostFx(rendererFactice(), new THREE.Scene(), new THREE.PerspectiveCamera())
    try {
      const passes = fx.composer.passes
      const iSortie = passes.indexOf(passes.find((p) => p.constructor.name === 'OutputPass')!)
      const iTeinte = passes.indexOf(fx.grade)
      const iSmaa = passes.indexOf(passes.find((p) => (p as SMAAPass).materialBlend !== undefined)!)
      expect(iSortie).toBeGreaterThanOrEqual(0)
      expect(iTeinte).toBe(iSortie + 1)
      // The game's sharpening (cas3d, TAA frames only) sits between the grade and SMAA.
      expect(passes.indexOf(fx.cas)).toBe(iTeinte + 1)
      expect(iSmaa).toBe(iTeinte + 2)
      expect(passes[passes.length - 2]).toBe((fx.outline as Outline3d).linePass)
      expect(passes[passes.length - 1]).toBe(fx.hudLight)
    } finally {
      fx.dispose()
    }
  })

  it("grading has neither depth test nor depth write, and no per-channel gain (the game grades only through the level LUT)", () => {
    const fx = buildPostFx(rendererFactice(), new THREE.Scene(), new THREE.PerspectiveCamera())
    try {
      expect(fx.grade.material.depthTest).toBe(false)
      expect(fx.grade.material.depthWrite).toBe(false)
      expect((fx.grade.uniforms as Record<string, unknown>).uGain).toBeUndefined()
      expect(fx.grade.material.fragmentShader).not.toContain('uGain')
    } finally {
      fx.dispose()
    }
  })
})

describe('buildPostFx — the highlight ceiling', () => {
  afterEach(() => vi.restoreAllMocks())

  /** The output pass's grafted ceiling uniforms. */
  const ceilingOf = (fx: PostFx3d) => fx.output.uniforms as unknown as CeilingUniforms

  function ceilingRig() {
    vi.spyOn(OutputPass.prototype, 'render').mockImplementation(() => {})
    const update = vi.spyOn(HighlightMeter3d.prototype, 'update').mockImplementation(() => {})
    const setChain = vi.spyOn(HighlightMeter3d.prototype, 'setChain')
    let bound: THREE.WebGLRenderTarget | null = null
    const renderer = {
      getPixelRatio: () => 1,
      info: { render: { calls: 0, triangles: 0 } },
      toneMapping: THREE.ACESFilmicToneMapping as THREE.ToneMapping,
      toneMappingExposure: 1.15,
      getRenderTarget: () => bound,
    } as unknown as THREE.WebGLRenderer
    const scene = new THREE.Scene()
    const fx = buildPostFx(renderer, scene, new THREE.PerspectiveCamera(), false)
    const probe = scene.getObjectByName('highlight-meter-probe') as THREE.Mesh
    /** three drawing a scene into `target`: the opaque list, then the transparent list, the probe first. */
    const drawScene = (target: THREE.WebGLRenderTarget | null) => {
      bound = target
      probe.onBeforeRender(renderer, scene, new THREE.PerspectiveCamera(), probe.geometry, probe.material as THREE.Material, null as never)
      bound = null
    }
    vi.spyOn(RenderPass.prototype, 'render').mockImplementation(function (this: RenderPass, _r: unknown, _w: unknown, read: THREE.WebGLRenderTarget) {
      drawScene(this.renderToScreen ? null : read)
    } as never)
    const hdr = new THREE.WebGLRenderTarget(4, 4)
    const drawScenePass = () => (fx.composer.passes[0].render as (...a: unknown[]) => void)(renderer, null, hdr, 0, false)
    const drawOutput = () => (fx.output.render as (...a: unknown[]) => void)(renderer, null, hdr, 0, false)
    return { fx, renderer, hdr, probe, update, setChain, drawScene, drawScenePass, drawOutput }
  }

  it("grafts the gain into the output shader before tone mapping, off (exactly the old shader's math) until turned on", () => {
    const { fx, drawScenePass, drawOutput, update } = ceilingRig()
    try {
      const source = (fx.output.material as THREE.ShaderMaterial).fragmentShader
      const read = source.indexOf('gl_FragColor = texture2D( tDiffuse, vUv );')
      const gain = source.indexOf('if (uCeilingOn > 0.5) gl_FragColor.rgb *= texture2D( tCeiling, vec2( 0.5 ) ).g;')
      expect(read).toBeGreaterThan(0)
      expect(gain).toBeGreaterThan(read)
      expect(gain).toBeLessThan(source.indexOf('// tone mapping'))
      drawScenePass()
      drawOutput()
      expect(ceilingOf(fx).uCeilingOn.value).toBe(0)
      expect(update).not.toHaveBeenCalled()
    } finally {
      fx.dispose()
    }
  })

  it('meters the scene target from the probe, inside the scene pass, on the given clock, with the chain it is drawn through', () => {
    const { fx, hdr, drawScenePass, drawOutput, update, setChain } = ceilingRig()
    try {
      fx.setHighlightCeiling(true)
      fx.setExposureClock(4200)
      fx.setFilmLook({ preset: 'film', exposure: 0.5 }, 4200)
      drawScenePass()
      expect(update).toHaveBeenCalledTimes(1)
      expect(update.mock.calls[0][1]).toBe(hdr.texture)
      expect(update.mock.calls[0][2]).toBe(4200)
      // The view's own exposure (the look's stops ride in the chain's film settings).
      expect(setChain.mock.calls[0][0]).toEqual({ exposure: 1.15, film: fx.film })
      drawOutput()
      expect(ceilingOf(fx).uCeilingOn.value).toBe(1)
      expect(ceilingOf(fx).tCeiling.value).toBe(fx.meter.texture)
      fx.setHighlightCeiling(false)
      drawScenePass()
      drawOutput()
      expect(ceilingOf(fx).uCeilingOn.value).toBe(0)
      expect(update).toHaveBeenCalledTimes(1)
      expect(fx.readCeilingStops()).toBeNull()
    } finally {
      hdr.dispose()
      fx.dispose()
    }
  })

  it('ignores every other render of the scene (environment capture, outline mask): the probe is armed by the scene pass alone', () => {
    const { fx, hdr, drawScene, drawOutput, update } = ceilingRig()
    try {
      fx.setHighlightCeiling(true)
      drawScene(hdr)
      drawScene(null)
      expect(update).not.toHaveBeenCalled()
      drawOutput()
      expect(ceilingOf(fx).uCeilingOn.value).toBe(0)
    } finally {
      hdr.dispose()
      fx.dispose()
    }
  })

  it('puts its probe in the scene as the first transparent object, and takes it out on dispose', () => {
    const { fx, probe } = ceilingRig()
    expect(probe).toBeDefined()
    expect((probe.material as THREE.Material).transparent).toBe(true)
    expect(probe.renderOrder).toBeLessThan(-1e6)
    fx.dispose()
    expect(probe.parent).toBeNull()
  })
  it('refuses to graft onto an output shader without the line it follows', () => {
    const output = new OutputPass()
    ;(output.material as THREE.ShaderMaterial).fragmentShader = 'void main() { gl_FragColor = vec4(1.0); }'
    expect(() => graftHighlightCeiling(output, null)).toThrow(/OutputShader changed/)
    output.dispose()
  })
})


describe('volumetric pass gating', () => {
  it('leaves the chain when fog is absent and returns before bloom', () => {
    const fx = buildPostFx(rendererFactice(), new THREE.Scene(), new THREE.PerspectiveCamera())
    const sun = new THREE.DirectionalLight()
    const fog = { density: 0.1, near: 1, far: 20, tint: [1, 1, 1] as [number, number, number], indirectIntensity: 1, lightIntensity: 1 }
    try {
      expect(fx.volumetric).toBeNull()
      fx.setVolumetric(fog, [], sun)
      const pass = fx.volumetric!
      expect(fx.composer.passes.indexOf(pass)).toBeLessThan(fx.composer.passes.indexOf(fx.bloom!))
      const render = vi.spyOn(pass, 'render')
      fx.setVolumetric(null, [], sun)
      expect(fx.composer.passes).not.toContain(pass)
      expect(render).not.toHaveBeenCalled()
    } finally { fx.dispose() }
  })
})

describe('setLevelGrade', () => {
  it('puts the game grade in the chain with the HDR Output LUT after the DWS grade and no highlight ceiling, the grade flag flipped both ways', () => {
    const fx = buildPostFx(rendererFactice(), new THREE.Scene(), new THREE.PerspectiveCamera())
    try {
      expect(() => fx.setLevelGrade(true)).not.toThrow()
      expect(fx.grade.uniforms.uGameGradeOn.value).toBe(1)
      const passes = fx.composer.passes
      const game = passes.find(p => (p as { material?: { fragmentShader?: string } }).material?.fragmentShader?.includes('float displayKnee(')) as unknown as { uniforms: Record<string, THREE.IUniform>; material: THREE.ShaderMaterial }
      expect(game).toBeDefined()
      const src = game.material.fragmentShader
      // No cfxs LUT; the display cube on the graded PQ code, then the filter, then the decode.
      expect(game.uniforms.uLut).toBeUndefined()
      expect(src).toContain('texture(tHdrOutputLut, 0.5 + uHdrOutputLutScale * (pq - 0.5))')
      expect(src.indexOf('dwsLutCoord(hdr, z)')).toBeLessThan(src.indexOf('texture(tHdrOutputLut'))
      expect(src.indexOf('texture(tHdrOutputLut')).toBeLessThan(src.indexOf('pqDecode(graded.r)'))
      expect(src).toContain('vec3 graded = display * uFilter;')
      // The live switch defaults on; the stage waits for the cube (ready 0 until it has loaded).
      expect(game.uniforms.uHdrOutputLutWeight.value).toBe(1)
      expect(game.uniforms.uHdrOutputLutReady.value).toBe(0)
      // The game has no highlight ceiling: none on this path.
      expect(src).not.toMatch(/tCeiling|uCeilingOn/)
      expect(game.uniforms.uCeilingOn).toBeUndefined()
      expect(passes.indexOf(fx.bloom!)).toBeGreaterThan(passes.findIndex(p => (p as { material?: { fragmentShader?: string } }).material?.fragmentShader?.includes('c.rgb * uExposure')))
      expect(passes.indexOf(game as never)).toBeLessThan(passes.indexOf(fx.output))
      expect((fx.grade.uniforms as Record<string, unknown>).uLut).toBeUndefined()

      fx.setLevelGrade(false)
      expect(fx.grade.uniforms.uGameGradeOn.value).toBe(0)
      expect(fx.composer.passes).not.toContain(game)
    } finally {
      fx.dispose()
    }
  })
})


it('avoids reserved GLSL ES identifiers in the game grade', async () => {
  const { GAME_GRADE_FRAGMENT } = await import('./postFx3d')
  expect(GAME_GRADE_FRAGMENT).not.toMatch(/\b(?:float|vec[234]|int|bool|sampler3D)\s+(?:sample|input|output|filter|active|common|partition|resource)\b/)
})

describe('stand-in saturation (STAND-IN, not game data)', () => {
  it('defaults to 1.22 on the Grade pass, is live on the game grade handle, and 1 leaves color unchanged', async () => {
    const { STAND_IN_SATURATION, standInSaturate } = await import('./postFx3d')
    expect(STAND_IN_SATURATION).toBe(1.22)
    const fx = buildPostFx(rendererFactice(), new THREE.Scene(), new THREE.PerspectiveCamera())
    try {
      expect(fx.grade.uniforms.uStandInSaturation.value).toBe(1.22)
      expect(fx.grade.material.fragmentShader).toContain('mix(vec3(dot(rgb, vec3(0.2126, 0.7152, 0.0722))), rgb, uStandInSaturation)')
      const handle = (window as unknown as { __it3dGameGrade: Record<string, THREE.IUniform> }).__it3dGameGrade
      expect(handle.uStandInSaturation).toBe(fx.grade.uniforms.uStandInSaturation)
    } finally {
      fx.dispose()
    }
    standInSaturate([0.3, 0.5, 0.7], 1).forEach((c, i) => expect(c).toBeCloseTo([0.3, 0.5, 0.7][i], 12))
    const [r, , b] = standInSaturate([0.3, 0.5, 0.7], 1.22)
    expect(b - r).toBeGreaterThan(0.4)
  })
})

describe('the light shafts\' depth', () => {
  afterEach(() => vi.restoreAllMocks())

  it('is the depth the occlusion compares against, and the game exposure pass draws without clearing it', () => {
    vi.spyOn(RenderPass.prototype, 'render').mockImplementation(() => {})
    const clears: boolean[] = []
    vi.spyOn(ShaderPass.prototype, 'render').mockImplementation(function (r: THREE.WebGLRenderer) { clears.push(r.autoClear) } as never)
    const renderer = { getPixelRatio: () => 1, info: { render: { calls: 0, triangles: 0 } }, toneMappingExposure: 1, autoClear: true } as unknown as THREE.WebGLRenderer
    const fx = buildPostFx(renderer, new THREE.Scene(), new THREE.PerspectiveCamera())
    // After the build: GTAO's constructor sets up its own buffers through setGBuffer.
    const gBuffer = vi.spyOn(GTAOPass.prototype, 'setGBuffer').mockImplementation(() => {})
    vi.spyOn(GTAOPass.prototype, 'renderPass').mockImplementation(() => {})
    try {
      fx.setLevelGrade(true)
      fx.setLevelBloom({ highlight: 1, threshold: 2, ambient: 0, intensity: 0.5, layers: [1, 0.5, 0.25], tint: [1, 1, 1] })
      const bloom = fx.bloom as GameBloomPass
      expect(bloom).toBeInstanceOf(GameBloomPass)
      const passes = fx.composer.passes
      const read = fx.composer.renderTarget1
      const write = fx.composer.renderTarget2
      const draw = (p: unknown, w: THREE.WebGLRenderTarget, rd: THREE.WebGLRenderTarget) => ((p as { render: (...a: unknown[]) => void }).render)(renderer, w, rd, 0, false)
      draw(passes[0], write, read)
      draw(passes.find((p) => p instanceof GTAOPass), write, read)
      // The two compositor targets carry different depth textures: the cut must read the scene's.
      expect(write.depthTexture).not.toBe(read.depthTexture)
      expect(gBuffer.mock.calls[0][0]).toBe(read.depthTexture)
      expect(bloom.shaftView!.depth()).toBe(gBuffer.mock.calls[0][0])
      // The exposure pass just before the bloom: after the volumetric pass's swap its write
      // buffer is the scene's target; three's autoClear there would wipe the depth the cut reads.
      const exposure = passes[passes.indexOf(bloom) - 1]
      expect((exposure as { material?: THREE.ShaderMaterial }).material?.fragmentShader).toContain('c.rgb * uExposure')
      draw(exposure, read, write)
      expect(clears).toEqual([false])
      expect(renderer.autoClear).toBe(true)
    } finally {
      fx.dispose()
    }
  })
})

describe('setScreenFlood', () => {
  it('sets the color filter on both grades, at the PQ stage, and clears it', () => {
    const fx = buildPostFx(rendererFactice(), new THREE.Scene(), new THREE.PerspectiveCamera())
    try {
      fx.setLevelGrade(true)
      const game = fx.composer.passes.find((p) => (p as { material?: { fragmentShader?: string } }).material?.fragmentShader?.includes('float displayKnee(')) as unknown as { uniforms: Record<string, THREE.IUniform>; material: THREE.ShaderMaterial }
      expect(game.material.fragmentShader).toContain('* uFilter')
      expect(fx.grade.material.fragmentShader).not.toMatch(/\b(?:float|vec[234])\s+(?:sample|input|output|filter|active|common|partition|resource)\b/)
      fx.setScreenFlood({ stops: 2, filter: [0.1, 0.2, 0.9] })
      expect((game.uniforms.uFilter.value as THREE.Vector3).toArray()).toEqual([0.1, 0.2, 0.9])
      expect((fx.grade.uniforms.uFilter.value as THREE.Vector3).toArray()).toEqual([0.1, 0.2, 0.9])
      fx.setScreenFlood(null)
      expect((game.uniforms.uFilter.value as THREE.Vector3).toArray()).toEqual([1, 1, 1])
      expect((fx.grade.uniforms.uFilter.value as THREE.Vector3).toArray()).toEqual([1, 1, 1])
    } finally {
      fx.dispose()
    }
  })
})

describe('buildPostFx — the occlusion noise moves per TAA frame (the game: 0x1405dbb54)', () => {
  it('draws the game LCG pair in [0, 1), different from frame to frame', () => {
    const seen = new Set<string>()
    for (let f = 0; f < 16; f++) {
      const [u, v] = gtaoNoiseOffset(f)
      expect(u).toBeGreaterThanOrEqual(0)
      expect(u).toBeLessThan(1)
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThan(1)
      seen.add(`${u},${v}`)
    }
    expect(seen.size).toBe(16)
    expect(gtaoNoiseOffset(5)).toEqual(gtaoNoiseOffset(5))
  })
  it('grafts the offset uniform into the occlusion and denoise shaders at build time', () => {
    const fx = buildPostFx(rendererFactice(), new THREE.Scene(), new THREE.PerspectiveCamera())
    try {
      for (const m of [fx.gtao.gtaoMaterial, fx.gtao.pdMaterial]) {
        expect(m.fragmentShader).toContain('uniform vec2 uNoiseOffset;')
        expect(m.fragmentShader).toMatch(/\((vUv|at) \* resolution \+ uNoiseOffset\) \/ noiseResolution/)
        expect(m.uniforms.uNoiseOffset).toBeDefined()
      }
    } finally {
      fx.dispose()
    }
  })
})

describe('graftEvery: only the occlusion pixels the map store keeps are denoised', () => {
  it('draws from the kept pixel place, never the smaller target place', () => {
    const fx = buildPostFx(rendererFactice(), new THREE.Scene(), new THREE.PerspectiveCamera())
    try {
      const m = fx.gtao.pdMaterial
      expect(m.uniforms.uEvery.value).toBe(1)
      const main = m.fragmentShader.split('void main() {')[1]
      expect(main).toContain('vec2 at = (floor(gl_FragCoord.xy) * uEvery + 0.5) / resolution;')
      expect(main).not.toMatch(/\bvUv\b/)
    } finally {
      fx.dispose()
    }
  })
  it('throws on a shader without one main', () => {
    expect(() => graftEvery(new THREE.ShaderMaterial({ fragmentShader: 'void other() {}' }), { value: 1 })).toThrow(/denoise shader changed/)
  })
})

describe('graftRigExclusion — the first-person rig stays out of the occlusion (ghost gun, 2026-12-07)', () => {
  it('skips the rig as a receiver and as an occluder, and reads the reach each frame', () => {
    const fx = buildPostFx(rendererFactice(), new THREE.Scene(), new THREE.PerspectiveCamera())
    try {
      const fs = fx.gtao.gtaoMaterial.fragmentShader
      expect(fs).toContain('uniform float uRigReach;')
      expect(fs).toContain('if (-viewPos.z < uRigReach) { gl_FragColor = vec4(1.0); return; }')
      expect(fs.split('-sampleSceneViewPos.z >= uRigReach').length - 1).toBe(2)
      expect(fs).not.toContain('if (abs(viewDelta.z) < thickness) {')
      // The denoise is untouched.
      expect(fx.gtao.pdMaterial.fragmentShader).not.toContain('uRigReach')
      expect(fx.gtao.rigReach()).toBe(0)
    } finally {
      fx.dispose()
    }
  })
  it('throws on a shader without the lines it edits', () => {
    const m = new THREE.ShaderMaterial({ fragmentShader: 'void main() {}' })
    expect(() => graftRigExclusion(m, { value: 0 })).toThrow(/first-person rig/)
  })
})