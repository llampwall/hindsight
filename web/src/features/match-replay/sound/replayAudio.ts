// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * replayAudio.ts — THE Web Audio PLAYBACK of the replay's sounds, and nothing else.
 *
 * THE PLAYED DURATION IS THAT OF THE FILE, and it is the file that carries the duration rule
 * per category (user decision of 2026-08-16, lot R2.1): a weapon, a throw and
 * the melee are delivered at 1.2 s; a grenade explosion and an equipment go up to
 * 4 s, because their source lasts 1.8 to 4.8 s and cutting them at the second made them
 * "cut short" by ear; the lines and fanfares of END OF MATCH (lot C,
 * 2026-08-27) are delivered in full, up to 11.67 s — a cut fanfare is no longer a
 * fanfare. The player therefore no longer imposes ITS second on everyone: it plays what is
 * delivered to it, and `SOUND_CUT_MAX_S` is no more than a SAFETY CEILING against a file delivered too
 * long.
 *
 * THE CUT REMAINS A GAIN ENVELOPE: full hold, then fade out over the
 * last 0.25 s. A hard `stop()` in the middle of a wave would click (discontinuity) — the
 * fade is the clean cut, including at the exact end of a file whose source has been
 * truncated at the ceiling (that is the case of the plasma explosion, source 4.07 s).
 *
 * The AudioContext is born ONLY in the user gesture that activates the sound (browsers'
 * autoplay policy: a context created outside a gesture starts suspended). The sound of
 * the replay being CUT OFF BY DEFAULT, nothing is loaded nor sounds until the user has
 * not clicked — that is also what respects `prefers-reduced-motion` by construction:
 * no undemanded stimulation.
 *
 * A file not found or undecodable is memorized as ABSENT (clean silence, no
 * re-attempt at each kill) — the manifest (replaySound.ts) makes the case exceptional,
 * the assets guardrail makes it visible in CI.
 */

import {
  gainFromDb,
  type DistanceChain,
  type SoundDraw,
} from './weaponSoundLogic'
import { masterCompressor, type MasterCompressor } from './masterBus'
import { installSoundDebugHook } from './soundDebugHook'
import { chainGainBelowMaster, compressorRuns, masterGain, OWN_MASTER, SFX_STAND_IN, WORLD_MASTER, type GameAudioSettings, type MixBus } from './gameAudioSettings'
import { INAUDIBLE_LEVEL, type SoundListener, type SoundPlacement, type SoundSource } from './soundSpatial'
import { reverbSendOf } from './zoneReverb'
import { channelsOf, foldRoute, voiceMatrix, wireVoiceFold, type ChainPositioning } from './panLaw'
import { listenerDistance, voiceCutoffsAt, type VoiceCutoffs, type VoiceFilterCurves } from './layerFilters'
import { FILTER_RAMP_S, WEB_AUDIO_BUTTERWORTH_Q_DB } from './wwiseMath'

/** A voice's own filters over distance (`layerFilters.ts`): its curves, its source, its first distance. */
export interface VoiceFilters {
  curves: VoiceFilterCurves
  at: SoundSource
  distance: number
}

/** A live voice's own biquads, retuned as the listener moves (`retuneFilters`). */
interface FilteredVoice {
  curves: VoiceFilterCurves
  at: SoundSource
  lp: BiquadFilterNode | null
  hp: BiquadFilterNode | null
}

/** A low-pass's frequency for its cutoff: a bypassed one (null) sits at Nyquist, where the Web
 * Audio low-pass is an exact pass-through (as a high-pass is at 0 Hz). */
function lowpassHzOf(c: VoiceCutoffs, sampleRate: number): number {
  return c.lowpassHz ?? sampleRate / 2
}

/**
 * rampCutoff — moves a biquad's cutoff to `hz` over the game's ramp (`FILTER_RAMP_S`). The game
 * ramps the filter VALUE linearly; above value 30 the cutoff is exponential in it, so an
 * exponential ramp of the frequency is that ramp exactly there (and linear where an end is 0 Hz).
 */
function rampCutoff(f: BiquadFilterNode, hz: number, t0: number): void {
  const p = f.frequency
  const from = p.value
  if (Math.abs(from - hz) < 1e-3) return
  p.cancelScheduledValues(t0)
  p.setValueAtTime(from, t0)
  if (from > 0 && hz > 0) p.exponentialRampToValueAtTime(hz, t0 + FILTER_RAMP_S)
  else p.linearRampToValueAtTime(hz, t0 + FILTER_RAMP_S)
}

/**
 * CEILING of played duration, in seconds — not the cut: the duration of a sound is that of its
 * FILE (rule per category, applied at the delivery of the assets: weapons/throws/melee
 * 1.2 s, explosions and equipment up to 4 s, lines and fanfares of END OF MATCH
 * in full). This ceiling therefore does not bite on ANY file delivered today — it exists so
 * that an asset delivered by mistake at full length (a 30 s source) does not hold a voice
 * during a whole exchange.
 *
 * THE RULE IS "CEILING = LONGEST FILE DELIVERED", rounded up: a lower number
 * would truncate a sound WITHOUT anything saying so, a much higher number would no longer protect
 * anything. History of the readings (merge of 2026-08-27, two convergent lots): 4.0 s while
 * explosions and equipment were the longest; 4 -> 6 s when the reconstruction of
 * the Wwise gestures revealed that a container declares HOW MANY TIMES it plays AND AT WHAT RHYTHM
 * (`play_004_mod_mp_ctf_flag_taken_team` 4.588 s, `objective_zone_new` 5.15 s); 6 -> 12 s
 * when the END OF MATCH fanfares enter the catalog — the longest, the tie, makes
 * 11.67 s. The ceiling is not there to shorten a gesture — truncating it in silence is
 * exactly what this comment forbids — but so that an asset delivered by mistake at full
 * length (a 30 s source) does not hold a voice during a whole exchange. It is the
 * guardrail `replaySoundAssets.guard.test.ts` that poses the question at each delivery.
 *
 * WHAT IT CHANGES NOT: what saturates the voices is the SHOT, and a shot always lasts 1.2 s.
 * The long gestures (flag steal, hill move, end fanfare) are the rarest of the track.
 */
export const SOUND_CUT_MAX_S = 12.0

/** Duration of the fade out, in seconds (bounded to half of the sound for the very short). */
export const SOUND_FADE_S = 0.25

