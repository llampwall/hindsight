// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { clipEventSeconds, clipOfRig, type FirstPersonClip, type FirstPersonRig } from './firstPersonRig3d'
import { useAt, type UseShot } from './equipmentUse3d_logic'
import type { SprintInterval } from './firstPersonEvents3d'
import { firstAbove } from './recoilShots3d'
import { reloadPhase, type ReloadClips, type VentClips, type ReloadEpisode } from './firstPersonReload3d'
import { pickVariant, shotDraw } from './clipVariant3d'

/**
 * WeaponSwitch: the swap of the held weapon at a frame, with the model key of the weapon that
 * leaves (`before`) and the one that arrives (`after`); null on the absent side.
 */
export interface WeaponSwitch {
  frame: number
  before: string | null
  after: string | null
  /**
   * The object in hand was thrown at this frame (a CTF flag carry that ends in a drop while the
   * carrier lives on: a juggle or a pass, `prepareFirstPersonEvents`): the outgoing rig plays its
   * `throw_weapon` clip so that the object leaves the hand on this frame.
   */
  thrown?: boolean
}

export interface FirstPersonFrameEvents {
  /** The life's reload episodes (`reloadEpisodes`), sorted by their start. */
  reloads: readonly ReloadEpisode[]
  strikes: ArrayLike<number>
  shots: ArrayLike<number>
  grenades: ArrayLike<number>
  weaponSwitches: ArrayLike<WeaponSwitch>
  sprints: readonly SprintInterval[]
  slides: readonly SprintInterval[]
  crouches: readonly SprintInterval[]
  jumps: readonly SprintInterval[]
  /** Falls with no jump (walking off a ledge): airborne from t0 to t1, landing at t1 + 1, as a jump. */
  falls: readonly SprintInterval[]
  climbs: readonly SprintInterval[]
  /** Uses that play a game clip (carried equipment, grapple, thruster), sorted by frame. */
  usages: readonly UseShot[]
  /** The equipment family the life carries at `frame` (`ActionScene3d.carriedFamily`), null or absent when none. */
  carried?: string | null
  /**
   * How much the player walks or runs (0..1, the body's idle-to-moving blend), the body's stride
   * phase (cycles), and `rel`: the move direction relative to aim (degrees, + = left, 0 = front,
   * same convention as the third-person body's directional blend, `clipSelect3d.Gait.rel`),
   * which picks the `moving` overlay's strafe-left/right variant (`movingClip`). Optional and
   * defaulting to 0 (front) so older callers and fixtures keep working.
   */
  gait: { weight: number; phase: number; rel?: number }
  frame: number
  fps: number
  reloadValid: (since: number, frame: number) => boolean
  /**
   * A rig key's `throw_weapon` clip (from the rig index), so the rig that comes in after a throw
   * starts its draw at the end of the throwing rig's follow-through (`drawFrame`); absent: at the
   * change's frame.
   */
  throwClipOf?: (key: string) => FirstPersonClip | null
}
export interface FirstPersonPose {
  base: FirstPersonClip | null
  baseTime: number
  baseWeight: number
  fire: FirstPersonClip | null
  fireTime: number
  fireWeight: number
  /**
   * The rig's `moving` overlay (variant 0, the front/back gun sway on a walk or run), added on
   * top of everything else, weighted by how aligned the move is with front/back (`movingBlend`).
   */
  move: FirstPersonClip | null
  moveTime: number
  moveWeight: number
  /**
   * The `moving` overlay's strafe variant (1 = left, 2 = right, `STRAFE_VARIANT`), blended in
   * alongside `move` rather than switching discretely: weighted by how aligned the move is with
   * pure left/right (`movingBlend`), so a diagonal move plays both overlays at partial weight and
   * a turn through the angle crossfades instead of popping.
   */
  moveSide: FirstPersonClip | null
  moveSideTime: number
  moveSideWeight: number
  /**
   * A one-shot clip that was just cut (a draw giving way at its frame events, `givesWayAt`), fading
   * out over the draw's own exit fade while what cut it plays: everything else on the rig (base,
   * idle) is weighted by `1 - outgoingWeight`, so the cut crossfades instead of popping.
   */
  outgoing: FirstPersonClip | null
  outgoingTime: number
  outgoingWeight: number
}

export function newFirstPersonPose(): FirstPersonPose {
  return { base: null, baseTime: 0, baseWeight: 0, fire: null, fireTime: 0, fireWeight: 0,
    move: null, moveTime: 0, moveWeight: 0, moveSide: null, moveSideTime: 0, moveSideWeight: 0,
    outgoing: null, outgoingTime: 0, outgoingWeight: 0 }
}

/** lastAtOrBefore: the last entry of `list` at or before `frame`, or -Infinity if none. */
function lastAtOrBefore(list: ArrayLike<number>, frame: number): number {
  const i = firstAbove(list, frame, true) - 1
  return i < 0 ? -Infinity : list[i]
}

