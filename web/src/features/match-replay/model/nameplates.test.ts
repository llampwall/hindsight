// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { indexNameplates, loadNameplates, nameplateBox, nameplateFor, nameplateImage, nameplatesUrl, paintNameplate, resetNameplatesForTest, type Nameplate } from './nameplates'

const ALPHA: Nameplate = { gamertag: 'Alpha One', xuid: '111', team: 0, theme: 't', palette: 'p', serviceTag: 'AONE', textColor: '#ffcc00', image: '/np/alpha.png', emblem: '/np/alpha-emblem.png' }
const BRAVO: Nameplate = { gamertag: 'Bravo', team: 1, theme: 't', palette: 'p', serviceTag: 'BRV', textColor: '#ffffff', image: '/np/bravo.png', emblem: '' }
const NONE: Nameplate = { gamertag: 'Charlie', xuid: '333', team: 1, theme: '', palette: '', serviceTag: 'CH', textColor: '#ffffff', image: '', emblem: '/np/charlie-emblem.png' }

/** jsdom never loads an image: this one answers at once, 1280x240 (or fails for a "/bad" URL). */
class LoadingImage {
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  decoding = ''
  naturalWidth = 0
  naturalHeight = 0
  private url = ''
  get src() { return this.url }
  set src(url: string) {
    this.url = url
    queueMicrotask(() => {
      if (url.includes('/bad')) { this.onerror?.(); return }
      this.naturalWidth = url.includes('emblem') ? 256 : 1280
      this.naturalHeight = url.includes('emblem') ? 256 : 240
      this.onload?.()
    })
  }
}

function jsonFetch(body: unknown, ok = true) {
  return vi.fn(async () => ({ ok, status: ok ? 200 : 404, json: async () => body }) as unknown as Response)
}

beforeEach(() => {
  resetNameplatesForTest()
  vi.stubGlobal('Image', LoadingImage)
})
afterEach(() => vi.unstubAllGlobals())

describe('nameplates model', () => {
  it('indexes by xuid and lowercase gamertag, dropping a player without a card image', () => {
    const index = indexNameplates([ALPHA, BRAVO, NONE])
    expect(index.byXuid.get('111')).toBe(ALPHA)
    expect(index.byTag.get('bravo')).toBe(BRAVO)
    expect(index.byXuid.has('333')).toBe(false)
    expect(index.byTag.has('charlie')).toBe(false)
    expect(indexNameplates({ not: 'a list' }).byTag.size).toBe(0)
  })

  it('picks the followed player by xuid, then by roster gamertag; nothing when no one is followed', () => {
    const index = indexNameplates([ALPHA, BRAVO, NONE])
    expect(nameplateFor(index, '111', 'whatever')).toBe(ALPHA)
    expect(nameplateFor(index, '222', 'BRAVO')).toBe(BRAVO)
    expect(nameplateFor(index, '333', 'Charlie')).toBeNull()
    expect(nameplateFor(index, null, 'Bravo')).toBeNull()
    expect(nameplateFor(null, '111')).toBeNull()
  })

  it('fetches once per match and decodes card and emblem before resolving', async () => {
    const fetchImpl = jsonFetch([ALPHA, BRAVO, NONE])
    const first = await loadNameplates('m1', fetchImpl)
    const again = await loadNameplates('m1', fetchImpl)
    expect(again).toBe(first)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl).toHaveBeenCalledWith(nameplatesUrl('m1'))
    expect(nameplateImage(ALPHA.image)?.naturalWidth).toBe(1280)
    expect(nameplateImage(ALPHA.emblem)?.naturalWidth).toBe(256)
    // A player without a card has nothing preloaded.
    expect(nameplateImage(NONE.emblem)).toBeNull()
  })

  it('a failed fetch is no nameplate, and is tried again next time', async () => {
    const failing = jsonFetch(null, false)
    expect((await loadNameplates('m2', failing)).byTag.size).toBe(0)
    const working = jsonFetch([BRAVO])
    expect(nameplateFor(await loadNameplates('m2', working), 'x', 'Bravo')).toBe(BRAVO)
  })

  it('paints nothing when the card image failed to load', async () => {
    const bad: Nameplate = { ...BRAVO, gamertag: 'Delta', image: '/np/bad.png' }
    const index = await loadNameplates('m3', jsonFetch([bad]))
    const plate = nameplateFor(index, 'x', 'Delta')
    expect(plate).toBe(bad)
    const drawImage = vi.fn()
    const ctx = { save: vi.fn(), restore: vi.fn(), drawImage, fillText: vi.fn() } as unknown as CanvasRenderingContext2D
    expect(paintNameplate(ctx, bad, 1920, 1080, 'sans-serif')).toBe(false)
    expect(drawImage).not.toHaveBeenCalled()
  })

  it('paints the card, the emblem in its left square, the gamertag in its color and the service tag', async () => {
    await loadNameplates('m4', jsonFetch([ALPHA]))
    const calls: string[] = []
    const ctx = {
      save: vi.fn(), restore: vi.fn(),
      drawImage: (img: { src: string }) => calls.push(`img ${img.src}`),
      fillRect: function (this: CanvasRenderingContext2D) { calls.push(`rect ${String(this.fillStyle)}`) },
      fillText: function (this: CanvasRenderingContext2D, text: string) { calls.push(`text ${text} ${String(this.fillStyle)}`) },
    } as unknown as CanvasRenderingContext2D
    expect(paintNameplate(ctx, ALPHA, 1920, 1080, 'sans-serif')).toBe(true)
    // The game's backing panel (cusc 1980a5f8 @b7b0db) under the card, then the card.
    expect(calls).toEqual(['rect #2b3039', 'img /np/alpha.png', 'img /np/alpha-emblem.png', 'text Alpha One #ffcc00', 'text AONE #ffcc00'])
    // Bottom left, the card's own aspect.
    const box = nameplateBox(1920, 1080, { naturalWidth: 1280, naturalHeight: 240 })
    expect(box.x).toBeCloseTo(1920 * 0.03)
    expect(box.y + box.height).toBeCloseTo(1080 * 0.9)
    expect(box.width / box.height).toBeCloseTo(1280 / 240)
  })
})

describe('nameplateBox placement', () => {
  it('sits bottom left by default and top left when asked, same size', () => {
    const card = { naturalWidth: 1280, naturalHeight: 240 }
    const bottom = nameplateBox(1920, 1080, card)
    const top = nameplateBox(1920, 1080, card, true)
    expect(top.x).toBe(bottom.x)
    expect(top.width).toBeCloseTo(bottom.width)
    expect(top.y).toBeCloseTo(1080 * 0.04)
    expect(bottom.y + bottom.height).toBeCloseTo(1080 * 0.9)
  })
})
