// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * grenadeGruntSound.ts — the thrower's grunt on each grenade throw, drawn from the game's own
 * recordings.
 *
 * THE GAME: the voice line `grenadethrow` fires at frame 0 of the third-person `throw_grenade`
 * animation. Each of the 8 multiplayer Spartan voices has its own event with 5 to 7 takes (47 in
 * all) and one is drawn per throw (Library sound audit, i08-sound-audit.md item 2, CONFIRMED).
 * The grunt is the voice event alone: the game's throw has no grunt of its own.
 *
 * THE SHIPPED THROW FILES (`throw_frag`/`throw_plasma`/`throw_dynamo`/`throw_spike`) are gone
 * (2026-12-07): the universal rig clip `any/any/any/any/throw_grenade` is the same for all four
 * grenade types and no grenade `proj` tag carries its own throw sound field (CONFIRMED, `libtool
 * tag <proj> -grep sound`), so the throw is ONE game gesture made of the clip's own sound events —
 * this grunt plus the armor foley below. Without the extraction, a throw is silent: there is no
 * fallback file any more.
 *
 * THE PICK IS DETERMINISTIC (seeded from the thrower and the grenade's id and frame), so a seek
 * or a replay plays the same take, and a player never hears the same take twice in a row when the
 * voice has more than one.
 *
 * THE VOICE: the film and the viewer's player data name no Spartan voice, so each player gets one
 * of the extracted voices from a hash of his xuid, the same for the whole match. INFERRED: the
 * game's real per-player voice choice is not read.
 */
import { serverUrl } from '@/lib/api/client'
import { useEffect, useState } from 'react'

import { frameToMs, trackWindow } from '../../../lib/replay/replayLogic'
import type { ReplayDocumentReady } from '../../../lib/replay/replayNormalize'
import { buildLivesBySlot, lifeOfSlotAt } from '../model/livesPosition'
import { falloffOf, layersOf, type FootstepManifest } from './footstepManifest'
import { isKnownGrenadeRank } from './grenadeSound'
import { busPathDb } from './masterBus'
import type { ReplaySoundEvent } from './replaySoundVariants'

/** Where the sound route serves the event sounds' manifest (`internal/eventsounds`). */
export const eventSoundManifestUrl = (): string => serverUrl('/static/sounds/halo_infinite/events.json')

/** The stem prefix of a voice's takes: `grenadethrow_spartan01`, `grenadethrow_spartan01_v2` ... */
const GRUNT_STEM = /^grenadethrow_spartan(\d\d)(?:_v(\d+))?$/

/**
 * The grunt's own cut, in world units: every Spartan `grenadethrow` snd! carries 20 at +0x1c
 * (Library sound catalog, `maxRadius`).
 */
export const GRUNT_MAX_RADIUS = 20

/**
 * gruntVoicesOf — the extracted grunt takes, one list per voice (voice order, take order), from
 * the event sounds' manifest. Voices with no take are left out; `null` when there is none.
 */
export function gruntVoicesOf(raw: unknown): string[][] | null {
  const sounds = (raw as { sounds?: unknown } | null)?.sounds
  if (!sounds || typeof sounds !== 'object') return null
  const byVoice = new Map<number, { stem: string; n: number }[]>()
  for (const stem of Object.keys(sounds)) {
    const m = GRUNT_STEM.exec(stem)
    if (!m) continue
    const voice = Number(m[1])
    const list = byVoice.get(voice) ?? []
    list.push({ stem, n: m[2] ? Number(m[2]) : 1 })
    byVoice.set(voice, list)
  }
  const voices = [...byVoice.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, takes]) => takes.sort((a, b) => a.n - b.n).map((t) => t.stem))
  return voices.length > 0 ? voices : null
}