interface RigClips {
  reload: ReloadClips
  strike: FirstPersonClip | null
  fire: FirstPersonClip | null
  /**
   * `fire_1`'s variant chain in chain order (variant 0 first, `fire` itself) and the stored weight
   * of each (the index's `actions[].weight`), which each shot picks among (`fireClipOf`). Null when
   * the rig has one fire clip, or its index carries no weights (an older library): then every shot
   * plays `fire`, as before.
   */
  fireVariants: { clips: readonly FirstPersonClip[]; weights: readonly number[] } | null
  grenade: FirstPersonClip | null
  switchReady: FirstPersonClip | null
  putAway: FirstPersonClip | null
  sprintEnter: FirstPersonClip | null
  sprintExit: FirstPersonClip | null
  sprint: FirstPersonClip | null
  sprintAir: FirstPersonClip | null
  crouch: FirstPersonClip | null
  jump: FirstPersonClip | null
  landSoft: FirstPersonClip | null
  landHard: FirstPersonClip | null
  climb: FirstPersonClip | null
  slideEnter: FirstPersonClip | null
  slideLoop: FirstPersonClip | null
  slideExit: FirstPersonClip | null
  /** Throwing the object in hand (`throw_weapon`: the CTF flag's juggle and pass). */
  throwWeapon: FirstPersonClip | null
  /** The `moving` overlay's variants (the rigs carry 3); which one the game plays is not decoded. */
  moving: readonly (FirstPersonClip | null)[]
}

/**
 * STRAFE_VARIANT: which of the rig's 3 `moving` overlay variants is the game's own left-strafe
 * sample vs its right-strafe sample. INFERRED: the graph's own blend-space parameter for this
 * node is not decoded (`docs/TODO.md`, "first-person movement audit"), so this is taken from the
 * `evade_left`/`evade_right` and `dive_left`/`dive_right` pairs in `animations_noms.go`, which
 * always name left before right — not confirmed against the rig's own geometry (no running app
 * this speed round to sample the weapon's lean). A single named place to flip if the lead sees it
 * reversed on screen (swap the two values).
 */
const STRAFE_VARIANT = { left: 1, right: 2 } as const

interface MovingBlend {
  /** Variant 0 (front/back), weighted by how aligned the move is with front/back. */
  front: FirstPersonClip | null
  frontWeight: number
  /** Variant 1 or 2 (the strafe sample on the move's side), weighted by how aligned with left/right. */
  side: FirstPersonClip | null
  sideWeight: number
}

/**
 * movingBlend: the `moving` overlay's two concurrent weights for this frame's move direction
 * `rel` (degrees, + = left, 0 = front; `FirstPersonFrameEvents.gait.rel`) — smooth in `rel`, so a
 * turning strafe crossfades instead of popping between variants at a hard angle. `frontWeight` =
 * |cos(rel)| (1 at front/back, 0 at pure left/right); `sideWeight` = |sin(rel)| (0 at front/back,
 * 1 at pure left/right), on the `STRAFE_VARIANT` matching the sign of `rel`. Both are additive
 * overlay weights (not a normalized pair): at a diagonal both play at partial weight, the same
 * way a single-variant forward sway already did at partial weight against other stances
 * (`stanceWindow`). No back variant is exported, so moving backward (`rel` near +-180) still
 * takes only `front` (variant 0), same as before this blend existed.
 * `window.__it3dMoveVariant` still overrides every frame (both weights go to 1 on that variant
 * alone), for comparing variants on screen.
 */
function movingBlend(clips: RigClips, rel: number, out: MovingBlend): MovingBlend {
  const want = typeof window !== 'undefined' ? (window as { __it3dMoveVariant?: unknown }).__it3dMoveVariant : undefined
  if (typeof want === 'number') {
    out.front = clips.moving[want] ?? clips.moving[0] ?? null
    out.frontWeight = 1
    out.side = null
    out.sideWeight = 0
    return out
  }
  const rad = (rel * Math.PI) / 180
  out.front = clips.moving[0] ?? null
  out.frontWeight = Math.abs(Math.cos(rad))
  const variant = Math.sin(rad) >= 0 ? STRAFE_VARIANT.left : STRAFE_VARIANT.right
  out.side = clips.moving[variant] ?? null
  out.sideWeight = out.side ? Math.abs(Math.sin(rad)) : 0
  return out
}

const SCRATCH_MOVING_BLEND: MovingBlend = { front: null, frontWeight: 0, side: null, sideWeight: 0 }

const clipsByRig = new WeakMap<FirstPersonRig, RigClips>()