/**
 * Maximum simultaneous voices: beyond, the extra sounds are skipped. On a
 * sustained exchange, stacking twenty sources tells nothing more than a wall of noise.
 *
 * IT IS THE ONLY CEILING OF THE WHOLE SOUND CHAIN since ALL shots sound
 * (user decision of 2026-08-15: no editorial filtering). What it costs, measured
 * the same day by simulation at 1x (a voice held 1 s, the played duration of then): on the
 * witness film 000d5950, 46 sources refused for 483 sonic shots; on the 23 artifacts
 * local, 4 897 refusals for 17 068 sources, i.e. 28.7%. Raising it is a change of ONE
 * digit — to do if the listening demands it, not before: it is an ear decision, not
 * code.
 *
 * WHAT THE EXTENSION OF 2026-08-16 CHANGES FOR THIS CEILING: nothing on what makes it
 * bite. What saturates it is the SHOT (17 904 shots in the measured corpus), and a shot lasts
 * always 1.2 s. Only the explosions and the equipment now hold up to 4 s,
 * and they are the rarest events of the track — a grenade kill, a
 * cloak episode. The ceiling stays unchanged (decision of lot R2.1).
 *
 * WHICH sounds it keeps once full is `admitVoice`'s rule (the louder takes the quietest's slot),
 * since the footsteps of every Spartan made them the bulk of the track.
 *
 * 8 -> 64 (2026-12-07). THE CEILING COUNTS LAYERS, NOT SOUNDS: one voice is one buffer source,
 * which is what costs, and a layered stem (`layeredSound.ts`) plays each of its files as its own
 * voice. Since a first-person shot became several layers of 1.3 to 5 s, the followed player's
 * Bandit burst on dfc00732 (8 shots 396 ms apart) filled eight slots with its own tails and its
 * 8th shot was silent. A burst like that holds about 13 shots' tails at once (5 s / 0.4 s), times
 * the layers of a shot, before anyone else sounds: 64 covers that plus the world around it.
 * Why 64 is cheap: a voice is a native AudioBufferSourceNode -> GainNode (-> StereoPannerNode,
 * -> send gain) rendered on the audio thread with no script per render quantum, a few passes of
 * 128 samples each per 2.67 ms quantum at 48 kHz; the expensive nodes of the graph (the zone
 * reverb's convolver, the master compressors) sit on the buses and do not grow with the voices.
 * Nothing here claims the game's own voice limit; the ceiling is a CPU guard, not a mix choice.
 */
export const SOUND_MAX_VOICES = 64

/**
 * soundOccupiesVoice — THE SINGLE RULE of the voice ceiling, shared by the page player
 * (`ReplayAudioPlayer.play` / `playConclusion` / `playAnnouncer`) and by the export (`applyVoiceCap`).
 *
 * AN ANNOUNCER'S VOICE ESCAPES THE CEILING AND OCCUPIES NO VOICE: the conclusion (voice and
 * fanfare of MATCH end) and the "round ended" voice. The ceiling arbitrates between sounds OF
 * MIXED ACTION, all equivalent; an announcement is not one — it tells the course of the match, and it is
 * precisely at the moments it announces (round end, match end) that the last shots,
 * throws and explosions hold the eight voices: an announcement submitted to the ceiling would be refused
 * in silence.
 */
export function soundOccupiesVoice(sound: { conclusion?: boolean; announcer?: boolean }): boolean {
  return sound.conclusion !== true && sound.announcer !== true
}

/**
 * soundSurvivesPause — THE PAUSE CUTS ONLY WHAT IS NOT THE CONCLUSION. A distinct question from the
 * voice ceiling (`soundOccupiesVoice`): the "round ended" voice escapes the ceiling BUT
 * stops at the pause, like any line in flight on a stopped image; the match conclusion
 * (voice and fanfare) goes out at the moment playback stops by itself, and the pause that follows must not
 * cut it.
 */
export function soundSurvivesPause(sound: { conclusion?: boolean }): boolean {
  return sound.conclusion === true
}

/** What a sound is for the player: does it submit to the voice ceiling, does it survive the pause? */
interface SoundKind {
  voix: boolean
  survitALaPause: boolean
}

/**
 * A VOICE as the ceiling sees it, on the AUDIO clock (seconds): when it frees its slot (`endS`),
 * when its own fade begins (`fadeStartS`), and the LEVEL it plays at — the linear hold gain of the
 * sound (event gain x variation x distance), the master left out.
 */
export interface VoiceSlot {
  endS: number
  fadeStartS: number
  level: number
  /** A foot or movement sound (`ReplaySoundEvent.footstep`). */
  footstep?: boolean
  /** When it starts on the same clock (absent = treated as started long ago, its file's level unknown). */
  startS?: number
  /** Its file's peak per `LOUDNESS_WINDOW_S`, 1 at the loudest (`loudnessEnvelope`); absent = flat. */
  loudness?: Float32Array
  /** Playback rate, buffer offset and loop of the source, to read `loudness` at the right place. */
  rate?: number
  offsetS?: number
  loop?: boolean
}

/** Window of a file's loudness envelope, in seconds. */
export const LOUDNESS_WINDOW_S = 0.05

/**
 * loudnessEnvelope — a decoded file's peak per `LOUDNESS_WINDOW_S` over its channels, normalized to
 * 1 at its loudest window, so `level x envelope` is the voice's level at that moment of the file: a
 * shot's 4 s tail reads far below its onset. Absent when the buffer has no samples to read.
 *
 * A decoded file's samples never change, so the envelope is memoized per buffer (the WeakMap holds
 * `undefined` too, as the "no samples" answer): a fight asks for the same handful of buffers over
 * and over (every event of the busiest 30 s is one of them), and each fresh pass over the samples
 * is the file's whole length (0.45 ms a frame in a 4 v 4, profiles 2026-12-13). The player's own
 * cache (`loudnessOf`) and the export's (`mixReplayAudio`) are the same memo keyed by the stem;
 * this is the one all callers share.
 */
const envelopeCache = new WeakMap<AudioBuffer, Float32Array | undefined>()
export function loudnessEnvelope(buf: AudioBuffer): Float32Array | undefined {
  const hit = envelopeCache.get(buf)
  if (hit !== undefined || envelopeCache.has(buf)) return hit
  let out: Float32Array | undefined
  if (typeof buf.getChannelData === 'function' && buf.sampleRate > 0 && buf.length > 0) {
    const win = Math.max(1, Math.round(buf.sampleRate * LOUDNESS_WINDOW_S))
    out = new Float32Array(Math.ceil(buf.length / win))
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const d = buf.getChannelData(c)
      for (let i = 0; i < d.length; i++) {
        const a = Math.abs(d[i])
        const w = (i / win) | 0
        if (a > out[w]) out[w] = a
      }
    }
    let max = 0
    for (const v of out) if (v > max) max = v
    if (max <= 0) out = undefined
    else for (let i = 0; i < out.length; i++) out[i] /= max
  }
  envelopeCache.set(buf, out)
  return out
}

