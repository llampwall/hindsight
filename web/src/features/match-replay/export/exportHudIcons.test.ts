// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, expect, it, vi } from 'vitest'
import { testReplayDoc } from '../test/testDoc'
import type { ReplayKill } from '../model/killFeedLogic'
import { SHIELD_QUAD_URL } from '../model/shieldHud'
import { HEALTH_BAR_URL, SHIELD_BURST_URL, SHIELD_GLOW_URL } from '../model/shieldAlert'
import { createExportHud, killFeedText } from './exportHud'
import { hudCornerRows, hudEmPx, killFeedRowHeight, killFeedRowTop } from '../model/hud3d_logic'

/** The HUD the mock serves by default: the in-hand rifle, a loaded grenade, the away pistol and
 * the carried equipment. `vi.mock` factories are hoisted above module scope, so the shape is
 * duplicated there too; tests swap it through the `vi.hoisted` handle below. */
const MOCK_HUD = { shield: null, label: { img: '/jeu/contour-01.png', tinted: true }, ammo: { mag: 12, res: 24 }, grenade: { rank: 0, name: 'Frag', count: 1 }, away: { id: 'b', label: { en: 'Pistol', fr: 'Pistolet', img: '/jeu/contour-02.png', tinted: false } }, nameTag: { text: 'RIFLE', opacity: 1 }, equipment: { rank: 11, uses: 3 } }
const { readHudMock } = vi.hoisted(() => ({
  readHudMock: { current: { shield: null, label: { img: '/jeu/contour-01.png', tinted: true }, ammo: { mag: 12, res: 24 }, grenade: { rank: 0, name: 'Frag', count: 1 }, away: { id: 'b', label: { en: 'Pistol', fr: 'Pistolet', img: '/jeu/contour-02.png', tinted: false } }, nameTag: { text: 'RIFLE', opacity: 1 }, equipment: { rank: 11, uses: 3 } } as unknown }
}))

vi.mock('../model/hud3d_logic', async (importOriginal) => ({
  // The live HUD's em rule, the real one (the export must size on it, not on a copy).
  exportHudEm: (await importOriginal<typeof import('../model/hud3d_logic')>()).exportHudEm,
  hudEmPx: (await importOriginal<typeof import('../model/hud3d_logic')>()).hudEmPx,
  NAME_TAG_EM: 0.43,
  NAME_TAG_PAD_X: 0.45,
  NAME_TAG_PAD_Y: 0.2,
  NAME_TAG: { tracking: 0.15, textOpacity: 0.8, plateOpacity: 0.4, chipOpacity: 0.85, chipShade: 0.5, glyphShare: 32 / 42, textTint: 0.2 },
  KILL_FEED_TOP_SHARE: 0.524,
  // The kill feed's row layout, the real one (shared with the live feed).
  KILL_FEED_ROW: (await importOriginal<typeof import('../model/hud3d_logic')>()).KILL_FEED_ROW,
  killFeedRowHeight: (await importOriginal<typeof import('../model/hud3d_logic')>()).killFeedRowHeight,
  killFeedRowTop: (await importOriginal<typeof import('../model/hud3d_logic')>()).killFeedRowTop,
  // The weapon corner's box, the real one (shared with the live corner).
  HUD_CORNER_BOX: (await importOriginal<typeof import('../model/hud3d_logic')>()).HUD_CORNER_BOX,
  hudCornerRows: (await importOriginal<typeof import('../model/hud3d_logic')>()).hudCornerRows,
  HUD_RULE_ALPHA: 0.75,
  // The weapon slot's icon scales and the atlas icon size rule, the real ones.
  WEAPON_SLOT_ICON: (await importOriginal<typeof import('../model/hud3d_logic')>()).WEAPON_SLOT_ICON,
  weaponArtSize: (await importOriginal<typeof import('../model/hud3d_logic')>()).weaponArtSize,
  ABILITY_SLOT: (await importOriginal<typeof import('../model/hud3d_logic')>()).ABILITY_SLOT,
  cornerEm: (await importOriginal<typeof import('../model/hud3d_logic')>()).cornerEm,
  GRENADE_MARKER: (await importOriginal<typeof import('../model/hud3d_logic')>()).GRENADE_MARKER,
  HUD_CORNER: { magEm: 0.7, magWeight: 500, reserveEm: 0.42, countEm: 0.42, slotHeight: 1.06, grenadeSlotWidth: 1.6917, equipmentSlotWidth: 1.6917, slotGutter: -0.2506, slotAlt: { opacity: 0.4, tint: 0.639 }, grenadeIcon: [0.8458, 0.8458], equipmentIcon: [1.0149, 1.0149], countLift: 0.19, awayIcon: [2.16, 0.87], awayRight: 3.76, weaponIcon: [3.6, 0.95], weaponGap: 0.6 },
  prepareHud: () => ({}),
  readScoreHud: () => null,
  readKillPopups: () => [],
  readComboScore: () => null,
  KILL_POPUP_SECONDS: 3,
  hudClock: () => 0,
  roundClockMsAt: () => null,
  readHud: () => readHudMock.current,
  readKillFeed: () => [
    { kill: { xuid: 'a', victimXuid: 'b', victimGamertag: 'Bravo', weaponImageUrl: '/weapon.png', weaponTinted: true }, opacity: 1, killer: true, victim: false },
    { kill: { xuid: 'a', victimXuid: 'b', victimGamertag: 'Bravo', weaponImageUrl: '/missing.png', weaponLabel: 'Bandit Evo / M392 Bandit' }, opacity: 1, killer: true, victim: false },
  ],
}))
vi.mock('../layers/replayDraw', () => ({ tintedIconCanvas: (img: { src?: string }) => ({ width: 100, height: 50, src: img?.src }) }))