/** ventClipsForRig: the rig's vent clips (`VentClips`), null when it lacks the enter or the loop. */
function ventClipsForRig(rig: FirstPersonRig): VentClips | null {
  const enter = clipOfRig(rig, 'vent_enter')
  const loop = clipOfRig(rig, 'vent_loop')
  return enter && loop ? { enter, loop, exit: clipOfRig(rig, 'vent_exit') } : null
}

function clipsForRig(rig: FirstPersonRig) {
  let clips = clipsByRig.get(rig)
  if (!clips) {
    clips = { reload: { full: clipOfRig(rig, 'reload_full'), empty: clipOfRig(rig, 'reload_empty'), enter: clipOfRig(rig, 'reload_enter'),
      loop: clipOfRig(rig, 'reload_continue_full'), loopEmpty: clipOfRig(rig, 'reload_continue_empty'),
      exit: clipOfRig(rig, 'reload_exit') ?? clipOfRig(rig, 'chamber_1'), vent: ventClipsForRig(rig) },
      strike: clipOfRig(rig, 'melee_strike_1'), fire: clipOfRig(rig, 'fire_1'),
      // A graph with no `ready` draws with its first draw (`ready_initial`): the CTF flag's graph
      // (jmad 34bf179a) draws with its `any` row's `ready_initial` (clip 48), played as it is taken.
      grenade: clipOfRig(rig, 'throw_grenade'), switchReady: clipOfRig(rig, 'ready') ?? clipOfRig(rig, 'ready_initial'),
      putAway: clipOfRig(rig, 'put_away'), sprint: clipOfRig(rig, 'sprint_loop'),
      sprintEnter: clipOfRig(rig, 'sprint_enter'), sprintExit: clipOfRig(rig, 'sprint_exit'),
      sprintAir: clipOfRig(rig, 'sprint_loop_airborne'), crouch: clipOfRig(rig, 'crouch'),
      jump: clipOfRig(rig, 'jump'), landSoft: clipOfRig(rig, 'land_soft'),
      landHard: clipOfRig(rig, 'land_hard'), climb: clipOfRig(rig, 'clamber'),
      slideEnter: clipOfRig(rig, 'slide_enter'), slideLoop: clipOfRig(rig, 'slide_loop'), slideExit: clipOfRig(rig, 'slide_exit'),
      throwWeapon: clipOfRig(rig, 'throw_weapon'),
      moving: [0, 1, 2].map((v) => clipOfRig(rig, 'moving', v)),
      fireVariants: variantChain(rig, 'fire_1') }
    clipsByRig.set(rig, clips)
  }
  return clips
}

/**
 * variantChain: the variants of `action` on the rig in chain order (variant 0, 1, ...) with their
 * stored weights; null when the rig has fewer than two, a variant has no clip, or any lacks its
 * weight (an older library). Every clip named here is already on the rig's mixer from its load
 * (each rig clip gets an action, `firstPersonArms3d`), so a pick creates nothing at a shot.
 */
function variantChain(rig: FirstPersonRig, action: string): { clips: FirstPersonClip[]; weights: number[] } | null {
  const entries = rig.actions.filter((a) => a.action === action).sort((a, b) => a.variant - b.variant)
  if (entries.length < 2) return null
  const clips: FirstPersonClip[] = []
  const weights: number[] = []
  for (let k = 0; k < entries.length; k++) {
    const entry = entries[k]
    const clip = rig.clips.find((c) => c.name === entry.clip)
    if (entry.variant !== k || !clip || typeof entry.weight !== 'number' || !Number.isFinite(entry.weight)) return null
    clips.push(clip)
    weights.push(entry.weight)
  }
  return { clips, weights }
}

/**
 * fireClipOf: the fire clip the shot fired at film frame `shot` plays: the variant the game's
 * weighted pick (`pickVariant`) gives for the shot's fixed draw (`shotDraw`), so the same shot
 * plays the same variant on every play and seek; `fire` when the rig has no weighted chain.
 */
function fireClipOf(clips: RigClips, shot: number): FirstPersonClip | null {
  const chain = clips.fireVariants
  if (!chain || !Number.isFinite(shot)) return clips.fire
  return chain.clips[pickVariant(chain.weights, shotDraw(shot))] ?? clips.fire
}

/** The index of the first weapon change past `v` (the list is sorted by frame). */
function firstChangeAfter(switches: ArrayLike<WeaponSwitch>, v: number): number {
  let lo = 0
  let hi = switches.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (switches[mid].frame <= v) lo = mid + 1
    else hi = mid
  }
  return lo
}

/**
 * The film reports the held weapon at the frame where the model in hand changes: so the outgoing
 * weapon's holster plays before this frame, and the incoming one's draw starts from it. Positive:
 * the whole sequence shifts later.
 */
export const WEAPON_SWITCH_OFFSET = 0
/** The fade between the two phases of the held weapon change, in seconds. */
const WEAPON_CHANGE_FADE = 0.1

