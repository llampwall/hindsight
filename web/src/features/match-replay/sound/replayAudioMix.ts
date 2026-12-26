// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * replayAudioMix.ts — THE SOUND TRACK OF THE EXPORT, mixed OFF REAL TIME.
 *
 * # THE SAME TRACK, PLAYED DIFFERENTLY
 *
 * The page's sound replay is a PLAYER: a cursor advances with playback and triggers
 * the sounds in passing (`replaySoundCursor.ts`), one by one, at real time. The export has no
 * playback to follow — it knows the whole track in advance and can therefore PLACE it: each event
 * at its absolute moment in an `OfflineAudioContext`, which renders the complete mixing much
 * faster than its duration. The sources enter that context just in time, a step ahead of the
 * render (`mixRender.ts`): placed all at once, the render of a long range grows with its square.
 *
 * THE TRACK IS NOT RECONSTRUCTED HERE. It comes from `buildSoundTimeline()`, the very one that
 * the page plays — the exported mixing therefore cannot contain a sound the replay would not have
 * made heard, nor miss one.
 *
 * # WHAT IS TAKEN IDENTICALLY FROM THE PLAYER, AND WHY
 *
 * - THE ENVELOPE (`soundEnvelope`): full hold then fade out. A hard `stop()` in the
 *   middle of a wave clicks; that is true offline as in live.
 * - THE VOICE CEILING (`SOUND_MAX_VOICES`): on a sustained exchange, stacking twenty sources does
 *   not tell anything more than a wall of noise. Without this ceiling, the export would sound DIFFERENTLY
 *   than the page — louder and more confused — while it must be its faithful trace.
 * - THE VARIANT DRAW AND THE WEAPON VARIATION: same functions, `pickVariantStem` and
 *   `drawVariation`, which both accept an injectable generator.
 *
 * # ONLY ONE THING CHANGES: RANDOMNESS BECOMES REPRODUCIBLE
 *
 * In live, drawing a variant at random is what prevents a repeated gesture from sounding like
 * a loop. On a FILE, the same randomness would make two exports of the same match subtly
 * different — impossible to compare, impossible to re-deliver identically. The seed is therefore
 * derived from the EVENT itself (its rank and its stem): two exports of the same match sound
 * the same, and two occurrences of the same gesture still sound differently.
 */
import { drawVariation, withEventGain, type SoundDraw } from './weaponSoundLogic'
import {
  MIX_CHANNELS,
  MIX_SAMPLE_RATE,
  renderAudioMix,
  type MixBuffers,
  type MixJob,
  type RenderHooks,
} from './mixRender'
import {
  admitVoice,
  loudnessEnvelope,
  soundEnvelopeOf,
  soundOccupiesVoice,
  soundShapeOf,
  voiceSendOf,
  type SoundShape,
  type VoiceSlot,
} from './replayAudio'
import { WEAPON_SOUND_VARIATIONS } from './weaponSoundVariations'
import { playsOnOwnBus } from './masterBus'
import { chainGainBelowMaster, gameMasters, SFX_STAND_IN, type GameAudioSettings, type MixBus as GameMixBus } from './gameAudioSettings'
import { planReverbRooms, reverbFilesNeeded, type MixReverb } from './reverbMix'
import { reverbWetGain } from './zoneReverb'
import { pickVariantStem, type ReplaySoundEvent } from './replaySoundVariants'
import type { SoundListener, SoundPlacement } from './soundSpatial'
import type { SpaceLookup } from './acousticSpace'
import type { SoundLayer } from './layeredSound'
import { listenerDistance, type VoiceFilterCurves } from './layerFilters'
import type { ChainPositioning } from './panLaw'
import { eventTailPlays, eventVoices, type EventVoice } from './eventVoices'
import type { AmbienceLayout } from './ambienceZones'
import { bedSources, emitterLoopsNeeded, emitterSources, planBeds, planEmitters, type AmbienceMixInput } from './ambienceMix'
import { downmixToStereo } from './ambienceBed'
import type { MixSource } from './mixRender'
import {
  engineStemsNeeded,
  engineTailSeconds,
  planEngineSegments,
  type EngineSegment,
} from './vehicleEngineMix'
import {
  planShieldSegments,
  shieldTailSeconds,
  type ShieldMixSource,
  type ShieldSegment,
} from './shieldMix'
import { SHIELD_SOUND_STEMS } from './shieldSound'
import type { EnginePlan } from './vehicleEngineSound'
import { planLoopSegments, projectileLoopSources, type ProjectileLoopTrack } from './projectileLoopMix'
import { staticAssetURL } from '@/lib/staticAssets'