/**
 * voiceLevelAt — what a voice is heard at, at `atS`: its hold level, times its file's loudness at
 * that point of the file, times its own fade ramp; 0 once ended. A voice scheduled but not started
 * reads at its hold level.
 */
export function voiceLevelAt(v: VoiceSlot, atS: number): number {
  if (atS >= v.endS) return 0
  let g = v.level
  if (atS > v.fadeStartS && v.endS > v.fadeStartS) g *= (v.endS - atS) / (v.endS - v.fadeStartS)
  if (v.loudness && v.startS !== undefined && atS > v.startS) {
    let pos = (atS - v.startS) * (v.rate ?? 1) + (v.offsetS ?? 0)
    const fileS = v.loudness.length * LOUDNESS_WINDOW_S
    if (v.loop && fileS > 0) pos %= fileS
    const w = Math.floor(pos / LOUDNESS_WINDOW_S)
    g *= w < v.loudness.length ? v.loudness[w] : 0
  }
  return g
}

/**
 * voiceLevelOf — THE LEVEL a sound plays at, the one quantity the ceiling ranks voices by. Shared
 * by the page player and the export so both rank a voice the same.
 */
export function voiceLevelOf(draw?: { gainDb: number }, place?: { gain: number }): number {
  return (draw ? gainFromDb(draw.gainDb) : 1) * (place?.gain ?? 1)
}

/** What a voice plays on its dry path and on its zone reverb send (`voiceSendOf`). */
export interface VoiceSend {
  /** Its dry curve sounds at its distance (or it is not placed): the dry path is connected. */
  dryAlive: boolean
  /** It plays at all: dry alive, or its send alive. Silent on both, it is not played. */
  audible: boolean
  /** Its level for the voice ceiling (`admitVoice`). */
  rank: number
  /** The level its voice gain holds (the dry falloff when the dry plays, its own level when not). */
  gainLevel: number
  /** The send gain tapped after the voice gain (0: no send). */
  sendLevel: number
}

/**
 * voiceSendOf — THE REVERB SEND of one voice, the game's (Library wwise-engine-calls.md "Aux
 * sends", CONFIRMED), for the page player (`ReplayAudioPlayer.start`) and the export
 * (`applyVoiceCap`, `mixRender.placeMixSound`) alike: the chain's summed game aux send volume
 * (`reverbSendOf`) times the game aux curve at the emitter's distance (`place.aux`, 1 without
 * one), on top of the voice's own level (`voiceLevelOf(draw)`), separate from the dry falloff. A
 * placed voice whose dry curve is silent still plays when its game aux curve is not (the far tail):
 * dry off, the send alive. The send is tapped after the voice's gain: when the dry plays, that gain
 * holds the dry falloff (`place.gain`), divided back out. `wet` false (the announcer, the
 * conclusion, the intro) sends nothing.
 */
export function voiceSendOf(draw: { gainDb: number } | undefined, place: SoundPlacement | undefined, reverbDb: number | undefined, wet: boolean): VoiceSend {
  const tenue = voiceLevelOf(draw, place)
  const drawLevel = voiceLevelOf(draw)
  const sendRel = wet ? reverbSendOf(reverbDb) * (place?.aux ?? 1) : 0
  const dryAlive = !place || tenue >= INAUDIBLE_LEVEL
  return {
    dryAlive,
    audible: dryAlive || drawLevel * sendRel >= INAUDIBLE_LEVEL,
    rank: dryAlive ? tenue : drawLevel * sendRel,
    gainLevel: dryAlive ? tenue : drawLevel,
    sendLevel: dryAlive && place ? sendRel / place.gain : sendRel,
  }
}

/**
 * admitVoice — THE SINGLE RULE of the voice ceiling, on the audio clock, for the page player and
 * the export alike (`applyVoiceCap`).
 *
 * A slot is busy from its sound's start until its envelope ends (`endS`), measured on the clock
 * the sound plays on — never on the moment the browser happens to deliver `onended`, which a
 * busy main thread delays and which then held slots for sounds long finished.
 *
 * Under the ceiling, the sound passes. At the ceiling, it TAKES THE SLOT OF THE QUIETEST voice in
 * flight if that voice is strictly quieter than it, and is refused otherwise. Since the footsteps
 * of every Spartan entered the track (measured on d01ba030, the busiest 30 s of combat: 89% of the
 * events are footsteps, the ceiling sat full in the median second, and a first-come ceiling
 * refused 20-29% of the followed player's own sounds and 28-32% of the others' shots while 230
 * distant footsteps played), "first come" handed the slots to whatever was most frequent, not to
 * what is heard: the level is what the listener hears, so it is the rank. The followed player's
 * own sounds play at full level and outrank every placed sound; a far footstep is the first to go.
 *
 * A FOOTSTEP TAKES ONLY A FOOTSTEP'S SLOT. The footsteps are what fills the ceiling (92% of the
 * events of the busiest two minutes of the same match), they are the shortest and the most
 * redundant sounds of the track (one per stride), and they sit at -3 dB where the others' shots sit
 * at -4 dB: by level alone, a Spartan's step would cut the tail of a shot fired where he stands. So
 * a footstep competes with footsteps; a shot, a throw or an equipment takes any quieter slot.
 *
 * RANKED BY THE LEVEL NOW, AND A TIE GOES TO THE NEWER (2026-12-07, dfc00732: the followed
 * player's 8th Bandit shot was silent). A voice is ranked by what it is heard at at `atS`
 * (`voiceLevelAt`: its file's loudness there and its fade), never by the level it started at: a
 * shot's 4 s tail is far quieter than the shot that just fired. The quietest voice now gives its
 * slot to a newcomer at least as loud (on a tie, the older of the quietest goes), faded out over
 * `SOUND_STEAL_FADE_S`. A voice already in its fade can be taken too; it simply ranks low.
 *
 * THE FOLLOWED PLAYER'S OWN SOUND (`own`) IS NEVER REFUSED: at a full ceiling it takes the
 * quietest slot whatever its level. Only a placed sound strictly quieter than every voice in
 * flight, or a footstep with no footstep slot to take, is refused.
 */
export function admitVoice(
  slots: readonly VoiceSlot[],
  atS: number,
  level: number,
  footstep = false,
  own = false,
): { admit: false } | { admit: true; steal?: VoiceSlot } {
  let busy = 0
  let victim: VoiceSlot | undefined
  let victimLevel = Infinity
  for (const v of slots) {
    if (v.endS <= atS) continue
    busy++
    if (footstep && !own && !v.footstep) continue
    const now = voiceLevelAt(v, atS)
    if (!victim || now < victimLevel || (now === victimLevel && (v.startS ?? -Infinity) < (victim.startS ?? -Infinity))) {
      victim = v
      victimLevel = now
    }
  }
  if (busy < SOUND_MAX_VOICES) return { admit: true }
  if (victim && (own || victimLevel <= level)) return { admit: true, steal: victim }
  return { admit: false }
}

