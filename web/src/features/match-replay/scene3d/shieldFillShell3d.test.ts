// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { generatorBlend, passMaterial } from './shieldEventShell3d'
import type { ShieldGenerator } from './shieldGenerator3d'

const gen = (over: Partial<ShieldGenerator>): ShieldGenerator => ({ additive: false, ...over }) as ShieldGenerator

describe('generatorBlend', () => {
  it('draws blend 9 (the fill, efge 29e3893e) as source times source alpha plus the scene', () => {
    const m = passMaterial()
    generatorBlend(m, gen({ alphaBlendMode: 9 }))
    expect([m.blending, m.blendEquation, m.blendSrc, m.blendDst]).toEqual([THREE.CustomBlending, THREE.AddEquation, THREE.SrcAlphaFactor, THREE.OneFactor])
  })

  it('draws blend 1 (the health pass, efge 89f05d91) as source plus the scene', () => {
    const m = passMaterial()
    generatorBlend(m, gen({ alphaBlendMode: 1 }))
    expect([m.blending, m.blendSrc, m.blendDst]).toEqual([THREE.CustomBlending, THREE.OneFactor, THREE.OneFactor])
  })

  it('reads an older library without the mode from `additive`, and leaves other modes additive', () => {
    const old = passMaterial()
    generatorBlend(old, gen({ additive: true }))
    expect([old.blending, old.blendSrc]).toEqual([THREE.CustomBlending, THREE.OneFactor])
    const other = passMaterial()
    generatorBlend(other, gen({ alphaBlendMode: 3 }))
    expect(other.blending).toBe(THREE.AdditiveBlending)
  })
})