afterEach(() => vi.unstubAllGlobals())

/** A recording canvas context: every method call and every `fillRect` is captured; `ops` keeps
 * both in paint order, each rect carrying the `globalAlpha` in effect when it was painted. */
function recordingCtx() {
  const calls: Record<string, unknown[][]> = {}
  const rects: { x: number; y: number; w: number; h: number; alpha: number }[] = []
  const ops: { op: string; args?: unknown[]; font?: string; rect?: { x: number; y: number; w: number; h: number; alpha: number } }[] = []
  const state: Record<string, unknown> = {}
  const ctx = new Proxy(state, {
    get(target, prop) {
      if (prop === 'measureText') return (s: string) => ({ width: String(s).length })
      if (prop === 'fillRect') return (x: number, y: number, w: number, h: number) => { const rect = { x, y, w, h, alpha: (target.globalAlpha as number | undefined) ?? 1 }; rects.push(rect); ops.push({ op: 'fillRect', rect }); return undefined }
      if (typeof prop === 'string' && prop in target) return target[prop]
      return (...args: unknown[]) => { (calls[prop as string] ??= []).push(args); ops.push({ op: prop as string, args, font: target.font as string | undefined }); return undefined }
    },
    set(target, prop, value) { target[prop as string] = value; return true },
  }) as unknown as CanvasRenderingContext2D
  const named = (name: string) => calls[name] ?? []
  return { ctx, rects, ops, named }
}

