// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * projectileLoopMix.ts — THE PROJECTILES' FLIGHT LOOPS IN THE OUT-OF-REAL-TIME EXPORT: the same
 * voices as the page (`projectileLoops.ts`, handed over by `useReplaySound.exportTrack`), the same
 * decision per moment as the live player (`loopFrameOf`: offset into the take, level and rate from
 * the listener's distance), placed in advance in the mix's `OfflineAudioContext`.
 *
 *  - A voice is bounded to the exported range: one launched before the range starts at the range's
 *    start, mid-take at its offset; one that outlasts the range is cut at the range's end.
 *  - The source moves and so does the clip's listener (`MixOptions.listenerAt`, the export camera):
 *    every `RTPC_STEP_S` (the engines' automation step, `vehicleEngineMix.ts`) the level node, the
 *    source's playback rate and the emitter chain (falloff gain, pan, low-pass and high-pass, by
 *    `emitterPlacementAt`, as the live player places them) are set for that moment.
 *  - Like the engines and the ambience they are SOUND EFFECTS (the `sfx` track) and count in no
 *    voice ceiling. No reverb send, as live (OPEN in docs/TODO.md).
 */
import { emitterPlacementAt, wireEmitterChain } from './ambienceBed'
import type { AmbienceEmitter, AmbienceFalloff } from './ambienceZones'
import { footTakeStem } from './footstepManifest'
import type { MixSource } from './mixRender'
import { shiftedTime } from './mixTime'
import { channelsOf } from './panLaw'
import { loopFrameOf, type LoopPos } from './projectileLoopPlayer'
import type { LoopVoice } from './projectileLoops'
import type { SoundListener } from './soundSpatial'
import { RTPC_STEP_S } from './vehicleEngineMix'

/** What the page hands the export (`useReplayEngineSound.loopsForExport`): the voices and where each projectile is. */
export interface ProjectileLoopTrack {
  voices: readonly LoopVoice[]
  posOf: (projectile: number, ms: number) => LoopPos | null
}

/** One automation point of a voice, on the clip axis (seconds): `loopFrameOf` at that moment. */
export interface LoopMixPoint {
  tS: number
  /** The whole gain by distance (falloff included), for reading; the render sets `level` and the chain. */
  gain: number
  /** The level node's share: the distance RTPC volume and the lsnd radius (the falloff is the chain's). */
  level: number
  rate: number
  /** The projectile's place and the listener there, for the emitter chain's placement. */
  at: LoopPos | null
  listener: SoundListener | null
}

/** One voice placed in the clip. */
export interface LoopMixSegment {
  voice: LoopVoice
  stem: string
  /** Start on the clip axis (seconds) and the offset into the take there (seconds). */
  startS: number
  offsetS: number
  /** The voice's end or the range's, whichever is first, on the clip axis. */
  stopS: number
  points: LoopMixPoint[]
}

/** planLoopSegments — the voices of the range as segments with their automation points (pure, tested). */
export function planLoopSegments(
  track: ProjectileLoopTrack,
  bounds: { startMs: number; endMs: number },
  listenerAt: ((ms: number) => SoundListener | null) | undefined,
): LoopMixSegment[] {
  const out: LoopMixSegment[] = []
  for (const v of track.voices) {
    const a = Math.max(v.startMs, bounds.startMs)
    const b = Math.min(v.endMs, bounds.endMs)
    if (b <= a) continue
    const startS = (a - bounds.startMs) / 1000
    const stopS = (b - bounds.startMs) / 1000
    const points: LoopMixPoint[] = []
    // Stepped from the voice's start in the clip, by whole steps (no drift).
    for (let k = 0; startS + k * RTPC_STEP_S < stopS; k++) {
      const tS = startS + k * RTPC_STEP_S
      const ms = bounds.startMs + tS * 1000
      const listener = listenerAt?.(ms) ?? null
      const e = loopFrameOf([v], ms, listener, track.posOf)[0]
      if (!e) continue
      points.push({ tS, gain: e.gain, level: e.level, rate: e.rate, at: e.at, listener })
    }
    out.push({ voice: v, stem: footTakeStem(v.take.file), startS, offsetS: (a - v.startMs) / 1000, stopS, points })
  }
  return out
}

/** The stems the export decodes for the loops (every take a voice of the match names). */
export function loopMixStems(track: ProjectileLoopTrack | undefined): string[] {
  return track ? [...new Set(track.voices.map((v) => footTakeStem(v.take.file)))] : []
}

/**
 * projectileLoopSources — the segments as mix sources through the live emitter chain. `chainGainOf`
 * is the game's Audio settings' gain for a take's output bus (the live `busOut` chain node).
 */
export function projectileLoopSources(
  segments: readonly LoopMixSegment[],
  bufferOf: (stem: string) => AudioBuffer | null | undefined,
  chainGainOf: (bus: string | undefined) => number = () => 1,
): MixSource[] {
  const out: MixSource[] = []
  for (const seg of segments) {
    const buf = bufferOf(seg.stem)
    if (!buf || seg.offsetS >= buf.duration || seg.points.length === 0) continue
    const f = seg.voice.filters as AmbienceFalloff | undefined
    const channels = channelsOf(buf)
    const authored = 10 ** (seg.voice.take.gainDb / 20) * chainGainOf(seg.voice.take.bus)
    out.push({
      startS: seg.startS,
      endS: seg.stopS,
      wire: (ctx, destination, originS) => {
        const at = (t: number) => shiftedTime(t, originS, ctx.sampleRate)
        const src = ctx.createBufferSource()
        src.buffer = buf
        src.loop = false
        const level = ctx.createGain()
        level.gain.setValueAtTime(0, at(seg.startS))
        src.connect(level)
        const chain = wireEmitterChain(ctx, level, f, channels, at(seg.startS))
        for (const p of seg.points) {
          const t = at(p.tS)
          level.gain.setValueAtTime(p.level * authored, t)
          src.playbackRate.setValueAtTime(p.rate, t)
          const place = emitterPlacementAt({ position: p.at ? [p.at.x, p.at.y, p.at.z] : [0, 0, 0] } as AmbienceEmitter, f, p.at ? p.listener : null, channels)
          chain.gain.gain.setValueAtTime(f ? place.gain : 1, t)
          if (chain.pan) chain.pan.pan.setValueAtTime(place.pan, t)
          if (place.cutoffs) {
            if (chain.lp && place.cutoffs.lowpassHz !== null) chain.lp.frequency.setValueAtTime(place.cutoffs.lowpassHz, t)
            if (chain.hp && place.cutoffs.highpassHz !== null) chain.hp.frequency.setValueAtTime(place.cutoffs.highpassHz, t)
          }
        }
        chain.gain.connect(destination)
        src.start(at(seg.startS), seg.offsetS)
        src.stop(at(seg.stopS))
        return [level, chain.gain]
      },
    })
  }
  return out
}