/**
 * Duration of the fade of a voice whose slot is taken (`admitVoice`), in seconds: the same short
 * ramp as the volume (`VOLUME_RAMP_S`), long enough not to click.
 */
export const SOUND_STEAL_FADE_S = 0.02

/**
 * SOUND_LOOKAHEAD_S — how far ahead of the playback the page schedules its sounds, in seconds of
 * real time, on the AUDIO clock (`start(when)`).
 *
 * The beat that reads the track runs in the animation loop: a sound used to start at the beat that
 * crossed it, so it came out as late as the frame was long, and every sound of a long frame came
 * out at the same instant. Measured on d01ba030 (busiest 30 s, beats 30-50 ms apart): median 25 ms
 * late, 90th percentile 44 ms, 10% of the sounds bunched on another's instant; with a 250 ms frame
 * every 5 s, 99th percentile 180 ms. Scheduled ahead, a sound starts at its own moment as long as
 * no gap between two beats exceeds the lookahead: 100 ms covers twice the slowest beat of that
 * measurement and a 10 fps stall, and is short enough that a jump or a pause cancels at most a
 * tenth of a second of sounds that had not started.
 */
export const SOUND_LOOKAHEAD_S = 0.1

/** soundKindOf — the two rules above for an ordinary sound, an announcement or a conclusion. */
function soundKindOf(sound: { conclusion?: boolean; announcer?: boolean }): SoundKind {
  return { voix: soundOccupiesVoice(sound), survitALaPause: soundSurvivesPause(sound) }
}

/**
 * Duration of the volume ramp, in seconds. Setting `gain.value` all at once while a sound
 * plays makes a CLICK (discontinuity) — at the volume cursor, which emits dozens of
 * values per second, that would be a crackle. 20 ms suffice and are not heard.
 */
export const VOLUME_RAMP_S = 0.02

/**
 * soundEnvelope computes the envelope of a source of `durationS` seconds: the moment where
 * the fade begins and the one where everything stops. Pure, tested (replaySound.test.ts).
 *
 * The sound plays until the END OF ITS FILE (delivery regulates the duration per
 * category), except beyond the safety ceiling. The fade is bounded to half of the sound
 * for the very short: without that, a 0.1 s sound would be a fade and nothing else.
 */
export function soundEnvelope(durationS: number): { fadeStartS: number; stopS: number } {
  const stopS = Math.min(Math.max(durationS, 0), SOUND_CUT_MAX_S)
  const fade = Math.min(SOUND_FADE_S, stopS / 2)
  return { fadeStartS: stopS - fade, stopS }
}

/**
 * The SHAPE of a burst sound (schema 71, lot M4b): held in loop for `holdS`, or cut to
 * `cutS` (the next shot of a loopless burst). Absent = the ordinary envelope.
 */
export interface SoundShape {
  holdS?: number
  cutS?: number
  /** The fade ending at `cutS`, in seconds. Absent = `SOUND_FADE_S`, bounded to half the sound. */
  cutFadeS?: number
  /**
   * The moment its slot was TAKEN by a louder sound (`admitVoice`), in seconds from its start: the
   * sound fades out there over `SOUND_STEAL_FADE_S`. Set by the export's ceiling only; the page
   * player cuts the voice in flight the same way.
   */
  stealS?: number
}

/**
 * Duration of the RELEASE of a held sound, in seconds: the loop dies out in 50 ms at the release of the
 * trigger — enough not to click, short enough that the tail shot that follows reads.
 */
export const SOUND_HOLD_RELEASE_S = 0.05

/**
 * soundEnvelopeOf — the envelope of a sound ACCORDING TO ITS SHAPE: held (loop until `holdS`, then
 * release), cut (stop at `cutS`, fade bounded to half), or ordinary (`soundEnvelope`).
 * Pure, and the SAME for playback and for the export.
 */
export function soundEnvelopeOf(
  durationS: number,
  shape?: SoundShape,
): { fadeStartS: number; stopS: number; loop: boolean } {
  const env = shapedEnvelope(durationS, shape)
  const steal = shape?.stealS
  if (steal !== undefined && steal >= 0 && steal < env.fadeStartS) {
    return { fadeStartS: steal, stopS: steal + SOUND_STEAL_FADE_S, loop: env.loop }
  }
  return env
}

/** shapedEnvelope — the envelope of a held, cut or ordinary sound, before any taken slot. */
function shapedEnvelope(durationS: number, shape?: SoundShape): { fadeStartS: number; stopS: number; loop: boolean } {
  if (shape?.holdS !== undefined && shape.holdS > 0) {
    const hold = Math.min(shape.holdS, SOUND_CUT_MAX_S)
    return { fadeStartS: hold, stopS: hold + SOUND_HOLD_RELEASE_S, loop: true }
  }
  if (shape?.cutS !== undefined && shape.cutS > 0) {
    const stopS = Math.min(Math.max(durationS, 0), shape.cutS, SOUND_CUT_MAX_S)
    // The file ends first: its own ordinary end. Cut before it: the event's own fade when it has one.
    const fade = shape.cutFadeS !== undefined && stopS < durationS ? shape.cutFadeS : SOUND_FADE_S
    return { fadeStartS: stopS - Math.min(fade, stopS / 2), stopS, loop: false }
  }
  return { ...soundEnvelope(durationS), loop: false }
}

/** soundShapeOf — the shape of an event of the track, in seconds. */
export function soundShapeOf(e: { holdMs?: number; cutMs?: number; cutFadeMs?: number }): SoundShape | undefined {
  if (e.holdMs !== undefined) return { holdS: e.holdMs / 1000 }
  if (e.cutMs !== undefined) {
    return e.cutFadeMs !== undefined ? { cutS: e.cutMs / 1000, cutFadeS: e.cutFadeMs / 1000 } : { cutS: e.cutMs / 1000 }
  }
  return undefined
}

/** A sound of the player, in flight or scheduled: its nodes and its slot on the audio clock. */
interface LiveVoice extends VoiceSlot {
  src: AudioBufferSourceNode
  gain: GainNode
  /** The level the voice's gain node holds on its plateau (`level` is its rank for the ceiling). */
  gainLevel: number
  startS: number
  survitALaPause: boolean
  voix: boolean
  loop: boolean
}

/**
 * ReplayAudioPlayer — context, master volume, buffer cache, enveloped playback.
 *
 * The constructor MUST be called in a user gesture (click on the sound button).
 */