it('preloads and paints HUD icons, using a short label when an image is unavailable', async () => {
  const requested: string[] = []
  class FakeImage {
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    private _src = ''
    get src() { return this._src }
    set src(url: string) {
      this._src = url
      requested.push(url)
      queueMicrotask(() => (url === '/missing.png' ? this.onerror?.() : this.onload?.()))
    }
  }
  vi.stubGlobal('Image', FakeImage)
  const doc = testReplayDoc({ weaponLabels: { a: { en: 'Rifle', fr: 'Rifle', img: '/jeu/contour-01.png' }, b: { en: 'Pistol', fr: 'Pistolet', img: '/jeu/contour-02.png' } }, grenadeLabels: [{ en: 'Frag', fr: 'Frag', img: '/grenade.png' }], abilityLabels: { '11': { en: 'Translocator', fr: 'Translocateur', img: '/equip.png' } } })
  const kills = [{ weaponImageUrl: '/weapon.png' }, { weaponImageUrl: '/missing.png' }] as ReplayKill[]
  const paint = await createExportHud(doc, 'a', kills, null, null, 'en')
  const { ctx, rects, ops, named } = recordingCtx()
  paint(ctx, { width: 960, height: 540 }, 0)
  paint(ctx, { width: 960, height: 540 }, 1)
  // The equipment icon, the weapons' HUD pair (line art and body) and silhouettes (the kill feed) and the shield bar quad join the
  // preload set (the quad preloads with every build: the bar shows whenever the player has
  // shield samples, damage events or not).
  // The damage-type glyphs, frames 1-6, preload too: the pickup prompt's boxed tiles and the name
  // tag chip's unboxed glyphs.
  const damageGlyphs = [1, 2, 3, 4, 5, 6].flatMap((f) => [`/static/weapons-assets/halo_infinite/jeu/dmgtile-0${f}.png`, `/static/weapons-assets/halo_infinite/jeu/dmgglyph-0${f}.png`])
  expect(requested.sort()).toEqual([SHIELD_QUAD_URL, SHIELD_GLOW_URL, SHIELD_BURST_URL, HEALTH_BAR_URL, '/equip.png', '/grenade.png', '/jeu/hudline-01.png', '/jeu/hudline-02.png', '/jeu/hudbody-01.png', '/jeu/hudbody-02.png', '/jeu/hudfill-01.png', '/jeu/hudfill-02.png', '/jeu/silhouette-01.png', '/jeu/silhouette-02.png', '/missing.png', '/weapon.png', ...damageGlyphs].sort())
  // The icons per frame: the kill feed's, the away weapon, the grenade box and the in-hand weapon
  // (its fill, its body, then its line art), over two frames.
  const draws = named('drawImage')
  expect(draws).toHaveLength(14)
  // The equipment icon is actually PAINTED (not only preloaded): the tinted canvas of
  // /equip.png goes through drawImage, one pass per frame.
  expect(draws.some((args) => (args[0] as { src?: string })?.src === '/equip.png')).toBe(true)
  // Each slot's backdrop and frame come from the slot screen (`compositeSlotBackdrop`), which this
  // HUD set does not serve: no rect is filled and no rule is stroked for them.
  const size = hudEmPx(540)
  const boxHeight = size * 1.06
  expect(rects.filter((r) => Math.abs(r.h - boxHeight) < 0.001)).toHaveLength(0)
  expect(named('strokeRect').some(([, , , h]) => Math.abs((h as number) - boxHeight) < 0.001)).toBe(false)
  const segments: { x0: number; y0: number; x1: number; y1: number }[] = []
  ops.forEach((o, i) => {
    const next = ops[i + 1]
    if (o.op === 'moveTo' && next?.op === 'lineTo') segments.push({ x0: o.args![0] as number, y0: o.args![1] as number, x1: next.args![0] as number, y1: next.args![1] as number })
  })
  const uprights = segments.filter((s) => s.x0 === s.x1 && Math.abs(s.y1 - s.y0 - boxHeight) < 0.001)
  expect(uprights).toHaveLength(0)
  expect(segments.filter((s) => s.y0 === s.y1 && Math.abs(s.x1 - s.x0 - size * (1.8 + 1.67)) < 0.001)).toHaveLength(0)
  const texts = (named('fillText') as unknown[][]).map((args) => args[0])
  expect(texts).toContain('Bandit Evo')
  expect(texts).not.toContain('Bandit Evo / M392 Bandit')
  // The name tag is painted (the weapon's name under the in-hand row), at full opacity here.
  expect(texts).toContain('RIFLE')
  // The name tag sits on a dark plate: a fillRect behind the letters, painted BEFORE the tag's
  // fillText, at the tag's opacity.
  readHudMock.current = { ...MOCK_HUD, nameTag: { text: 'RIFLE', opacity: 0.4 } }
  paint(ctx, { width: 960, height: 540 }, 2)
  // The plate is black at the game's 0.4 (`NAME_TAG.plateOpacity`), times the tag's opacity.
  const plate = rects.find((r) => Math.abs(r.alpha - 0.4 * 0.4) < 1e-9 && Math.abs(r.h - (1 + 2 * 0.2) * size * 0.43) < 0.001)
  expect(plate).toBeDefined()
  const plateOp = ops.findIndex((o) => o.rect === plate)
  const tagOp = ops.findIndex((o, i) => i > plateOp && o.op === 'fillText' && o.args?.[0] === 'RIFLE')
  expect(tagOp).toBeGreaterThan(plateOp)
})

