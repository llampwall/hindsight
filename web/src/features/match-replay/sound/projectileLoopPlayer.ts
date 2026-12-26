// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * projectileLoopPlayer.ts — THE REAL-TIME PLAYBACK of the projectiles' flight loops
 * (`projectileLoops.ts`), modeled on `vehicleEnginePlayer.ts` and held to its conventions:
 *
 *  - `sync(ms, listener)` at each audible beat, from the same place as the engines
 *    (`useReplayEngineSound`): a step of at most `ENGINE_RESYNC_JUMP_MS` either way (playing, or
 *    playing backward) keeps the held voices and reconciles them by key (`keepsVoices`); a longer
 *    jump (a seek) or a resume cuts them and the voices alive at `ms` start again at their offset
 *    into the take (film time minus launch).
 *  - PAUSE / CUT / SPEED OVER SOUND_MAX_SPEED: the wiring calls `stopAll` (20 ms ramp,
 *    `ENGINE_STOP_RAMP_S`), as for the engines.
 *  - PLAYBACK SPEED ≠ 1: the takes play at natural speed; the only playback rate is the loop's own
 *    distance pitch (rate = 2^(cents / 1200)).
 *  - A voice stops at the detonation or the end of its take (`projectileLoops.ts`), whichever is first.
 *
 * Positions come from the film document (the projectile's own path, `projectilePointAt`, the
 * points `flights3d.ts` draws through) and the listener from the same `sync` argument the engines
 * get: nothing crosses from the draw thread. The falloff's dry curve, pan and low-pass / high-pass
 * filters go through the ambience emitter chain the engines' placed layers use
 * (`wireEmitterChain`, `emitterPlacementAt`); the distance RTPCs and the lsnd radius set the level
 * node before it (`loopFrameOf`).
 */
import type { ReplayProjectileReady } from '../../../lib/replay/replayReadyTypes'
import { emitterPlacementAt, wireEmitterChain, EMITTER_SMOOTH_S } from './ambienceBed'
import type { AmbienceEmitter, AmbienceFalloff } from './ambienceZones'
import { footTakeStem } from './footstepManifest'
import { channelsOf } from './panLaw'
import { loopLevelAt, voicesAt, type LoopVoice } from './projectileLoops'
import type { SoundListener } from './soundSpatial'
import { ENGINE_RESYNC_JUMP_MS } from './vehicleEnginePlayer'
import { ENGINE_STOP_RAMP_S } from './vehicleEngineSound'

/** A place in the map, game axes, world units. */
export interface LoopPos {
  x: number
  y: number
  z: number
}

/**
 * projectilePointAt — projectile `pr`'s place at absolute (fractional) frame `frame`, game axes:
 * along its film-rate flight (`fullRate`, schema 127) else its grid points (`t0 + dt`, `p`, `z`),
 * straight between two points as `flights3d.flightPointAt` moves it, held at its last point after.
 * Null before its first point or without any.
 */
export function projectilePointAt(pr: Pick<ReplayProjectileReady, 't0' | 'p' | 'z' | 'fullRate'>, frame: number): LoopPos | null {
  const fr = pr.fullRate
  const n = fr ? fr.t.length : pr.p.length
  if (n === 0) return null
  const tAt = (i: number) => (fr ? fr.t[i] : pr.t0 + pr.p[i][0])
  const at = (i: number): LoopPos => (fr ? { x: fr.x[i], y: fr.y[i], z: fr.z[i] } : { x: pr.p[i][1], y: pr.p[i][2], z: pr.z?.[i] ?? 0 })
  if (frame < tAt(0)) return null
  if (frame >= tAt(n - 1)) return at(n - 1)
  let lo = 0
  let hi = n - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (tAt(mid) <= frame) lo = mid
    else hi = mid
  }
  const a = at(lo)
  const b = at(hi)
  const span = tAt(hi) - tAt(lo)
  const u = span > 0 ? (frame - tAt(lo)) / span : 0
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, z: a.z + (b.z - a.z) * u }
}

/** What the player decides for one voice at one moment (pure, `loopFrameOf`). */
export interface LoopFrameEntry {
  /** `projectile:loop:layer`, stable across beats and live updates. */
  key: string
  voice: LoopVoice
  /** Into the take, ms (film time minus launch). */
  offsetMs: number
  /** The whole linear gain by distance: falloff, distance RTPC volume, lsnd radius (0 without a listener or place). */
  gain: number
  /** The level node's share of `gain`: the distance RTPC volume and the radius (the falloff is the emitter chain's). */
  level: number
  /** The playback rate from the distance pitch: 2^(cents / 1200). */
  rate: number
  at: LoopPos | null
  /** The listener distance used (world units), null without a listener or place. */
  distance: number | null
}

