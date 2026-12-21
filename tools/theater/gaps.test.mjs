// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// gaps.test.mjs — the gap intake's records, ids, closes and data root (node --test).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeProblem, dataRoot, foldGaps, gapLine, nextId, pacificStamp, parseRecords, repoRoot, SEED, SEED_LANE, textProblem } from './gaps.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

const gap = (id, extra = {}) => ({ type: 'gap', id, date: '2026-12-21 10:00 PT', lane: 'lane-a', build: '-', app: 'no app', text: 'a | b | c', ...extra })

test('records fold into gaps; a close marks its gap; a bad line is counted', () => {
  const text = [gap('G1'), gap('G2'), { type: 'close', id: 'G1', date: 'd', commit: 'abc1234', move: 'state' }].map((r) => JSON.stringify(r)).join('\n') + '\nnot json\n'
  const { records, bad } = parseRecords(text)
  assert.equal(bad, 1)
  const gaps = foldGaps(records)
  assert.deepEqual(gaps.map((g) => [g.id, !!g.closed]), [['G1', true], ['G2', false]])
  assert.match(gapLine(gaps[0]), /CLOSED d by abc1234 \(state\)/)
})

test('ids run G1, G2, ... after the highest filed', () => {
  assert.equal(nextId([]), 'G1')
  assert.equal(nextId([gap('G1'), gap('G7'), gap('G3')]), 'G8')
})

test('a gap text has three parts split by |', () => {
  assert.equal(textProblem('tried | happened | wanted'), null)
  assert.ok(textProblem('just one thing'))
  assert.ok(textProblem('a | | c'))
})

test('a close needs a commit hash and a registry move that has a drill case', () => {
  const moves = { state: { name: 'state', drill: { needs: 'app', run: async () => ({ ok: true }) } }, look: { name: 'look', drill: null } }
  const find = (n) => moves[n] ?? null
  const gaps = foldGaps([gap('G1'), gap('G2'), { type: 'close', id: 'G2', date: 'd', commit: 'abc1234', move: 'state' }])
  assert.equal(closeProblem(gaps, 'G1', 'abc1234', 'state', find), null)
  assert.match(closeProblem(gaps, 'G1', 'abc1234', 'look', find), /no drill case/)
  assert.match(closeProblem(gaps, 'G1', 'abc1234', undefined, find), /name the registry move/)
  assert.match(closeProblem(gaps, 'G1', 'abc1234', 'nope', find), /no move "nope"/)
  assert.match(closeProblem(gaps, 'G1', 'not-a-hash', 'state', find), /hash/)
  assert.match(closeProblem(gaps, 'G2', 'abc1234', 'state', find), /already closed/)
  assert.match(closeProblem(gaps, 'G9', 'abc1234', 'state', find), /no gap G9/)
})

test('dates are Pacific', () => {
  // 2026-12-21 20:30 UTC is 12:30 PST.
  assert.equal(pacificStamp(new Date(Date.UTC(2026, 11, 21, 20, 30))), '2026-12-21 12:30 PT')
})

test('the data root resolves as the Go server does: flag, IT3D_DATA_DIR, checkout, LOCALAPPDATA', () => {
  assert.equal(dataRoot({ flag: 'X', env: { IT3D_DATA_DIR: 'Y' }, start: here }), 'X')
  assert.equal(dataRoot({ env: { IT3D_DATA_DIR: 'Y' }, start: here }), 'Y')
  const root = repoRoot(here)
  assert.ok(root && fs.existsSync(path.join(root, 'go.mod')))
  // A worktree under `.worktrees` resolves to the main checkout, so every worktree shares one.
  assert.ok(!/[\\/]\.worktrees[\\/]/i.test(root + path.sep) || !fs.existsSync(path.join(root, '..', '..', 'go.mod')))
  assert.equal(dataRoot({ env: {}, start: here }), path.join(root, 'data'))
  assert.equal(dataRoot({ env: { LOCALAPPDATA: 'L' }, start: os.tmpdir() }), path.join('L', 'infinite-theater-3d', 'data'))
})

test('the seed rows are a key and a text, the keys unique', () => {
  assert.ok(SEED.length > 0)
  for (const row of SEED) assert.equal(row.length, 2)
  assert.equal(new Set(SEED.map(([k]) => k)).size, SEED.length)
  assert.equal(typeof SEED_LANE, 'string')
})