/**
 * The extension of the delivered sounds: Opus in Ogg container (encoded by `cmd/sounds-encode`). The sound
 * URLs are only composed here; the guardrail `replaySoundAssets.guard.test.ts` replays this path
 * against the assets folder.
 */
const SOUND_FILE_EXT = '.ogg'

/**
 * soundUrlOf — THE URL OF A SOUND STEM, and THE ONLY PLACE that makes it.
 *
 * The literal `staticAssetURL('sound', stem, <extension>)` was at its THIRD copy (two in
 * `soundURLsFor`, one here): CLAUDE.md rule n° 6 then imposes centralization. The two
 * copies of the player now consume this function.
 */
export function soundUrlOf(stem: string): string {
  return staticAssetURL('sound', stem, SOUND_FILE_EXT)
}

/**
 * THE THREE SOUND FAMILIES OF A REPLAY, as a montage wants to separate them.
 *
 * They do NOT cover the categories of the player (`weapon`, `grenade`, `melee`, `equipment`,
 * `objective`): those five are ALL sound effects. The voice and the music only exist at the
 * conclusions — the end of round and end of match announcer, and the final fanfare. A track
 * "music" of a replay therefore contains ten seconds at the end, and silence before.
 */
export type SoundFamily = 'sfx' | 'voice' | 'music'

/** A sound kept by the mixing: what to play, when, and with what variation. */
export interface MixedSound {
  /** Moment on the CLIP axis (0 = first exported frame), in milliseconds. */
  atMs: number
  /**
   * The file actually played — variant already drawn: a stem, or a layer's picked take URL
   * (`eventVoices.ts`), which is also its key in the decoded buffers.
   */
  stem: string
  draw: SoundDraw
  /**
   * `true` = THE CONCLUSION (announcer's voice, fanfare). It ESCAPES the voice ceiling, here
   * as in the page player — rule and reason in one place: `soundOccupiesVoice`
   * (`replayAudio.ts`).
   */
  conclusion?: boolean
  /** `true` = a TRACK ANNOUNCER'S VOICE ("round ended"): out of ceiling, same rule. */
  announcer?: boolean
  /** The family this sound belongs to, for the separate tracks of the clip. */
  family: SoundFamily
  /** The SHAPE of a burst sound (held or cut), the same as in live (`soundEnvelopeOf`). */
  shape?: SoundShape
  /**
   * THE PLACE of the sound for the clip's listener (gain according to distance, pan according to the bearing),
   * placed by `planAudioMix` when the mix receives a listener. Absent = the sound plays as
   * is, exactly as without a listener.
   */
  place?: SoundPlacement
  /** A foot or movement sound: it takes only another such sound's slot (`admitVoice`), as in live. */
  footstep?: boolean
  /** It plays on the own master bus, not the world's (`masterBus.playsOnOwnBus`), as in live. */
  own?: boolean
  /** Its output bus (`ReplaySoundEvent.bus`). */
  bus?: string
  /** The game's Audio settings' gain over its bus chain below the master
   * (`gameAudioSettings.chainGainBelowMaster`), as the live chain node gives it. */
  chainGain?: number
  /**
   * The voice's own LPF/HPF curves over distance (an event layer's, `layerFilters.ts`), the source
   * they are read from, and the clip listener's distance to it at a clip moment (seconds), so the
   * render retunes them as the listener moves, as the page beat does (`retuneFilters`).
   */
  filters?: { curves: VoiceFilterCurves; distanceAt: (clipS: number) => number | null }
  /** The chain's positioning (`panLaw.ts`): 2D balance-fade or 3D, as the page plays it. */
  pos?: ChainPositioning
  /** Its zone reverb send, dB (`EventVoice.reverbDb`), as `play` passes it; absent: dry. */
  reverbDb?: number
}

/** The exported range, on the replay's axis. */
export interface MixBounds {
  startMs: number
  endMs: number
}

