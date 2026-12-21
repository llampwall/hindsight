// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import test from 'node:test'
import assert from 'node:assert/strict'
import { checkMoment, maxLevelStretches, momentLines, parseMomentArgs, pickMoment, resolveWeapon } from './momentLib.mjs'

// A synthetic player: one life 0..20 s, a scope-in 5..8 s (level 1 from 5, level 2 from 6 to 7.5,
// back to 1), a sprint 10..11 s, a held rifle 0..12 s then a held pistol 12..20 s.
const life = { id: 'spawn/0', kind: 'spawn', ms: 0, facts: { endMs: 20000 } }
const zoom = { id: 'zoom/1/5000', kind: 'zoom', ms: 5000, type: 'hinf_br75', facts: { endMs: 8000, level: 2, weaponFrom: 'held', levels: [{ level: 1, ms: 5000 }, { level: 2, ms: 6000 }, { level: 1, ms: 7500 }] } }
const sprint = { id: 'stance/3', kind: 'stance', type: 'sprint', ms: 10000, facts: { endMs: 11000 } }
const crouch = { id: 'stance/4', kind: 'stance', type: 'crouch', ms: 0, facts: { endMs: 20000 } }
const rifle = { id: 'hand/1/0', kind: 'hand', type: 'hinf_br75', ms: 0, facts: { endMs: 12000, inferred: false } }
const pistol = { id: 'hand/1/360', kind: 'hand', type: 'hinf_sidekick', ms: 12000, facts: { endMs: 20000, inferred: false } }
const events = [life, zoom, sprint, crouch, rifle, pistol]
const F = 1000 / 30

test('args: usage, modes, options', () => {
  assert.deepEqual(parseMomentArgs(['m', 'p', 'hip']), { matchId: 'm', player: 'p', mode: 'hip', weapon: null, nearS: null })
  assert.deepEqual(parseMomentArgs(['m', 'p', 'scoped', '--weapon', 'br', '--near', '12.5']), { matchId: 'm', player: 'p', mode: 'scoped', weapon: 'br', nearS: 12.5 })
  assert.match(parseMomentArgs(['m', 'p']).error, /^moment </)
  assert.match(parseMomentArgs(['m', 'p', 'ads']).error, /hip or scoped/)
  assert.match(parseMomentArgs(['m', 'p', 'hip', '--near', 'x']).error, /--near/)
  assert.match(parseMomentArgs(['m', 'p', 'hip', '--zoom']).error, /unknown option/)
})

test('weapon names: key, folded name, ambiguous, never held', () => {
  const keys = ['hinf_br75', 'hinf_bandit_evo', 'hinf_bandit']
  assert.deepEqual(resolveWeapon(keys, 'hinf_br75'), { key: 'hinf_br75' })
  assert.deepEqual(resolveWeapon(keys, 'BR75'), { key: 'hinf_br75' })
  assert.deepEqual(resolveWeapon(keys, 'bandit evo'), { key: 'hinf_bandit_evo' })
  assert.deepEqual(resolveWeapon(keys, 'bandit'), { key: 'hinf_bandit' })
  assert.equal(resolveWeapon(['hinf_bandit_evo', 'hinf_bandit_x'], 'bandit').code, 1)
  assert.equal(resolveWeapon(keys, 'skewer').code, 3)
})

test('max-level stretches come from facts.levels', () => {
  assert.deepEqual(maxLevelStretches(zoom), [{ a: 6000, b: 7500, level: 2 }])
  assert.deepEqual(maxLevelStretches({ ms: 100, facts: { endMs: 900, level: 1 } }), [{ a: 100, b: 900, level: 1 }])
})