/**
 * WeaponSwitchPhase: the phase of the held weapon change at this frame, for the posed rig (the
 * one for the weapon held at this frame: the one that leaves before the change, or the one that
 * arrives after). `time` runs from 0 to the clip's duration; `weight`: fades in at the start of
 * the holster, fades out at the end of the draw.
 */
export interface WeaponSwitchPhase {
  phase: 'holster' | 'ready'
  time: number
  weight: number
}

/** The outgoing weapon's draw isn't finished: the previous change drew it too recently. */
function drawTooRecent(
  change: WeaponSwitch,
  index: number,
  switches: ArrayLike<WeaponSwitch>,
  fps: number,
  readyDuration: number,
): boolean {
  if (readyDuration <= 0) return false
  for (let j = index - 1; j >= 0; j--) {
    const previous = switches[j]
    if (previous.after !== change.before) continue
    return (change.frame - previous.frame) / fps < readyDuration
  }
  return false
}

/**
 * weaponSwitchPhase: the phase of the held weapon change at this frame, for the posed rig: the
 * outgoing weapon's holster (its `put_away` clip, whose duration ends at the change's frame),
 * then from that frame, the incoming one's draw (its `ready` clip). No holster without a
 * `put_away` clip, without an outgoing weapon, or when the outgoing weapon's draw hasn't finished
 * (previous change too recent); nothing outside the two windows.
 */
export function weaponSwitchPhase(
  rig: FirstPersonRig,
  switches: ArrayLike<WeaponSwitch>,
  frame: number,
  fps: number,
  offset: number = WEAPON_SWITCH_OFFSET,
  throwClipOf?: (key: string) => FirstPersonClip | null,
): WeaponSwitchPhase | null {
  if (fps <= 0) return null
  const i = firstChangeAfter(switches, frame - offset * fps) - 1
  const next = i + 1 < switches.length ? switches[i + 1] : null
  // A throw replaces the holster: the outgoing rig plays `throw_weapon` instead (`throwPhase`).
  if (next && next.before !== null && !next.thrown) {
    const clips = clipsForRig(rig)
    const putAway = clips.putAway
    const start = (frame - next.frame) / fps - offset + (putAway?.durationSeconds ?? 0)
    if (putAway && putAway.durationSeconds > 0 && start >= 0 && start < putAway.durationSeconds) {
      if (!drawTooRecent(next, i + 1, switches, fps, clips.switchReady?.durationSeconds ?? 0)) {
        // The game's holster is very short: its fade-in never takes more than a quarter of it.
        return { phase: 'holster', time: start, weight: Math.min(1, start / Math.min(WEAPON_CHANGE_FADE, putAway.durationSeconds / 4)) }
      }
    }
  }
  if (i >= 0) {
    const change = switches[i]
    // After a throw the draw starts when the throwing rig's follow-through ends (`drawFrame`).
    const time = (frame - drawFrame(change, next, fps, throwClipOf)) / fps - offset
    const ready = clipsForRig(rig).switchReady
    if (ready && ready.durationSeconds > 0 && time >= 0 && time < ready.durationSeconds) {
      // The draw starts from the weapon offscreen: full weight from its first frame, fading out only at the end.
      return { phase: 'ready', time, weight: Math.min(1, (ready.durationSeconds - time) / WEAPON_CHANGE_FADE) }
    }
  }
  return null
}

/** The events that can cut a one-shot clip: the film's stances and actions around the frame. */
export type InterruptEvents = Pick<FirstPersonFrameEvents,
  'fps' | 'sprints' | 'slides' | 'crouches' | 'jumps' | 'falls' | 'climbs' | 'shots' | 'strikes' | 'grenades' | 'usages' | 'reloads'>

/**
 * givesWayAt: the frame from which the one-shot clip `clip`, started at frame `start`, gives way
 * to what the player does, by the clip's own frame events: to a sprint from its
 * `allow_sprint_interrupt` time, to any other action (a shot, a melee, a grenade, a reload, an
 * equipment use, a crouch, a slide, a jump or fall, a clamber) from its `allow_interruption` time.
 * A sprint also gives way at `allow_interruption` when the clip has no sprint event. An action
 * already under way at the event time cuts the clip at that time; the earliest cut wins. Infinity
 * when nothing cuts it before its end, or when the clip carries no such event (an older library):
 * then the clip holds to its end, as it always did.
 */
