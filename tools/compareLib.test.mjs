// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// compareLib.test.mjs — node --test tools/compareLib.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  loadReferenceIndex,
  listKeys,
  resolveReference,
  sanitizeKey,
  planCompare,
  momentLine,
  secondsOf,
  buildFrameExtractArgs,
  buildCropArgs,
  buildCopyArgs,
  escDrawtext,
  buildSideBySideArgs,
} from './compareLib.mjs'

const GOOD = {
  '$comment': 'metadata, not a key',
  'weapon.idle': [
    { image: 'C:\\refs\\idle.png', crop: [0, 0, 100, 50], note: 'idle', ours: { match: 'abc123', t: 1.5, follow: 'Player', view: '1st' } },
  ],
  'weapon.clip': [
    { video: 'C:\\refs\\clip.mp4', t: 10, note: 'clip', ours: { match: 'abc123', t: 2.5, view: '3rd' } },
  ],
}

test('loadReferenceIndex parses a valid index and drops $-prefixed metadata keys', () => {
  const index = loadReferenceIndex(JSON.stringify(GOOD))
  assert.deepEqual(listKeys(index).sort(), ['weapon.clip', 'weapon.idle'])
})

test('loadReferenceIndex rejects invalid JSON', () => {
  assert.throws(() => loadReferenceIndex('{ not json'), /valid JSON/)
})

test('loadReferenceIndex rejects a non-object top level', () => {
  assert.throws(() => loadReferenceIndex('[]'), /JSON object/)
})

test('loadReferenceIndex requires a non-empty array per key', () => {
  assert.throws(() => loadReferenceIndex(JSON.stringify({ k: [] })), /non-empty array/)
  assert.throws(() => loadReferenceIndex(JSON.stringify({ k: 'nope' })), /non-empty array/)
})

test('loadReferenceIndex requires exactly one of video or image', () => {
  assert.throws(() => loadReferenceIndex(JSON.stringify({ k: [{ note: 'x' }] })), /exactly one of "video" or "image"/)
  assert.throws(() => loadReferenceIndex(JSON.stringify({ k: [{ video: 'a.mp4', image: 'b.png', t: 1 }] })), /exactly one of "video" or "image"/)
})

test('loadReferenceIndex requires a numeric t for video entries', () => {
  assert.throws(() => loadReferenceIndex(JSON.stringify({ k: [{ video: 'a.mp4' }] })), /"t" must be a non-negative number/)
  assert.throws(() => loadReferenceIndex(JSON.stringify({ k: [{ video: 'a.mp4', t: -1 }] })), /"t" must be a non-negative number/)
})

test('loadReferenceIndex validates crop as [x, y, w, h] of numbers', () => {
  assert.throws(() => loadReferenceIndex(JSON.stringify({ k: [{ image: 'a.png', crop: [0, 0, 100] }] })), /"crop"/)
  assert.throws(() => loadReferenceIndex(JSON.stringify({ k: [{ image: 'a.png', crop: [0, 0, 'x', 1] }] })), /"crop"/)
})

test('loadReferenceIndex validates the ours block', () => {
  assert.throws(() => loadReferenceIndex(JSON.stringify({ k: [{ image: 'a.png', ours: { t: 1 } }] })), /"match" must be a non-empty string/)
  assert.throws(() => loadReferenceIndex(JSON.stringify({ k: [{ image: 'a.png', ours: { match: 'm' } }] })), /"t" must be a non-negative number of doc seconds/)
  assert.throws(() => loadReferenceIndex(JSON.stringify({ k: [{ image: 'a.png', ours: { match: 'm', t: 1, camera: { position: [1, 2] } } }] })), /camera/)
  // valid camera passes
  const ok = loadReferenceIndex(JSON.stringify({ k: [{ image: 'a.png', ours: { match: 'm', t: 1, camera: { position: [1, 2, 3], target: [0, 0, 0] } } }] }))
  assert.ok(ok.k[0].ours.camera)
})

test('loadReferenceIndex validates unsure as a boolean', () => {
  assert.throws(() => loadReferenceIndex(JSON.stringify({ k: [{ image: 'a.png', unsure: 'yes' }] })), /"unsure" must be a boolean/)
})