/** What `window.__it3dProjectileLoops()` returns: the voices alive at the last sync, and counts. */
export interface ProjectileLoopsRead {
  voices: { projectile: number; weapon: string; loop: string; take: string; offsetMs: number; gain: number; rate: number; distance: number | null }[]
  /** Loop takes of this match decoded, and voices alive. */
  loaded: number
  alive: number
}

declare global {
  interface Window {
    __it3dProjectileLoops?: () => ProjectileLoopsRead
  }
}

/**
 * keepsVoices — whether a beat from `lastMs` to `ms` keeps the held voices: a step of at most
 * `ENGINE_RESYNC_JUMP_MS` either way (playing forward, or backward in reverse play, which the engine
 * player reconciles without restarting its loops). A longer jump (a seek) or no previous beat
 * restarts every voice at its offset.
 */
export function keepsVoices(lastMs: number | null, ms: number): boolean {
  return lastMs !== null && Math.abs(ms - lastMs) <= ENGINE_RESYNC_JUMP_MS
}

/** distanceTo — listener to place, world units (on the ground plane when the listener has no height). */
function distanceTo(listener: SoundListener, at: LoopPos): number {
  return Math.hypot(at.x - listener.x, at.y - listener.y, listener.z === undefined ? 0 : at.z - listener.z)
}

/** loopFrameOf — the voices sounding at `ms`, each with its offset, gain and rate (pure: the tests read it). */
export function loopFrameOf(
  voices: readonly LoopVoice[],
  ms: number,
  listener: SoundListener | null,
  posOf: (projectile: number, ms: number) => LoopPos | null,
): LoopFrameEntry[] {
  return voicesAt(voices, ms).map(({ voice, offsetMs }) => {
    const at = posOf(voice.projectile, ms)
    const key = `${voice.projectile}:${voice.loop}:${voice.layer}`
    if (!listener || !at) return { key, voice, offsetMs, gain: 0, level: 0, rate: 1, at, distance: null }
    const d = distanceTo(listener, at)
    const whole = loopLevelAt(voice, d)
    const own = loopLevelAt({ ...voice, falloff: undefined }, d)
    return { key, voice, offsetMs, gain: whole.gain, level: own.gain, rate: 2 ** (whole.cents / 1200), at, distance: d }
  })
}

/** What the player asks of its host (`ReplayAudioPlayer.engineBus`). */
export interface LoopAudioPort {
  ctx: BaseAudioContext
  /** The bus a take plays on (its own output bus id, `Take.bus`). */
  outOf: (bus: string | undefined) => AudioNode
  /** The decoded buffer of a stem; absent = silence, never a wait. */
  bufferOf: (stem: string) => AudioBuffer | null | undefined
}

interface HeldLoop {
  src: AudioBufferSourceNode
  level: GainNode
  chain: ReturnType<typeof wireEmitterChain>
  f: AmbienceFalloff | undefined
  channels: number
  /** The decision last applied to it (`read`). */
  entry: LoopFrameEntry
}

export class ProjectileLoopPlayer {
  private readonly port: LoopAudioPort
  private voices: readonly LoopVoice[] = []
  private posOf: (projectile: number, ms: number) => LoopPos | null = () => null
  private held = new Map<string, HeldLoop>()
  /** Last moment served, or `null` = the next `sync` is a silent reseeding. */
  private lastMs: number | null = null

  constructor(port: LoopAudioPort) {
    this.port = port
  }

  /** setVoices replaces the voice list and the place reader; what sounds is reconciled at the next `sync` by key. */
  setVoices(voices: readonly LoopVoice[], posOf: (projectile: number, ms: number) => LoopPos | null): void {
    this.voices = voices
    this.posOf = posOf
  }

