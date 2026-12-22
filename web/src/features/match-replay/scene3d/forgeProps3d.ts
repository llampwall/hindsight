// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * forgeProps3d.ts — THE FORGE RACKS, PADS AND DISPENSERS, POSED BY THEIR GAME CLIPS.
 *
 * The variant layer writes every weapon rack, power weapon pad, power-up pad, equipment and
 * grenade dispenser and vehicle pad as a skinned prop (`<kind>@<object>`, node extras
 * `levelupProp`) with the game's clips as animations named `<kind>:<clip>@<object>` (himap
 * glb_props_animes.go, infinite-library 069e0ad and 64d247e): rack `empty`, `open`, `close`,
 * `fill`; pad `idle`, `open`, `close`, `fill`; power-up and vehicle `fill`; equipment `fill`,
 * `open`, `close`; grenade `fill`, `fillopen`, `close`; at 30 frames a second. This module joins
 * each prop to the match's pad at its place and poses it from that pad's state at the drawn frame
 * (`propPoseAt`; a kind without a door clip skips that step). The vehicle pads have no pad record
 * in the film's pads, so they stay at rest:
 *
 *  - weapon there (full or uncertain, `padStateAt`): `open`, played from the weapon's appearance
 *    and held at its last key; the fill at its end (the rack's bar complete, the pad's ring full);
 *  - weapon gone: `close`, played from the first proven absence (`tHigh`) and held; then `fill`,
 *    scrubbed by the seconds left before the weapon is back (`padRespawnAt`: the next appearance
 *    the film shows, else the pad's cycle), its 30 s ending at the appearance. Without a known
 *    return, the fill rests at its start.
 *  - the power weapon pad follows its own scripts instead (`padEmptyPose`, `padEmissiveOnAt`,
 *    infinite-library forge-objects.md): its ring goes black (`emissive_on` 0.5) at the pickup, the
 *    closing clip plays, and 2 s later the fill starts from frame 0 stretched over the whole wait
 *    while the ring lights blue again (`lightPad`, on the pad's own materials).
 *
 * WHAT IS READ FROM THE GAME AND WHAT IS NOT. The clips, their joints and lengths are the game's
 * (decoded by the build). The fill's last pose is the pose `open` and `close` hold for the pad's
 * ring (both pin its 56 segments at the fill's final angle, checked on Empyrean 2026-11-22), so a
 * full pad shows a full ring. The ORDER (close at the pickup, fill over the last 30 s, open at the
 * return) is the agreed reading of the game (the rack's bar measured filling in about 31 s on
 * footage, ending at availability), not a decoded state machine. The pad's `idle` clip has no
 * track in the game (the build writes it as the rest pose) and is not played. A prop with no pad
 * joined to it keeps its rest pose, except a grenade dispenser, posed full (`fillopen` at its end).
 * Its grenades are the film's (`grenadeItems`, `bindGrenadeItems`): the film creates each grenade on
 * the dispenser and deletes it when it is taken or shot, so a socket shows its grenade from its
 * creation to its end, and the refill is the film's next creation (Live Fire 41be1009: the shot plasma
 * pair ends at frames 648 and 665, the next pair is created 30.5 s later). A dispenser no film grenade
 * joins (a document before schema 136) stays full for the whole film. A pad's clip, while `close`
 * plays, is not layered under the fill: `close` holds the ring itself.
 *
 * The dispenser's socket joints, where its grenades sit, are buried by the game's `fill` and
 * `fillopen` clips (their socket tracks are a single keyframe at t=0: local y 0.3 to 0.0073,
 * confirmed on Recharge 2026-11-24). A full dispenser overrules that, keeping its sockets at rest
 * so the grenades show; an emptied one keeps them buried, its grenades sunk into the body (INFERRED:
 * the three sockets collapsing onto one point is not what the game shows; how the game reads those
 * single-key tracks is not decoded).
 *
 * The props are taken out of the layer's tree while it is posed (`attach`, back on `detach`): the
 * layer is a static shadow caster (`shadowSplit3d`), drawn once into the kept shadow map, and a
 * moving door must cast its shadow in the moving pass. The layer's tree has its world matrices
 * frozen (`freezeStatic`), so a posed prop updates its own.
 *
 * A prop moves only around a pickup: its `close` plays, its `fill` is scrubbed over the 30 s before
 * the weapon's return, its `open` plays at the return; it holds its pose the rest of the match (a
 * prop with no pad, never). A prop whose pose and grenades have not changed for REST_MS of film
 * time is at rest (`resting`): the scene hands those to the shadow split's resting tier
 * (`shadowSplit3d` `setResting`), drawn into a kept map instead of at every frame. Any change takes
 * it out of the set at once; `restVersion` counts the set's changes.
 */
import * as THREE from 'three'

import type { ReplayWeaponPadReady } from '@/lib/replay/replayNormalize'

import { dispenserGrenadeAlive, type DispenserGrenade } from '../model/dispenserGrenades'
import { padOccupancyAt, padRespawnAt, padStateAt } from '../model/weaponPadTime'
import { hideBareBones } from './bareBones3d'
import { addPickupOutline, releasePickupOutline } from './itemOutline3d'
import { assignPlayerProbes } from './playerProbe3d'
import { carrySourceGlow, lightCopyMaterials, modelCenter, type PoolLight } from './weaponModels3d'
import { STATE_GLOW_KEY } from './objectGlow3d'
import { toThree } from './tracks3d'

/** The node extras key of an animated prop (himap `CleProp`). */
export const PROP_KEY = 'levelupProp'
/** A prop and its pad are the same Forge object: the pad's spawner stands at the object's origin (u). */
const JOIN_RADIUS = 1

/**
 * The device kinds the build writes (himap props_animes.go `sortesProps`): the weapon rack, the
 * power weapon pad, the power-up pad, the equipment and grenade dispensers, the vehicle pad.
 */
export type PropKind = 'rack' | 'pad' | 'powerup' | 'equip' | 'grenade' | 'vehicle' | 'device'
const PROP_KINDS: ReadonlySet<string> = new Set<PropKind>(['rack', 'pad', 'powerup', 'equip', 'grenade', 'vehicle', 'device'])

/**
 * A device machine posed by its device position (himap props_position.go): kind `device`, one clip
 * `position`, and its cooked position speed (`positionSpeed` extras, positions per second). The
 * game holds the clip at position x its length and moves position toward its target at that speed.
 * The CTF Flag Spawn (mach f075ae6a) is one: its flag parcel (`hsc*` d5752b8c) sets the target to
 * 0 when the flag spawns on it and to 1 when a player takes the flag (levelEffects3d
 * FLAG_SPAWN_LABEL, `flagSpawnTargets`); `bindDeviceTargets` joins it to them.
 */
export const DEVICE_CLIP = 'position'

/** A span of a device's target: from frame `t0` to frame `t1`, position `target` (0 or 1). */
export interface DeviceTargetSpan { t0: number; t1: number; target: number }

/**
 * devicePositionAt — a device's position at frame `frame`: from 0 (INFERRED: a device starts at
 * position 0, the value its parcel sets at the flag's first spawn), it moves toward each span's
 * target at `speed` positions per second (`frameMs` the film's frame interval) and holds the last
 * target between and after the spans. A speed of 0 or less (none exported) jumps to the target.
 */
export function devicePositionAt(spans: readonly DeviceTargetSpan[], frame: number, frameMs: number, speed: number): number {
  let p = 0
  let target = 0
  let at = Number.NaN
  const step = (until: number) => {
    if (p === target) return
    if (!(speed > 0) || Number.isNaN(at)) { p = target; return }
    if (!(until > at)) return
    const d = (speed * (until - at) * frameMs) / 1000
    p = p < target ? Math.min(target, p + d) : Math.max(target, p - d)
  }
  for (const sp of spans) {
    if (sp.t0 > frame) break
    step(sp.t0)
    at = sp.t0
    target = sp.target
    const end = Math.min(sp.t1, frame)
    step(end)
    at = end
  }
  step(frame)
  return p
}

/**
 * The default grenade rank of a dispenser whose extras name no `grenadeRank`: rank 0 (the frag
 * grenade). The per-placement field names each pad's one type (himap extrasProp, confirmed on
 * Recharge 2026-11-24); it is absent from a layer built before the field, and every socket of a
 * pad carries that pad's type.
 */
const GRENADE_RANK_DEFAULT = 0

/**
 * The grenades a full dispenser shows, by grenade rank: 2 for the frag (rank 0) and the plasma
 * (rank 1). Read from the game's item table, fosp 177161e9 (Recharge, 2026-11-24 probe): each
 * item's entry (Frag at +0x1238, Plasma at +0x133c) carries the value 2 at +0xa0 and again at
 * +0xd0, and Jordan's footage shows two on every pad. That this field is the count is INFERRED (the
 * fosp layout is not named). The dispenser model has three socket markers; the first two in the
 * model's marker order are filled (the two side ones, z +-0.07; INFERRED from the order).
 */
// The Spike (rank 3): 2 as well, from the films, which create two grenade_spike items on each
// Spike pad (Live Fire deb8c6b1 pad 178, Streets 6b7e3adc pad 152; 2026-12-03).
const GRENADE_COUNT_BY_RANK: ReadonlyMap<number, number> = new Map([[0, 2], [1, 2], [3, 2]])

/**
 * The film time (ms) a prop's pose must hold before it rests (module header). Each change into or
 * out of the resting set redraws the resting tier (its few dozen casters, not the map), so the
 * holds between a clip's frames (a fill scrubbed at every frame) must not make it flicker in and
 * out: half a second of film is about fifteen frames.
 */
const REST_MS = 500

/** A clip laid on a prop, at time `t` (seconds); a pose is its clips in order, each over the last. */
export interface PropLayer {
  clip: string
  t: number
}

/**
 * propPoseAt — the clips that pose a prop of kind `kind`, whose clips last `len` (last key,
 * seconds, by key), over pad `pad` at frame `frame` (the rule in the module header). A kind without
 * an `open` or `close` clip skips that step (the power-up and vehicle pads: their fill alone); the
 * grenade dispenser, with no `open`, holds its `fillopen` (the fill with its doors open) at its end
 * while the item is there (INFERRED from the clip's name, infinite-library 64d247e).
 */
export function propPoseAt(kind: PropKind, pad: ReplayWeaponPadReady, frame: number, frameMs: number, len: ReadonlyMap<string, number>): PropLayer[] {
  const seconds = (frames: number) => (frames * frameMs) / 1000
  const fill = len.get('fill') ?? 0
  const occ = padOccupancyAt(pad, frame)
  const out: PropLayer[] = []
  if (padStateAt(pad, frame) !== 'empty') {
    const open = len.get('open')
    if (open !== undefined) out.push({ clip: 'open', t: clamp(occ ? seconds(frame - occ.t0) : open, 0, open) })
    const fillOpen = len.get('fillopen')
    out.push(fillOpen !== undefined ? { clip: 'fillopen', t: fillOpen } : { clip: 'fill', t: fill })
    return out
  }
  if (kind === 'pad') return padEmptyPose(pad, frame, frameMs, len)
  const close = len.get('close')
  if (close !== undefined) {
    const t = clamp(occ ? seconds(frame - occ.tHigh) : close, 0, close)
    out.push({ clip: 'close', t })
  }
  const back = padRespawnAt(pad, frame, frameMs)
  out.push({ clip: 'fill', t: back ? clamp(fill - back.seconds, 0, fill) : 0 })
  return out
}

/**
 * The power weapon pad after a pickup, by its scripts (infinite-library forge-objects.md "The empty
 * power weapon pad's ring", CONFIRMED script order): the pickup (or a knock-off, which the pad
 * script treats as one) sets `emissive_on` to 0.5 over 0.5 s (`colorLerpTime`), the ring's black
 * stop, and plays the closing clip; the incoming state waits for the 2 s close
 * (`closeAnimationDuration`), then starts the fill clip from frame 0 at rate 30/T (T the time left
 * to the respawn, `SetLoadingAnimationPlayRate`) and 0.1 s later lerps `emissive_on` back to 1 over
 * 0.5 s. The wait for the close is polled once a second, so the fill starts 2 to 3 s after the
 * pickup; PAD_FILL_AT_S takes the earliest (INFERRED: the poll's phase is not decoded).
 */
const PAD_FILL_AT_S = 2
const PAD_LIGHT_DELAY_S = 0.1
const PAD_COLOR_LERP_S = 0.5

/** Seconds since the pad's weapon left (its first proven absence), Infinity before any weapon. */
function padEmptySeconds(pad: ReplayWeaponPadReady, frame: number, frameMs: number): number {
  const occ = padOccupancyAt(pad, frame)
  return occ ? ((frame - occ.tHigh) * frameMs) / 1000 : Infinity
}

/**
 * padEmptyPose — an empty power weapon pad (PAD_FILL_AT_S above): the closing clip from the
 * pickup, alone until the fill starts; then the fill from frame 0, stretched over the time left
 * to the weapon's return (`padRespawnAt`); without a known return, at its start. A pad that has
 * not had its first weapon yet fills from the film's start over its first wait.
 */
function padEmptyPose(pad: ReplayWeaponPadReady, frame: number, frameMs: number, len: ReadonlyMap<string, number>): PropLayer[] {
  const fill = len.get('fill') ?? 0
  const close = len.get('close')
  const gone = padEmptySeconds(pad, frame, frameMs)
  const out: PropLayer[] = []
  if (close !== undefined && Number.isFinite(gone)) {
    out.push({ clip: 'close', t: clamp(gone, 0, close) })
    if (gone < PAD_FILL_AT_S) return out
  }
  const filling = Number.isFinite(gone) ? gone - PAD_FILL_AT_S : (frame * frameMs) / 1000
  const left = padRespawnAt(pad, frame, frameMs)?.seconds
  out.push({ clip: 'fill', t: left !== undefined && filling + left > 0 ? clamp((fill * filling) / (filling + left), 0, fill) : 0 })
  return out
}

/**
 * padEmissiveOnAt — the power weapon pad's `emissive_on` at `frame` (PAD_FILL_AT_S above): 1 with
 * its weapon there or while it fills, 0.5 (black) from the pickup until the fill lights.
 */
export function padEmissiveOnAt(pad: ReplayWeaponPadReady, frame: number, frameMs: number): number {
  if (padStateAt(pad, frame) !== 'empty') return 1
  const gone = padEmptySeconds(pad, frame, frameMs)
  if (!Number.isFinite(gone)) return 1
  const lit = PAD_FILL_AT_S + PAD_LIGHT_DELAY_S
  if (gone < lit) return 1 - 0.5 * clamp(gone / PAD_COLOR_LERP_S, 0, 1)
  return 0.5 + 0.5 * clamp((gone - lit) / PAD_COLOR_LERP_S, 0, 1)
}

/**
 * How long before the respawn the pad's incoming effect shows (`padIncomingEffectAt`): the pad
 * script's navpointDisplayDuration, min(respawnTime - 1, CONST.defaultNavpointDisplayDuration 30)
 * (`hsc*` c2cf3cf4 CalculateNavpointDisplayDuration, CONFIRMED).
 */
export const PAD_INCOMING_FX_S = 30

/**
 * padIncomingEffectAt — the seconds since the pad's incoming effect (`effe` a20750b2 for a Power
 * item, c22ccf69 otherwise) started at `frame`, null while it is off. By the pad scripts (`hsc*`
 * c2cf3cf4, CONFIRMED): the incoming state (here the fill's start, PAD_FILL_AT_S after the
 * pickup) on a pad with navpoint messaging starts the effect only navpointDisplayDuration before
 * the spawn (DelayedMessagingRoutine), so it plays from max(fill start, respawn - 30 s) until the
 * spawn (StartSpawningState) and never while the pad is dormant (GoToDormantState). A pad not yet
 * stocked waits from the film's start for its first item. INFERRED: power pads have messaging (their
 * navpoint), and the respawn is the film's (`padRespawnAt`).
 */
export function padIncomingEffectAt(pad: ReplayWeaponPadReady, frame: number, frameMs: number): number | null {
  if (padStateAt(pad, frame) !== 'empty') return null
  const now = (frame * frameMs) / 1000
  const gone = padEmptySeconds(pad, frame, frameMs)
  let spawn: number
  let fillAt: number
  if (Number.isFinite(gone)) {
    const left = padRespawnAt(pad, frame, frameMs)?.seconds
    if (left === undefined) return null
    spawn = now + left
    fillAt = now - gone + PAD_FILL_AT_S
  } else {
    const first = pad.presence[0]
    if (!first || first.t0 <= frame) return null
    spawn = (first.t0 * frameMs) / 1000
    fillAt = 0
  }
  const start = Math.max(fillAt, spawn - PAD_INCOMING_FX_S)
  return now >= start && now < spawn ? now - start : null
}

/**
 * lightPad sets pad `p`'s lit surfaces to `emissive_on` = `value` (0.5 to 1, PadGlowSurface). A
 * surface whose material changed since (the load's layered material arriving) is read again first:
 * its light then is still the load's, at 1. Only a uniform changes, never the program.
 */
function lightPad(p: Prop, value: number): void {
  let changed = value !== p.emissiveOn
  for (const g of p.glows) {
    const m = g.mesh.material as THREE.MeshStandardMaterial
    if (m === g.material || !m?.emissive) continue
    g.material = m
    g.on.copy(m.emissive)
    changed = true
  }
  if (!changed) return
  p.emissiveOn = value
  const k = clamp(2 * value - 1, 0, 1)
  for (const g of p.glows) g.material?.emissive.copy(g.on).multiplyScalar(k)
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v))
}

