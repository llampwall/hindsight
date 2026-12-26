// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  calloutLookPoints, eventLandingFrame, eventOwnMs, findCallout, guaranteeLine, landingLine, ledgerIdsOf, LOOK_AREA_BODY, LOOK_AREA_LIFT, LOOK_AREA_SHARE, objectLines, parseLens, parseLensLadder, parseLookAt, parseLookSubject, parseSeconds, placeNames,
  resolveLookSubject, subjectKindsLacking, verdictLines,
  cameraPitch, isSeveral, steepReason, lookIsPageCrop, levelRetryOpts, LOOK_LEVEL_DISTS,
} from './lookLib.mjs'

test('lookIsPageCrop: only a ui: subject is a page crop that needs no match; every other look needs the 3D hook', () => {
  assert.equal(lookIsPageCrop(['ui:.panel-busy']), true)
  assert.equal(lookIsPageCrop(['ui:scoreboard']), true)
  assert.equal(lookIsPageCrop(['ui:div', '+', 'span']), true)
  for (const argv of [['hud:grenades'], ['player:<gamertag>'], ['shot/3'], ['--places'], ['--objects'], ['shot/3', '--shooter'], ['point:1,2,3', '--lens', '50mm'], [], ['ui:']]) {
    assert.equal(lookIsPageCrop(argv), false, argv.join(' '))
  }
})

test('objectLines: look --objects names each object as object: takes it, its place, facing and holding', () => {
  const { lines, code } = objectLines([
    { kind: 'weaponPad', index: 0, pos: [1, 2, 3.456], heading: 90, holds: 'hinf_br75' },
    { kind: 'weaponPad', index: 1, pos: [-4, 5, 6], heading: null },
  ], 'm1')
  assert.equal(code, 0)
  assert.deepEqual(lines, [
    'object:weaponPad#0  at (1.00, 2.00, 3.46)  facing 90 deg  holds hinf_br75',
    'object:weaponPad#1  at (-4.00, 5.00, 6.00)',
    "2 objects on m1's map (look object:<kind>#<n>)",
  ])
  assert.deepEqual(objectLines([], 'm1'), { lines: ["m1's match offers no objects to look at"], code: 7 })
})

test('parseLookSubject reads a two-shot, a path stretch, a plate, a weapon and a shooter', () => {
  assert.deepEqual(parseLookSubject('player:A+player:B'), { all: [{ player: 'A' }, { player: 'B' }] })
  assert.deepEqual(parseLookSubject('player:A + point:1,2,3'), { all: [{ player: 'A' }, { point: [1, 2, 3] }] })
  assert.throws(() => parseLookSubject('player:A+'))
  assert.deepEqual(parseLookSubject('path:Some Tag@12.5-15'), { path: 'Some Tag', from: 12.5, to: 15 })
  assert.deepEqual(parseLookSubject('trail:B@1:02-1:05.5'), { path: 'B', from: 62, to: 65.5 })
  assert.deepEqual(parseLookSubject('path:a-b@3-4'), { path: 'a-b', from: 3, to: 4 })
  assert.throws(() => parseLookSubject('path:B@5-4'))
  assert.throws(() => parseLookSubject('path:B@x-4'))
  assert.throws(() => parseLookSubject('path:@1-2'))
  assert.deepEqual(parseLookSubject('plate:Some Tag'), { plate: 'Some Tag' })
  assert.deepEqual(parseLookSubject('weapon:B'), { weapon: 'B' })
  assert.throws(() => parseLookSubject('plate:'))
  assert.deepEqual(parseLookSubject('shooter:shot/156'), { shooterOf: 'shot/156' })
  assert.throws(() => parseLookSubject('shooter:kill/2'))
})