export class ReplayAudioPlayer {
  private ctx: AudioContext
  private master: GainNode
  /** URL -> decoded buffer, or null = absent/undecodable (memorized silence). */
  private buffers = new Map<string, AudioBuffer | null>()
  /** URL -> loading in progress: one request per URL, and a promise we can await. */
  private loading = new Map<string, Promise<void>>()
  /**
   * ALL the sounds in flight or scheduled (a pause cuts everything off, not only the held
   * bursts), with their slot on the audio clock. `survitALaPause` is true only for a CONCLUSION
   * of match (fanfare, end announcer): it goes out at the very moment playback stops by itself at
   * the bound, and the pause that follows must not cut it (`soundSurvivesPause`). `voix` says
   * whether it holds a slot of the ceiling; `loop` marks a HELD sound (full-auto fire burst),
   * which the jump cuts too.
   */
  private live = new Set<LiveVoice>()
  /** The live voices with their own filters over distance (`VoiceFilters`), released with the voice. */
  private filtered = new Set<FilteredVoice>()
  /** Distance chain (instance setting, admin page). Null = NO node added:
   *  the signal path stays the original one, source -> envelope -> master. */
  private distGain: GainNode | null = null
  private distFilter: BiquadFilterNode | null = null
  /**
   * THE RECORDING FAUCET (2026-08-26): a second output, wired IN PARALLEL with
   * `ctx.destination`, whose track goes to the `MediaRecorder` of the video capture.
   *
   * It exists only if demanded (`recordingTrack`): a replay we do not film does not
   * pay for one more node. Once born it STAYS — a following recording resumes the
   * same track, and recreating it at each clip would leave nodes behind it.
   */
  private recordDest: MediaStreamAudioDestinationNode | null = null
  /**
   * The last node BEFORE the output: `master` without distance chain, `distFilter` with.
   * Following it is what allows the faucet to wire to the RIGHT place — wiring `master`
   * while the distance chain is set would record a sound that no one hears.
   */
  private out: AudioNode
  /**
   * THE REVERB SEND (`zoneReverb.ts`): every world sound (`play`, and the buses asked `wet`) feeds
   * it as well as the master; the zone reverb hangs its convolvers on it and returns them to the
   * master. Nothing hangs on it until a map's reverbs load, and an unconnected gain costs nothing.
   * The announcer, the intro music and the match conclusion stay dry: they are not in the world.
   */
  private send: GainNode
  /**
   * THE GAME'S TWO MASTER BUSES (`masterBus.ts`), each into its own instance of the game's master
   * compressor, both feeding `master` (the volume). The compressors sit in front of the volume so
   * the volume setting never changes how hard they work. `mix` is the world's (`44148a3c`: the
   * other players, the buses, the reverb return); `ownMix` the followed player's own
   * (`624ab2d3`: first-person shot and foley), so the own shot no longer ducks the world nor the
   * reverse. Which sound goes where: `play`'s `own` (INFERRED from the sound having no place).
   */
  private mix: AudioNode
  private ownMix: AudioNode
  /**
   * THE GAME'S AUDIO SETTINGS (`gameAudioSettings.ts`, the mix manifest `mix.json`): one gain node
   * per output bus a sound names (`chainNode`: the sliders and Dynamic Range trims of its bus chain
   * below the master), each master bus's own fader after its compressor (`worldFader`, `ownFader`:
   * the master slider; a bus volume is post-effect), the reverb return through the reverb group bus
   * `14ba04a5` (`reverbReturn`: the sfx slider), and the compressors' bypass (Dynamic Mode). A
   * settings change sets these gains: live, on what is already playing too.
   */
  private worldFader: GainNode
  private ownFader: GainNode
  private reverbReturn: GainNode
  private compressors: MasterCompressor[]
  private readonly uninstallDebugHook: () => void
  private chains = new Map<string, { node: GainNode; bus: string | undefined }>()
  private gameMix: { buses: Map<string, MixBus>; settings: GameAudioSettings } | null = null

  /** `volume` is set AT CONSTRUCTION: a default gain at 1 would pass the first
   *  sound at full before the user's preference is applied. */
  constructor(volume: number) {
    this.ctx = new AudioContext()
    this.master = this.ctx.createGain()
    this.master.gain.value = Math.min(Math.max(volume, 0), 1)
    const world = masterCompressor(this.ctx)
    this.worldFader = this.ctx.createGain()
    world.output.connect(this.worldFader)
    this.worldFader.connect(this.master)
    this.mix = world.input
    const own = masterCompressor(this.ctx)
    this.ownFader = this.ctx.createGain()
    own.output.connect(this.ownFader)
    this.ownFader.connect(this.master)
    this.ownMix = own.input
    this.compressors = [world, own]
    this.uninstallDebugHook = installSoundDebugHook(world, own, () => this.gameMix?.settings ?? null, () => this.recordingTrack())
    this.reverbReturn = this.ctx.createGain()
    this.reverbReturn.connect(this.mix)
    this.send = this.ctx.createGain()
    this.out = this.master
    this.connectOut(this.master)
  }

  /** reverbBus — the context, the send every world sound feeds, and the master to return into. */
  reverbBus(): { ctx: BaseAudioContext; send: AudioNode; out: AudioNode } {
    return { ctx: this.ctx, send: this.send, out: this.reverbReturn }
  }

  /**
   * setGameAudio applies the game's Audio settings over the mix manifest's bus graph: every chain
   * node, both master faders, the reverb return and the compressors' bypass, at once. Before it is
   * called (no manifest yet), every gain is 1 and both compressors run, as before the settings.
   */
  setGameAudio(buses: Map<string, MixBus>, settings: GameAudioSettings): void {
    this.gameMix = { buses, settings }
    this.worldFader.gain.value = masterGain(buses, WORLD_MASTER, settings)
    this.ownFader.gain.value = masterGain(buses, OWN_MASTER, settings)
    this.reverbReturn.gain.value = chainGainBelowMaster(buses, SFX_STAND_IN, settings)
    const [world, own] = this.compressors
    world.setBypass(!compressorRuns(buses.get(WORLD_MASTER), settings))
    own.setBypass(!compressorRuns(buses.get(OWN_MASTER), settings))
    for (const c of this.chains.values()) c.node.gain.value = chainGainBelowMaster(buses, c.bus, settings)
  }

  /**
   * chainNode is the gain node of a sound's output bus (`bus`, 8 hex digits; none: the sfx chain,
   * INFERRED, `gameAudioSettings.SFX_STAND_IN`) into the world or own master, made once per bus and
   * master and kept.
   */
  private chainNode(bus: string | undefined, own: boolean): AudioNode {
    const key = `${own ? 'own' : 'world'}:${bus ?? ''}`
    let c = this.chains.get(key)
    if (!c) {
      const node = this.ctx.createGain()
      node.gain.value = this.gameMix ? chainGainBelowMaster(this.gameMix.buses, bus, this.gameMix.settings) : 1
      node.connect(own ? this.ownMix : this.mix)
      c = { node, bus }
      this.chains.set(key, c)
    }
    return c.node
  }