/** One track of a clip, bound to its joint. */
interface BoundTrack {
  binding: THREE.PropertyBinding
  interpolant: THREE.Interpolant
}

interface BoundClip {
  length: number
  tracks: BoundTrack[]
}

interface Rest {
  o: THREE.Object3D
  position: THREE.Vector3
  quaternion: THREE.Quaternion
  scale: THREE.Vector3
}

interface Prop {
  kind: PropKind
  object: number
  node: THREE.Object3D
  /** The layer node the prop hangs from while the layer holds it (its Forge object's node). */
  home: THREE.Object3D | null
  rest: Rest[]
  clips: Map<string, BoundClip>
  /** Each clip's length (its last key, seconds), by key. */
  lengths: Map<string, number>
  pad: ReplayWeaponPadReady | null
  /** A device (kind `device`): its cooked position speed and the target spans it is joined to (`bindDeviceTargets`). */
  positionSpeed?: number
  deviceTargets?: readonly DeviceTargetSpan[] | null
  /** The pose last laid ('' for the rest pose), so an unchanged frame costs nothing. */
  posed: string
  /** The grenade sockets of the dispenser (`grenadeSockets` extras), in the exporter's order. */
  sockets: PropSocket[]
  /** The grenade's rank the dispenser carries (`grenadeRank` extras, per-placement; rank 0 absent). */
  rank: number
  /** The grenade clones attached to its sockets (one per resolved socket, in socket order). */
  grenades: THREE.Object3D[]
  /** A dispenser: its grenades are on their sockets at the last update (not taken). */
  full?: boolean
  /**
   * A dispenser joined to the film's grenades (`grenadeItems`, `bindGrenadeItems`): per socket, the
   * grenades the film puts on it over the match; a socket shows its grenade while one of them is alive.
   * Empty: no film grenade joined, the dispenser stays full (module header).
   */
  socketItems: DispenserGrenade[][]
  /** The sockets' visibility last applied ('' none yet), so an unchanged frame costs nothing. */
  shown: string
  /** The prop is at rest (module header): its pose has held REST_MS of film time. */
  resting: boolean
  /** A power weapon pad's surfaces lit by `emissive_on` (`objectGlow3d` STATE_GLOW_KEY), each with its own material. */
  glows: PadGlowSurface[]
  /** The `emissive_on` last applied (NaN: none yet). */
  emissiveOn: number
  /** The frame its pose or grenades last changed; NaN: changed since the last update, counted from the next. */
  changedAt: number
}

