// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import { FEED_PLATE_GRAY_LINEAR } from './feedBackground'
import { FEED_EDGE_MARK, FEED_PLATE_BLUE_LINEAR, PING_FEED_GLYPH_NAME, pingGlyphUrlOf, pingLineLook } from './pingFeedLine'

describe('pingGlyphUrlOf', () => {
  it("takes the kill feed atlas entry the lines' &killfeed_callout names, by its cracked name", () => {
    const entries = [
      { index: 54, style: 'contour', file: 'contour-54.png' },
      { index: 65, style: 'killfeed', file: 'killfeed-65.png', nom_jeu: 'melee' },
      { index: 54, style: 'killfeed', file: 'killfeed-54.png', nom_jeu: 'callout' },
    ]
    expect(PING_FEED_GLYPH_NAME).toBe('callout')
    expect(pingGlyphUrlOf(entries)).toBe('/static/weapons-assets/halo_infinite/jeu/killfeed-54.png')
  })

  it('is null when the built set does not name it (no stand-in glyph)', () => {
    expect(pingGlyphUrlOf([{ index: 54, style: 'killfeed', file: 'killfeed-54.png' }])).toBeNull()
    expect(pingGlyphUrlOf([])).toBeNull()
  })
})

describe('pingLineLook', () => {
  it("draws the followed player's own line with the blue plate, the edge mark and a white name", () => {
    const look = pingLineLook('x1', 'x1', 'var(--ally)')
    expect(look).toEqual({ own: true, nameColor: '#ffffff', plateLinear: FEED_PLATE_BLUE_LINEAR, edge: true })
  })

  it("draws a teammate's line in the ally color with the gray plate and no edge mark", () => {
    const look = pingLineLook('x2', 'x1', 'var(--ally)')
    expect(look).toEqual({ own: false, nameColor: 'var(--ally)', plateLinear: FEED_PLATE_GRAY_LINEAR, edge: false })
  })

  it('never calls a line own without both xuids', () => {
    expect(pingLineLook(null, null, 'a').own).toBe(false)
    expect(pingLineLook('x1', null, 'a').own).toBe(false)
  })

  it('takes the blue fill and the edge box from the screen data', () => {
    // cure #55624c75 argb(1, 0.447, 0.612, 0.745) as 8-bit hex; the quad 6 wide at margin -12, text 36.
    expect(FEED_PLATE_BLUE_LINEAR).toBe('#729cbe')
    expect(FEED_EDGE_MARK.width).toBeCloseTo(6 / 36)
    expect(FEED_EDGE_MARK.left).toBeCloseTo(-12 / 36)
  })
})
