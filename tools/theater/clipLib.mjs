// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// clipLib.mjs — the pure parts of `clip` (theater.mjs): how long it records, and which recorded
// frame is the event.
//
// The event step leaves the film paused at the finder's lead frame (about 2 s before the event).
// `--seconds` counts FILM seconds from that frame, and never fewer than the lead plus
// CLIP_MIN_AFTER_S, so the event always has film on both sides. The recording stops when the film
// reaches its end time (`record --until`), not after a count of wall seconds: at --speed 0.25,
// 4 wall seconds were 1 film second and a clip on an event 2 s after its start ended before it.
// The wall time is the film span divided by the speed, refused above CLIP_MAX_WALL_S, and printed.
// clipLib.test.mjs covers both helpers.

/** Film seconds a clip records after its event, at least. */
export const CLIP_MIN_AFTER_S = 1
/** The longest a clip may record, in wall seconds (film span / speed). */
export const CLIP_MAX_WALL_S = 120

/**
 * The recording of a clip: { film, endAt, wall, bound, line } or { error }.
 * `seconds` (film seconds from the start frame) and `speed` are the flags; `startAt` is the film
 * time the event step left the player at, `eventAt` the event's film time.
 * `wall` is the expected wall time, `bound` the wall time `record` stops at even if the film has
 * not reached `endAt` (a film that stalls while loading).
 */
export function clipPlan({ seconds, speed, startAt, eventAt }) {
  const want = Number(seconds)
  const sp = Number(speed)
  if (!(want > 0)) return { error: `--seconds takes a number of film seconds above 0 (got ${seconds})` }
  if (!(sp > 0)) return { error: `--speed takes a factor above 0 (got ${speed})` }
  if (!Number.isFinite(startAt) || !Number.isFinite(eventAt)) return { error: 'the event step did not say where the film is and where the event is' }
  const lead = Math.max(0, eventAt - startAt)
  const film = Math.max(want, lead + CLIP_MIN_AFTER_S)
  const wall = film / sp
  if (wall > CLIP_MAX_WALL_S) return { error: `${film.toFixed(2)} film s at speed ${sp} is ${wall.toFixed(0)} wall s, over the ${CLIP_MAX_WALL_S} s limit: give fewer --seconds or a faster --speed` }
  const endAt = startAt + film
  const bound = wall * 1.5 + 5
  const raised = film > want ? ` (raised from ${want} so the event at +${lead.toFixed(2)} s has ${CLIP_MIN_AFTER_S} s of film after it)` : ''
  const line = `clip: film ${startAt.toFixed(2)} to ${endAt.toFixed(2)} s (${film.toFixed(2)} film s${raised}), the event at ${eventAt.toFixed(2)} s; at speed ${sp} that is about ${wall.toFixed(1)} wall s (stops by ${bound.toFixed(0)} s)`
  return { film, endAt, wall, bound, line }
}

/**
 * Which recorded frame is the event: { inside, index, line }. `times` are the frames' film times
 * (frames.json), `files` their names. Outside the recorded span it says so (inside false), never
 * naming the nearest edge frame as the event.
 */
export function eventFrame(times, files, at) {
  const ok = (times ?? []).filter(Number.isFinite)
  if (!ok.length) return { inside: false, index: -1, line: `the event (${at.toFixed(2)} s): the frames have no film times` }
  const first = Math.min(...ok)
  const last = Math.max(...ok)
  if (at < first || at > last) return { inside: false, index: -1, line: `FAIL the event (${at.toFixed(2)} s) is outside the frames (${first.toFixed(2)} to ${last.toFixed(2)} s): the recording does not show it` }
  let best = -1
  for (let i = 0; i < times.length; i++) if (Number.isFinite(times[i]) && (best < 0 || Math.abs(times[i] - at) < Math.abs(times[best] - at))) best = i
  return { inside: true, index: best, line: `the event (${at.toFixed(2)} s) is frame ${files[best]} (${times[best].toFixed(2)} s), the nearest of ${times.length}` }
}

/** The film time a `now at <s> s` line names (the event step's last line), or NaN. */
export const nowAtOf = (line) => Number(/now at ([\d.]+) s/.exec(line ?? '')?.[1] ?? NaN)
/** The event's film time an `event at <s> s` line names, or NaN. */
export const eventAtOf = (line) => Number(/event at ([\d.]+) s/.exec(line ?? '')?.[1] ?? NaN)
