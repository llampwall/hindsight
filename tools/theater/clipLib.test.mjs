// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CLIP_MAX_WALL_S, clipPlan, eventAtOf, eventFrame, nowAtOf } from './clipLib.mjs'

test('clipPlan: --seconds is film seconds, the wall time is film / speed, the event inside with film after it', () => {
  // The operator's case: the lead frame at 216.61 s, the event at 218.63 s, --seconds 4 --speed 0.25.
  const p = clipPlan({ seconds: 4, speed: 0.25, startAt: 216.61, eventAt: 218.63 })
  assert.equal(p.film, 4)
  assert.ok(Math.abs(p.endAt - 220.61) < 1e-9)
  assert.equal(p.wall, 16)
  assert.ok(p.endAt > 218.63 && 216.61 < 218.63)
  assert.ok(p.bound > p.wall)
  assert.match(p.line, /about 16\.0 wall s/)
  // Any seconds and speed: the span holds the event with at least a second after it.
  for (const seconds of [0.5, 1, 2, 4, 7]) for (const speed of [0.1, 0.25, 0.5, 1, 2]) {
    const q = clipPlan({ seconds, speed, startAt: 100, eventAt: 102 })
    if (q.error) { assert.match(q.error, /over the/); continue }
    assert.ok(q.endAt >= 103, `${seconds}@${speed}: ends ${q.endAt}`)
    assert.ok(Math.abs(q.wall - q.film / speed) < 1e-9)
  }
  const raised = clipPlan({ seconds: 1, speed: 1, startAt: 100, eventAt: 102 })
  assert.equal(raised.film, 3)
  assert.match(raised.line, /raised from 1/)
})

test('clipPlan refuses a wall time over the limit and bad flags', () => {
  assert.match(clipPlan({ seconds: 60, speed: 0.25, startAt: 0, eventAt: 2 }).error, new RegExp(`${CLIP_MAX_WALL_S} s limit`))
  assert.match(clipPlan({ seconds: 'x', speed: 1, startAt: 0, eventAt: 2 }).error, /--seconds/)
  assert.match(clipPlan({ seconds: 4, speed: 0, startAt: 0, eventAt: 2 }).error, /--speed/)
  assert.match(clipPlan({ seconds: 4, speed: 1, startAt: NaN, eventAt: 2 }).error, /did not say/)
})

test('eventFrame names the nearest frame inside the span, and says plainly when the event is outside', () => {
  const times = [216.613, 216.9, 217.2, 217.635]
  const files = times.map((_, i) => `c-${String(i).padStart(4, '0')}.jpg`)
  const out = eventFrame(times, files, 218.63)
  assert.equal(out.inside, false)
  assert.match(out.line, /^FAIL the event \(218\.63 s\) is outside the frames \(216\.61 to 217\.63 s\)/)
  const inside = eventFrame(times, files, 217.0)
  assert.equal(inside.inside, true)
  assert.equal(inside.index, 1)
  assert.match(inside.line, /is frame c-0001\.jpg \(216\.90 s\)/)
  assert.equal(eventFrame([], [], 1).inside, false)
})

test('the event step line gives the start and the event times', () => {
  const line = 'reached the event; event at 218.63 s; now at 216.61 s (frame 6498) paused speed 1. Play or record from here (record without --from).'
  assert.equal(nowAtOf(line), 216.61)
  assert.equal(eventAtOf(line), 218.63)
  assert.ok(Number.isNaN(nowAtOf('nothing')))
})