test('parseLookSubject reads a callout, a capture and the crops', () => {
  assert.deepEqual(parseLookSubject('place:Red Base'), { place: 'Red Base' })
  assert.throws(() => parseLookSubject('place:'))
  assert.throws(() => parseLookSubject('nosuch:2'), /unknown look subject/)
  assert.deepEqual(parseLookSubject('capture:3'), { capture: { index: 3 } })
  assert.deepEqual(parseLookSubject('capture:hill#1'), { capture: { role: 'hill', index: 1 } })
  assert.deepEqual(parseLookSubject('capture:flag_delivery'), { capture: { role: 'flag_delivery', index: 0 } })
  assert.throws(() => parseLookSubject('capture:run:x'))
  assert.throws(() => parseLookSubject('capture:a b'))
  assert.deepEqual(parseLookSubject('place:Pit+player:A'), { all: [{ place: 'Pit' }, { player: 'A' }] })
  // A selector's `+` is not a two-shot.
  assert.deepEqual(parseLookSubject('ui:li + li'), { ui: 'li + li' })
  assert.deepEqual(parseLookSubject('hud:callout'), { hud: 'callout' })
  assert.throws(() => parseLookSubject('player:A+ui:timeline'))
})

const zones = [
  { en: 'Red Base', fr: 'Base rouge', polygon: [[0, 0], [4, 0], [4, 2], [0, 2]], zBottom: 1, zTop: 3 },
  { en: 'Pit', polygon: [[10, 10], [12, 10], [12, 12]], zBottom: 0, zTop: 0.4 },
  { en: 'Pit', polygon: [[20, 20], [22, 20], [22, 22]], zBottom: 0, zTop: 2 },
]