it('the weapon corner is laid out in the live HUD\'s em, as the same share of the height as in the live view', async () => {
  class FakeImage {
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    set src(_url: string) { queueMicrotask(() => this.onload?.()) }
  }
  vi.stubGlobal('Image', FakeImage)
  readHudMock.current = MOCK_HUD
  const doc = testReplayDoc({ weaponLabels: { a: { en: 'Rifle', fr: 'Rifle', img: '/jeu/contour-01.png' } }, grenadeLabels: [{ en: 'Frag', fr: 'Frag', img: '/grenade.png' }] })
  // The magazine count's font (`HUD_CORNER.magEm` of the em) in a 1080-row frame exported from a
  // view `live` CSS px tall.
  const magFont = async (live: number | null) => {
    const paint = await createExportHud(doc, 'a', [], null, null, 'en', { liveViewHeight: live })
    const { ctx, ops } = recordingCtx()
    paint(ctx, { width: 1920, height: 1080 }, 0)
    return ops.find((o) => o.op === 'fillText' && o.args?.[0] === '12')?.font ?? ''
  }
  const px = (font: string) => Number(/^\d+ ([\d.]+)px/.exec(font)?.[1])
  // A 1080-row frame from a 1080 CSS px view: the live HUD's own em (`clamp(19px, 7.7px + 2.87cqh, 39px)`).
  expect(px(await magFont(1080))).toBeCloseTo(hudEmPx(1080) * 0.7, 6)
  expect(px(await magFont(null))).toBeCloseTo(hudEmPx(1080) * 0.7, 6)
  // A taller view (1250 CSS px) stops the live em at 39 px, 3.12% of its height: the export keeps that
  // share (the frame's own 38.7 px, 3.58% of 1080, drew the corner about 15% larger).
  expect(px(await magFont(1250))).toBeCloseTo(39 * (1080 / 1250) * 0.7, 6)
  // The rows stand where the live column puts them (`hudCornerRows`): the ammo row's two rules and
  // its count at a 1080 view and frame.
  const paint = await createExportHud(doc, 'a', [], null, null, 'en', { liveViewHeight: 1080 })
  const { ctx, ops } = recordingCtx()
  paint(ctx, { width: 1920, height: 1080 }, 0)
  const rows = hudCornerRows(1080, hudEmPx(1080), 1, { mag: true, reserve: true, weapon: true })
  expect(ops.find((o) => o.op === 'fillText' && o.args?.[0] === '12')?.args?.[2]).toBeCloseTo(rows.ammoCenter, 6)
  const ruleYs = ops.filter((o) => o.op === 'moveTo').map((o) => o.args?.[1] as number)
  expect(ruleYs.some((y) => Math.abs(y - rows.upperRule) < 1e-6)).toBe(true)
  expect(ruleYs.some((y) => Math.abs(y - rows.lowerRule) < 1e-6)).toBe(true)
})

it('the kill feed paints in the live feed\'s text and row layout', async () => {
  class FakeImage {
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    set src(_url: string) { queueMicrotask(() => this.onload?.()) }
  }
  vi.stubGlobal('Image', FakeImage)
  readHudMock.current = MOCK_HUD
  const paint = await createExportHud(testReplayDoc(), 'a', [], null, null, 'en', { liveViewHeight: 1080 })
  const { ctx, ops } = recordingCtx()
  paint(ctx, { width: 1920, height: 1080 }, 0)
  const text = killFeedText(1080)
  const rowHeight = killFeedRowHeight(text.px)
  const victims = ops.filter((o) => o.op === 'fillText' && o.args?.[0] === 'Bravo')
  expect(victims).toHaveLength(2)
  victims.forEach((o, i) => {
    expect(o.font).toBe(text.font)
    expect(o.args?.[2]).toBeCloseTo(killFeedRowTop(1080, text.px, i) + rowHeight / 2, 6)
  })
})

it('a grenade type with no image draws its name as text, no box icon', async () => {
  class FakeImage {
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    set src(_url: string) {
      queueMicrotask(() => this.onload?.())
    }
  }
  vi.stubGlobal('Image', FakeImage)
  const doc = testReplayDoc({ weaponLabels: { a: { en: 'Rifle', fr: 'Rifle', img: '/jeu/contour-01.png' } }, grenadeLabels: [{ en: 'Frag', fr: 'Frag', img: '/grenade.png' }] })
  // The mocked HUD swaps in a grenade rank the labels have no image for, no equipment.
  readHudMock.current = { ...MOCK_HUD, grenade: { rank: 1, name: 'rank 1', count: 2 }, equipment: null }
  const paint = await createExportHud(doc, 'a', [{ weaponImageUrl: '/weapon.png' }] as ReplayKill[], null, null, 'en')
  const { ctx, named } = recordingCtx()
  paint(ctx, { width: 960, height: 540 }, 0)
  // That grenade has no image of its own: its box carries its name as text.
  expect((named('fillText') as unknown[][]).some((args) => args[0] === 'rank 1')).toBe(true)
  // No equipment carried: nothing equipment-shaped is painted.
  expect(named('drawImage').some((args) => (args[0] as { src?: string })?.src === '/equip.png')).toBe(false)
})