export function givesWayAt(clip: FirstPersonClip, start: number, e: InterruptEvents): number {
  const action = clipEventSeconds(clip, 'allow_interruption')
  const sprint = clipEventSeconds(clip, 'allow_sprint_interrupt') ?? action
  if (action === null && sprint === null) return Infinity
  const end = start + clip.durationSeconds * e.fps
  let cut = Infinity
  const spans = (from: number | null, list: readonly SprintInterval[]) => {
    if (from === null) return
    const allowed = start + from * e.fps
    for (const s of list) {
      const f = Math.max(s.t0, allowed)
      if (f <= s.t1 && f < end && f < cut) cut = f
    }
  }
  const point = (f: number) => {
    if (action !== null && f >= start + action * e.fps && f < end && f < cut) cut = f
  }
  spans(sprint, e.sprints)
  spans(action, e.slides)
  spans(action, e.crouches)
  spans(action, e.jumps)
  spans(action, e.falls)
  spans(action, e.climbs)
  for (let i = 0; i < e.shots.length; i++) point(e.shots[i])
  for (let i = 0; i < e.strikes.length; i++) point(e.strikes[i])
  // A grenade's clip starts a quarter second before the throw the film records (`firstPersonPose`).
  for (let i = 0; i < e.grenades.length; i++) point(e.grenades[i] - 0.25 * e.fps)
  for (const u of e.usages) point(u.frame)
  for (const r of e.reloads) point(r.stages[0]?.t ?? Infinity)
  return cut
}

/**
 * throwWindow: the frames of a throw released at frame `drop` by the outgoing rig's `throw_weapon`
 * clip: it starts so that its `primary_keyframe` (the object leaves the hand) falls on `drop`, and
 * gives way at its `allow_interruption` event when it has one after the release, else at its end.
 * Null without the clip or its keyframe.
 */
export function throwWindow(clip: FirstPersonClip | null, drop: number, fps: number): { start: number; end: number } | null {
  if (!clip || fps <= 0) return null
  const release = clipEventSeconds(clip, 'primary_keyframe')
  if (release === null) return null
  const cut = clipEventSeconds(clip, 'allow_interruption')
  const length = cut !== null && cut > release ? cut : clip.durationSeconds
  const start = drop - release * fps
  return { start, end: start + length * fps }
}

/**
 * throwPhase: the `throw_weapon` clip's time at `frame` when it lies in the window of a throw
 * (`WeaponSwitch.thrown`, `throwWindow`): the wind-up before the change's frame, and the
 * follow-through after it (`released`), on the outgoing rig, which the view keeps shown until the
 * window's end (`firstPersonArms3d.show`). A regrab inside the follow-through (the next change)
 * ends it there: the pickup's draw plays from its own frame. Null outside every throw's window.
 */
export function throwPhase(clip: FirstPersonClip | null, switches: ArrayLike<WeaponSwitch>, frame: number, fps: number): { time: number; released: boolean; drop: number; end: number } | null {
  if (!clip || fps <= 0) return null
  const after = firstChangeAfter(switches, frame)
  // The change at or before the frame (a follow-through), then the next one (a wind-up).
  for (const i of [after - 1, after]) {
    const s = i >= 0 && i < switches.length ? switches[i] : null
    if (!s?.thrown) continue
    const w = throwWindow(clip, s.frame, fps)
    if (!w) return null
    const regrab = i + 1 < switches.length ? switches[i + 1].frame : Infinity
    const end = Math.min(w.end, regrab)
    if (frame >= w.start && frame < end) return { time: (frame - w.start) / fps, released: frame >= s.frame, drop: s.frame, end }
  }
  return null
}

/**
 * thrownShown: the throw whose follow-through is under way at `frame` (between its change's frame
 * and its window's end, or a regrab), with the key of the rig that threw (the change's `before`),
 * which stays shown over that span; null otherwise. `clipOf` gives a rig key's `throw_weapon`.
 */
export function thrownShown(switches: ArrayLike<WeaponSwitch>, frame: number, fps: number, clipOf: (key: string) => FirstPersonClip | null): { key: string; change: WeaponSwitch } | null {
  const i = firstChangeAfter(switches, frame) - 1
  const s = i >= 0 ? switches[i] : null
  if (!s?.thrown || !s.before) return null
  const p = throwPhase(clipOf(s.before), switches, frame, fps)
  return p?.released ? { key: s.before, change: s } : null
}

/**
 * drawFrame: the frame the incoming rig's draw starts for change `change`: its own frame, or for a
 * throw the end of the throwing rig's follow-through (`throwWindow` with `clipOf(change.before)`),
 * unless a regrab (`next`) comes first.
 */
export function drawFrame(change: WeaponSwitch, next: WeaponSwitch | null, fps: number, clipOf: ((key: string) => FirstPersonClip | null) | undefined): number {
  if (!change.thrown || !change.before || !clipOf) return change.frame
  const w = throwWindow(clipOf(change.before), change.frame, fps)
  return w ? Math.min(w.end, next?.frame ?? Infinity) : change.frame
}

/** Slide: entry (if there is a clip) at the start of the interval, loop until the end of the
 *  interval, exit (if there is a clip) after the interval, for its own duration. Weight 1 at
 *  phase boundaries; a 0.15 s fade in with no entry, and a 0.15 s fade out after the interval
 *  with no exit (`stanceWindow`). */
