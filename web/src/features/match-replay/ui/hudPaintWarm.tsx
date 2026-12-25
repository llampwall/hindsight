// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * hudPaintWarm.tsx — EVERY KIND OF HUD ELEMENT THE FILM CAN ADD, PAINTED ONCE DURING THE LOAD.
 *
 * The page's first raster of a new kind of draw (a text run in a new font and size, a shadow, a
 * mask, a blend mode, a gradient) has the GPU process build its pipelines (Skia Graphite on Dawn),
 * and WebGL waits behind it: the 0.7 to 2.8 s freezes of the first minute whose records say
 * "page paint". Each line of `HUD_PAINT_KINDS` names one kind and builds a sample of it with the
 * HUD's own code: the real React component with sample props, or the real broadcast.css classes in
 * the ancestor chain their rules need. The samples go on the load's warm stage with the marker
 * looks (`hudWarmStage3d`: under the pre-game page, which is drawn just short of opaque, so they
 * raster) from the warm-up until ready.
 *
 * Adding a kind is one line in `HUD_PAINT_KINDS`.
 *
 * Every element of every sample is noted as warmed (`hudPaintKinds.noteWarmed`); the freeze watch
 * names the added elements whose kind no sample painted (`unwarmedKinds`).
 */
import type { ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'

import { MARK_KINDS, markGlyphClass } from '@/screens/markStyles'
import { REPLAY_TEXT, type ReplayLocale } from '../i18n/i18n'
import type { KillPopup } from '../model/hud3d_logic'
import type { MedalEvent, ReplayKill } from '../model/killFeedLogic'
import { decodeImages } from '../scene3d/hudWarmStage3d'
import { roundTransitions } from '../model/roundsLogic'
import { scoreTimelineOf } from '@/lib/replay/scoreTimeline'
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'
import { ReplayRoundBreakOverlay } from './ReplayRoundBreakOverlay'
import { ReplayScoreboardOverlay } from './ReplayScoreboardOverlay'
import { readReplayScoreboard } from '../model/replayScoreboardLogic'
import type { MatchScoreboardRow } from '@/lib/api/types'
import { ScoreBar3d } from './ScoreBar3d'
import { PROBE_READOUT_CLASS, VIEW_GRIP_CLASS } from './probeChrome'
import { SKIP_INTRO_CLASS } from '@/screens/introChrome'
import { ensureHudFonts } from './hudFonts'
import type { Nameplate } from '../model/nameplates'
import { NameplateCard } from './FollowedNameplate3d'
import { noteWarmed } from './hudPaintKinds'
import { MedalBadges } from './MedalBadges'
import { ReplayHudFeed3d } from './ReplayHudFeed3d'
import { pingsOf, type PingFeedRow } from '../model/replayPings'
import { ensurePingGlyph } from '../model/pingFeedLine'
import { ReplayKillPopup3d } from './ReplayKillPopup3d'

const LOCALE: ReplayLocale = 'en'

/** A sample medal with no art (its text form); a match's medal art is decoded by the scrub bar's lane. */
const SAMPLE_MEDAL: MedalEvent = { tMs: 0, xuid: '0', gamertag: 'Player', name: 'Double Kill', label: 'Double Kill', description: '', imageUrl: '' }
const SAMPLE_KILL = { replayMs: 0, tMs: 0, xuid: '1', victimXuid: '2', victimGamertag: 'Player', weaponImageUrl: '', weaponTinted: false, weaponLabel: '', medals: [SAMPLE_MEDAL] }
const SAMPLE_POPUP = { kill: SAMPLE_KILL, opacity: 1, ageMs: 100, victimAlly: false } as unknown as KillPopup
type FeedRows = Parameters<typeof ReplayHudFeed3d>[0]['fil']
const SAMPLE_FEED = [
  { kill: SAMPLE_KILL, opacity: 1, mine: true, killer: true, victim: false },
  { kill: SAMPLE_KILL, opacity: 1, mine: false, killer: false, victim: true },
] as unknown as FeedRows

/** el builds an element with `className`, inline `style` and children. */
function el(tag: string, className = '', style = '', ...children: (Node | string)[]): HTMLElement {
  const e = document.createElement(tag)
  if (className) e.className = className
  if (style) e.style.cssText = style
  e.append(...children)
  return e
}

/** view: a full-view frame (the stage is a size container, so `fixed` resolves to it), as the HUD root lays its children out. */
const view = (...children: Node[]) => el('div', '', 'position:fixed;inset:0;pointer-events:none;', ...children)

/** react: `node` rendered now by React into a full-view frame. */
function react(node: ReactNode): HTMLElement {
  const frame = view()
  const root = createRoot(frame)
  flushSync(() => root.render(node))
  return frame
}

/** lane: the scrub bar's lane chain (`.bc-tl > .bc-tl-lane > .bc-tl-row`), sized as on the player, holding `children`. */
const lane = (...children: Node[]) => el('div', '', 'position:fixed;left:10%;right:10%;bottom:8%;height:84px;',
  el('div', 'bc-tl', 'height:100%;', el('div', 'bc-tl-lane', 'grid-column:3;grid-row:2;', el('div', 'bc-tl-row', '', ...children))))

/** mark: a lane mark (`ScrubBar`'s `Mark`) carrying `art`. */
const mark = (left: number, extra: string, ...art: Node[]) => el('button', `bc-scrub-mark bc-lane-mark${extra}`, `left:${left}%;top:2px;bottom:3px;`, ...art)

/** What the open match will show, for the kinds that draw its own images. */
export interface HudPaintSources {
  kills: readonly ReplayKill[]
  doc?: ReplayDocumentReady | null
  /** The match's scoreboard rows and the in-game team colors, as the held scoreboard reads them. */
  scoreboard?: { sheet: ReadonlyArray<MatchScoreboardRow>; colorOfXuid: (xuid: string) => string | null }
}

/** The scoreboard at the film's last frame (every counter the match reaches), as `MatchViewScreen` reads it; null without a doc or a score timeline. */
const scoreboardSample = (s: HudPaintSources) => {
  if (!s.doc) return null
  const sheet = s.scoreboard?.sheet ?? []
  const reading = readReplayScoreboard(s.doc, sheet, Math.max(0, s.doc.frameCount - 1))
  return reading ? react(<ReplayScoreboardOverlay reading={reading} sheet={sheet} followedXuid={s.doc.roster[0]?.xuid ?? null} teamColorOfXuid={s.scoreboard?.colorOfXuid} />) : null
}

/** The score bar as the HUD draws it, both sides and the clock (its canvases paint in its own effects). */
const SCORE_SIDES = { left: { team: 'team-ally', teamId: 0, score: 12, part: 0.24 }, right: { team: 'team-enemy', teamId: 1, score: 9, part: 0.18 } } as const

/** The film's first round end, at its own frame, for the round break overlay; null when the film has none. */
const firstRoundBreak = (s: HudPaintSources) => {
  if (!s.doc) return null
  const t = roundTransitions(scoreTimelineOf(s.doc))[0]
  return t ? { doc: s.doc, frame: t.frame } : null
}

/** firstKillWithIcon / firstMedalArt: the film's first weapon icon and first medal art, as the HUD gets them. */
const firstKillWithIcon = (s: HudPaintSources) => s.kills.find((k) => k.weaponImageUrl)
const firstMedalArt = (s: HudPaintSources) => {
  for (const k of s.kills) for (const m of k.medals ?? []) if (m.imageUrl) return { kill: k, medal: m }
  return undefined
}
/** A one-pixel clear PNG: the sample nameplate's card and emblem (the match's own are fetched with its plates). */
const BLANK_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
/** A sample nameplate, gamertag and service tag in the plate's text faces. */
const SAMPLE_PLATE: Nameplate = { gamertag: 'Player', serviceTag: 'TAG', textColor: '#ffffff', image: BLANK_PNG, emblem: BLANK_PNG }
/** Two sample ping lines: the followed player's own ("1") and a teammate's. */
const SAMPLE_PINGS: readonly PingFeedRow[] = [
  { ping: { ms: 0, pinger: 0, xuid: '1', enemies: 1, location: null } as unknown as PingFeedRow['ping'], opacity: 1 },
  { ping: { ms: 1, pinger: 1, xuid: '2', enemies: 1, location: null } as unknown as PingFeedRow['ping'], opacity: 1 },
]
const feedRow = (kill: ReplayKill) => [{ kill, opacity: 1, mine: true, killer: true, victim: false }] as unknown as FeedRows
const popupOf = (kill: ReplayKill) => ({ kill, opacity: 1, ageMs: 100, victimAlly: false }) as KillPopup

export interface HudPaintKind {
  /** The kind's name, as an unwarmed record would say it. */
  kind: string
  /** The sample, or null when the match has nothing of this kind to show. */
  sample: (sources: HudPaintSources) => HTMLElement | null
}

/** Every HUD kind the film can add after ready. One line each. */
export const HUD_PAINT_KINDS: readonly HudPaintKind[] = [
  { kind: 'kill-feed-weapon-icon', sample: (s) => { const k = firstKillWithIcon(s); return k ? react(<ReplayHudFeed3d fil={feedRow(k)} locale={LOCALE} />) : null } },
  { kind: 'medal-feed-art', sample: (s) => { const a = firstMedalArt(s); return a ? react(<ReplayKillPopup3d popups={[popupOf({ ...a.kill, medals: [a.medal] })]} locale={LOCALE} />) : null } },
  { kind: 'medal-badge-art', sample: (s) => { const a = firstMedalArt(s); return a ? react(<MedalBadges medals={[a.medal]} />) : null } },
  { kind: 'lane-medal-art', sample: (s) => { const a = firstMedalArt(s); return a ? lane(mark(50, '', el('i', 'bc-lane-art', `width:var(--bc-lane-glyph, 14px);height:var(--bc-lane-glyph, 14px);background-image:url("${a.medal.imageUrl}");background-size:100% 100%;background-repeat:no-repeat;`))) : null } },
  { kind: 'skip-intro', sample: () => view(el('button', SKIP_INTRO_CLASS, '', 'Skip intro')) },
  { kind: 'scoreboard', sample: scoreboardSample },
  { kind: 'score-bar', sample: () => react(<ScoreBar3d left={SCORE_SIDES.left} right={SCORE_SIDES.right} clock="9:41" label={REPLAY_TEXT[LOCALE].scoreBannerLabel} clockLabel={REPLAY_TEXT[LOCALE].scoreBannerClock} />) },
  { kind: 'probe-readout', sample: () => view(el('button', PROBE_READOUT_CLASS, '', 'surface 12.3 4.5 6.7')) },
  { kind: 'view-grip-readout', sample: () => view(el('div', VIEW_GRIP_CLASS, '', 'view 12.3 4.5 6.7')) },
  { kind: 'round-break', sample: (s) => { const r = firstRoundBreak(s); return r ? react(<ReplayRoundBreakOverlay doc={r.doc} frame={r.frame} locale={LOCALE} />) : null } },
  { kind: 'kill-feed-row', sample: () => react(<ReplayHudFeed3d fil={SAMPLE_FEED} locale={LOCALE} />) },
  // A ping line of the followed player (blue plate, edge mark) and of a teammate, with the game's glyph mask.
  { kind: 'ping-feed-row', sample: (s) => (s.doc && pingsOf(s.doc).length > 0 ? react(<ReplayHudFeed3d fil={[]} pings={SAMPLE_PINGS} followedXuid="1" locale={LOCALE} />) : null) },
  { kind: 'kill-popup', sample: () => react(<ReplayKillPopup3d popups={[SAMPLE_POPUP]} combo={{ total: 100, opacity: 1 }} locale={LOCALE} />) },
  { kind: 'medal-badge', sample: () => react(<MedalBadges medals={[SAMPLE_MEDAL]} />) },
  { kind: 'lane-marks', sample: () => lane(...MARK_KINDS.map((k, i) => mark((i + 0.5) * (100 / MARK_KINDS.length), k === 'death' ? ' bc-lane-mark-death' : '', el('i', `bc-mark-glyph ${markGlyphClass(k)}`)))) },
  { kind: 'lane-mark-many', sample: () => lane(mark(50, ' bc-scrub-many', el('i', `bc-mark-glyph ${markGlyphClass('kill')}`), el('i', `bc-mark-glyph ${markGlyphClass('medal')}`))) },
  { kind: 'scrub-glide', sample: () => lane(el('div', 'bc-scrub-ghost', 'left:40%;'), el('div', 'bc-scrub-rate', 'left:50%;', '16x ▶▶ ◀◀')) },
  { kind: 'lane-dead-span', sample: () => lane(el('i', 'bc-tl-dead', 'left:20%;width:10%;')) },
  { kind: 'lane-plate-kd', sample: () => el('div', '', 'position:fixed;left:10%;bottom:8%;width:232px;', el('div', 'bc-tl', '', el('div', 'bc-tl-plate', '', el('div', 'bc-tl-plate-foot', '', el('span', 'bc-tl-plate-team', '', 'Team'), el('span', 'bc-tl-plate-kd', '', '10 / 4 / 2'))))) },
  { kind: 'marks-pop', sample: () => el('div', 'bc-tl', 'position:fixed;right:10%;bottom:20%;', el('div', 'bc-marks-pop', '', ...MARK_KINDS.slice(0, 4).map((k) => el('div', 'bc-marks-row', '', el('i', `bc-mark-glyph ${markGlyphClass(k)}`), k)))) },
  { kind: 'countdown', sample: () => el('div', 'bc-count', 'position:fixed;left:40%;top:30%;', '3') },
  { kind: 'nameplate', sample: () => react(<NameplateCard plate={SAMPLE_PLATE} card={null} emblemSrc={BLANK_PNG} atTop={false} />) },
]

/**
 * hudPaintSamples: one sample per registered kind (a kind whose sample throws is skipped), built
 * once the HUD fonts are in so their glyphs raster in the HUD's own faces; each is marked
 * `data-it3d-paint-kind` and noted as warmed. A kind the match has nothing for (null) is skipped.
 * It resolves once every image the samples draw (each `<img>`, each inline `url(...)` of a mask or
 * a background) is decoded, so their first raster samples the bitmap. Never rejects.
 */
export async function hudPaintSamples(sources: HudPaintSources = { kills: [] }, kinds: readonly HudPaintKind[] = HUD_PAINT_KINDS): Promise<HTMLElement[]> {
  if (typeof document === 'undefined') return []
  await ensureHudFonts().catch(() => undefined)
  // The ping lines' glyph URL, so the ping sample carries its mask (`model/pingFeedLine`).
  await ensurePingGlyph().catch(() => null)
  const out: HTMLElement[] = []
  for (const k of kinds) {
    try {
      const s = k.sample(sources)
      if (!s) continue
      s.dataset.it3dPaintKind = k.kind
      out.push(s)
    } catch {
      // A sample is a warm-up: the load goes on without it.
    }
  }
  try { await decodeSampleImages(out) } catch { /* no decoder here: the samples still paint */ }
  noteWarmed(out)
  return out
}

/** sampleImageUrls: every image URL the samples draw: `<img>` sources and inline `url("...")`s. */
export function sampleImageUrls(samples: readonly HTMLElement[]): string[] {
  const urls: string[] = []
  for (const s of samples) {
    for (const e of [s, ...s.querySelectorAll('*')]) {
      const src = e instanceof HTMLImageElement ? e.getAttribute('src') : null
      if (src) urls.push(src)
      for (const m of (e.getAttribute('style') ?? '').matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) urls.push(m[1])
    }
  }
  return [...new Set(urls)]
}

/** decodeSampleImages: the samples' own `<img>`s decoded, and every inline image URL (`decodeImages`); failures ignored. */
async function decodeSampleImages(samples: readonly HTMLElement[]): Promise<void> {
  const imgs = samples.flatMap((s) => [...s.querySelectorAll('img')])
  for (const img of imgs) img.loading = 'eager'
  const all = Promise.all([...imgs.map((img) => img.decode().catch(() => undefined)), decodeImages(sampleImageUrls(samples))]).catch(() => undefined)
  // Bounded: an image that never answers must not keep the samples off the stage.
  await Promise.race([all, new Promise((resolve) => setTimeout(resolve, DECODE_WAIT_MS))])
}

/** How long the samples wait for their images to decode. */
const DECODE_WAIT_MS = 5000