/**
 * A surface of a power weapon pad whose light `emissive_on` drives: the material it draws with
 * (made at load, its own per pad, mapModel) and that material's light at `emissive_on` 1 (the
 * value the load lit it with, objectGlow3d OBJECT_INPUTS). Both ring gradients (876b85dc, e562fa15)
 * run from black at 0.5 to their blue at 1, so between them the light is the blue scaled by
 * 2 x emissive_on - 1 (linear in linear RGB, as `colorMapping` interpolates).
 */
interface PadGlowSurface {
  mesh: THREE.Mesh
  material: THREE.MeshStandardMaterial | null
  on: THREE.Color
}

/** A grenade lying on a full dispenser: its type's rank and its clone (world placed). */
export interface RestingGrenade {
  rank: number
  node: THREE.Object3D
  /** The dispenser's object index and the socket's, for a per-grenade random seed. */
  seed: number
}

/**
 * A grenade socket of a dispenser (himap `grenadeSockets` extras): the joint it sits on and the
 * grenade's place on it (three.js axes, the joint's frame).
 */
export interface PropSocket {
  joint: string
  translation: [number, number, number]
  rotation: [number, number, number, number]
}

/** The sockets of a grenade prop from its extras, or none (the extras are absent or malformed). */
function socketsOf(extras: Record<string, unknown>): PropSocket[] {
  const raw = extras.grenadeSockets
  if (!Array.isArray(raw)) return []
  const out: PropSocket[] = []
  for (const s of raw) {
    const e = s as { joint?: unknown; translation?: unknown; rotation?: unknown }
    if (
      typeof e.joint !== 'string' || !Array.isArray(e.translation) || e.translation.length !== 3 ||
      !Array.isArray(e.rotation) || e.rotation.length !== 4
    ) continue
    out.push({ joint: e.joint, translation: e.translation as PropSocket['translation'], rotation: e.rotation as PropSocket['rotation'] })
  }
  return out
}

