// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * filmTick3d.ts — the film-rate tick decision of the screen's `render` (the two-rate frame,
 * phase 1: `replayScene3d`'s film-side work behind a tick of at most 60 a second).
 *
 * Every displayed frame would redo all the film-side work (the dynamic shadow pass, the bone poses of
 * unseen players, map motion) at display rate: on a 120-180 Hz screen that is 120-180 times a
 * second of work whose input changed at the film's ~30 fps. The tick is the frame on which that
 * work runs. It runs when the film frame has moved since the last tick and the wall clock has
 * had a 60 Hz budget since it (the 1 ms slack in `FILM_TICK_MS` keeps a true 60 Hz display
 * ticking every frame: a 60 Hz frame arrives after about 16.6 ms, already past 16.6 - 1; the
 * budget is kept over the run of frames, so one that comes early after a late one ticks too), and
 * it runs at once whenever `forceFilmTick` was asked: new film content must show (a seek, a
 * jump of more than two frames, a POV or camera mode or view change, a match or scene (re)load,
 * the first frame after attach or prime). While the film frame does not move (paused) it never
 * runs. Effects (`action.update`) and the exposure meter are not behind it: effects read the camera,
 * and the meter keeps its own wall-clock interval.
 *
 * The state is a plain value so the decision stays testable without WebGL: `filmTickState`
 * makes one, `filmTickForce` asks for a tick, `filmTickDue` takes the state, the frame and the
 * wall clock and says whether this frame is a tick. `window.__it3dFilmTick === false` makes
 * every frame a tick (the pre-tick behavior); `window.__it3dFilmTicks` counts them in place.
 */

/** Wall budget between ticks (ms): a 60 Hz period minus 1 ms of slack. */
export const FILM_TICK_MS = 1000 / 60 - 1

/** The period the budget is kept over (ms). */
const TICK_PERIOD_MS = 1000 / 60

/** The tick's state between frames, carried by the scene. */
export interface FilmTickState {
  /** The film frame (fractional) the last tick posed; null before the first tick. */
  lastFrame: number | null
  /** The wall time (ms) the last tick was due, at most a period before it ran; null before the first tick. */
  lastMs: number | null
  /** A tick was asked (`filmTickForce`); it runs at once and clears it. */
  forced: boolean
  /** The film frame the last screen frame showed, and the wall time (ms) it last moved (`filmTickRest`). */
  seen: number | null
  movedMs: number
  /** Everything was posed for the frame the film rests on. */
  settled: boolean
}

/** The first frame's state: the film has not been posed for this scene yet. */
export const filmTickState = (): FilmTickState => ({ lastFrame: null, lastMs: null, forced: true, seen: null, movedMs: 0, settled: false })

/** A film-frame jump longer than this (in frames, either direction, fractional) is a seek. */
export const FILM_TICK_JUMP = 2

/**
 * filmTickForce asks the next frame to be a tick: the film content must show at once. Called by
 * the scene when a seek, a jump (detected in `render`: the frame moved more than `FILM_TICK_JUMP`
 * from the last ticked frame), a POV or camera mode or view change, a match or scene (re)load,
 * or the first frame after attach or prime makes the next drawn frame carry new film content.
 */
export function filmTickForce(state: FilmTickState): void {
  state.forced = true
}

/** The film rests once its frame has not moved for this long (ms). */
export const FILM_REST_MS = 100

/**
 * filmTickRest asks for a forced tick at the two ends of a rest, each screen frame before `filmTickDue`:
 * the film moving after it stood still is a seek or a step however short (0.06 s is under
 * `FILM_TICK_JUMP`), with maybe no tick after it; and the film coming to rest (paused, or the last of
 * quick steps) gets one, for the players the half rate held on its last tick (`poseHeldOn`).
 */
export function filmTickRest(state: FilmTickState, frame: number, now: number): void {
  const rested = now - state.movedMs >= FILM_REST_MS
  if (frame !== state.seen) {
    if (state.seen !== null) state.settled = rested
    if (rested) state.forced = true
    state.seen = frame
    state.movedMs = now
  } else if (rested && !state.settled) {
    state.settled = true
    state.forced = true
  }
}

/**
 * filmTickDue decides this frame: `state` (the last frame's), `frame` (the film frame,
 * fractional, what the frame is being posed at) and `now` (wall ms, `performance.now()`).
 * `off` (the switch, `window.__it3dFilmTick === false`) makes every frame a tick. Returns
 * whether this frame is a tick; the state is updated in place (a tick records the frame and
 * time and clears the force; a non-tick leaves it untouched).
 */
export function filmTickDue(state: FilmTickState, frame: number, now: number, off = false): boolean {
  const tick = off || state.forced
    || (frame !== state.lastFrame && (state.lastMs === null || now - state.lastMs >= FILM_TICK_MS))
  if (tick) {
    // Counted from when the tick was due: counted from when it ran, a picture right after a late one
    // was no tick, and showed every body moved on with its limbs and facing held.
    const due = state.lastMs === null || state.forced ? now : state.lastMs + TICK_PERIOD_MS
    state.lastFrame = frame
    state.lastMs = Math.min(now, Math.max(due, now - TICK_PERIOD_MS))
    state.forced = false
  }
  return tick
}

/**
 * poseHeldOn: does this screen frame keep a player's bones as they were (`replayScene3d.placeAvatars`)?
 * His place follows the film on every picture, so a player in view is posed on every picture too: limbs
 * held under a moving body slide its planted foot along and put it back at the next pose. One unseen on
 * the last two pictures is posed on ticks only, every other one of them (`offFrame`), and never held on a
 * forced tick: after a seek his old bones belong to another moment, the seek may bring him into view, and
 * a paused film has no later tick to pose him. `moved`: the film moved since the last picture; while it
 * rests, a pose is the one he has.
 */
export function poseHeldOn(on: { tick: boolean; forced: boolean; moved: boolean }, unseenTwice: boolean, offFrame: boolean): boolean {
  if (on.tick && on.forced) return false
  return unseenTwice ? !on.tick || offFrame : !on.tick && !on.moved
}