test('resolveReference returns the first entry, or names the key in its error', () => {
  const index = loadReferenceIndex(JSON.stringify(GOOD))
  assert.equal(resolveReference(index, 'weapon.idle').note, 'idle')
  assert.throws(() => resolveReference(index, 'nope'), /no reference key "nope"/)
})

test('sanitizeKey makes a safe directory name', () => {
  assert.equal(sanitizeKey('shock-rifle.idle-arcs'), 'shock-rifle.idle-arcs')
  assert.equal(sanitizeKey('a/b:c*d'), 'a_b_c_d')
})

test('planCompare resolves a key against the index', () => {
  const index = loadReferenceIndex(JSON.stringify(GOOD))
  const plan = planCompare({ rest: ['weapon.idle'], index, cwd: 'C:\\work' })
  assert.equal(plan.key, 'weapon.idle')
  assert.equal(plan.ref.note, 'idle')
  assert.equal(plan.outDir, 'C:\\work\\out\\compare\\weapon.idle')
})

test('planCompare honors an explicit outDir after the key', () => {
  const index = loadReferenceIndex(JSON.stringify(GOOD))
  const plan = planCompare({ rest: ['weapon.idle', 'my-out'], index, cwd: 'C:\\work' })
  assert.equal(plan.outDir, 'C:\\work\\my-out')
})

test('planCompare: --match, --at and --follow override the key, which then only supplies the game frame', () => {
  const index = loadReferenceIndex(JSON.stringify(GOOD))
  const plan = planCompare({ rest: ['weapon.clip'], matchOpt: 'other', atOpt: '1:02.5', followOpt: 'red:2', index, cwd: 'C:\\work' })
  assert.deepEqual(plan.ref.ours, { match: 'other', t: 62.5, view: '3rd', follow: 'red:2' })
  assert.equal(plan.ref.video, 'C:\\refs\\clip.mp4')
  assert.equal(plan.ref.t, 10)
  assert.deepEqual(plan.overridden, ['match', 't', 'follow'])
  assert.equal(momentLine(plan), 'moment: match other at 62.50 s, follow red:2, view 3rd (overrides match, at, follow; game frame from "weapon.clip")')
  // The index entry itself is untouched.
  assert.equal(resolveReference(index, 'weapon.clip').ours.match, 'abc123')
})

test('planCompare: no overrides keep the key moment, and the line says so', () => {
  const index = loadReferenceIndex(JSON.stringify(GOOD))
  const plan = planCompare({ rest: ['weapon.idle'], index })
  assert.deepEqual(plan.overridden, [])
  assert.equal(momentLine(plan), 'moment: match abc123 at 1.50 s, follow Player, view 1st (from "weapon.idle")')
})

test('planCompare: an override drops the key camera and unsure mark; a key with no moment needs --match and --at', () => {
  const index = loadReferenceIndex(JSON.stringify({
    cam: [{ image: 'a.png', unsure: true, ours: { match: 'm', t: 1, camera: { position: [1, 2, 3], target: [0, 0, 0] } } }],
    bare: [{ image: 'b.png' }],
  }))
  const p = planCompare({ rest: ['cam'], atOpt: '5', index })
  assert.equal(p.ref.ours.camera, undefined)
  assert.equal(p.ref.unsure, undefined)
  assert.equal(p.ref.ours.match, 'm')
  assert.throws(() => planCompare({ rest: ['bare'], atOpt: '5', index }), /pass both --match <id> and --at <s>/)
  assert.equal(planCompare({ rest: ['bare'], matchOpt: 'x', atOpt: '5', index }).ref.ours.t, 5)
  assert.throws(() => planCompare({ rest: ['cam'], atOpt: 'soon', index }), /not seconds or mm:ss/)
  assert.equal(secondsOf('2:03'), 123)
})

test('planCompare fails without a key or --video', () => {
  const index = loadReferenceIndex(JSON.stringify(GOOD))
  assert.throws(() => planCompare({ rest: [], index }), /compare <key>/)
})

test('planCompare fails on an unknown key', () => {
  const index = loadReferenceIndex(JSON.stringify(GOOD))
  assert.throws(() => planCompare({ rest: ['nope'], index }), /no reference key "nope"/)
})