/** The props of layer `root`, with their clips among `animations`; props without the clips their rule needs are left out. */
function propsOf(root: THREE.Object3D, animations: readonly THREE.AnimationClip[]): Prop[] {
  const byObject = new Map<string, THREE.AnimationClip[]>()
  for (const a of animations) {
    const m = /^(\w+):(\w+)@(\d+)$/.exec(a.name)
    if (!m || !PROP_KINDS.has(m[1])) continue
    const k = `${m[1]}@${m[3]}`
    ;(byObject.get(k) ?? byObject.set(k, []).get(k)!).push(a)
  }
  const out: Prop[] = []
  root.traverse((node) => {
    const extras = node.userData[PROP_KEY] as Record<string, unknown> | undefined
    if (!extras || typeof extras.kind !== 'string' || !PROP_KINDS.has(extras.kind) || typeof extras.object !== 'number') return
    const kind = extras.kind as PropKind
    const clips = new Map<string, BoundClip>()
    for (const a of byObject.get(`${kind}@${extras.object}`) ?? []) {
      const clip = a.name.slice(kind.length + 1, a.name.lastIndexOf('@'))
      const tracks = a.tracks.map((t) => ({ binding: new THREE.PropertyBinding(node, t.name), interpolant: t.createInterpolant() }))
      clips.set(clip, { length: a.duration, tracks })
    }
    if (!clips.has(kind === 'device' ? DEVICE_CLIP : 'fill')) {
      console.warn('3D replay: Forge prop without its clips, left at rest', node.name)
      return
    }
    const rest: Rest[] = []
    node.traverse((o) => {
      if (o !== node && !(o as THREE.Mesh).isMesh) rest.push({ o, position: o.position.clone(), quaternion: o.quaternion.clone(), scale: o.scale.clone() })
    })
    const lengths = new Map([...clips].map(([k, c]) => [k, c.length]))
    const rank = typeof extras.grenadeRank === 'number' ? extras.grenadeRank : GRENADE_RANK_DEFAULT
    const sockets = kind === 'grenade' ? socketsOf(extras) : []
    const glows: PadGlowSurface[] = []
    if (kind === 'pad') {
      node.traverse((o) => {
        if ((o as THREE.Mesh).isMesh && o.userData[STATE_GLOW_KEY]) glows.push({ mesh: o as THREE.Mesh, material: null, on: new THREE.Color() })
      })
    }
    const positionSpeed = typeof extras.positionSpeed === 'number' && extras.positionSpeed > 0 ? extras.positionSpeed : undefined
    out.push({
      kind, object: extras.object, node, home: null, rest, clips, lengths, pad: null, posed: '',
      ...(kind === 'device' ? { positionSpeed, deviceTargets: null } : {}),
      sockets: sockets.slice(0, GRENADE_COUNT_BY_RANK.get(rank) ?? sockets.length), grenades: [], rank,
      socketItems: [], shown: '', resting: false, changedAt: Number.NaN, glows, emissiveOn: Number.NaN,
    })
  })
  return out
}