test('hip: the earliest frame clear of the zoom by 1 s, the sprint by 0.3 s and 1 s before the life end', () => {
  const p = pickMoment({ mode: 'hip', events, frameIntervalMs: F })
  assert.equal(p.ok, true)
  assert.equal(p.frame, 0)
  assert.equal(checkMoment('hip', events, p.ms), null)
  // Near 5.5 s (inside the zoom): the nearest clear frame is 1 s before its start.
  const n = pickMoment({ mode: 'hip', events, nearS: 5.5, frameIntervalMs: F })
  assert.ok(Math.abs(n.ms - 4000) <= F, `near 5.5 -> ${n.ms}`)
  assert.ok(5000 - n.ms >= 1000)
  // Near 10.5 s (in the sprint): 0.3 s either side of it, and the zoom's 1 s after 8 s.
  const s = pickMoment({ mode: 'hip', events, nearS: 10.5, frameIntervalMs: F })
  assert.ok(s.ms <= 9700 || s.ms >= 11300, `near 10.5 -> ${s.ms}`)
  // The frame IS a frame time.
  assert.equal(s.ms, s.frame * F)
})

test('hip with a weapon: inside its held span by 0.5 s; an inferred span does not count', () => {
  const p = pickMoment({ mode: 'hip', events, weaponKey: 'hinf_sidekick', frameIntervalMs: F })
  assert.ok(p.ok && p.ms >= 12500 && p.ms <= 19000, `${p.ms}`)
  assert.equal(p.hand.e.id, 'hand/1/360')
  const inferred = events.map((e) => (e === pistol ? { ...pistol, facts: { ...pistol.facts, inferred: true } } : e))
  const q = pickMoment({ mode: 'hip', events: inferred, weaponKey: 'hinf_sidekick', frameIntervalMs: F })
  assert.equal(q.ok, false)
  assert.match(q.lastRule, /^hand:/)
  assert.match(q.reason, /hand: hinf_sidekick held/)
  const lines = momentLines({ mode: 'hip', playerName: 'P1', pick: q })
  assert.match(lines.at(-1), /^no moment hip P1: /)
  assert.ok(lines.some((l) => /^rule zoom: .*removed \d+/.test(l)))
})

test('scoped: inside the max-level stretch by 0.3 s, held, the named weapon', () => {
  const p = pickMoment({ mode: 'scoped', events, frameIntervalMs: F })
  assert.equal(p.ok, true)
  assert.ok(p.ms >= 6300 && p.ms <= 7200, `${p.ms}`)
  assert.equal(checkMoment('scoped', events, p.ms), null)
  assert.notEqual(checkMoment('scoped', events, 5500), null)
  const line = momentLines({ mode: 'scoped', playerName: 'P1', pick: p }).at(-1)
  assert.match(line, /^moment scoped P1 at 6\.\d\d s \(frame \d+\): inside zoom 5\.00-8\.00 s at level 2/)
  assert.equal(pickMoment({ mode: 'scoped', events, weaponKey: 'hinf_sidekick', frameIntervalMs: F }).lastRule, 'weapon: the span\'s type is hinf_sidekick')
  const shotRule = events.map((e) => (e === zoom ? { ...zoom, facts: { ...zoom.facts, weaponFrom: 'shotAfter' } } : e))
  assert.match(pickMoment({ mode: 'scoped', events: shotRule, frameIntervalMs: F }).lastRule, /^held:/)
  // A sprint over the whole max stretch removes the last candidate.
  const run = [...events, { id: 'stance/9', kind: 'stance', type: 'slide', ms: 5900, facts: { endMs: 7600 } }]
  assert.match(pickMoment({ mode: 'scoped', events: run, frameIntervalMs: F }).lastRule, /^stance:/)
})

test('no zoom span: scoped says the zoom rule removed every candidate', () => {
  const p = pickMoment({ mode: 'scoped', events: [life, rifle], frameIntervalMs: F })
  assert.equal(p.ok, false)
  assert.equal(p.lastRule, 'zoom: inside a zoom span')
  assert.equal(p.counts[0].removed, p.counts[0].removed + p.counts[0].left)
  assert.equal(pickMoment({ mode: 'hip', events: [], frameIntervalMs: F }).reason, 'the ledger lists no life of this player')
})