  /**
   * connectOut wires a node to the OUTPUTS: the speakers always, and the
   * recording faucet when it exists. The three points of the class that reached
   * `ctx.destination` go through here — otherwise setting the distance chain during
   * a recording would cut the sound of the clip without cutting that of the speakers.
   */
  private connectOut(node: AudioNode): void {
    this.out = node
    node.connect(this.ctx.destination)
    if (this.recordDest) node.connect(this.recordDest)
  }

  /**
   * recordingTrack returns the audio track to join to a video, or `null` if this browser does
   * not know how to make one. The faucet is created ON FIRST REQUEST, then kept.
   */
  recordingTrack(): MediaStreamTrack | null {
    if (typeof this.ctx.createMediaStreamDestination !== 'function') return null
    if (!this.recordDest) {
      this.recordDest = this.ctx.createMediaStreamDestination()
      // The faucet is born AFTER the wiring: it therefore must be re-hooked to the current output,
      // the very one the speakers receive.
      this.out.connect(this.recordDest)
    }
    return this.recordDest.stream.getAudioTracks()[0] ?? null
  }

  /**
   * setVolume adjusts the master volume (bounded 0..1) by a SHORT RAMP: that is what
   * distinguishes a setting from a click. Volume 0 = cut-off — the sounds already in flight die out
   * with the master, none is left in the background.
   */
  setVolume(v: number): void {
    const t0 = this.ctx.currentTime
    const g = this.master.gain
    g.cancelScheduledValues(t0)
    g.setValueAtTime(g.value, t0)
    g.linearRampToValueAtTime(Math.min(Math.max(v, 0), 1), t0 + VOLUME_RAMP_S)
  }

  /**
   * setDistance sets or removes the distance chain (attenuation + low-pass) BETWEEN the
   * master and the output. Instance setting (admin): at 0%, `chain` is null and the two
   * nodes are disconnected — the extracted file plays as is, "pure sounds" requirement.
   */
  setDistance(chain: DistanceChain | null): void {
    this.master.disconnect()
    if (!chain) {
      this.connectOut(this.master)
      return
    }
    if (!this.distGain || !this.distFilter) {
      this.distGain = this.ctx.createGain()
      this.distFilter = this.ctx.createBiquadFilter()
      this.distFilter.type = 'lowpass'
      this.distGain.connect(this.distFilter)
    }
    this.distGain.gain.value = gainFromDb(chain.gainDb)
    this.distFilter.frequency.value = chain.cutoffHz
    this.distFilter.disconnect()
    this.connectOut(this.distFilter)
    this.master.connect(this.distGain)
  }

  /**
   * engineBus — THE PORT OF THE VEHICLE ENGINES (`vehicleEnginePlayer.ts`): the context, a
   * dedicated gain bus wired to the MASTER, and access to the buffers already decoded.
   *
   * The bus goes through `master` and not through the output: the engines thus follow the volume
   * set, the distance chain AND the recording faucet without any of the three having
   * to know their existence. The bus gain (0.85, user decision of 2026-09-04) is
   * set by the caller — this player knows no engine rule. `wet` also feeds the bus to the zone
   * reverb's send (world sounds: engines, shields; not the ambient beds, which are room tone).
   * `own` wires the bus to the OWN master instead (`masterBus.playsOnOwnBus`): the first-person
   * engine of the vehicle the followed player drives. `send` is the zone reverb's send at the
   * bus's gain, for a caller that feeds it per source at the source's own game send (the
   * engines' layers, `vehicleEnginePlayer.ts`) instead of the whole bus at the reference (`wet`).
   */
  engineBus(gain: number, wet = false, own = false): { ctx: BaseAudioContext; out: AudioNode; send: AudioNode; bufferOf: (url: string) => AudioBuffer | null | undefined; busOut: (bus: string | undefined) => AudioNode } {
    const send = this.ctx.createGain()
    send.gain.value = gain
    send.connect(this.send)
    const bus = this.ctx.createGain()
    bus.gain.value = gain
    bus.connect(this.chainNode(undefined, own))
    if (wet) bus.connect(this.send)
    // A source that names its own output bus (an ambience loop) plays through a twin of this bus
    // into that bus's chain node instead (the game's Audio settings), made once per bus id.
    const twins = new Map<string, GainNode>()
    const busOut = (id: string | undefined): AudioNode => {
      if (!id) return bus
      let twin = twins.get(id)
      if (!twin) {
        twin = this.ctx.createGain()
        twin.gain.value = gain
        twin.connect(this.chainNode(id, own))
        if (wet) twin.connect(this.send)
        twins.set(id, twin)
      }
      return twin
    }
    return { ctx: this.ctx, out: bus, send, bufferOf: (url) => this.buffers.get(url), busOut }
  }

  /** resume restarts the context (to call in the activation gesture). */
  resume(): void {
    void this.ctx.resume()
  }

  /**
   * dispose releases the player for good (unmount of the component): the debug hook it published,
   * the decoded buffers, the compressors' worklets (a running AudioWorkletNode outlives its closed
   * context and held this whole player, every decoded sound with it, 0.6 to 0.75 GB per match,
   * `masterBus` `dispose`), then, once they stopped, the context.
   */
  dispose(): void {
    this.uninstallDebugHook()
    this.buffers.clear()
    // The context closes only once the worklets stopped (a closed context never lets them).
    void Promise.all(this.compressors.map((c) => c.dispose())).then(() => this.ctx.close())
  }

  /**
   * preload loads and decodes the URLs not yet known, in background. A failure
   * (404, decoding) is memorized as absent: never a re-attempt per event.
   */
  preload(urls: Iterable<string>): void {
    for (const url of urls) {
      if (this.buffers.has(url) || this.loading.has(url)) continue
      this.loading.set(url, this.load(url))
    }
  }

  /**
   * evict forgets decoded sounds no longer near the playback (`useReplaySound`'s rolling window):
   * a voice playing one keeps its own reference, and a later need decodes it again. One still
   * loading is left alone.
   */
  evict(urls: Iterable<string>): void {
    for (const url of urls) if (!this.loading.has(url)) this.buffers.delete(url)
  }

  private async load(url: string): Promise<void> {
    try {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const raw = await res.arrayBuffer()
      const buf = await this.ctx.decodeAudioData(raw)
      this.buffers.set(url, buf)
      this.loudnessOf(buf) // read once here, off the play path

    } catch (err) {
      // Clean silence AND said: a manifest asset missing at runtime is a
      // deployment anomaly, not a nominal case — a trace, not one per kill.
      console.warn('replay 3D: sound unavailable, silence:', url, err)
      this.buffers.set(url, null)
    } finally {
      this.loading.delete(url)
    }
  }