  /** sync makes the held voices follow moment `ms` of the replay (header). */
  sync(ms: number, listener: SoundListener | null = null): void {
    const keep = keepsVoices(this.lastMs, ms)
    this.lastMs = ms
    if (!keep) this.releaseAll()
    const now = this.port.ctx.currentTime
    const frame = loopFrameOf(this.voices, ms, listener, this.posOf)
    const alive = new Set(frame.map((e) => e.key))
    for (const [key, h] of this.held) {
      if (alive.has(key)) continue
      this.release(h, now)
      this.held.delete(key)
    }
    for (const e of frame) {
      let h = this.held.get(e.key)
      if (!h) {
        const spawned = this.spawn(e, now)
        if (!spawned) continue
        h = spawned
        this.held.set(e.key, h)
      }
      h.entry = e
      h.level.gain.setTargetAtTime(e.level * 10 ** (e.voice.take.gainDb / 20), now, EMITTER_SMOOTH_S)
      h.src.playbackRate.setTargetAtTime(e.rate, now, EMITTER_SMOOTH_S)
      const p = emitterPlacementAt({ position: e.at ? [e.at.x, e.at.y, e.at.z] : [0, 0, 0] } as AmbienceEmitter, h.f, e.at ? listener : null, h.channels)
      if (p.cutoffs) {
        if (h.chain.lp && p.cutoffs.lowpassHz !== null) h.chain.lp.frequency.setTargetAtTime(p.cutoffs.lowpassHz, now, EMITTER_SMOOTH_S)
        if (h.chain.hp && p.cutoffs.highpassHz !== null) h.chain.hp.frequency.setTargetAtTime(p.cutoffs.highpassHz, now, EMITTER_SMOOTH_S)
      }
      if (h.chain.pan) h.chain.pan.pan.setTargetAtTime(p.pan, now, EMITTER_SMOOTH_S)
      h.chain.gain.gain.setTargetAtTime(h.f ? p.gain : 1, now, EMITTER_SMOOTH_S)
    }
  }

  /** stopAll turns everything off by the short ramp; the next `sync` reseeds (pause, cut, muted speed). */
  stopAll(): void {
    this.releaseAll()
    this.lastMs = null
  }

  dispose(): void {
    this.stopAll()
  }

  private releaseAll(): void {
    const now = this.port.ctx.currentTime
    for (const h of this.held.values()) this.release(h, now)
    this.held.clear()
  }

  /** spawn starts one voice's take at its offset; null when its buffer is not decoded or the offset is past its end. */
  private spawn(e: LoopFrameEntry, now: number): HeldLoop | null {
    const buf = this.port.bufferOf(footTakeStem(e.voice.take.file))
    const offsetS = e.offsetMs / 1000
    if (!buf || offsetS >= buf.duration) return null
    const ctx = this.port.ctx
    const src = ctx.createBufferSource()
    src.buffer = buf
    src.loop = false
    const level = ctx.createGain()
    level.gain.setValueAtTime(0, now)
    src.connect(level)
    const f = e.voice.filters as AmbienceFalloff | undefined
    const channels = channelsOf(buf)
    const chain = wireEmitterChain(ctx, level, f, channels, now)
    chain.gain.connect(this.port.outOf(e.voice.take.bus))
    src.onended = () => {
      src.disconnect()
      level.disconnect()
      chain.gain.disconnect()
    }
    src.start(now, offsetS)
    return { src, level, chain, f, channels, entry: e }
  }

  /** read — the state read (`window.__it3dProjectileLoops`): plain data, computed only when called. */
  read(): ProjectileLoopsRead {
    const voices = [...this.held.values()].map(({ entry: e }) => ({
      projectile: e.voice.projectile,
      weapon: e.voice.weapon,
      loop: e.voice.lsnd,
      take: e.voice.take.file,
      offsetMs: e.offsetMs,
      gain: e.gain,
      rate: e.rate,
      distance: e.distance,
    }))
    const files = new Set(this.voices.map((v) => v.take.file))
    let loaded = 0
    for (const f of files) if (this.port.bufferOf(footTakeStem(f))) loaded++
    return { voices, loaded, alive: voices.length }
  }

  /** release — the short ramp (`ENGINE_STOP_RAMP_S`), never a click, then the stop. */
  private release(h: HeldLoop, now: number): void {
    const g = h.level.gain
    g.cancelScheduledValues(now)
    g.setValueAtTime(g.value, now)
    g.linearRampToValueAtTime(0, now + ENGINE_STOP_RAMP_S)
    try {
      h.src.stop(now + ENGINE_STOP_RAMP_S)
    } catch {
      // Already stopped (its take ended): nothing to turn off.
    }
  }
}