const AT = new THREE.Vector3()

/**
 * ForgeProps3d — a posed layer's animated props. `attach` takes them into the scene's moving part;
 * `bind` joins them to the match's pads; `update` poses them for a frame; `detach` gives them back
 * to the layer at rest.
 */
export class ForgeProps3d {
  private readonly props: Prop[]
  private readonly group = new THREE.Group()
  private grenadeProvider: ((rank: number) => THREE.Object3D | null) | null = null
  /** The map's light on the grenade copies (`PoolLight`: baked light and the reflection where each lies); null: they share the source's materials. */
  private readonly light: PoolLight | null
  /** Each grenade copy's own lit materials, by source material (`lightCopyMaterials`). */
  private readonly litGrenades = new WeakMap<THREE.Object3D, Map<THREE.MeshStandardMaterial, THREE.MeshStandardMaterial>>()
  /** Each grenade source's bounding-box center in its own frame (`modelCenter`). */
  private readonly grenadeCenters = new WeakMap<THREE.Object3D, THREE.Vector3>()
  /** Counts the changes of the resting set (`resting`), so the scene hands it on only when it changed. */
  restVersion = 0

  constructor(root: THREE.Object3D, animations: readonly THREE.AnimationClip[], light: PoolLight | null = null) {
    this.props = propsOf(root, animations)
    this.group.name = 'forge-props'
    this.light = light
  }

  get count(): number {
    return this.props.length
  }

  /** The group the props hang from while attached (a child of the scene), the parent of `resting`'s nodes. */
  get root(): THREE.Object3D {
    return this.group
  }

  /** resting lists the nodes of the props at rest (module header), as of the last update. */
  resting(): THREE.Object3D[] {
    return this.props.filter((p) => p.resting).map((p) => p.node)
  }

  /** standing: the props that stay where they are, whatever their pose (a device's clamps may travel). */
  standing(): THREE.Object3D[] {
    return this.props.filter((p) => p.kind !== 'device').map((p) => p.node)
  }

  /** moved takes `p` out of the resting set: it changed (frame unknown: NaN, its hold is counted from the next update). */
  private moved(p: Prop, frame: number): void {
    p.changedAt = frame
    if (!p.resting) return
    p.resting = false
    this.restVersion++
  }

  /** settle rests `p` once its pose has held REST_MS of film time (either way: a seek back counts too). */
  private settle(p: Prop, frame: number, frameMs: number): void {
    if (p.resting) return
    if (Number.isNaN(p.changedAt)) p.changedAt = frame
    if (Math.abs(frame - p.changedAt) * frameMs < REST_MS) return
    p.resting = true
    this.restVersion++
  }

  /** attach moves the props, at their world pose, under a group of their own in `scene`. */
  attach(scene: THREE.Object3D): void {
    if (this.props.length === 0) return
    scene.add(this.group)
    this.group.updateMatrixWorld(true)
    for (const p of this.props) {
      p.home = p.node.parent
      p.home?.updateWorldMatrix(true, false)
      this.group.attach(p.node)
      p.node.updateMatrixWorld(true)
      // The joints nothing hangs from leave the draws' walks (Live Fire: 483 shown joints, five walks
      // a frame); a grenade put on one shows it again (`bareBones3d`).
      hideBareBones(p.node)
    }
    // Frozen like the layer it came from (`freezeStatic`): every change of a prop's pose or
    // grenades updates that prop's own world matrices (`update`, `ensureGrenades`), so the
    // frame's matrix walk (`matrixWalk3d`) skips the props' joints instead of recomposing each.
    this.group.matrixWorldAutoUpdate = false
  }

  /**
   * bindDeviceTargets joins each device prop to the target spans of its Forge object (`object`, the
   * prop's mvar index); a device not in `targets` stays at rest.
   */
  bindDeviceTargets(targets: ReadonlyMap<number, readonly DeviceTargetSpan[]>): void {
    for (const p of this.props) {
      if (p.kind !== 'device') continue
      p.deviceTargets = targets.get(p.object) ?? null
      p.posed = ''
    }
  }

