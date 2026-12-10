// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * layeredSound.ts — LAYERED GESTURES: a stem the install extracts as more than one game media
 * (`internal/eventsounds`, ManifestVersion 5), each at its own bank-authored volume and start
 * offset inside the gesture, read from the event sounds' manifest (`events.json`) once.
 *
 * ONE SEAM, SHARED BY EVERY CALLER: this file only turns the manifest into
 * `stem -> its layers' URL/offset/gain`; the player (`useReplaySound.ts`) is the one place that
 * schedules them — one `play()` per layer at base-when plus its offset, instead of fetching
 * `<stem>.ogg` — the same idea `gameShotSound.ts` and `shieldSoundPlayer.ts` apply to shots and
 * shield alarms, reused here for a general stem rather than one feature's own event.
 *
 * A STEM NOT IN THE MANIFEST, OR WITHOUT LAYERS, HAS NONE: the caller falls back to its ordinary
 * single-file play, exactly as before this mechanism existed.
 *
 * A LAYER MAY BE A RANDOM CONTAINER (`internal/eventsounds`, ManifestVersion 7, `Layer.Takes`):
 * several ALTERNATIVE takes of that one layer, not several media to play at once (that is what a
 * `Media == 0` EXPANDING layer is, a separate layer per media — see build.go's own `Layer` doc).
 * `urls` carries every alternative (length 1 for an ordinary layer); `pickLayerUrl` picks one per
 * play, the same idea `replaySoundVariants.ts` applies to a plain stem's numbered takes.
 */
import { serverUrl } from '@/lib/api/client'
import { soundUrlOf } from './replayAudioMix'
import { falloffFrom, placeOf, type RawFalloff, type SoundFalloff, type SoundListener, type SoundPlacement } from './soundSpatial'
import type { ReplaySoundEvent } from './replaySound'

/** Where the sound route serves the event sounds' manifest (`internal/eventsounds`). */
export const eventSoundManifestUrl = (): string => serverUrl('/static/sounds/halo_infinite/events.json')

/** One layer of a layered stem: its alternative take URLs (one, usually — more than one only for
 * a random-container layer; `pickLayerUrl` chooses among them), its start offset within the
 * gesture (ms, 0 = first), and the bank's own authored gain (dB) for its media. */
export interface SoundLayer {
  urls: string[]
  offsetMs: number
  gainDb: number
  /** Its first take's length, ms (the manifest's `durationMs`); absent in a manifest without it. */
  durationMs?: number
  /** A part of an acoustic_space_type switch branch (`internal/eventsounds` version 19): the
   * values that select its branch and the switch's default. Absent: the layer always plays. */
  space?: { values: string[]; default: string }
  /** Its output bus id (version 20): where the game's Audio settings walk its bus chain. */
  bus?: string
  /** Its zone reverb send, dB (version 21, `zoneReverb.reverbSendOf`): present only when its chain
   * uses the game-defined aux sends. Absent: dry (the grenade blasts, whose tails are in the takes). */
  reverbDb?: number
  /** Its own distance falloff (version 23): the dry volume curve of the attenuation its chain names.
   * A blast is built from distance bands, each layer audible only in its own range. Absent: the
   * layer takes the event's own placement. */
  falloff?: SoundFalloff
  /** Its attenuation's high-pass and low-pass curves by distance (Wwise filter value 0..100): the
   * player gives the layer's voice its own biquad from them (`layerFilterValuesAt`). */
  highPass?: SoundFalloff
  lowPass?: SoundFalloff
  /** A Sound Tails layer (version 27): the `stai` entry indexes that name this tail sound. It plays
   * only when the LISTENER's acoustic space (not the blast's) maps to one of them
   * (`STAI_INDEX_OF_SPACE`; CONFIRMED, the game exe: the stai index is the listener environment's
   * `snde` +0x18 index, no remap — `useReplaySound.ts`'s `listenerSpace`). */
  tail?: { indexes: number[] }
  /** Each alternative take's own loudness normalization, dB, parallel to `urls` (events.json 28
   * `normalizeDbs`): set only when a layer's takes differ, so the manifest could not fold it into
   * `gainDb`. The take picked for a play adds its own (`pickLayerTake`). Absent: `gainDb` has it. */
  takeNormalizeDb?: number[]
}

/**
 * STAI_INDEX_OF_SPACE — an `acoustic_space_type` value (`acousticSpace.ts`) to the index of a
 * Sound Tails `stai` entry, for the LISTENER's zone (CONFIRMED, the game exe,
 * `the infinite-library repo's docs\research\sound-play-path.md`: the stai index is the
 * `snde` +0x18 "weapon environment" enum of the zone the listener is in, no remap): 0 default, 1
 * InteriorNarrow, 2 InteriorSmall, 3 InteriorMed, 4 InteriorLarge, 5 ExteriorSmall, 6 ExteriorMed,
 * 7 ExteriorLarge, 8 ExteriorHalfOpen, 9 ExteriorOpen. Entries 5 to 7 always equal entry 0 in the
 * shipped data, so exteriorsmall/exteriormed/exteriorlarge are left unmapped here (fall through to
 * 0) rather than guessed. A value without an index, or none, takes entry 0.
 */
export const STAI_INDEX_OF_SPACE: Readonly<Record<string, number>> = {
  '09c1d050': 1,
  dcfff122: 2,
  '4a695f35': 3,
  '43c34786': 4,
  '41340480': 8,
  d44dad57: 9,
}

/** staiIndexOf — the Sound Tails entry a blast plays when the LISTENER is in this acoustic space
 * (0 when none maps). */
export function staiIndexOf(value: string | null): number {
  return (value !== null ? STAI_INDEX_OF_SPACE[value] : undefined) ?? 0
}

/**
 * staiTailPlaysFor — whether a shot's Sound Tails take (`ReplaySoundEvent.stai`, its stai entry
 * indexes) plays for a LISTENER standing in this acoustic space (CONFIRMED by the Library,
 * `sound-play-path.md`: the engine indexes the stai by listener 0's environment). An event
 * without indexes is not a tail and always plays.
 */
export function staiTailPlaysFor(indexes: readonly number[] | undefined, listenerSpace: string | null): boolean {
  return !indexes || indexes.includes(staiIndexOf(listenerSpace))
}

/**
 * layerPlaceOf — a layer's placement for a listener: the event's place with the layer's OWN falloff
 * (version 23) at the listener's distance to the sound, the same placeOf the shot layers go through.
 * A gain of 0 means the layer is silent at that distance: the caller skips it, so it takes no voice.
 * A layer without a falloff keeps the event's own placement.
 */
export function layerPlaceOf(
  listener: SoundListener | null,
  event: Pick<ReplaySoundEvent, 'at' | 'falloff' | 'maxRadius'>,
  layer: Pick<SoundLayer, 'falloff'>,
): SoundPlacement | undefined {
  return placeOf(listener, layer.falloff ? { ...event, falloff: layer.falloff } : event)
}

/**
 * layerPlaysIn — whether a layer plays in an acoustic space (`acousticSpace.ts`, value null when
 * nothing names one): an unspaced layer always; a spaced one when the value selects its branch,
 * or, with no value or a value no branch of the sound lists, when the default does. INFERRED (the
 * Library's open question too): a grenade's space (for its own `space` switch layers) is its
 * detonation point's zone, not the listener's — but a `tail` layer's value is always the LISTENER's
 * space (the caller passes a different value for those; see `useReplaySound.ts`).
 */
export function layerPlaysIn(layer: SoundLayer, layers: readonly SoundLayer[], value: string | null): boolean {
  if (layer.tail) return layer.tail.indexes.includes(staiIndexOf(value))
  const sp = layer.space
  if (!sp) return true
  const listed = value !== null && layers.some((l) => l.space?.values.includes(value))
  return sp.values.includes(listed ? (value as string) : sp.default)
}

/** pickLayerUrl — one of a layer's alternative takes, chosen fresh per play (never cached): a
 * layer with only one take (the common case) always returns it. */
export function pickLayerUrl(layer: SoundLayer): string {
  return pickLayerTake(layer).url
}

/** pickLayerTake — one of a layer's alternative takes, chosen fresh per play, with the level it
 * plays at: the layer's `gainDb` plus that take's own loudness normalization when the layer carries
 * one per take (`takeNormalizeDb`, the game applies each take's `akd` gain to its own voice). */
export function pickLayerTake(layer: SoundLayer, random: () => number = Math.random): { url: string; gainDb: number } {
  const i = Math.min(layer.urls.length - 1, Math.max(0, Math.floor(random() * layer.urls.length)))
  return { url: layer.urls[i], gainDb: layer.gainDb + (layer.takeNormalizeDb?.[i] ?? 0) }
}

type RawLayer = { file?: string; files?: string[]; offsetMs: number; durationMs?: number; gainDb: number; normalizeDbs?: number[]; space?: { values: string[]; default: string }; bus?: string; reverbDb?: number; falloff?: string }

/** soundLayersOf — every layered stem of the raw manifest JSON, keyed by stem. A stem with a
 * plain (non-layered) take, or none at all, is absent.
 *
 * A blast's Sound Tails (version 27, `tails`: stai index -> tail stem) become more layers of the
 * blast, one per distinct tail sound, each with the indexes that name it (`SoundLayer.tail`), its
 * own gain, bus, reverb send and falloff: it starts with the blast (UNREAD: whether the engine
 * delays it) and plays only for the LISTENER's acoustic space at that moment, not the blast's
 * (`layerPlaysIn`). */
export function soundLayersOf(raw: unknown): Map<string, SoundLayer[]> {
  const out = new Map<string, SoundLayer[]>()
  const sounds = (
    raw as {
      sounds?: Record<string, { layers?: RawLayer[]; tails?: Record<string, string> }>
      falloffs?: Record<string, RawFalloff & { highPass?: SoundFalloff; lowPass?: SoundFalloff }>
    } | null
  )?.sounds
  const falloffs = (raw as { falloffs?: Record<string, RawFalloff & { highPass?: SoundFalloff; lowPass?: SoundFalloff }> } | null)?.falloffs ?? {}
  if (!sounds || typeof sounds !== 'object') return out
  const layerOf = (l: RawLayer): SoundLayer => ({
    urls: (l.files && l.files.length > 0 ? l.files : [l.file as string]).map((f) => soundUrlOf(f.replace(/\.ogg$/, ''))),
    offsetMs: l.offsetMs,
    gainDb: l.gainDb,
    ...(typeof l.durationMs === 'number' ? { durationMs: l.durationMs } : {}),
    ...(Array.isArray(l.normalizeDbs) && l.files && l.normalizeDbs.length === l.files.length ? { takeNormalizeDb: l.normalizeDbs } : {}),
    ...(l.space ? { space: l.space } : {}),
    ...(typeof l.bus === 'string' ? { bus: l.bus } : {}),
    ...(typeof l.reverbDb === 'number' ? { reverbDb: l.reverbDb } : {}),
    ...(l.falloff && falloffs[l.falloff]?.volume ? { falloff: falloffFrom(falloffs[l.falloff]) } : {}),
    ...(l.falloff && falloffs[l.falloff]?.highPass ? { highPass: falloffs[l.falloff].highPass } : {}),
    ...(l.falloff && falloffs[l.falloff]?.lowPass ? { lowPass: falloffs[l.falloff].lowPass } : {}),
  })
  for (const [stem, take] of Object.entries(sounds)) {
    if (!take.layers || take.layers.length === 0) continue
    const layers = take.layers.map(layerOf)
    const byTail = new Map<string, number[]>()
    for (const [index, tailStem] of Object.entries(take.tails ?? {})) {
      const i = Number(index)
      if (!Number.isInteger(i)) continue
      byTail.set(tailStem, [...(byTail.get(tailStem) ?? []), i])
    }
    for (const [tailStem, indexes] of byTail) {
      for (const l of sounds[tailStem]?.layers ?? []) layers.push({ ...layerOf(l), tail: { indexes: indexes.sort((a, b) => a - b) } })
    }
    out.set(stem, layers)
  }
  return out
}

let layersOnce: Promise<Map<string, SoundLayer[]>> | null = null

/** loadSoundLayersOnce — the manifest read once per page; an empty map when it cannot be read. */
export function loadSoundLayersOnce(
  fetchFn: typeof fetch | undefined = globalThis.fetch,
): Promise<Map<string, SoundLayer[]>> {
  layersOnce ??= (async () => {
    if (typeof fetchFn !== 'function') return new Map<string, SoundLayer[]>()
    try {
      const res = await fetchFn(eventSoundManifestUrl())
      return res.ok ? soundLayersOf(await res.json()) : new Map<string, SoundLayer[]>()
    } catch {
      return new Map<string, SoundLayer[]>()
    }
  })()
  return layersOnce
}