test('planCompare builds an ad hoc reference from --video/--t/--match/--at', () => {
  const plan = planCompare({
    rest: [],
    videoOpt: 'C:\\clip.mp4',
    tOpt: '12.5',
    matchOpt: 'match-1',
    atOpt: '3.25',
    followOpt: 'Player1',
    viewOpt: '1st',
    cwd: 'C:\\work',
    now: () => 42,
  })
  assert.equal(plan.key, null)
  assert.equal(plan.ref.video, 'C:\\clip.mp4')
  assert.equal(plan.ref.t, 12.5)
  assert.equal(plan.ref.ours.match, 'match-1')
  assert.equal(plan.ref.ours.t, 3.25)
  assert.equal(plan.ref.ours.follow, 'Player1')
  assert.equal(plan.outDir, 'C:\\work\\out\\compare\\adhoc-42')
})

test('planCompare ad hoc mode requires --match and --at', () => {
  assert.throws(() => planCompare({ rest: [], videoOpt: 'C:\\clip.mp4', tOpt: '1' }), /--match <id> --at <s>/)
})

test('planCompare ad hoc mode requires --t', () => {
  assert.throws(() => planCompare({ rest: [], videoOpt: 'C:\\clip.mp4', matchOpt: 'm', atOpt: '1' }), /--video requires --t/)
})

test('buildFrameExtractArgs seeks before -i and grabs exactly one frame', () => {
  const args = buildFrameExtractArgs('C:\\clip.mp4', 12.5, 'C:\\out\\frame.jpg')
  assert.deepEqual(args, ['-hide_banner', '-loglevel', 'error', '-y', '-ss', '12.5', '-i', 'C:\\clip.mp4', '-frames:v', '1', 'C:\\out\\frame.jpg'])
})

test('buildCropArgs builds a crop filter from [x, y, w, h]', () => {
  const args = buildCropArgs('C:\\img.png', [10, 20, 100, 50], 'C:\\out\\cropped.jpg')
  assert.ok(args.includes('crop=100:50:10:20'))
})

test('buildCopyArgs has no filter', () => {
  const args = buildCopyArgs('C:\\img.png', 'C:\\out\\copy.jpg')
  assert.deepEqual(args, ['-hide_banner', '-loglevel', 'error', '-y', '-i', 'C:\\img.png', 'C:\\out\\copy.jpg'])
})

test('escDrawtext escapes a literal colon with one backslash, doubles a literal backslash, and swaps single quotes', () => {
  assert.equal(escDrawtext('a:b'), 'a\\:b')
  assert.equal(escDrawtext('C:\\x'), 'C\\:\\\\x')
  assert.equal(escDrawtext("it's"), 'it\u2019s')
})

test('buildSideBySideArgs scales both inputs to the same height and hstacks them', () => {
  const args = buildSideBySideArgs('C:\\game.jpg', 'C:\\ours.jpg', 'C:\\out.jpg', 'game: a @ 1.00s', 'ours: m @ 2.00s, 1st', 'C\\\\:/Windows/Fonts/arial.ttf')
  assert.equal(args.at(-1), 'C:\\out.jpg')
  assert.ok(args.includes('C:\\game.jpg'))
  assert.ok(args.includes('C:\\ours.jpg'))
  const filterIdx = args.indexOf('-filter_complex')
  assert.ok(filterIdx >= 0)
  const filter = args[filterIdx + 1]
  assert.match(filter, /scale=-2:720/)
  assert.match(filter, /hstack=2/)
  assert.ok(filter.includes('[l][r]hstack'))
})

test('a reference may name the field of view its capture was made at', () => {
  const ref = (fov) => JSON.stringify({ 'a.b': [{ image: 'x.jpg', note: 'n', ours: { match: 'm', t: 1, fov } }] })
  assert.doesNotThrow(() => loadReferenceIndex(ref(110)))
  for (const bad of [300, 108.5, '108']) assert.throws(() => loadReferenceIndex(ref(bad)), /"fov"/)
})

test('the checked-in reference index loads: one bad entry would fail every compare', () => {
  const index = loadReferenceIndex(fs.readFileSync(new URL('../docs/references.json', import.meta.url), 'utf8'))
  assert.ok(listKeys(index).length > 10)
})