  /**
   * bind joins each prop to the pad standing at its object's origin (`pads` in the scene's order,
   * their positions crossed with the map's spawners, `prepareWeaponPads`), the nearest within
   * JOIN_RADIUS; a pad is joined to one prop at most.
   */
  bind(pads: readonly ReplayWeaponPadReady[]): void {
    const taken = new Set<number>()
    const padAt = pads.map((p) => new THREE.Vector3(...toThree(p.x, p.y, p.z ?? 0)))
    for (const p of this.props) {
      p.pad = null
      p.node.getWorldPosition(AT)
      let best = -1
      let bestD = JOIN_RADIUS
      padAt.forEach((v, i) => {
        const d = v.distanceTo(AT)
        if (!taken.has(i) && d < bestD) {
          best = i
          bestD = d
        }
      })
      if (best >= 0) {
        taken.add(best)
        p.pad = pads[best]
      }
    }
    const joined = this.props.filter((p) => p.pad).length
    if (joined < this.props.length) console.info(`3D replay: ${this.props.length - joined} of ${this.props.length} Forge props joined to no pad`)
  }

  /**
   * bindGrenadeItems joins the film's dispenser grenades (`grenadeItems`) to the grenade dispensers:
   * each grenade to the nearest dispenser within JOIN_RADIUS of its place at creation (the film
   * creates a dispenser's grenades at the dispenser's origin: (11.37, 23.22, 0.41) on Live Fire's
   * plasma dispenser), then to one of its sockets (`assignGrenadeSockets`). A dispenser that gets
   * none keeps the rule of the module header (full for the whole film).
   */
  bindGrenadeItems(items: readonly DispenserGrenade[]): void {
    const dispensers = this.props.filter((p) => p.kind === 'grenade' && p.sockets.length > 0)
    const at = dispensers.map((p) => p.node.getWorldPosition(new THREE.Vector3()))
    const byProp = new Map<Prop, DispenserGrenade[]>()
    for (const g of items) {
      const v = new THREE.Vector3(...toThree(g.x, g.y, g.z))
      let best = -1
      let bestD = JOIN_RADIUS
      at.forEach((w, i) => {
        const d = w.distanceTo(v)
        if (d < bestD) {
          best = i
          bestD = d
        }
      })
      if (best >= 0) (byProp.get(dispensers[best]) ?? byProp.set(dispensers[best], []).get(dispensers[best])!).push(g)
    }
    for (const p of dispensers) {
      const mine = byProp.get(p) ?? []
      p.socketItems = p.sockets.map(() => [])
      p.shown = ''
      if (mine.length === 0) {
        p.socketItems = []
        continue
      }
      p.node.updateWorldMatrix(true, true)
      const sockets = p.sockets.map((s) => {
        const joint = socketJoint(p.node, s.joint)
        return joint ? joint.localToWorld(new THREE.Vector3(...s.translation)) : p.node.getWorldPosition(new THREE.Vector3())
      })
      assignGrenadeSockets(mine, sockets).forEach((k, i) => {
        if (k >= 0) p.socketItems[k].push(mine[i])
      })
    }
  }

  /**
   * showGrenades sets the visibility of dispenser `p`'s grenades at `frame` from the film's grenades
   * joined to it, and its `full` flag; a dispenser without them is full. True: the visibility changed.
   */
  private showGrenades(p: Prop, frame: number): boolean {
    if (p.socketItems.length === 0) {
      p.full = p.pad ? padStateAt(p.pad, frame) !== 'empty' : true
      return false
    }
    const shown = p.socketItems.map((items) => items.some((g) => dispenserGrenadeAlive(g, frame)))
    p.full = shown.some(Boolean)
    const key = shown.map((s) => (s ? '1' : '0')).join('')
    if (key === p.shown && p.grenades.every((g, i) => g.visible === shown[i])) return false
    p.shown = key
    p.grenades.forEach((g, i) => {
      g.visible = shown[i] ?? false
    })
    return true
  }

  /**
   * setGrenadeModels poses the source of the dispenser's grenade models (`rank`: the grenade's
   * rank, `WeaponModels.grenade`); null: none. A new provider takes the place of the old
   * provider's copies; `update` attaches a copy to each socket as soon as the model is there.
   */
  setGrenadeModels(provider: ((rank: number) => THREE.Object3D | null) | null): void {
    this.grenadeProvider = provider
    for (const p of this.props) {
      if (p.grenades.length > 0) this.moved(p, Number.NaN)
      clearGrenades(p)
    }
    // Asking is loading (the provider's models load on request): the dispensers' grenades are
    // requested now, during the load, not at the first frame that wants them.
    if (provider) for (const rank of this.grenadeRanks()) provider(rank)
  }

  /** grenadeRanks: the grenade ranks the dispensers carry, each once. */
  grenadeRanks(): number[] {
    return [...new Set(this.props.filter((p) => p.kind === 'grenade' && p.sockets.length > 0).map((p) => p.rank))]
  }

  /**
   * fillGrenades puts on every dispenser's sockets the grenades whose model is loaded, before the
   * load's warm-up: there they are compiled and their shadow drawn, not linked in the first frame.
   */
  fillGrenades(): void {
    for (const p of this.props) {
      if (this.ensureGrenades(p)) this.moved(p, Number.NaN)
      // Every grenade shown for the warm-up (it compiles what is visible); the next update hides
      // the ones the film says are not there.
      if (p.grenades.some((g) => !g.visible)) {
        for (const g of p.grenades) g.visible = true
        p.shown = ''
        this.moved(p, Number.NaN)
      }
    }
  }

