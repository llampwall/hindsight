// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { HUD_FONT_FAMILY } from '../ui/hudFonts'
import { engagedAt, engagementFrames, GAME_TAG_STYLE, tagMark, teamMarkMark } from './teamMarks3d'

describe('engagementFrames', () => {
  it('lists, per slot, the frames it took damage or dealt it, sorted; self-damage counts once', () => {
    const frames = engagementFrames([{ t: 30, slot: 1, by: 2 }, { t: 10, slot: 2, by: 1 }, { t: 20, slot: 3, by: 3 }, { t: 5, slot: 4 }])
    expect(frames.get(1)).toEqual([10, 30])
    expect(frames.get(2)).toEqual([10, 30])
    expect(frames.get(3)).toEqual([20])
    expect(frames.get(4)).toEqual([5])
  })
})

describe('engagedAt', () => {
  const frames = [10, 50]
  it('is on from a damage frame for the window, off before it and after', () => {
    expect(engagedAt(frames, 9, 20)).toBe(false)
    expect(engagedAt(frames, 10, 20)).toBe(true)
    expect(engagedAt(frames, 29, 20)).toBe(true)
    expect(engagedAt(frames, 30, 20)).toBe(false)
    expect(engagedAt(frames, 55, 20)).toBe(true)
  })
  it('is off for a slot with no damage', () => {
    expect(engagedAt(undefined, 10, 20)).toBe(false)
    expect(engagedAt([], 10, 20)).toBe(false)
  })
})

describe('the name tag and a teammate\'s mark, as the picture draws them', () => {
  const obj = new THREE.Object3D()

  it('sets the name as the HTML tag does, in CSS pixels, in its ink', () => {
    expect(GAME_TAG_STYLE).toEqual({
      font: `500 13px ${HUD_FONT_FAMILY}`,
      letterSpacing: '0.02em',
      lineHeight: '1',
      whiteSpace: 'nowrap',
      textShadow: '0 0 1px rgba(0,0,0,0.95), 0 0 2px rgba(0,0,0,0.8), 0 1px 1px rgba(0,0,0,0.6)',
    })
    expect(tagMark(obj, 'Player One', '#7df', 0.4)).toEqual({
      obj, scale: 1, opacity: 0.4, css: true,
      parts: [{
        kind: 'text', text: 'Player One', font: `500 ${HUD_FONT_FAMILY}`, em: 13, tight: true, color: '#7df', spacing: 0.02,
        shadows: [[0, 0, 1, 0.95], [0, 0, 2, 0.8], [0, 1, 1, 0.6]], dx: 0, dy: 0, alpha: 1,
      }],
    })
  })

  it('stands the mark under the name, one shape for each kind and ink', () => {
    const { parts: [shape], css } = teamMarkMark(obj, 'dead', 'var(--team-friendly)')
    expect(css).toBe(true)
    expect(shape).toMatchObject({ kind: 'shape', key: 'teamMark|dead', ink: 'var(--team-friendly)', dx: 0, dy: 17.5, alpha: 1 })
  })
})