function slidePhase(clips: RigClips, slide: SprintInterval | undefined, frame: number, fps: number): { clip: FirstPersonClip; time: number; weight: number } | null {
  const loop = clips.slideLoop
  if (!slide || !loop || loop.durationSeconds <= 0 || frame < slide.t0) return null
  const startTime = (frame - slide.t0) / fps
  const enter = clips.slideEnter
  if (enter && startTime < enter.durationSeconds) return { clip: enter, time: startTime, weight: 1 }
  if (frame <= slide.t1 || (!clips.slideExit && (frame - slide.t1) / fps < 0.15)) {
    const weight = stanceWindow(slide.t0, slide.t1, frame, fps, !!enter, !!clips.slideExit)
    return { clip: loop, time: (startTime - (enter?.durationSeconds ?? 0)) % loop.durationSeconds, weight }
  }
  const exit = clips.slideExit
  const exitTime = (frame - slide.t1) / fps
  if (exit && exitTime < exit.durationSeconds) return { clip: exit, time: exitTime, weight: Math.min(1, (exit.durationSeconds - exitTime) / 0.15) }
  return null
}

type Movement = { clip: FirstPersonClip; time: number; weight: number }

/** A fall longer than one second uses the hard landing. */
const HARD_LANDING_FALL_DURATION = 1
/** A slide starting up to this long (s) after touching down still counts as the drop slide's. */
const LANDING_SLIDE_GRACE = 0.1

/** airborne: in the air at this frame, after a jump or off a ledge. */
function airborne(e: FirstPersonFrameEvents): boolean {
  const inside = (s: SprintInterval) => s.t0 <= e.frame && e.frame <= s.t1
  return e.jumps.some(inside) || e.falls.some(inside)
}

function loopMotion(clip: FirstPersonClip | null, interval: SprintInterval | undefined, e: FirstPersonFrameEvents, tail = 0): Movement | null {
  if (!clip || !interval || e.frame > interval.t1 + tail * e.fps || clip.durationSeconds <= 0) return null
  const time = (e.frame - interval.t0) / e.fps
  return { clip, time: clip.frameCount <= 2 ? 0 : time % clip.durationSeconds,
    weight: Math.min(1, time / 0.15, (interval.t1 - e.frame) / e.fps / 0.15) }
}

/**
 * stanceWindow: the weight of a stance that blends INTO and OUT OF locomotion (sprint, slide):
 * fades in over 0.15 s from `t0`, fades out over 0.15 s starting at the interval's end `t1`
 * (the stance-exit blend). An interval shorter than the fade is scaled to peak at full weight,
 * so a short sprint shows. `heldIn`/`heldOut` keep each side at full weight when that phase's
 * clip performs the blend.
 */
function stanceWindow(t0: number, t1: number, frame: number, fps: number, heldIn: boolean, heldOut: boolean): number {
  const fade = 0.15
  const w = Math.min(heldIn ? 1 : Math.min(1, (frame - t0) / (fade * fps)), heldOut ? 1 : Math.max(0, 1 - (frame - t1) / (fade * fps)))
  const dur = (t1 - t0) / fps
  const peak = heldIn ? 1 : heldOut ? Math.min(1, dur / fade) : Math.min(1, (dur + fade) / (2 * fade))
  return w / peak
}

function once(clip: FirstPersonClip | null, time: number): Movement | null {
  if (!clip || time < 0 || time >= clip.durationSeconds) return null
  return { clip, time, weight: Math.min(1, time / 0.1, (clip.durationSeconds - time) / 0.1) }
}