  /** update poses every prop for frame `frame` (`frameMs`: the film's frame interval). */
  update(frame: number, frameMs: number): void {
    for (const p of this.props) {
      let pose: PropLayer[]
      if (p.kind === 'device') {
        // A device joined to a match state (`bindDeviceTargets`) is posed at its position; an
        // unjoined one stays at rest.
        if (!p.deviceTargets) { this.settle(p, frame, frameMs); continue }
        const len = p.lengths.get(DEVICE_CLIP) ?? 0
        pose = [{ clip: DEVICE_CLIP, t: devicePositionAt(p.deviceTargets, frame, frameMs, p.positionSpeed ?? 0) * len }]
      } else if (p.pad) {
        pose = propPoseAt(p.kind, p.pad, frame, frameMs, p.lengths)
        if (p.glows.length > 0) lightPad(p, padEmissiveOnAt(p.pad, frame, frameMs))
      } else if (p.kind === 'grenade') {
        // Unjoined dispenser: full from the match start; the film gives no pickup times for it (INFERRED: it stays full)
        pose = [{ clip: 'fillopen', t: p.lengths.get('fillopen') ?? 0 }]
      } else {
        // No pad: at rest for the whole film
        this.settle(p, frame, frameMs)
        continue
      }
      const added = this.ensureGrenades(p)
      const reshown = p.kind === 'grenade' && this.showGrenades(p, frame)
      this.lightGrenades(p)
      // A dispenser's `full` is part of its pose: it decides whether the sockets are restored on top
      // of the laid clips. Without it, a dispenser with no pad (one held `fillopen` pose for the whole
      // film) laid at a frame before the film's first grenades (matchmaking 205e48d5: created at frame
      // 13) kept its sockets buried for the rest of the film, every grenade sunk into its body.
      const key = pose.map((l) => `${l.clip}:${l.t.toFixed(3)}`).join('|') + (p.kind === 'grenade' && p.full ? '|full' : '')
      if (key === p.posed) {
        if (added || reshown) this.moved(p, frame)
        else this.settle(p, frame, frameMs)
        continue
      }
      this.moved(p, frame)
      p.posed = key
      toRest(p)
      for (const l of pose) lay(p.clips.get(l.clip)!, l.t)
      // A full dispenser overrules the clips' buried sockets, so its grenades show on them
      if (p.kind === 'grenade' && p.full) restoreSocketJoints(p)
      p.node.updateMatrixWorld(true)
    }
  }

  /**
   * ensureGrenades attaches a copy of the pad's grenade to each of `p`'s sockets as soon as the
   * provider has the model (one copy per socket, in socket order, the grenade's place on its
   * joint, every socket carrying the pad's one type). A socket whose model is not there yet is
   * left for the next update. True: a copy was attached (the prop changed).
   */
  private ensureGrenades(p: Prop): boolean {
    if (p.sockets.length === 0 || p.grenades.length === p.sockets.length) return false
    const provider = this.grenadeProvider
    if (!provider) return false
    let added = false
    for (let i = p.grenades.length; i < p.sockets.length; i++) {
      const s = p.sockets[i]
      const joint = socketJoint(p.node, s.joint)
      if (!joint) continue
      const model = provider(p.rank)
      if (!model) break
      const clone = model.clone()
      // The map's light on the copy, as the pool's lit copies get it (`WeaponModelPool.copyOf`):
      // its own materials with the baked light grafted, its coating untouched (`copyPerProbe` shares
      // textures, hooks and `userData`). Sharing the source's, it drew with no baked light and under
      // `scene.environment` (the map's first probe), not the reflection where the dispenser stands.
      // Before the outline, so the outline marks the copy's own materials.
      const baked = this.light?.baked() ?? null
      if (baked) {
        this.litGrenades.set(clone, lightCopyMaterials(clone, baked))
        clone.userData.source = model
      }
      // The pickup outline, blue, on every grenade type: the Frag (eqip 0000ae3e), Plasma (0000d5ff),
      // Spike (0f5716ff) and Dynamo (a875923f) carry the same pickup entry (Tracking Info [1], ping type 1,
      // flags 0xf: trackable, enabled by default, outline, immediate response) with no outline override, so the passive ping's
      // ostd 35126fa3 (`itemOutline3d`, libtool, 2026-12-09). On the copy only: a thrown or held
      // grenade draws no outline. Made here, before the load's warm-up (`fillGrenades`).
      addPickupOutline(clone, 'standard')
      clone.position.fromArray(s.translation)
      clone.quaternion.fromArray(s.rotation)
      // The grenade hovers with its CENTER on the socket, whatever its model's origin: the round
      // Frag and Plasma have their origin at their center (no change), the Spike's is at one end
      // of its handle, so it hung a handle's length below the socket, down in the pad (Jordan's
      // reference live_fire_equip_pads.mp4, 2026-12-07: every kind hovers at the same height).
      // STAND-IN, seen against the reference, not read from the data: the item's own hover rule
      // on a dispenser is not decoded (docs/TODO.md).
      model.updateMatrixWorld(true)
      const center = model.worldToLocal(modelCenter(model)).multiply(clone.scale).applyQuaternion(clone.quaternion)
      clone.position.sub(center)
      joint.add(clone)
      p.grenades.push(clone)
      added = true
    }
    if (added) {
      p.node.updateMatrixWorld(true)
      // The reflection on at once: `fillGrenades` makes them before the warm-up, which compiles
      // them as they will draw (`assignPlayerProbe`: the probe, or the probe atlas's slot).
      this.lightGrenades(p)
    }
    return added
  }