test('findCallout matches folded English or French names, numbers a shared one', () => {
  assert.equal(findCallout(zones, 'red base').en, 'Red Base')
  assert.equal(findCallout(zones, 'RedBase').en, 'Red Base')
  assert.equal(findCallout(zones, 'base rouge').en, 'Red Base')
  assert.throws(() => findCallout(zones, 'Pit'), /2 callouts are named Pit: take one with Pit#0..1/)
  assert.equal(findCallout(zones, 'Pit#1').polygon[0][0], 20)
  assert.throws(() => findCallout(zones, 'Nowhere'), /have: Red Base, Pit#0, Pit#1/)
  assert.deepEqual(placeNames(zones), ['Red Base', 'Pit#0', 'Pit#1'])
})

test('calloutLookPoints frames the inner share of the outline above its floor, and its middle to a body', () => {
  const { points, aim } = calloutLookPoints(zones[0])
  const z = 1 + LOOK_AREA_LIFT
  assert.deepEqual(points[0], [2 - 2 * LOOK_AREA_SHARE, 1 - LOOK_AREA_SHARE, z])
  assert.deepEqual(points[4], [2, 1, z])
  assert.deepEqual(points[5], [2, 1, 1 + LOOK_AREA_BODY])
  assert.equal(points.length, 6)
  assert.ok(Math.abs(aim[2] - (z + (1 + LOOK_AREA_BODY - z) / 2)) < 1e-9)
  // A slice lower than a body is framed to its own top.
  assert.ok(Math.abs(calloutLookPoints(zones[1]).points.at(-1)[2] - 0.4) < 1e-9)
  assert.throws(() => calloutLookPoints({ en: 'X', polygon: [] }), /no outline/)
})

test('parseLookAt takes seconds, mm:ss or a ledger id', () => {
  assert.deepEqual(parseLookAt('93.2'), { seconds: 93.2 })
  assert.deepEqual(parseLookAt('1:33'), { seconds: 93 })
  assert.deepEqual(parseLookAt('kill/12'), { ledgerId: 'kill/12' })
  assert.deepEqual(parseLookAt('shot/156'), { ledgerId: 'shot/156' })
  assert.throws(() => parseLookAt('soon'))
  assert.equal(parseSeconds('1:75'), null)
})

test('parseLens reads millimeters on a full frame, or degrees', () => {
  assert.ok(Math.abs(parseLens('35mm') - 37.85) < 0.01)
  assert.equal(parseLens('60deg'), 60)
  assert.equal(parseLens('50'), 50)
  assert.throws(() => parseLens('wide'))
  assert.throws(() => parseLens('0.1mm'))
})

test('parseLensLadder reads a comma ladder in order, each item as parseLens does', () => {
  const l = parseLensLadder('35mm,45mm,60mm')
  assert.deepEqual(l, [parseLens('35mm'), parseLens('45mm'), parseLens('60mm')])
  assert.ok(l[0] > l[1] && l[1] > l[2]) // a longer focal length is a narrower field
  assert.deepEqual(parseLensLadder('30deg, 60'), [30, 60])
  assert.deepEqual(parseLensLadder('35mm'), [parseLens('35mm')]) // one item: --lens as before
  assert.throws(() => parseLensLadder('35mm,,60mm'), /comma separated/)
  assert.throws(() => parseLensLadder('35mm,wide'), /<n>mm or <n>deg/)
  assert.throws(() => parseLensLadder('30,30deg'), /twice/)
})

test('resolveLookSubject fills ledger ids and a shooter from the ledger', () => {
  const events = [
    { id: 'shot/156', kind: 'shot', ms: 93200, actor: { gamertag: 'A', xuid: 'x1' } },
    { id: 'kill/2', kind: 'kill', ms: 1000 },
  ]
  assert.deepEqual(ledgerIdsOf(parseLookSubject('shooter:shot/156+kill/2')), ['shot/156', 'kill/2'])
  const shooter = resolveLookSubject({ shooterOf: 'shot/156' }, events)
  assert.deepEqual(shooter.subject, { player: 'A' })
  assert.equal(shooter.at, 93.2)
  assert.match(shooter.landing.note, /no frame interval/)
  const two = resolveLookSubject({ all: [{ ledgerId: 'kill/2' }, { player: 'B' }] }, events)
  assert.deepEqual(two.subject, { all: [{ event: events[1] }, { player: 'B' }] })
  assert.equal(two.at, null)
  assert.throws(() => resolveLookSubject({ ledgerId: 'shot/9' }, events), /no ledger event shot\/9/)
  assert.throws(() => resolveLookSubject({ shooterOf: 'shot/156' }, [{ id: 'shot/156', ms: 1 }]), /no shooter/)
})

test('eventOwnMs: a shot with an offset is its step ms plus the offset', () => {
  assert.equal(eventOwnMs({ id: 'shot/12', kind: 'shot', ms: 196020, facts: { offsetMs: 11 } }), 196031)
  // A shot named by its id alone (no kind) is a shot too; an offset of 0 is its step.
  assert.equal(eventOwnMs({ id: 'shot/13', ms: 196053, facts: { offsetMs: 26 } }), 196079)
  assert.equal(eventOwnMs({ id: 'shot/14', kind: 'shot', ms: 500, facts: { offsetMs: 0 } }), 500)
})

test('eventOwnMs: a shot without a numeric offset is its ms', () => {
  assert.equal(eventOwnMs({ id: 'shot/1', kind: 'shot', ms: 500 }), 500)
  assert.equal(eventOwnMs({ id: 'shot/2', kind: 'shot', ms: 500, facts: {} }), 500)
  assert.equal(eventOwnMs({ id: 'shot/3', kind: 'shot', ms: 500, facts: { offsetMs: '11' } }), 500)
})

test('eventOwnMs: every other kind is its ms, an offsetMs fact or not', () => {
  assert.equal(eventOwnMs({ id: 'kill/2', kind: 'kill', ms: 990 }), 990)
  assert.equal(eventOwnMs({ id: 'detonation/frag/3', kind: 'detonation', ms: 1200, facts: { offsetMs: 7 } }), 1200)
})

test('eventLandingFrame with no interval seeks a shot to its own time', () => {
  const l = eventLandingFrame({ id: 'shot/12', kind: 'shot', ms: 196020, frame: 5940, facts: { offsetMs: 11 } }, null)
  assert.equal(l.frame, 5940)
  assert.equal(l.seconds, 196.031)
  assert.equal(l.eventMs, 196031)
  assert.match(l.note, /own time/)
})

test('eventLandingFrame lands a shot between two frames on the next whole frame', () => {
  const shot = { id: 'shot/156', ms: 93126, frame: 2822, facts: { offsetMs: 19 } }
  const l = eventLandingFrame(shot, 33)
  assert.equal(l.frame, 2823)
  assert.ok(Math.abs(l.seconds - 93.1595) < 1e-9, String(l.seconds))
  assert.equal(l.eventMs, 93145)
  assert.equal(l.note, undefined)
  assert.equal(landingLine(shot, l), 'at: frame 2823 (93.1595 s), the event at 93.145 s (93126 + 19 ms)')
})

test('eventLandingFrame keeps an event exactly on a frame on its own frame', () => {
  const l = eventLandingFrame({ ms: 93126, frame: 2822 }, 33)
  assert.equal(l.frame, 2822)
  assert.ok(Math.abs(l.seconds - 93.1265) < 1e-9, String(l.seconds))
  // The page's floor-snapping seek keeps that frame.
  assert.equal(Math.floor((l.seconds * 1000) / 33), 2822)
})

test('eventLandingFrame with no interval falls back to the event frame and ms with a note', () => {
  const l = eventLandingFrame({ ms: 93126, frame: 2822, facts: { offsetMs: 19 } }, null)
  assert.equal(l.frame, 2822)
  assert.equal(l.seconds, 93.126)
  assert.match(l.note, /no frame interval/)
  assert.match(landingLine({ ms: 93126, facts: { offsetMs: 19 } }, l), /; no frame interval/)
})

test('resolveLookSubject lands a shooter and a bare event on the landing frame', () => {
  const events = [
    { id: 'shot/156', kind: 'shot', ms: 93126, frame: 2822, facts: { offsetMs: 19 }, actor: { gamertag: 'A' } },
    { id: 'kill/2', kind: 'kill', ms: 990, frame: 30 },
  ]
  const shooter = resolveLookSubject({ shooterOf: 'shot/156' }, events, 33)
  assert.deepEqual(shooter.subject, { player: 'A' })
  assert.ok(Math.abs(shooter.at - 93.1595) < 1e-9)
  assert.equal(shooter.landing.frame, 2823)
  assert.equal(shooter.landingEvent, events[0])
  const bare = resolveLookSubject({ ledgerId: 'kill/2' }, events, 33)
  assert.ok(Math.abs(bare.at - 0.9905) < 1e-9)
  assert.equal(bare.landing.frame, 30)
})

test('parseLookSubject reads every subject form', () => {
  assert.deepEqual(parseLookSubject('shot/12'), { ledgerId: 'shot/12' })
  assert.deepEqual(parseLookSubject('detonation/frag/3'), { ledgerId: 'detonation/frag/3' })
  assert.deepEqual(parseLookSubject('player:Some Tag'), { player: 'Some Tag' })
  assert.deepEqual(parseLookSubject('point:1,-2.5,3'), { point: [1, -2.5, 3] })
  assert.deepEqual(parseLookSubject('points:1,2,3;4,5,6'), { points: [[1, 2, 3], [4, 5, 6]] })
  assert.deepEqual(parseLookSubject('object:weaponPad#2'), { object: 'weaponPad', index: 2 })
  assert.deepEqual(parseLookSubject('object:weaponPad'), { object: 'weaponPad' })
  assert.throws(() => parseLookSubject('point:1,2'))
  assert.throws(() => parseLookSubject('nonsense'))
  assert.throws(() => parseLookSubject(''))
})

test('guaranteeLine names each guarantee held or broken', () => {
  const ok = guaranteeLine({ reasons: [] })
  assert.match(ok, /sight clear both ways held/)
  assert.doesNotMatch(ok, /BROKEN/)
  const bad = guaranteeLine({ reasons: ['no floor within 15 u below the camera', 'subject 2: 1 of 2 subject point(s) off screen', 'path sample 3 of 7: sight to 1 of 2 subject point(s) blocked'] })
  assert.match(bad, /floor below BROKEN/)
  assert.match(bad, /in frame BROKEN/)
  assert.match(bad, /sight clear both ways BROKEN/)
  assert.match(bad, /size in band held/)
})

test('verdictLines prints the verdict and its reasons', () => {
  const lines = verdictLines({
    ok: false, at: 1.5, tried: 3, camera: { position: [0, 0, 0], target: [1, 1, 1] },
    subject: { points: [[1, 1, 1]], extent: 0.35 },
    screen: { bbox: { x: 1, y: 2, w: 3, h: 4 }, fraction: 0.1, inFrustum: true },
    sight: { clear: false, blockedBy: 2 }, reasons: ['too small'],
  })
  assert.match(lines[0], /^NOT OK at 1\.50 s/)
  assert.match(lines.at(-1), /reason: too small/)
})

test('verdictLines prints one overridden: line and the size: line of a kept --dist, none when absent', () => {
  const base = {
    ok: true, at: 1, tried: 1, camera: { position: [0, 0, 0], target: [1, 1, 1] },
    subject: { points: [[1, 1, 1]], extent: 0.35 },
    screen: { bbox: { x: 1, y: 2, w: 3, h: 4 }, fraction: 0.1, inFrustum: true },
    sight: { clear: true }, reasons: [],
  }
  assert.equal(verdictLines(base).filter((l) => /^(overridden|size): /.test(l)).length, 0)
  const over = verdictLines({ ...base, overridden: '--dist 6 u had no pose that passed (sight blocked): used 2.10 u' })
  assert.deepEqual(over.filter((l) => /^overridden: /.test(l)), ['overridden: --dist 6 u had no pose that passed (sight blocked): used 2.10 u'])
  assert.equal(verdictLines({ ...base, unsized: true }).filter((l) => /^size: not judged/.test(l)).length, 1)
})

test('subjectKindsLacking: an older build (no list) resolves the first kinds only, and a listed build what it lists', () => {
  assert.deepEqual(subjectKindsLacking({ player: 'x' }, null), [])
  assert.deepEqual(subjectKindsLacking({ all: [{ player: 'x' }, { point: [0, 0, 0] }] }, null), [])
  assert.deepEqual(subjectKindsLacking({ capture: { index: 0 } }, null), ['capture'])
  assert.deepEqual(subjectKindsLacking({ all: [{ player: 'x' }, { capture: { index: 1 } }] }, null), ['capture'])
  assert.deepEqual(subjectKindsLacking({ capture: { index: 0 } }, ['capture']), [])
  assert.deepEqual(subjectKindsLacking({ object: 'weaponPad', index: 1 }, ['object']), [])
})

test('a side view that looks down says so; a level one and a view from above do not', () => {
  const v = (z) => ({ camera: { position: [1, 0, z], target: [0, 0, 0] } })
  assert.equal(Math.round(cameraPitch(v(1))), 45)
  assert.match(steepReason(v(3), 'side'), /^a side view was asked, .* looks down at 72 degrees$/)
  assert.equal(steepReason(v(0.7), 'side'), null)
  assert.equal(steepReason(v(3), 'above'), null)
  assert.equal(steepReason(v(3), undefined), null)
  assert.match(guaranteeLine({ reasons: [steepReason(v(3), 'behind')] }), /drawn as asked BROKEN/)
})

test('a steep-view retry marks its distance as the tool\'s own, never a typed --dist', () => {
  const opts = { from: 'side', at: 12 }
  const r = levelRetryOpts(opts, 4.375)
  assert.deepEqual(r, { from: 'side', at: 12, dist: 4.375, distRetry: true })
  assert.deepEqual(opts, { from: 'side', at: 12 }) // the asked options are left as they were
  assert.deepEqual(LOOK_LEVEL_DISTS.map((k) => levelRetryOpts(opts, 2 * k).distRetry), [true, true, true])
})

test('several subjects: a two-shot or two points, not one player or one point', () => {
  assert.equal(isSeveral({ all: [{ player: 'a' }, { player: 'b' }] }), true)
  assert.equal(isSeveral({ points: [[0, 0, 0], [1, 0, 0]] }), true)
  assert.equal(isSeveral({ points: [[0, 0, 0]] }), false)
  assert.equal(isSeveral({ player: 'a' }), false)
})