export interface MixOptions {
  /** Instance setting of the weapon variation (admin page), in percent. */
  variationPercent: number
  /**
   * INSTANCE SETTING OF DISTANCE (admin page), in percent. It places an attenuation and a
   * low-pass on the master, exactly as `ReplayAudioPlayer.setDistance` does for the
   * speakers. Without it, an export would sound louder and brighter than the page —
   * the opposite of what "the faithful trace" means.
   */
  distancePercent?: number
  /** The game's Audio settings over the mix manifest's buses (gameAudioSettings.ts), as the page applies them. */
  gameAudio?: { buses: Map<string, GameMixBus>; settings: GameAudioSettings }
  /**
   * The takes of END OF MATCH (announcer's voice + fanfare). They have no moment on the
   * track — they are placed on the end bound, and only if it is in the range.
   */
  endMatchStems?: readonly string[]
  /**
   * WHICH STEMS BELONG TO WHICH FAMILY. Anything not there is a SOUND EFFECT:
   * that is by far the most common case, and the safest default — a misclassified sound
   * ends up in the sound effects, never absent from the complete mixing.
   */
  families?: { voice: readonly string[]; music: readonly string[] }
  /**
   * THE ENGINE PLAN OF THE VEHICLES (`vehicleEngineSound.planVehicleEngines`, passed by the
   * page): continuous STATES, placed in segments by `vehicleEngineMix.ts` — same episode
   * bounds, same 150 ms fades and same 0.85 bus as the real-time playback. They are
   * SOUND EFFECTS (family `sfx`) and do not count in the voice ceiling, as in live.
   */
  engines?: readonly EnginePlan[]
  /**
   * THE PROJECTILES' FLIGHT LOOPS (`projectileLoops.ts`, the page's voices): placed by
   * `projectileLoopMix.ts` for the clip's listener (`listenerAt`), stepped as the engines are. A
   * 2D export has no listener and plays none, as the page in 2D. SOUND EFFECTS, out of the voice ceiling.
   */
  projectileLoops?: ProjectileLoopTrack
  /**
   * THE SHIELD of the followed player (`followedShieldReader`, a first-person export only: the
   * bar's alarms are his own, the page plays them for whoever is followed). Its loops and
   * one-shots are placed by `shieldMix.ts` with the SAME cues, rise pick and bus as the
   * real-time playback. Like the engines, it is a SOUND EFFECT and counts in no voice ceiling.
   */
  shield?: ShieldMixSource
  /**
   * THE LISTENER of the clip, a function of the moment in milliseconds: who listens to the mix (the
   * position and the bearing of the followed player in a 3D export, cf. `soundListenerOf`). Each
   * event that carries a place (`at`) is placed for it, SAME rule as the real-time
   * player (`placeOf`: gain according to distance, pan according to the bearing). Without a listener, the mix
   * stays as before — a 2D export does not spatialize, like the page in 2D.
   */
  listenerAt?: (ms: number) => SoundListener | null
  /**
   * The Sound Tails entry the clip's listener picks at a moment (`layeredSound.ts`'s `staiIndexOf`
   * of the listener's acoustic space). A shot's tail take (`ReplaySoundEvent.stai`) is kept only
   * when it names that entry. Absent: entry 0, the default environment's, so an export never
   * stacks every environment's tail.
   */
  /**
   * THE LAYERED STEMS the page plays per layer (`layeredSound.ts`): each event of a layered stem is
   * mixed as the same voices the page plays (`eventVoices.ts`). Absent: every stem is its one file.
   */
  layers?: ReadonlyMap<string, readonly SoundLayer[]>
  /**
   * The map's acoustic space lookup (`acousticSpace.ts`), read at the clip listener's position: a
   * shot's Sound Tails take and a blast's tail layers play only for the listener's space, a spaced
   * layer only in its branch, as in live. Absent: no space, entry 0 and each switch's default.
   */
  spaceOf?: SpaceLookup | null
  /**
   * THE MAP'S AMBIENCE (`ambienceMix.ts`): the zone bed, the sweetener and the placed emitters, as
   * the live beds play them, from the match's layout and its files' route. Absent: no ambience.
   */
  ambience?: { layout: AmbienceLayout; fileUrl: (file: string) => string }
}

/**
 * mixSeed — a stable seed derived from the rank and the stem of the event.
 *
 * DERIVED FROM THE EVENT, and not from a global counter: a counter would make the draw of
 * an event depend on ALL those that precede it, therefore change the whole mixing as soon as we bound
 * the range differently. Here, exporting a round alone makes its shots sound exactly like
 * in the export of the whole match.
 */