  /**
   * lightGrenades: each lit grenade copy of `p` (`lightCopyMaterials`) carries its source's animated
   * glow and the level's reflection at its world center (`PoolLight.reflectionAt`), as the pool's
   * lit copies do each frame (`WeaponModelPool.lightCopy`). No write when nothing changed
   * (`assignPlayerProbe`).
   */
  private lightGrenades(p: Prop): void {
    const reflectionAt = this.light?.reflectionAt
    for (const g of p.grenades) {
      const materials = this.litGrenades.get(g)
      if (!materials || materials.size === 0) continue
      carrySourceGlow(materials)
      if (!reflectionAt) continue
      const source = g.userData.source as THREE.Object3D
      let center = this.grenadeCenters.get(source)
      if (!center) {
        center = modelCenter(source)
        this.grenadeCenters.set(source, center)
      }
      assignPlayerProbes([...materials.values()], reflectionAt(g.localToWorld(AT.copy(center))))
    }
  }

  /** grenadeMaterials: the grenade copies' own lit materials (`lightCopyMaterials`), empty when they share the source's. */
  grenadeMaterials(): THREE.MeshStandardMaterial[] {
    const out: THREE.MeshStandardMaterial[] = []
    for (const p of this.props) for (const g of p.grenades) out.push(...(this.litGrenades.get(g)?.values() ?? []))
    return out
  }

  /** restingGrenades lists the grenades lying on the full dispensers as of the last update. */
  restingGrenades(out: RestingGrenade[] = []): RestingGrenade[] {
    out.length = 0
    for (const p of this.props) {
      if (p.kind !== 'grenade' || !p.full) continue
      p.grenades.forEach((node, i) => {
        if (node.visible) out.push({ rank: p.rank, node, seed: p.object * 8 + i })
      })
    }
    return out
  }

  /** detach puts the props back in the layer, at rest, and leaves the scene. */
  detach(): void {
    for (const p of this.props) {
      this.moved(p, Number.NaN)
      clearGrenades(p)
      toRest(p)
      p.posed = ''
      if (p.home) p.home.attach(p.node)
      p.node.updateMatrixWorld(true)
      p.home = null
    }
    this.group.removeFromParent()
    this.group.matrixWorldAutoUpdate = true
  }
}

function toRest(p: Prop): void {
  for (const r of p.rest) {
    r.o.position.copy(r.position)
    r.o.quaternion.copy(r.quaternion)
    r.o.scale.copy(r.scale)
  }
}

/**
 * restoreSocketJoints puts a full dispenser's socket joints back at rest on top of the laid clips
 * (`restoreSocketJoints` in the module header): the game's `fill` and `fillopen` clips bury them
 * in the body, so a full dispenser left posed would hide its grenades inside.
 */
function restoreSocketJoints(p: Prop): void {
  for (const s of p.sockets) {
    const joint = socketJoint(p.node, s.joint)
    if (!joint) continue
    const r = p.rest.find((x) => x.o === joint)
    if (!r) continue
    r.o.position.copy(r.position)
    r.o.quaternion.copy(r.quaternion)
    r.o.scale.copy(r.scale)
  }
}

/** lay sets every track of `clip` at time `t` (seconds) on its joint. */
function lay(clip: BoundClip, t: number): void {
  for (const { binding, interpolant } of clip.tracks) binding.setValue(interpolant.evaluate(t), 0)
}

/**
 * assignGrenadeSockets puts each of a dispenser's film grenades on one of its sockets (`sockets`:
 * their places, scene axes), and returns the socket index per grenade (-1: more grenades than
 * sockets at once). The film creates a dispenser's grenades together, at one place (its origin), so a
 * batch is the grenades created at the same frame. In a batch, a grenade that was shot takes the free
 * socket nearest its detonation (the film's two detonations on Live Fire's plasma dispenser stand
 * 0.17 m apart, the sockets' spacing); the others take the free sockets in order.
 */
export function assignGrenadeSockets(items: readonly DispenserGrenade[], sockets: readonly THREE.Vector3[]): number[] {
  const out = items.map(() => -1)
  const batches = new Map<number, number[]>()
  items.forEach((g, i) => (batches.get(g.t0) ?? batches.set(g.t0, []).get(g.t0)!).push(i))
  const v = new THREE.Vector3()
  for (const batch of batches.values()) {
    const free = new Set(sockets.map((_, k) => k))
    const shot = batch.filter((i) => items[i].deto).sort((a, b) => items[a].deto!.t - items[b].deto!.t)
    for (const i of shot) {
      const d = items[i].deto!
      v.set(...toThree(d.x, d.y, d.z))
      let best = -1
      for (const k of free) if (best < 0 || sockets[k].distanceTo(v) < sockets[best].distanceTo(v)) best = k
      if (best < 0) break
      out[i] = best
      free.delete(best)
    }
    for (const i of batch) {
      if (out[i] >= 0 || items[i].deto) continue
      const k = free.values().next()
      if (k.done) break
      out[i] = k.value
      free.delete(k.value)
    }
  }
  return out
}

/**
 * socketJoint finds a socket's joint under `prop` by its exported name. Every dispenser of a layer
 * shares the same joint names, and GLTFLoader makes node names unique across the file: the first
 * dispenser keeps `noeud_d7425704`, the next ones get `noeud_d7425704_1`, `_2`... (seen on
 * Recharge 2026-11-24: only the first of its four dispensers got grenades). The prop's subtree
 * holds each joint once, so the name with or without the loader's suffix is the joint.
 */
export function socketJoint(prop: THREE.Object3D, name: string): THREE.Object3D | null {
  const exact = prop.getObjectByName(name)
  if (exact) return exact
  const prefix = `${name}_`
  let found: THREE.Object3D | null = null
  prop.traverse((o) => {
    if (!found && o.name.startsWith(prefix) && /^\d+$/.test(o.name.slice(prefix.length))) found = o
  })
  return found
}

/** clearGrenades detaches `p`'s grenade copies, so a provider change or a detach starts clean. */
function clearGrenades(p: Prop): void {
  for (const g of p.grenades) {
    g.removeFromParent()
    // Its merged outline hulls' geometries (`itemOutline3d`); the copy is not used again.
    releasePickupOutline(g)
  }
  p.grenades.length = 0
}
