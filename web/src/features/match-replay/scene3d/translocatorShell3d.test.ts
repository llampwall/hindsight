// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * The translocator's carrier shell: its library entry parsed, its pass doubling the body's skinned
 * meshes hidden, and a play setting the generator's constants by name (projection modes, the
 * strobe, the emitter in Halo axes) and showing the doubles.
 */
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { makeTranslocatorShell, parseTranslocatorShell, showTranslocatorShell, type TranslocatorShellLook } from './translocatorShell3d'

/** The exported shell of 41be1009's library (Go TestTranslocatorEffectsFromGame), trimmed. */
const ENTRY = {
  effect: '86f92e61', generator: 'e55a25f8', shader: 'f8c345aa', blend: 9, location: '54b94882', event: 0, delay: [0, 0], duration: [2, 2],
  ints: { distortTextureProjection: 4, enableDistortTextureProjection: 1, glitchTextureProjection: 5, enableGlitchTextureProjection: 1, strobeTextureProjection: 5, enableStrobeTextureProjection: 0 },
  floats: { distortGlitch: [0.1], glitchBrightness: [0.5], glitchLinesTexture_texture_transform: [8, 2, 0, 0], glitchLinesScrollSpeed: [0.025, 0.2],
    shieldGlitchColor: [0.0497, 0.0467, 0.0423], strobeBrightness: [400], strobeFalloff: [2], strobeBase: [1], shieldStrobeColor: [0.769, 0.561, 0.606],
    shieldEffectsBrightness: [1], shieldBaseColor: [1, 1, 1], exposureAmount: [0] },
  properties: { extrusionDistanceProperty: { constant: 0.0015, input: 0, function: 0 } },
  textures: { distortTexture: { file: 'fx-06fda633.png', srgb: true }, glitchLinesTexture: { file: 'fx-0349ff8d.png', srgb: true }, strobeTexture: { file: 'fx-2347623f.png', srgb: true } },
}

function body(): THREE.Group {
  const root = new THREE.Group()
  const bone = new THREE.Bone()
  const geometry = new THREE.BoxGeometry(1, 1, 1)
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial())
  mesh.add(bone)
  mesh.bind(new THREE.Skeleton([bone]))
  root.add(mesh)
  return root
}

describe('translocatorShell3d', () => {
  it('parses the entry, and refuses one without its three textures', () => {
    expect(parseTranslocatorShell(ENTRY)?.generator).toBe('e55a25f8')
    expect(parseTranslocatorShell({ ...ENTRY, textures: { distortTexture: ENTRY.textures.distortTexture } })).toBeNull()
  })

  it('doubles the skinned meshes hidden, then shows them with the constants by name', () => {
    const root = body()
    const shell = makeTranslocatorShell(root)
    expect(shell.meshes).toHaveLength(1)
    expect(shell.meshes[0].visible).toBe(false)
    const tex = new THREE.Texture()
    const look: TranslocatorShellLook = { entry: parseTranslocatorShell(ENTRY)!, distort: tex, glitch: tex, strobe: tex }
    showTranslocatorShell(shell, { look, gameTime: 12, emitter: new THREE.Vector3(1, 2, 3) })
    const u = shell.material.uniforms
    expect(shell.meshes[0].visible).toBe(true)
    // ENTRY's own blend (9, add_src_times_srcalpha) drawn from the table: SrcAlpha / One, Add --
    // numerically identical to the old plain AdditiveBlending (One / One) since the shader's own
    // alpha is always 1.0, but now the game's own rank rather than a hand-picked additive default.
    expect(shell.material.blending).toBe(THREE.CustomBlending)
    expect(shell.material.blendEquation).toBe(THREE.AddEquation)
    expect(shell.material.blendSrc).toBe(THREE.SrcAlphaFactor)
    expect(shell.material.blendDst).toBe(THREE.OneFactor)
    expect((u.uProjection.value as THREE.Vector3).toArray()).toEqual([4, 5, -1])
    expect(u.uStrobeBrightness.value).toBe(400)
    expect((u.uGlitchXf.value as THREE.Vector4).toArray()).toEqual([8, 2, 0, 0])
    expect(u.uExtrude.value).toBe(0.0015)
    // Three (1, 2, 3) is Halo (1, -3, 2).
    expect((u.uEmitter.value as THREE.Vector3).toArray()).toEqual([1, -3, 2])
    showTranslocatorShell(shell, null)
    expect(shell.meshes[0].visible).toBe(false)
  })

  it('the shell is not drawn when its brightness terms output nothing', () => {
    const shell = makeTranslocatorShell(body())
    const tex = new THREE.Texture()
    const play = (entry: typeof ENTRY) => ({ look: { entry: parseTranslocatorShell(entry)!, distort: tex, glitch: tex, strobe: tex }, gameTime: 1, emitter: new THREE.Vector3() })
    showTranslocatorShell(shell, play(ENTRY))
    expect(shell.meshes[0].visible).toBe(true)
    // The fragment's product is zero with the glitch brightness at 0: hidden, not drawn.
    showTranslocatorShell(shell, play({ ...ENTRY, floats: { ...ENTRY.floats, glitchBrightness: [0] } }))
    expect(shell.meshes[0].visible).toBe(false)
    // Or with the strobe term's brightness and base both at 0.
    showTranslocatorShell(shell, play({ ...ENTRY, floats: { ...ENTRY.floats, strobeBrightness: [0], strobeBase: [0] } }))
    expect(shell.meshes[0].visible).toBe(false)
    showTranslocatorShell(shell, play(ENTRY))
    expect(shell.meshes[0].visible).toBe(true)
  })
})