/** The phases depend only on the sprint's bounds and the current frame. */
function sprintPhase(clips: RigClips, sprint: SprintInterval | undefined, e: FirstPersonFrameEvents, inAir: boolean): Movement | null {
  const loop = inAir ? clips.sprintAir ?? clips.sprint : clips.sprint
  if (!sprint || (!clips.sprintEnter && !clips.sprintExit)) {
    if (!sprint) return null
    const m = loopMotion(loop, sprint, e, 0.15)
    return m && { ...m, weight: stanceWindow(sprint.t0, sprint.t1, e.frame, e.fps, false, false) }
  }
  const start = (e.frame - sprint.t0) / e.fps
  const end = (sprint.t1 + 1 - sprint.t0) / e.fps
  const enter = clips.sprintEnter, exit = clips.sprintExit
  const short = !!enter && !!exit && end < enter.durationSeconds
  if (start < end && enter && start < enter.durationSeconds) {
    return { clip: enter, time: start, weight: Math.min(1, start / 0.15, short ? (end - start) / 0.15 : 1) }
  }
  const sinceEnd = (e.frame - (sprint.t1 + 1)) / e.fps
  if (sinceEnd >= 0 && exit && sinceEnd < exit.durationSeconds) {
    const time = sinceEnd
    return { clip: exit, time, weight: Math.min(1, short ? time / 0.15 : 1, (exit.durationSeconds - time) / 0.15) }
  }
  if (!loop || loop.durationSeconds <= 0 || start >= end + (exit ? 0 : 0.15)) return null
  const time = loop.frameCount <= 2 ? 0 : Math.max(0, start - (enter?.durationSeconds ?? 0)) % loop.durationSeconds
  const weight = stanceWindow(sprint.t0, sprint.t1, e.frame, e.fps, !!enter, !!exit)
  return { clip: loop, time, weight }
}
function movement(clips: RigClips, e: FirstPersonFrameEvents): Movement | null {
  const slide = e.slides.findLast((s) => s.t0 <= e.frame)
  const jump = e.jumps.findLast((s) => s.t0 <= e.frame)
  const climb = e.climbs.findLast((s) => s.t0 <= e.frame)
  const crouch = e.crouches.findLast((s) => s.t0 <= e.frame)
  const sprint = e.sprints.findLast((s) => s.t0 <= e.frame)
  const fall = e.falls.findLast((s) => s.t0 <= e.frame)
  let choice = slide && e.frame <= slide.t1 ? null : loopMotion(clips.crouch, crouch, e)
  const inAir = airborne(e)
  choice = sprintPhase(clips, sprint, e, inAir) ?? choice
  choice = slidePhase(clips, slide, e.frame, e.fps) ?? choice
  // The latest of the jump and the fall lands; a jump plays its takeoff, a fall has none.
  const air = jump && (!fall || jump.t0 >= fall.t0) ? jump : fall
  if (air) {
    // A slide started in the air (a drop slide) carries the landing: no takeoff or landing clip
    // over it once it has begun.
    const slid = !!slide && slide.t0 >= air.t0 && slide.t0 <= air.t1 + 1 + LANDING_SLIDE_GRACE * e.fps
    if (air === jump && !(slid && e.frame >= slide.t0)) choice = once(clips.jump, (e.frame - jump.t0) / e.fps) ?? choice
    const landing = (air.t1 + 1 - air.t0) / e.fps > HARD_LANDING_FALL_DURATION ? clips.landHard : clips.landSoft
    if (!slid) choice = once(landing, (e.frame - (air.t1 + 1)) / e.fps) ?? choice
  }
  if (climb && e.frame <= climb.t1) choice = once(clips.climb, (e.frame - climb.t0) / e.fps) ?? choice
  return choice
}