  /**
   * play plays an already loaded URL: full hold then fade (soundEnvelope), at `slot.when` on the
   * audio clock (`timeAt`), or now when it is absent or already past; `slot.footstep` marks a foot
   * sound for the ceiling (`admitVoice`); `slot.own` sends it to the own master bus instead of the
   * world's (`masterBus.playsOnOwnBus`). Not yet loaded (scrub
   * before the end of the preload) or absent: silence, never a wait — a sound late on its image is
   * worse than a missed sound.
   */
  play(url: string, draw?: SoundDraw, shape?: SoundShape, place?: SoundPlacement, slot: { when?: number; footstep?: boolean; reverbDb?: number; own?: boolean; bus?: string; filters?: VoiceFilters; pos?: ChainPositioning } = {}): void {
    this.start(url, soundKindOf({}), { draw, shape, place, when: slot.when, footstep: slot.footstep, wet: true, reverbDb: slot.reverbDb, own: slot.own, bus: slot.bus, filters: slot.filters, pos: slot.pos })
  }

  /**
   * retuneFilters — every live voice with its own filters (`play`'s `filters`) re-read at the
   * listener's distance now, each cutoff ramped over the game's 8 buffers (`FILTER_RAMP_S`).
   * Cheap when nothing is filtered (an empty set); the page beat calls it.
   */
  retuneFilters(listener: SoundListener | null): void {
    if (!listener || this.filtered.size === 0) return
    const t0 = this.ctx.currentTime
    for (const f of this.filtered) {
      const c = voiceCutoffsAt(f.curves, listenerDistance(listener, f.at))
      if (f.lp) rampCutoff(f.lp, lowpassHzOf(c, this.ctx.sampleRate), t0)
      if (f.hp) rampCutoff(f.hp, c.highpassHz ?? 0, t0)
    }
  }

  /** filterNode — a Butterworth biquad (the game's Q, `WEB_AUDIO_BUTTERWORTH_Q_DB`) at `hz`. */
  private filterNode(type: 'lowpass' | 'highpass', hz: number): BiquadFilterNode {
    const f = this.ctx.createBiquadFilter()
    f.type = type
    f.Q.value = WEB_AUDIO_BUTTERWORTH_Q_DB
    f.frequency.value = hz
    return f
  }

  /**
   * playConclusion plays an END OF MATCH sound (announcer's voice, fanfare): same envelope as
   * `play`, but OUTSIDE THE CEILING and without counting a voice — rule and reason: `soundOccupiesVoice`.
   */
  playConclusion(url: string, bus?: string): void {
    this.start(url, soundKindOf({ conclusion: true }), { bus })
  }

  /**
   * playAnnouncer plays a TRACK ANNOUNCER'S VOICE ("round ended"): same envelope as
   * `play`, OUTSIDE THE CEILING and without counting a voice — rule and reason: `soundOccupiesVoice`.
   * `when` as for `play`.
   */
  playAnnouncer(url: string, when?: number, bus?: string): void {
    this.start(url, soundKindOf({ announcer: true }), { when, bus })
  }

  /**
   * timeAt — THE AUDIO-CLOCK MOMENT of a page moment (`performance.now()` milliseconds): what
   * `play(…, when)` takes. The page's animation loop dates its frames on the page clock, the
   * sources start on the audio clock; the two are read together here, so a sound scheduled ahead
   * lands at its frame's moment whatever the beat that scheduled it. A past moment reads as now.
   */
  timeAt(pageMs: number, nowPageMs: number = performance.now()): number {
    const t = this.ctx.currentTime
    return Math.max(t, t + (pageMs - nowPageMs) / 1000)
  }

  /** Is the URL decoded (buffer ready, not a memorized absent)? */
  isLoaded(url: string): boolean {
    return !!this.buffers.get(url)
  }

  /** Resolves when the loading of the URL is done, successful or not; launches it if needed. */
  whenLoaded(url: string): Promise<void> {
    this.preload([url])
    return this.loading.get(url) ?? Promise.resolve()
  }

  /**
   * playFrom plays like `play` (ordinary path, voice ceiling), but entering the buffer at
   * `offsetS`: a sound that went out late stays aligned on the moment it should have gone out (intro
   * music, A4.9). The rest of the envelope is offset by that much.
   */
  playFrom(url: string, offsetS: number, bus?: string): void {
    this.start(url, soundKindOf({}), { offsetS, bus })
  }