/** FNV-1a over a string: a stable 32-bit hash for the seeds below. */
export function hash32(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** voiceIndexOf — the voice a player keeps for the whole match (INFERRED, see the file header). */
export function voiceIndexOf(xuid: string, voiceCount: number): number {
  return voiceCount > 0 ? hash32(`voice:${xuid}`) % voiceCount : 0
}

/**
 * pickTake — the take of one throw among `count`, from `seed`, never `previous` when there is
 * more than one take.
 */
export function pickTake(count: number, seed: number, previous: number | undefined): number {
  if (count <= 1) return 0
  const i = seed % count
  if (i !== previous) return i
  return (i + 1 + ((seed >>> 8) % (count - 1))) % count
}

/**
 * The frame of the third-person `throw_grenade` animation (set 000033ce) where the grenade leaves
 * the hand: 16. The `grenadethrow` voice line fires at its frame 0 (Library sound audit,
 * i08-sound-audit.md item 2, CONFIRMED).
 */
export const THROW_GRENADE_RELEASE_FRAME = 16

/** The animation's frame rate: 30 fps. */
export const THROW_GRENADE_ANIMATION_FPS = 30

/**
 * How long before the release the grunt starts: frame 16 at 30 fps, 533 ms. The FALLBACK for a
 * throw the film gives no `throwStart` action for: the throw is placed this long before the frame
 * the grenade appears. INFERRED: that the film's grenade appears at the release frame.
 */
export const GRUNT_LEAD_MS = Math.round((THROW_GRENADE_RELEASE_FRAME / THROW_GRENADE_ANIMATION_FPS) * 1000)

/**
 * gruntMs — the grunt's start for a grenade appearing at `appearMs`: `GRUNT_LEAD_MS` earlier, never
 * before the film's start (0) nor before `floorMs` (the thrower's spawn, when known).
 */
export function gruntMs(appearMs: number, floorMs = 0): number {
  return Math.max(0, floorMs, appearMs - GRUNT_LEAD_MS)
}

/** One grenade throw: the grenade, its thrower, and the moment the throw animation starts. */
export interface GrenadeThrow {
  g: ReplayDocumentReady['grenades'][number]
  xuid: string | undefined
  /** The thrower's key for the voice and the no-repeat rule: his xuid, else his slot. */
  who: string
  /** Frame 0 of `throw_grenade`, in ms on the replay clock. */
  startMs: number
}

/**
 * grenadeThrows — every grenade throw of a known type, in film order, with the start of its
 * throw animation: the film's own `throwStart` action (`biped_throw_initiate`, film-decoder
 * grammar_actions.go) of the same slot, the latest one at or before the grenade's frame and after
 * that slot's previous grenade (Library sound audit, movement wiring sheet: the grunt fires on
 * the throw action). A throw with no such action falls back to `gruntMs`, never before the film's
 * start or the thrower's spawn.
 */
export function grenadeThrows(doc: ReplayDocumentReady): GrenadeThrow[] {
  const lives = buildLivesBySlot(doc.tracks)
  const startsBySlot = new Map<number, { t: number; ms: number }[]>()
  for (const a of doc.actions ?? []) {
    if (a.kind !== 'throwStart') continue
    const list = startsBySlot.get(a.slot) ?? []
    list.push({ t: a.t, ms: a.ms })
    startsBySlot.set(a.slot, list)
  }
  const lastGrenadeT = new Map<number, number>()
  const out: GrenadeThrow[] = []
  const throws = doc.grenades
    .filter((g) => isKnownGrenadeRank(g.rank))
    .slice()
    .sort((a, b) => a.t - b.t || a.i - b.i)
  for (const g of throws) {
    const life = lifeOfSlotAt(lives, g.slot, g.t)
    const xuid = life?.xuid
    const after = lastGrenadeT.get(g.slot) ?? -Infinity
    lastGrenadeT.set(g.slot, g.t)
    let action: { t: number; ms: number } | undefined
    for (const a of startsBySlot.get(g.slot) ?? []) {
      if (a.t <= g.t && a.t > after && (!action || a.t > action.t)) action = a
    }
    const startMs = action
      ? action.ms
      : gruntMs(frameToMs(g.t, doc), life ? frameToMs(trackWindow(life).start, doc) : 0)
    out.push({ g, xuid, who: xuid ?? `slot:${g.slot}`, startMs })
  }
  return out
}

/** The place of a throw's sound: none for the followed player's own throw. */
function placeOfThrow(t: GrenadeThrow, followed: string | null): { x: number; y: number } | undefined {
  return followed !== null && t.xuid === followed ? undefined : { x: t.g.x, y: t.g.y }
}

/**
 * throwGruntEvents — one grunt per grenade throw of a known type, at the start of its throw
 * (`grenadeThrows`), at the place the shipped throw sound uses (`grenadeSoundEvents`): the
 * followed player's own grunt has no place. A throw whose thrower is not known gets a voice from
 * its slot. The pick is seeded from the grenade's own id and frame, never the shifted time. A
 * seek between the grunt's start and the release treats it like any other sound whose start is
 * behind the seek.
 */
export function throwGruntEvents(
  doc: ReplayDocumentReady,
  voices: readonly (readonly string[])[],
  followed: string | null = null,
  throws: readonly GrenadeThrow[] = grenadeThrows(doc),
): ReplaySoundEvent[] {
  if (voices.length === 0) return []
  const previous = new Map<string, number>()
  const out: ReplaySoundEvent[] = []
  for (const t of throws) {
    const { g, who } = t
    const takes = voices[voiceIndexOf(who, voices.length)]
    if (!takes || takes.length === 0) continue
    const pick = pickTake(takes.length, hash32(`${who}:${g.i}:${g.t}`), previous.get(who))
    previous.set(who, pick)
    const at = placeOfThrow(t, followed)
    const ev: ReplaySoundEvent = { ms: t.startMs, stem: takes[pick], maxRadius: GRUNT_MAX_RADIUS }
    out.push(at ? { ...ev, at } : ev)
  }
  return out
}

/**
 * The throw's armor foley: the movement manifest's entry (`internal/footstepsounds/tags.go`) and
 * the `throw_grenade` frame that posts it (Library sound audit, movement wiring sheet: frames 0,
 * 0, 3 and 18 of set 000033ce at 30 fps).
 */
export const THROW_FOLEY: ReadonlyArray<{ name: string; frame: number }> = [
  { name: 'throw_foley_f0a', frame: 0 },
  { name: 'throw_foley_f0b', frame: 0 },
  { name: 'throw_foley_f3', frame: 3 },
  { name: 'throw_foley_f18', frame: 18 },
]

/**
 * throwFoleyEvents — each throw's armor foley at its frames after the throw's start, one take per
 * layer, drawn with the grunt's seeded pick (the grenade's id and frame, never the same take
 * twice in a row for one player). Entries the install did not give stay silent.
 *
 * THE LEVEL IS THE GAME'S, AS FOR A FOOT STEP (`footstepReplayEvents`): each take plays at its
 * authored volume plus its bus path's difference (`gainDb + busPathDb(busDb)`). Each of the four
 * foley tags has two events: "SFX Event Name", the world's (another player's throw, placed, with
 * its falloff), and "SFX Player Event Name", the thrower's own (`movementFirstPerson`), which the
 * followed player hears. The two are authored far apart (`libtool sound 272a6f97 82b74e9c
 * 7e6bcc03 42c713a2`, totals at the master): f0b +11 against -13 dB, f0a -15 against -25, f3 -11
 * against -19, f18 -20 against -32. Before 2026-12-07 every take played at its file's level and
 * the followed player heard the world's takes, about 20 dB over the game's own throw (Jordan,
 * against a real-game recording).
 */
export function throwFoleyEvents(
  doc: ReplayDocumentReady,
  manifest: FootstepManifest,
  followed: string | null = null,
  throws: readonly GrenadeThrow[] = grenadeThrows(doc),
): ReplaySoundEvent[] {
  const sounds = THROW_FOLEY.map((f) => ({
    ...f,
    layers: layersOf(manifest.movement[f.name]),
    own: layersOf(manifest.movementFirstPerson?.[f.name]),
  }))
  if (sounds.every((s) => !s.layers && !s.own)) return []
  const previous = new Map<string, number>()
  const out: ReplaySoundEvent[] = []
  for (const t of throws) {
    const { g, who } = t
    const at = placeOfThrow(t, followed)
    for (const s of sounds) {
      // The followed player's own throw plays the game's first-person event where it was extracted.
      const layers = (at ? null : s.own) ?? s.layers
      layers?.forEach((layer, li) => {
        const key = `${who}:${s.name}:${li}`
        const pick = pickTake(layer.length, hash32(`${who}:${g.i}:${g.t}:${s.name}:${li}`), previous.get(key))
        previous.set(key, pick)
        const take = layer[pick]
        const ev: ReplaySoundEvent = {
          ms: t.startMs + (s.frame * 1000) / THROW_GRENADE_ANIMATION_FPS + take.startMs,
          stem: take.stem,
          gainDb: (take.gainDb ?? 0) + busPathDb(take.busDb),
          footstep: true,
          ...(take.bus ? { bus: take.bus } : {}),
        }
        if (take.reverbDb !== undefined) ev.reverbDb = take.reverbDb
        const falloff = at ? falloffOf(manifest, take) : undefined
        const maxRadius = at ? manifest.movement[s.name]?.maxRadius : undefined
        out.push({
          ...ev,
          ...(at ? { at } : {}),
          ...(falloff ? { falloff } : {}),
          ...(maxRadius !== undefined ? { maxRadius } : {}),
        })
      })
    }
  }
  return out
}

let voicesOnce: Promise<string[][] | null> | null = null

/** resetGruntVoicesCacheForTest — clears the per-page memo so a test's own fetch mock is read. */
export function resetGruntVoicesCacheForTest(): void {
  voicesOnce = null
}

/** loadGruntVoicesOnce — the manifest read once per page; `null` when nothing was extracted. */
export function loadGruntVoicesOnce(fetchFn: typeof fetch | undefined = globalThis.fetch): Promise<string[][] | null> {
  voicesOnce ??= (async () => {
    if (typeof fetchFn !== 'function') return null
    try {
      const res = await fetchFn(eventSoundManifestUrl())
      return res.ok ? gruntVoicesOf(await res.json()) : null
    } catch {
      return null
    }
  })()
  return voicesOnce
}

/** useGruntVoices — the extracted grunt voices once the sound is on; `null` until then or without them. */
export function useGruntVoices(on: boolean): string[][] | null {
  const [voices, setVoices] = useState<string[][] | null>(null)
  useEffect(() => {
    if (!on) return
    let live = true
    void loadGruntVoicesOnce().then((v) => {
      if (live) setVoices(v)
    })
    return () => {
      live = false
    }
  }, [on])
  return voices
}