export function firstPersonPose(rig: FirstPersonRig, e: FirstPersonFrameEvents, pose: FirstPersonPose): FirstPersonPose {
  pose.base = null
  pose.baseWeight = 0
  pose.baseTime = 0
  pose.fire = null
  pose.fireTime = 0
  pose.fireWeight = 0
  pose.move = null
  pose.moveTime = 0
  pose.moveWeight = 0
  pose.moveSide = null
  pose.moveSideTime = 0
  pose.moveSideWeight = 0
  pose.outgoing = null
  pose.outgoingTime = 0
  pose.outgoingWeight = 0
  if (e.fps <= 0) return pose
  // A shot or reload from before the last weapon change belongs to the holstered weapon:
  // it doesn't play on the rig of the one that's arriving.
  const switchRank = firstChangeAfter(e.weaponSwitches, e.frame) - 1
  const since = switchRank >= 0 ? e.weaponSwitches[switchRank].frame : -Infinity
  const lastShot = lastAtOrBefore(e.shots, e.frame)
  const strike = lastAtOrBefore(e.strikes, e.frame)
  const shot = lastShot < since ? -Infinity : lastShot
  const clips = clipsForRig(rig)
  const grenade = lastAtOrBefore(e.grenades, e.frame + 0.25 * e.fps)
  const fireTime = (e.frame - shot) / e.fps
  const moving = fireTime >= 0.3 ? movement(clips, e) : null
  if (moving) {
    pose.base = moving.clip
    pose.baseTime = moving.time
    pose.baseWeight = moving.weight
  }
  // The walk/run sway: the rig's `moving` overlay at the body's stride phase, on the ground and
  // outside the stances that bring their own clip (sprint, slide, jump and landing, clamber),
  // which it gives way to at their weight. Front/back and left/right play concurrently at their
  // own smooth weight (`movingBlend`), not a hard switch between variants.
  const blend = movingBlend(clips, e.gait.rel ?? 0, SCRATCH_MOVING_BLEND)
  if (e.gait.weight > 0) {
    const own = moving ?? movement(clips, e)
    const crouched = own?.clip === clips.crouch
    const taken = own && !crouched ? own.weight : 0
    const weight = airborne(e) ? 0 : e.gait.weight * (1 - taken)
    if (weight > 0) {
      const phaseTime = (phase: number, duration: number) => (((phase % 1) + 1) % 1) * duration
      if (blend.front && blend.front.durationSeconds > 0 && blend.frontWeight > 0) {
        pose.move = blend.front
        pose.moveTime = phaseTime(e.gait.phase, blend.front.durationSeconds)
        pose.moveWeight = weight * blend.frontWeight
      }
      if (blend.side && blend.side.durationSeconds > 0 && blend.sideWeight > 0) {
        pose.moveSide = blend.side
        pose.moveSideTime = phaseTime(e.gait.phase, blend.side.durationSeconds)
        pose.moveSideWeight = weight * blend.sideWeight
      }
    }
  }
  // Throwing the object in hand (the flag's juggle): released on the change's frame, then the
  // follow-through on the same rig (which the view keeps shown), in place of its draw.
  const thrown = throwPhase(clips.throwWeapon, e.weaponSwitches, e.frame, e.fps)
  const phase = thrown ? null : weaponSwitchPhase(rig, e.weaponSwitches, e.frame, e.fps, WEAPON_SWITCH_OFFSET, e.throwClipOf)
  if (phase) {
    const clip = phase.phase === 'ready' ? clips.switchReady : clips.putAway
    // The draw gives way to a sprint or an action at the game's own frames (its frame events),
    // and does not come back once cut.
    const cutAt = clip && phase.phase === 'ready' ? givesWayAt(clip, e.frame - phase.time * e.fps, e) : Infinity
    if (clip && phase.time < clip.durationSeconds && e.frame < cutAt) {
      pose.base = clip
      pose.baseTime = phase.time
      pose.baseWeight = phase.weight
    } else if (clip && phase.time < clip.durationSeconds) {
      // Cut: the draw fades out as at its own end (WEAPON_CHANGE_FADE), from the cut frame, while
      // what cut it comes in. The graph's own blend time for this transition is not decoded (the
      // jmad's transition and blend blocks have no reader), so this is the viewer's draw fade.
      const fade = 1 - (e.frame - cutAt) / (WEAPON_CHANGE_FADE * e.fps)
      if (fade > 0) {
        pose.outgoing = clip
        pose.outgoingTime = phase.time
        pose.outgoingWeight = phase.weight * fade
      }
    }
  }
  if (thrown && clips.throwWeapon) {
    pose.base = clips.throwWeapon
    pose.baseTime = thrown.time
  }
  const grenadeTime = (e.frame - grenade) / e.fps + 0.25
  if (clips.grenade && grenadeTime < clips.grenade.durationSeconds) {
    pose.base = clips.grenade
    pose.baseTime = grenadeTime
  }
  const strikeClip = clips.strike
  const strikeTime = (e.frame - strike) / e.fps
  // A staged reload weighs its own phases (full weight where one stage hands over to the next).
  let reloadWeight: number | null = null
  const reload = reloadPhase(clips.reload, e.reloads, e.frame, e.fps, shot, since)
  if (reload && e.reloadValid(reload.since, e.frame)) {
    pose.base = reload.clip
    pose.baseTime = reload.time
    reloadWeight = reload.weight
  }
  // Using a piece of equipment, firing the grapple, or the thruster all cut the reload; a melee strike cuts them too.
  const usage = useAt(e.usages, e.frame)
  const usageClip = usage ? clipOfRig(rig, usage.action) : null
  const usageTime = usage ? (e.frame - usage.frame) / e.fps : Infinity
  if (usageClip && usageTime < usageClip.durationSeconds) {
    pose.base = usageClip
    pose.baseTime = usageTime
    reloadWeight = null
  }
  if (strikeClip && strikeTime < strikeClip.durationSeconds) {
    pose.base = strikeClip
    pose.baseTime = strikeTime
    reloadWeight = null
  }
  // The weight of a weapon change is computed by the phase (holster's fade-in, draw's fades).
  if (reloadWeight !== null) {
    pose.baseWeight = reloadWeight
  } else if (pose.base && pose.base !== clips.switchReady && pose.base !== clips.putAway && pose.base !== moving?.clip) {
    // A melee strike starts at full weight: its hit lands in the clip's first tenth of a second,
    // which a fade-in would erase.
    const enterWeight = pose.base === strikeClip ? 1 : pose.baseTime / 0.1
    pose.baseWeight = Math.min(1, enterWeight, (pose.base.durationSeconds - pose.baseTime) / 0.1)
  }
  // Each shot plays the fire variant the game's weighted pick gives it (`fireClipOf`).
  const fireClip = fireClipOf(clips, shot)
  // A melee strike given after the last shot cuts its animation: it would hide the strike.
  const fireCut = pose.base === strikeClip && strikeClip !== null && strike >= shot
  if (fireClip && fireTime < fireClip.durationSeconds && !fireCut) {
    pose.fire = fireClip
    pose.fireTime = fireTime
    pose.fireWeight = 1
  }
  return pose
}