  /** start places an enveloped source; `kind` says whether it submits to the ceiling (and holds it) and whether the pause cuts it. */
  private start(
    url: string,
    kind: SoundKind,
    opts: { draw?: SoundDraw; shape?: SoundShape; offsetS?: number; place?: SoundPlacement; when?: number; footstep?: boolean; wet?: boolean; reverbDb?: number; own?: boolean; bus?: string; filters?: VoiceFilters; pos?: ChainPositioning } = {},
  ): void {
    const footstep = opts.footstep === true
    const { draw, shape, place } = opts
    const offsetS = opts.offsetS ?? 0
    const { voix, survitALaPause } = kind
    const buf = this.buffers.get(url)
    if (!buf) {
      if (buf === undefined) this.preload([url])
      return
    }
    const now = this.ctx.currentTime
    const t0 = Math.max(now, opts.when ?? now)
    const env = soundEnvelopeOf(buf.duration, shape)
    const [fadeStartS, stopS, loop] = [env.fadeStartS - offsetS, env.stopS - offsetS, env.loop]
    // The VARIATION of this playback (the game's RANGED ranges, drawn upstream): a gain
    // of start and a playback speed. Without a draw, the hold is at 1 — unchanged. The PLACE
    // (`place`) multiplies it: a spatialized sound is lower according to its distance, at the same
    // wiring as a non-spatialized sound when we do not ask for one. It is also the voice's rank.
    // THE REVERB SEND and the dry, decided once for the page and the export (`voiceSendOf`).
    // Silent on both, it is not played and spends no voice.
    const { dryAlive, audible, rank, gainLevel, sendLevel } = voiceSendOf(draw, place, opts.reverbDb, opts.wet === true)
    if (!audible) return
    const rate = draw?.playbackRate ?? 1
    const loudness = this.loudnessOf(buf)
    if (voix) {
      const verdict = admitVoice(this.slotsAt(now), t0, rank, footstep, opts.own === true)
      if (!verdict.admit) return
      if (verdict.steal) this.cut(verdict.steal as LiveVoice, t0, SOUND_STEAL_FADE_S)
    }
    // The output bus's node first (made once per bus), then the voice's own nodes.
    const dest = this.chainNode(opts.bus, opts.own === true)
    const gain = this.ctx.createGain()
    gain.gain.setValueAtTime(gainLevel, t0)
    gain.gain.setValueAtTime(gainLevel, t0 + fadeStartS)
    gain.gain.linearRampToValueAtTime(0, t0 + stopS)
    const src = this.ctx.createBufferSource()
    src.buffer = buf
    src.loop = loop
    if (draw && draw.playbackRate !== 1) src.playbackRate.value = draw.playbackRate
    // THE VOICE'S OWN FILTERS (`VoiceFilters`, an event sound layer's attenuation LPF/HPF curves):
    // one Butterworth biquad per curve, made with the voice, source -> high-pass -> low-pass -> gain.
    let filtered: FilteredVoice | null = null
    if (opts.filters) {
      const { curves, at, distance } = opts.filters
      const c = voiceCutoffsAt(curves, distance)
      const hp = curves.highPass?.length ? this.filterNode('highpass', c.highpassHz ?? 0) : null
      const lp = curves.lowPass?.length ? this.filterNode('lowpass', lowpassHzOf(c, this.ctx.sampleRate)) : null
      let tail: AudioNode = src
      for (const f of [hp, lp]) {
        if (!f) continue
        tail.connect(f)
        tail = f
      }
      tail.connect(gain)
      if (hp || lp) {
        filtered = { curves, at, lp, hp }
        this.filtered.add(filtered)
      }
    } else {
      src.connect(gain)
    }
    // THE CHANNEL FOLD AND PAN LAW, the game's (`panLaw.ts`): a placed voice is 3D at its bearing,
    // one whose chain is 3D without a place 3D dead ahead, a 2D balance-fade stereo take by
    // its PAN_LR, any other 2D; either way it leaves its chain as exactly two channels.
    const nCh = channelsOf(buf)
    const fold = wireVoiceFold(this.ctx, gain, nCh, foldRoute(voiceMatrix(nCh, place, undefined, opts.pos)))
    const out: AudioNode = fold.out
    if (dryAlive) out.connect(dest)
    // The send (`sendLevel`, above) is tapped after the voice's gain. A node only when it differs
    // from 1, none when dry.
    let sendGain: GainNode | null = null
    if (sendLevel === 1) out.connect(this.send)
    else if (sendLevel > 0) {
      sendGain = this.ctx.createGain()
      sendGain.gain.value = sendLevel
      out.connect(sendGain)
      sendGain.connect(this.send)
    }
    // A HELD SOUND (`loop`) is held back: the pause and the jump cut it (`stopHeld`), otherwise a
    // burst of ten seconds would keep firing on a stopped image.
    const voice: LiveVoice = {
      src, gain, survitALaPause, voix, loop,
      startS: t0, fadeStartS: t0 + fadeStartS, endS: t0 + stopS, level: rank, gainLevel, footstep,
      loudness, rate, offsetS,
    }
    this.live.add(voice)
    // `onended` only RELEASES THE NODES: the slot is already free on the audio clock (`endS`),
    // whenever the browser gets round to delivering this event.
    src.onended = () => {
      this.live.delete(voice)
      src.disconnect()
      gain.disconnect()
      for (const n of fold.nodes) n.disconnect()
      if (sendGain) sendGain.disconnect()
      if (filtered) {
        this.filtered.delete(filtered)
        filtered.hp?.disconnect()
        filtered.lp?.disconnect()
      }
    }
    src.start(t0, offsetS)
    src.stop(t0 + stopS)
  }

  /** Each decoded file's loudness envelope, read once (`loudnessEnvelope`). */
  private loudness = new WeakMap<AudioBuffer, Float32Array | null>()

  private loudnessOf(buf: AudioBuffer): Float32Array | undefined {
    let env = this.loudness.get(buf)
    if (env === undefined) {
      env = loudnessEnvelope(buf) ?? null
      this.loudness.set(buf, env)
    }
    return env ?? undefined
  }

  /** slotsAt — the voices that hold a slot of the ceiling and have not ended by `t` (audio clock). */
  private slotsAt(t: number): LiveVoice[] {
    const out: LiveVoice[] = []
    for (const v of this.live) if (v.voix && v.endS > t) out.push(v)
    return out
  }

  /**
   * cut fades a voice out from `atS` over `fadeS` (no click) and frees its slot there. A voice
   * scheduled to start after `atS` never sounds. `atS` is never before now.
   */
  private cut(v: LiveVoice, atS: number, fadeS: number): void {
    const g = v.gain.gain
    g.cancelScheduledValues(atS)
    if (atS < v.startS) {
      g.setValueAtTime(0, atS)
      v.src.stop(atS)
    } else {
      // On its plateau (or already fading): hold the gain it has at `atS` on its own envelope
      // (a slot may now be taken mid-fade, `admitVoice`), then ramp down.
      const held = atS < v.fadeStartS || v.endS <= v.fadeStartS ? v.gainLevel : v.gainLevel * Math.max(0, (v.endS - atS) / (v.endS - v.fadeStartS))
      g.setValueAtTime(held, atS)
      g.linearRampToValueAtTime(0, atS + fadeS)
      v.src.stop(atS + fadeS)
    }
    v.endS = Math.min(v.endS, atS)
    v.fadeStartS = Math.min(v.fadeStartS, atS)
  }

  /** stopHeld cuts off the HELD sounds in flight (volume ramp), at the pause and the jump. */
  stopHeld(): void {
    const t0 = this.ctx.currentTime
    for (const v of this.live) {
      if (!v.loop || v.endS <= t0) continue
      this.cut(v, t0, VOLUME_RAMP_S)
      this.live.delete(v)
    }
  }

  /**
   * cancelPending drops the sounds SCHEDULED AHEAD that have not started yet (`SOUND_LOOKAHEAD_S`):
   * at a jump, they belong to the moment left. What already sounds plays out, as before.
   */
  cancelPending(): void {
    const t0 = this.ctx.currentTime
    for (const v of this.live) {
      if (v.startS <= t0) continue
      this.cut(v, t0, VOLUME_RAMP_S)
      this.live.delete(v)
    }
  }

  /**
   * stopAll cuts off EVERYTHING that is in flight or scheduled (volume ramp), conclusion excepted
   * (`soundSurvivesPause`): that is the PAUSE. A vehicle explosion, a line, the voice of
   * round or the intro excerpt do not end on a stopped image; stopHeld only covered
   * the held bursts.
   */
  stopAll(): void {
    const t0 = this.ctx.currentTime
    for (const v of this.live) {
      if (v.survitALaPause) continue
      this.cut(v, t0, VOLUME_RAMP_S)
      this.live.delete(v)
    }
  }
}
