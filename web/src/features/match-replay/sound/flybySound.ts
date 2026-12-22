// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * flybySound.ts — A ROUND PASSING THE FOLLOWED PLAYER, as the game sounds it: the weapon's
 * projectile flyby (its flyby tag's ENTER sound, `FootstepManifest.flybys`, and its EXIT sound,
 * `FootstepManifest.flybyExits`, 22 weapons).
 *
 * THE RULE. Every film shot fired by ANOTHER player whose line passes the followed player's eye
 * plays its weapon's flyby at the closest point of that line, while that point is ahead of the
 * shooter, within the enter layer's falloff reach, and the round has not already stopped in
 * someone else (a damage of the shooter on another player between the shooter and the
 * listener's line: the round is spent before it passes). A line within two body radii of the eye
 * is a hit on the followed player, not a flyby. The line starts at the shooter's eye and follows
 * the shot's aim (heading `h`, elevation `p`, the formula of `aimDirThree`).
 *
 * THE TIMING. The round flies straight at the projectile's initial speed
 * (`FootstepManifest.flybySpeeds`, the proj tag's world units a second: the speed change and the
 * gravity are PARKED, the line is constant speed). The enter sounds when the round comes within
 * the trigger radius of its closest point C (shot time + the chord to that ring, the enter never
 * before the shot); the exit when it has passed the other side of the ring. Without the speed the
 * round flies at (no `flybySpeeds` entry), both play at the shot's time.
 *
 * THE TRIGGER RADIUS is the enter sound's own max radius (`FootstepManifest.maxRadius`, the
 * sound tag's `snd!` +0x1c) where the game sets one. INFERRED fallback otherwise: the flyby tag
 * holds no trigger distance (the game's trigger lives in the engine), so it is taken as the
 * reach of the enter layer's falloff — the distance past which the game's own attenuation is
 * silent. A layer without either is skipped, as today.
 *
 * THE LEVEL keeps the game's balance between a weapon's shot and its flyby: both are set against
 * the shot's loudest point (`authoredPeakDb`), the level `withGameShots` gives the shot, with the
 * same `OTHER_SHOOTER_GAIN_DB` another shooter's shot carries; a weapon without an extracted shot
 * sets the flyby against its own. The take is drawn at playback among
 * the layer's (`variants`), and the place, falloff and reverb send carry over as for a shot.
 *
 * GAPS (stated):
 *  - the film records its shots with their MISSES (match bd9df979: 550 of its 1299 shots damaged
 *    no one within ten frames of their shooter), so a flyby plays for a round on its way to
 *    somewhere else near the followed player too: that is the game's own;
 *  - a round that stopped in a player is not a flyby (a damage of the shooter on another player
 *    between the shooter and the listener's line says so), but a stop in the GROUND or a wall is
 *    not in the film: such a round still sounds, as in the game;
 *  - the listener is the followed player's eye, as for every sound of the track (the camera only
 *    places it): with no followed player there is no flyby.
 */
import type { ReplayDocumentReady, ReplayTrackReady } from '../../../lib/replay/replayNormalize'
import { frameToMs, trackWindow } from '../../../lib/replay/replayLogic'
import { changedIndexes } from '../../../lib/replay/docChange'
import { buildLivesBySlot, lifeOfSlotAt } from '../model/livesPosition'
import type { FootstepEntry, FootstepManifest } from './footstepManifest'
import { OTHER_SHOOTER_GAIN_DB } from './fireBurstSound'
import type { ShotLayer } from './gameShotSound'
import { authoredPeakDb, shotLayers } from './gameShotSound'
import { mergeSoundEvents, shotSoundStem } from './replaySound'
import type { ReplaySoundEvent } from './replaySoundVariants'
import { falloffGain, falloffReach } from './soundSpatial'

/** The eye above a track point (scene3d/body3d.ts EYE_HEIGHT, ~1.9 m). */
export const FLYBY_EYE_HEIGHT = 0.62
/** A body's radius (scene3d/body3d.ts BODY_RADIUS): a line within two of the eye hit the listener. */
const BODY_RADIUS = 0.12

type Vec3 = [number, number, number]
type Point = { t: number; x: number; y: number; z?: number }

/** pointAt — a life's place at `frame` (interpolated between its points), null outside them. */
function pointAt(points: readonly Point[], frame: number): Vec3 | null {
  if (points.length === 0 || frame < points[0].t || frame > points[points.length - 1].t) return null
  // The last point before the first one at or past `frame`, by halving: asked for every shot of the
  // match, a walk from the life's start is most of the flybys' build.
  let i = 0
  let hi = points.length - 1
  while (i < hi) {
    const mid = (i + hi) >> 1
    if (points[mid + 1].t < frame) i = mid + 1
    else hi = mid
  }
  const a = points[i]
  const b = points[Math.min(i + 1, points.length - 1)]
  const k = b.t > a.t ? (frame - a.t) / (b.t - a.t) : 0
  const az = a.z ?? 0
  const bz = b.z ?? az
  return [a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, az + (bz - az) * k]
}

/** aimDir — the unit direction of heading `h` and elevation `p` (degrees), game axes (z up). */
function aimDir(hDeg: number, pDeg: number): Vec3 {
  const h = (hDeg * Math.PI) / 180
  const p = (pDeg * Math.PI) / 180
  return [Math.cos(p) * Math.cos(h), Math.cos(p) * Math.sin(h), Math.sin(p)]
}

/** flybySoundEvents — the flybys the followed player hears, in time order (header). */
export function flybySoundEvents(doc: ReplayDocumentReady, manifest: FootstepManifest, followed: string | null): ReplaySoundEvent[] {
  const flybys = manifest.flybys
  if (followed === null || !flybys || Object.keys(flybys).length === 0) return []
  const ctx = contextOf(doc, manifest, followed, new Map())
  const out: ReplaySoundEvent[] = []
  for (const s of doc.shots) flybysOfShot(ctx, s, out)
  return out.sort((a, b) => a.ms - b.ms)
}

type Levels = Map<string, { enter: ReturnType<typeof flybyLayers> | null; exit: ShotLayer[] | null; reach: number }>

/** What one shot's flybys read besides the shot: the lives, the shooters' damages, the weapons' layers. */
interface FlybyContext {
  doc: ReplayDocumentReady
  manifest: FootstepManifest
  followed: string
  lives: Map<number, ReplayTrackReady[]>
  damagesByShooter: Map<number, ReplayDocumentReady['damages']>
  levels: Levels
}

function contextOf(doc: ReplayDocumentReady, manifest: FootstepManifest, followed: string, levels: Levels): FlybyContext {
  const lives = buildLivesBySlot(doc.tracks)
  // The round that stopped in a player: the shooter's damages, indexed once (header).
  const damagesByShooter = new Map<number, typeof doc.damages>()
  for (const dm of doc.damages ?? []) {
    if (dm.by === undefined) continue
    const list = damagesByShooter.get(dm.by)
    if (list) list.push(dm)
    else damagesByShooter.set(dm.by, [dm])
  }
  return { doc, manifest, followed, lives, damagesByShooter, levels }
}

/** flybysOfShot — the flyby events of one shot, pushed onto `out` in layer order. */
function flybysOfShot(ctx: FlybyContext, s: ReplayDocumentReady['shots'][number], out: ReplaySoundEvent[]): void {
  const { doc, manifest, followed, lives, damagesByShooter, levels } = ctx
  const flybys = manifest.flybys!
  {
    if (s.h === undefined || s.h === null) return
    const key = (s.w ? doc.weaponLabels?.[s.w]?.key : undefined) ?? shotSoundStem(doc, s)
    if (!key || !flybys[key]) return
    const shooter = lifeOfSlotAt(lives, s.slot, s.t)
    if (!shooter || shooter.xuid === followed) return
    const ear = listenerAt(doc, followed, s.t)
    if (!ear) return
    const from = pointAt(shooter.points, s.t)
    const o: Vec3 = [s.x, s.y, (from ? from[2] : ear[2] - FLYBY_EYE_HEIGHT) + FLYBY_EYE_HEIGHT]
    const d = aimDir(s.h, s.p ?? 0)
    const along = (ear[0] - o[0]) * d[0] + (ear[1] - o[1]) * d[1] + (ear[2] - o[2]) * d[2]
    if (along <= 0) return
    const c: Vec3 = [o[0] + d[0] * along, o[1] + d[1] * along, o[2] + d[2] * along]
    const miss = Math.hypot(ear[0] - c[0], ear[1] - c[1], ear[2] - c[2])
    if (miss < 2 * BODY_RADIUS) return
    let info = levels.get(key)
    if (info === undefined) {
      const enter = flybyLayers(manifest, key)
      info = {
        enter,
        exit: enter ? exitLayers(manifest, key) : null,
        reach: reachOf(enter),
      }
      levels.set(key, info)
    }
    if (!info.enter || !Number.isFinite(info.reach)) return
    const R = info.reach
    if (miss >= R) return
    if (stoppedBefore(lives, damagesByShooter, s, o, d, along)) return
    const v = manifest.flybySpeeds?.[key] ?? 0
    const ms = frameToMs(s.t, doc) + (s.o ?? 0)
    let enterMs = ms
    let exitMs = ms
    if (v > 0) {
      const tC = ms + (along / v) * 1000
      const half = Math.sqrt(Math.max(0, R * R - miss * miss)) / v * 1000
      enterMs = Math.max(ms, tC - half)
      exitMs = tC + half
    }
    for (const l of info.enter) {
      if (l.falloff && falloffGain(l.falloff, miss) <= 0) continue
      out.push(event(enterMs, l, c, key))
    }
    if (info.exit) {
      for (const l of info.exit) {
        if (l.falloff && falloffGain(l.falloff, miss) <= 0) continue
        out.push(event(exitMs, l, c, key))
      }
    }
  }
}

/** What `flybySoundEventsLive` keeps between two documents of one live match. */
export interface FlybyLiveState {
  doc: ReplayDocumentReady
  manifest: FootstepManifest
  followed: string | null
  levels: Levels
  /** Each shot's flyby events (empty when it has none), in shot order. */
  perShot: ReplaySoundEvent[][]
  /** The answer: every shot's events, stably sorted by time (`flybySoundEvents`). */
  sorted: ReplaySoundEvent[]
}

const byMs = (a: ReplaySoundEvent, b: ReplaySoundEvent) => a.ms - b.ms

/**
 * flybySoundEventsLive — `flybySoundEvents` for a document that grows (a live match): a shot is read
 * again when it is appended, when its frame falls in a touched track's window (old or new version:
 * the shooter, the listener and the stopping victims are read from the lives at its frame), or when
 * an appended damage of its shooter is within one frame of it (`stoppedBefore`). Appended events
 * are merged into the previous sorted list when no earlier shot's events changed; otherwise the
 * list is sorted again. Equal to the whole build (flybySound.live.test.ts).
 * WHOLE: no previous state, another match, manifest, followed player, frame interval or weapon
 * registry, a replaced or shrunk shot or damage array.
 */
export function flybySoundEventsLive(
  prev: FlybyLiveState | null,
  doc: ReplayDocumentReady,
  manifest: FootstepManifest,
  followed: string | null,
): FlybyLiveState {
  if (prev && prev.doc === doc && prev.manifest === manifest && prev.followed === followed) return prev
  const flybys = manifest.flybys
  if (followed === null || !flybys || Object.keys(flybys).length === 0) {
    return { doc, manifest, followed, levels: new Map(), perShot: doc.shots.map(() => []), sorted: [] }
  }
  const p = prev?.doc
  const shots = p ? changedIndexes(p.shots, doc.shots, undefined) : null
  const damages = p ? changedIndexes(p.damages ?? [], doc.damages ?? [], undefined) : null
  const tracks = p ? changedIndexes(p.tracks, doc.tracks, undefined) : null
  const sameInputs =
    !!prev && !!p && prev.manifest === manifest && prev.followed === followed && p.matchId === doc.matchId &&
    p.frameIntervalMs === doc.frameIntervalMs && p.weaponLabels === doc.weaponLabels && p.vehicleWeapons === doc.vehicleWeapons
  if (!sameInputs || !shots || !damages || !tracks || shots.replaced.length > 0 || damages.replaced.length > 0) {
    const ctx = contextOf(doc, manifest, followed, new Map())
    const perShot = doc.shots.map((s) => {
      const list: ReplaySoundEvent[] = []
      flybysOfShot(ctx, s, list)
      return list
    })
    return { doc, manifest, followed, levels: ctx.levels, perShot, sorted: sortedOf(perShot) }
  }
  const ctx = contextOf(doc, manifest, followed, prev!.levels)
  const perShot = prev!.perShot.slice()
  // The earlier shots a change can move: in a touched track's window (one frame wider: a stopping
  // victim is read within a frame of the shot), or near an appended damage of their shooter.
  const windows: [number, number][] = []
  const addWindow = (t: ReplayTrackReady | undefined) => {
    if (!t) return
    const w = trackWindow(t)
    windows.push([w.start, w.end])
  }
  for (const i of tracks.replaced) {
    addWindow(p!.tracks[i])
    addWindow(doc.tracks[i])
  }
  for (let i = tracks.appendedFrom; i < doc.tracks.length; i++) addWindow(doc.tracks[i])
  const near = new Map<number, number[]>()
  for (let i = damages.appendedFrom; i < (doc.damages ?? []).length; i++) {
    const dm = doc.damages[i]
    if (dm.by === undefined) continue
    const list = near.get(dm.by)
    if (list) list.push(dm.t)
    else near.set(dm.by, [dm.t])
  }
  let earlierMoved = false
  if (windows.length > 0 || near.size > 0) {
    for (let i = 0; i < shots.appendedFrom; i++) {
      const s = doc.shots[i]
      const moved = windows.some(([a, b]) => s.t >= a - 1 && s.t <= b + 1) || (near.get(s.slot)?.some((t) => Math.abs(t - s.t) <= 1) ?? false)
      if (!moved) continue
      const list: ReplaySoundEvent[] = []
      flybysOfShot(ctx, s, list)
      if (!sameEvents(perShot[i], list)) {
        perShot[i] = list
        earlierMoved = true
      }
    }
  }
  const fresh: ReplaySoundEvent[] = []
  for (let i = shots.appendedFrom; i < doc.shots.length; i++) {
    const list: ReplaySoundEvent[] = []
    flybysOfShot(ctx, doc.shots[i], list)
    perShot[i] = list
    fresh.push(...list)
  }
  const sorted = earlierMoved ? sortedOf(perShot) : mergeSoundEvents(prev!.sorted, fresh.sort(byMs))
  return { doc, manifest, followed, levels: ctx.levels, perShot, sorted }
}

function sortedOf(perShot: readonly ReplaySoundEvent[][]): ReplaySoundEvent[] {
  const out: ReplaySoundEvent[] = []
  for (const list of perShot) for (const e of list) out.push(e)
  return out.sort(byMs)
}

/** Two shots' flyby lists alike (every field `event` sets, the layers are shared objects). */
function sameEvents(a: readonly ReplaySoundEvent[], b: readonly ReplaySoundEvent[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i]
    if (x.ms !== y.ms || x.stem !== y.stem || x.gainDb !== y.gainDb || x.weapon !== y.weapon || x.at?.x !== y.at?.x || x.at?.y !== y.at?.y || x.at?.z !== y.at?.z) return false
  }
  return true
}

/** event — one layer's flyby event at `timeMs` at place `at`. */
function event(timeMs: number, l: ShotLayer, c: Vec3, key: string): ReplaySoundEvent {
  const ev: ReplaySoundEvent = { ms: timeMs, stem: l.stems[0], at: { x: c[0], y: c[1], z: c[2] }, weapon: key, gainDb: OTHER_SHOOTER_GAIN_DB + l.gainDb }
  if (l.stems.length > 1) ev.variants = l.stems
  if (l.falloff) ev.falloff = l.falloff
  if (l.reverbDb !== undefined) ev.reverbDb = l.reverbDb
  if (l.maxRadius !== undefined && l.maxRadius > 0) ev.maxRadius = l.maxRadius
  return ev
}

/**
 * reachOf — the enter's trigger radius (header): its own max radius (game data) where set, else
 * the distance past which its falloff is silent (INFERRED fallback, an lsnd-sourced entry has no
 * max radius).
 */
function reachOf(layers: ShotLayer[] | null): number {
  if (!layers) return Infinity
  let reach = Infinity
  for (const l of layers) {
    if (l.maxRadius !== undefined && l.maxRadius > 0) {
      reach = Math.min(reach, l.maxRadius)
    } else if (l.falloff) {
      reach = Math.min(reach, falloffReach(l.falloff))
    }
  }
  return reach
}

/**
 * stoppedBefore — the round stopped in another player before the closest point: a damage of the
 * shot's shooter on a life other than the followed one, within one frame, whose eye sits between
 * the shooter and the listener's line (0 < its distance along the aim < the line's).
 */
function stoppedBefore(
  lives: Map<number, ReplayTrackReady[]>,
  damagesByShooter: ReadonlyMap<number, ReadonlyArray<{ t: number; slot: number }>>,
  s: { t: number; slot: number },
  o: Vec3,
  d: Vec3,
  along: number,
): boolean {
  const list = damagesByShooter.get(s.slot)
  if (!list) return false
  for (const dm of list) {
    if (Math.abs(dm.t - s.t) > 1) continue
    const victim = lifeOfSlotAt(lives, dm.slot, dm.t)
    if (!victim) continue
    const v = pointAt(victim.points, dm.t)
    if (!v) continue
    const eye: Vec3 = [v[0], v[1], v[2] + FLYBY_EYE_HEIGHT]
    const t = (eye[0] - o[0]) * d[0] + (eye[1] - o[1]) * d[1] + (eye[2] - o[2]) * d[2]
    if (t > 0 && t < along) return true
  }
  return false
}

/** listenerAt — the followed player's eye at `frame`, null when no life of theirs covers it. */
function listenerAt(doc: ReplayDocumentReady, xuid: string, frame: number): Vec3 | null {
  for (const life of doc.tracks) {
    if (life.xuid !== xuid) continue
    const p = pointAt(life.points, frame)
    if (p) return [p[0], p[1], p[2] + FLYBY_EYE_HEIGHT]
  }
  return null
}

/** flybyLayers — a weapon's flyby enter layers, set against the weapon's reference peak (header). */
function flybyLayers(manifest: FootstepManifest, key: string) {
  const entry = manifest.flybys?.[key]
  const layers = shotLayers(manifest, entry)
  if (!layers) return null
  setAgainstReference(manifest, key, entry, layers)
  return layers
}

/** exitLayers — a weapon's flyby EXIT layers, set against the weapon's reference peak (header). */
function exitLayers(manifest: FootstepManifest, key: string) {
  const entry = manifest.flybyExits?.[key]
  const layers = shotLayers(manifest, entry)
  if (!layers) return null
  setAgainstReference(manifest, key, entry, layers)
  return layers
}

/**
 * setAgainstReference — the enter/exit balance (header): ONE reference peak per weapon — the
 * shot's authored peak when the shot was extracted, else the ENTER's authored peak — and each
 * flyby entry's layers (normalized to their own peak by `shotLayers`) get its own peak over the
 * reference, keeping the enter/exit gap whatever the reference is.
 */
function setAgainstReference(manifest: FootstepManifest, key: string, entry: FootstepEntry | undefined, layers: ShotLayer[]) {
  const ref = authoredPeakDb(manifest, manifest.shots?.[key]) ?? authoredPeakDb(manifest, manifest.flybys?.[key])
  const own = authoredPeakDb(manifest, entry)
  if (ref === null || own === null) return
  for (const l of layers) l.gainDb += own - ref
}