export function mixSeed(index: number, stem: string): number {
  // FNV-1a 32 bits: short, no dependency, and well dispersed enough to choose a variant.
  let h = 0x811c9dc5 ^ index
  for (let i = 0; i < stem.length; i++) {
    h ^= stem.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/**
 * seededRandom — a reproducible uniform generator (mulberry32).
 *
 * `Math.random` is not seedable: that is the only reason this generator exists. It
 * has no cryptographic claim, and does not need any — it chooses among three takes
 * of the same shot.
 */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (a >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * planAudioMix keeps the events of the range and DRAWS their variant, reproducibly.
 *
 * THE RANK USED FOR THE SEED IS THE ONE IN THE WHOLE TRACK, not in the range: that is what
 * makes the draw independent of the bounding (cf. `mixSeed`).
 */
export function planAudioMix(
  timeline: readonly ReplaySoundEvent[],
  bounds: MixBounds,
  options: MixOptions,
): MixedSound[] {
  const out: MixedSound[] = []
  for (let i = 0; i < timeline.length; i++) {
    const e = timeline[i]
    if (e.ms < bounds.startMs || e.ms > bounds.endMs) continue
    // THE CLIP'S LISTENER at the event's moment: what the page's listener is in live. Without one
    // (a 2D export, like the page in 2D), nothing is placed.
    const listener = options.listenerAt?.(e.ms) ?? null
    // An announcer line is its one file in live (`playAnnouncer`), never expanded into layers.
    const scene = { listener, spaceOf: options.spaceOf ?? null, layers: e.announcer ? undefined : options.layers }
    if (!eventTailPlays(e, scene)) continue
    const rnd = seededRandom(mixSeed(i, e.stem))
    const stem = pickVariantStem(e, rnd)
    // The RANGED variation only concerns the WEAPONS: the table is indexed by weapon stem, and
    // `drawVariation` returns the exact neutral for any other stem.
    const draw = withEventGain(drawVariation(WEAPON_SOUND_VARIATIONS[e.weapon ?? stem], options.variationPercent, rnd), e)
    const shape = soundShapeOf(e)
    const family = familyOf(stem, options.families)
    // THE SAME VOICES AS THE PAGE (`eventVoices.ts`): a layered stem one per layer at its own
    // falloff, take, bus and filters; the take pick draws from the event's seeded generator.
    for (const v of eventVoices(e, stem, draw, { ...scene, random: rnd })) {
      const filters = v.filters && options.listenerAt ? voiceFiltersOf(v.filters, options.listenerAt, bounds.startMs) : undefined
      out.push({
        atMs: e.ms - bounds.startMs + v.offsetMs,
        stem: v.url ?? stem,
        draw: v.draw,
        family,
        ...(shape ? { shape } : {}),
        ...(e.announcer ? { announcer: true } : {}),
        ...(v.place ? { place: v.place } : {}),
        ...(e.footstep ? { footstep: true } : {}),
        ...(playsOnOwnBus(e) ? { own: true } : {}),
        ...(v.bus ? { bus: v.bus } : {}),
        ...(options.gameAudio ? { chainGain: chainGainBelowMaster(options.gameAudio.buses, v.bus, options.gameAudio.settings) } : {}),
        ...(filters ? { filters } : {}),
        ...(v.pos ? { pos: v.pos } : {}),
        // The announcer is played dry (`playAnnouncer`), every other event through `play` with its send.
        ...(v.reverbDb !== undefined && !e.announcer ? { reverbDb: v.reverbDb } : {}),
      })
    }
  }
  // THE CONCLUSION IS PLACED ON THE END BOUND, and the caller provides it ONLY if the range
  // really reaches the end of the match (cf. `mixExportAudio`): a mid-match excerpt does
  // not end on a victory fanfare. This module cannot judge on its own — it
  // only knows milliseconds, not the end bound of the match.
  for (const stem of options.endMatchStems ?? []) {
    // NO VARIATION HERE, like in the player: the ranges are those of the weapons, a
    // announcer's line and a fanfare play as they are.
    out.push({
      atMs: bounds.endMs - bounds.startMs,
      stem,
      draw: { gainDb: 0, playbackRate: 1 },
      conclusion: true,
      family: familyOf(stem, options.families),
    })
  }
  return out.sort((a, b) => a.atMs - b.atMs)
}

/**
 * voiceFiltersOf — a voice's filter curves with the clip listener's distance to their source at
 * each clip moment, for the render's retune (`mixRender.voiceFilterNodes`).
 */
function voiceFiltersOf(
  f: NonNullable<EventVoice['filters']>,
  listenerAt: (ms: number) => SoundListener | null,
  startMs: number,
): NonNullable<MixedSound['filters']> {
  const at = f.at
  return {
    curves: f.curves,
    distanceAt: (clipS) => {
      const l = listenerAt(startMs + clipS * 1000)
      return l ? listenerDistance(l, at) : null
    },
  }
}

/** familyOf classifies a stem. Out of the two known lists, it is a sound effect (cf. `MixOptions`). */
function familyOf(stem: string, familles: MixOptions['families']): SoundFamily {
  if (!familles) return 'sfx'
  if (familles.music.includes(stem)) return 'music'
  if (familles.voice.includes(stem)) return 'voice'
  return 'sfx'
}

/**
 * applyVoiceCap replays THE SAME voice accounting as the real-time player.
 *
 * The player and the export apply ONE rule, `admitVoice` (`replayAudio.ts`): a source occupies a
 * voice from its moment until the end of its envelope, and at the ceiling a louder sound takes the
 * slot of the quietest voice (whose cut is written here into its shape, `stealS`). Without that, the export would stack everything and sound louder
 * and more confused than the page — measured on the local corpus: 28.7% of sources are refused
 * in live on a sustained exchange.
 *
 * THE CONCLUSION follows the same exception on both sides: out of ceiling, without voice occupied
 * (`soundOccupiesVoice`). Until 2026-09-26, only the export applied it — the page refused
 * the fanfare of a dense end, and "the same accounting" was false on that point (item 11).
 * Parity guardrail: `replayAudioMix.test.ts`.
 *
 * `durationOf` returns the duration of the file in seconds, or `null` if absent — a missing
 * asset is a silence, exactly as in live, and it then occupies no voice. `loudnessOf` gives a
 * file's loudness envelope (`loudnessEnvelope`), so a voice ranks by its level NOW as in live;
 * absent, a voice ranks at its hold level.
 */
export function applyVoiceCap(
  sounds: readonly MixedSound[],
  durationOf: (stem: string) => number | null,
  loudnessOf?: (stem: string) => Float32Array | undefined,
): MixedSound[] {
  const kept: MixedSound[] = []
  /** The occupied voices, on the clip axis in seconds, with the index of their sound in `kept`. */
  let busy: Array<VoiceSlot & { keptAt: number }> = []
  for (const s of sounds) {
    const seconds = durationOf(s.stem)
    if (seconds === null) continue
    // AN ANNOUNCEMENT ALWAYS PASSES (conclusion, round voice) and occupies no voice
    // (`soundOccupiesVoice`): it disputes nothing with the sound effects, it tells the course.
    if (!soundOccupiesVoice(s)) {
      kept.push(s)
      continue
    }
    const atS = s.atMs / 1000
    busy = busy.filter((v) => v.endS > atS)
    // Out of earshot on its dry AND its reverb send, as in the page player (`voiceSendOf`): not
    // played, no voice spent. A dry-silent voice whose send is alive ranks at its send's level.
    const send = voiceSendOf(s.draw, s.place, s.reverbDb, true)
    if (!send.audible) continue
    const level = send.rank
    // THE SAME RULE AS THE PAGE (`admitVoice`): at the ceiling, a louder sound takes the slot of
    // the quietest voice, which then fades out there — the cut is written into its shape.
    const footstep = s.footstep === true
    const verdict = admitVoice(busy, atS, level, footstep, s.own === true)
    if (!verdict.admit) continue
    if (verdict.steal) {
      const v = verdict.steal as VoiceSlot & { keptAt: number }
      const victim = kept[v.keptAt]
      kept[v.keptAt] = { ...victim, shape: { ...victim.shape, stealS: atS - victim.atMs / 1000 } }
      busy = busy.filter((b) => b !== v)
    }
    const { fadeStartS, stopS, loop } = soundEnvelopeOf(seconds, s.shape)
    busy.push({
      endS: atS + stopS, fadeStartS: atS + fadeStartS, level, footstep, keptAt: kept.length,
      startS: atS, loudness: loudnessOf?.(s.stem), rate: s.draw.playbackRate, loop,
    })
    kept.push(s)
  }
  return kept
}

/** isLayerUrl — a mixed sound's key that is a layer take's URL (`soundUrlOf` output), not a stem. */
function isLayerUrl(key: string): boolean {
  return key.startsWith('/') || key.includes('://')
}

/**
 * decodeMixSources loads and decodes the files the mixing needs.
 *
 * AN ABSENT ASSET IS MEMORIZED AS SUCH (`null`), never re-attempted and never raised as an error:
 * that is the policy of the player (`replayAudio.ts`), and an export must not fail in whole
 * because a file is missing. The silence is clean, and it is said once in the console.
 */
export async function decodeMixSources(
  stems: Iterable<string>,
  urlOf: (stem: string) => string | undefined,
  ctx: BaseAudioContext,
): Promise<Map<string, AudioBuffer | null>> {
  const out = new Map<string, AudioBuffer | null>()
  for (const stem of stems) {
    if (out.has(stem)) continue
    const url = urlOf(stem)
    if (!url) {
      out.set(stem, null)
      continue
    }
    try {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      out.set(stem, await ctx.decodeAudioData(await res.arrayBuffer()))
    } catch (err) {
      console.warn('replay 3D: sound unavailable, silence:', url, err)
      out.set(stem, null)
    }
  }
  return out
}

/**
 * tailSeconds — what OVERFLOWS the bound, and nothing else.
 *
 * The computation carries on the overflow and not on the absolute end of the last sound: adding
 * that last one to the duration of the clip would almost double the track for a whole match.
 */
export function tailSeconds(
  sounds: readonly MixedSound[],
  buffers: MixBuffers,
  durationMs: number,
): number {
  let lastEnd = 0
  for (const s of sounds) {
    const buf = buffers.get(s.stem)
    if (!buf) continue
    lastEnd = Math.max(lastEnd, s.atMs / 1000 + soundEnvelopeOf(buf.duration, s.shape).stopS)
  }
  return Math.max(0, lastEnd - durationMs / 1000)
}

/**
 * THE TRACKS OF A CLIP, IN THE ORDER THE CONTAINER WILL WRITE THEM.
 *
 * `full` COMES FIRST, and that is not a presentation detail: an ordinary player
 * only plays the first track (a browser does not even expose the others). Delivering the
 * families without the mixing would make heard the only sound effects, without music or voice — a
 * regression for everyone but the editor.
 */
export interface MixedTracks {
  full: AudioBuffer
  /** The NON-EMPTY families, in the order `sfx`, `voice`, `music`. */
  families: { family: SoundFamily; buffer: AudioBuffer }[]
}

/** The writing order of the families. Stable, so that two exports resemble each other. */
const FAMILY_ORDER: readonly SoundFamily[] = ['sfx', 'voice', 'music']

/**
 * mixReplayAudio — THE SINGLE ENTRY POINT: from the replay's track to the buffers ready to encode.
 *
 * It chains the four steps in the only possible order: keep and draw (pure), decode
 * (the durations are only known after), cap the voices (it needs them), render.
 *
 * THE FAMILIES ARE RENDERED FROM THE SAME SOUNDS KEPT as the complete mixing — never
 * replanned. That is what guarantees that by superimposing the separate tracks one gets back
 * exactly the mixing: same draw, same voice ceiling, same moments.
 *
 * `null` when there is nothing to mix — empty track, range without the slightest sound, or browser
 * without `OfflineAudioContext` — and when `hooks.cancelled` stopped a render. The caller then
 * outputs a SILENT clip rather than no clip, or reads its own cancellation.
 *
 * `hooks.progress` receives the rendered share of ALL the tracks, 0..1, while they render.
 */
export async function mixReplayAudio(
  timeline: readonly ReplaySoundEvent[],
  bounds: MixBounds,
  options: MixOptions & { volume: number; urlOf: (stem: string) => string | undefined; trimToBounds?: boolean; hooks?: RenderHooks },
): Promise<MixedTracks | null> {
  if (typeof OfflineAudioContext !== 'function') return null
  const planned = planAudioMix(timeline, bounds, options)
  const enginePlans = options.engines ?? []
  // THE FLIGHT LOOPS: the page's voices bounded to the range, stepped for the clip's listener; each
  // cut at the range's end, so none overflows into the tail. Only for a listener (a 3D export), as
  // live, and planned before decoding: a clip decodes only the takes its own flights play.
  const loopSegs = options.listenerAt && options.projectileLoops ? planLoopSegments(options.projectileLoops, bounds, options.listenerAt) : []
  // "Nothing to mix" counts the ENGINES and the SHIELD: a match without an event but with a
  // vehicle occupied in the range, or a followed Spartan with a low bar, has well a sound
  // track to render.
  if (planned.length === 0 && enginePlans.length === 0 && loopSegs.length === 0 && !options.shield && !options.ambience) return null
  const durationMs = bounds.endMs - bounds.startMs
  // A THROWAWAY CONTEXT FOR THE SOLE DECODING: `decodeAudioData` needs a context, but
  // not the one that will render the mixing — whose length depends precisely on the decoded durations.
  const probe = new OfflineAudioContext(MIX_CHANNELS, 1, MIX_SAMPLE_RATE)
  const buffers = await decodeMixSources(
    // The shield's files too: unloaded, every shield segment reads as "file absent" and skips.
    [...planned.map((s) => s.stem), ...engineStemsNeeded(enginePlans), ...new Set(loopSegs.map((s) => s.stem)), ...(options.shield ? SHIELD_SOUND_STEMS : [])],
    // A layer voice's key is already its take's URL (`eventVoices.ts`); a stem goes through `urlOf`.
    (key) => (isLayerUrl(key) ? key : options.urlOf(key)),
    probe,
  )
  const durOf = (stem: string) => buffers.get(stem)?.duration ?? null
  const loudness = new Map<string, Float32Array | undefined>()
  const loudnessOf = (stem: string) => {
    if (!loudness.has(stem)) {
      const buf = buffers.get(stem)
      loudness.set(stem, buf ? loudnessEnvelope(buf) : undefined)
    }
    return loudness.get(stem)
  }
  const kept = applyVoiceCap(planned, durOf, loudnessOf)
  // THE MAP'S AMBIENCE (`ambienceMix.ts`): its loops decoded once each (a quad bed folded by the
  // game's 2D matrix, as live), its voices stepped over the clip by the live beds' own rules.
  const ambience = options.ambience ? await ambienceMixSources(options, bounds, probe) : []
  // THE ZONE REVERB (`reverbMix.ts`): the rooms the clip's listener passes through, each response
  // decoded once, as the live player loads them with the layout.
  const reverb = options.ambience ? await reverbMixOf(options, bounds, probe) : undefined
  // THE ENGINE SEGMENTS: same bounds as the page, bounded to the range. Out of the voice ceiling.
  const engineSegments = enginePlans.flatMap((p) => planEngineSegments(p, bounds, durOf))
  // THE SHIELD SEGMENTS: the followed Spartan's bar, first person only, out of the voice ceiling.
  const shieldSegments = options.shield ? planShieldSegments(options.shield, bounds, durOf) : []
  // THE FLIGHT LOOP SOURCES, from the plan made before decoding.
  const gameAudio = options.gameAudio
  const loops = projectileLoopSources(
    loopSegs,
    (stem) => buffers.get(stem),
    gameAudio ? (bus) => chainGainBelowMaster(gameAudio.buses, bus, gameAudio.settings) : undefined,
  )
  if (kept.length === 0 && engineSegments.length === 0 && shieldSegments.length === 0 && ambience.length === 0 && loops.length === 0) return null
  // THE DURATION IS THAT OF THE COMPLETE MIXING FOR ALL TRACKS: tracks of different
  // lengths would offset in playback in a montage. The tail takes the longest of the
  // worlds — the last enveloped event, an engine `exit` engraved, or a shield one-shot
  // that goes out near the bound.
  const tail = Math.max(
    tailSeconds(kept, buffers, durationMs),
    engineTailSeconds(engineSegments, durOf, durationMs / 1000),
    shieldTailSeconds(shieldSegments, durOf, durationMs / 1000),
  )
  const total = durationMs + (options.trimToBounds ? 0 : tail * 1000)
  const level = { volume: options.volume, distancePercent: options.distancePercent ?? 0, ...(options.gameAudio ? { masters: gameMasters(options.gameAudio.buses, options.gameAudio.settings) } : {}) }
  return renderTracks(trackJobs(kept, engineSegments, shieldSegments, ambience, reverb, loops), (job, hooks) => renderAudioMix(job, buffers, total, level, hooks), options.hooks)
}

/**
 * reverbMixOf — the clip's zone reverb: each room's input over the clip from the listener's room
 * (`planReverbRooms`; a 2D export has no listener and keeps the catch-all room, as the 2D view),
 * the responses of the rooms it uses, and the reverb return bus gain under the game's Audio
 * settings (the live `reverbReturn`). `undefined` when the layout has no reverb or none decoded.
 */
async function reverbMixOf(options: MixOptions, bounds: MixBounds, ctx: BaseAudioContext): Promise<MixReverb | undefined> {
  const amb = options.ambience
  if (!amb?.layout.reverbs) return undefined
  const durationS = (bounds.endMs - bounds.startMs) / 1000
  const plans = planReverbRooms(amb.layout, durationS, (tS) => options.listenerAt?.(bounds.startMs + tS * 1000) ?? null)
  const files = reverbFilesNeeded(amb.layout, plans)
  const decoded = await decodeMixSources(files.values(), (f) => amb.fileUrl(f), ctx)
  const rooms: MixReverb['rooms'] = []
  for (const [id, file] of files) {
    const ir = decoded.get(file)
    const r = amb.layout.reverbs[id]
    if (ir && r) rooms.push({ id, ir, wetGain: reverbWetGain(r) })
  }
  if (rooms.length === 0) return undefined
  const ga = options.gameAudio
  return { rooms, plans, returnGain: ga ? chainGainBelowMaster(ga.buses, SFX_STAND_IN, ga.settings) : 1 }
}

/**
 * ambienceMixSources — the clip's ambience as mix sources: the beds and sweetener the clip plays
 * (`planBeds`) and, with a listener, every emitter loop of the layout, each decoded once; then the
 * emitter budget stepped over the clip (`planEmitters`). The bus chain gains come from the game's
 * Audio settings (live states included), as the live chain nodes give them.
 */
async function ambienceMixSources(
  options: MixOptions,
  bounds: MixBounds,
  ctx: BaseAudioContext,
): Promise<MixSource[]> {
  const amb = options.ambience
  if (!amb) return []
  const gameAudio = options.gameAudio
  const input: AmbienceMixInput = {
    layout: amb.layout,
    bounds,
    ...(options.listenerAt ? { listenerAt: options.listenerAt } : {}),
    ...(gameAudio ? { chainGainOf: (bus: string | undefined) => chainGainBelowMaster(gameAudio.buses, bus, gameAudio.settings) } : {}),
  }
  const beds = planBeds(input)
  const bufs = new Map<string, AudioBuffer | null>()
  const load = async (loop: string, fold: boolean) => {
    if (bufs.has(loop)) return
    const file = amb.layout.files[loop]
    const decoded = file ? (await decodeMixSources([file], (f) => amb.fileUrl(f), ctx)).get(file) ?? null : null
    // A quad bed or sweetener is folded by the game's 2D table, as the live beds do; an emitter is
    // 3D and keeps its channels.
    bufs.set(loop, decoded && fold && decoded.numberOfChannels === 4 ? await downmixToStereo(ctx, decoded) : decoded)
  }
  for (const seg of beds) await load(seg.loop, true)
  for (const loop of emitterLoopsNeeded(input)) await load(loop, false)
  const bufferOf = (loop: string) => bufs.get(loop)
  return [...bedSources(input, beds, bufferOf), ...emitterSources(input, planEmitters(input, bufferOf), bufferOf)]
}

/** One track to render: its family (`null` = the complete mixing) and what it mixes. */
type TrackJob = MixJob & { family: SoundFamily | null }

/** The complete mixing first, then the NON-EMPTY families in `FAMILY_ORDER`. */
function trackJobs(
  kept: readonly MixedSound[],
  engines: readonly EngineSegment[],
  shields: readonly ShieldSegment[],
  ambience: readonly MixSource[] = [],
  reverb?: MixReverb,
  loops: readonly MixSource[] = [],
): TrackJob[] {
  // Every track carries the zone reverb: each convolves its own sounds' sends, so the families sum
  // back to the complete mixing (a track without a sending voice wires no convolver).
  const rv = reverb ? { reverb } : {}
  const jobs: TrackJob[] = [{ family: null, sounds: kept, engines, shields, ambience, loops, ...rv }]
  for (const family of FAMILY_ORDER) {
    const sounds = kept.filter((s) => s.family === family)
    // The engines, the shield and the ambience are SOUND EFFECTS: they come out in the `sfx`
    // track, like in the mixing.
    const sfx = family === 'sfx'
    const familyEngines = sfx ? engines : []
    const familyShields = sfx ? shields : []
    const familyAmbience = sfx ? ambience : []
    const familyLoops = sfx ? loops : []
    if (sounds.length > 0 || familyEngines.length > 0 || familyShields.length > 0 || familyAmbience.length > 0 || familyLoops.length > 0) {
      jobs.push({ family, sounds, engines: familyEngines, shields: familyShields, ambience: familyAmbience, loops: familyLoops, ...rv })
    }
  }
  return jobs
}

/**
 * renderTracks renders the jobs one after the other, the progress of each scaled into the share
 * of the whole. `null` as soon as one render was cancelled.
 */
async function renderTracks(
  jobs: readonly TrackJob[],
  render: (job: MixJob, hooks: RenderHooks) => Promise<AudioBuffer | null>,
  hooks: RenderHooks = {},
): Promise<MixedTracks | null> {
  const out: { family: SoundFamily | null; buffer: AudioBuffer }[] = []
  for (const [i, job] of jobs.entries()) {
    const buffer = await render(job, {
      cancelled: hooks.cancelled,
      progress: (f) => hooks.progress?.((i + f) / jobs.length),
    })
    if (!buffer) return null
    out.push({ family: job.family, buffer })
  }
  const families = out.slice(1).flatMap((t) => (t.family ? [{ family: t.family, buffer: t.buffer }] : []))
  return { full: out[0].buffer, families }
}