// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import test from 'node:test'
import assert from 'node:assert/strict'
import { censusLines, fmtTriangles } from './drawCensusLib.mjs'

const result = {
  draws: 5,
  passes: [
    {
      pass: 'scene', draws: 3, programSwitches: 2,
      groups: [
        { group: 'map/structure/MeshStandardMaterial/Mesh', draws: 2, materials: 2, programs: 1, triangles: 1_500_000 },
        { group: 'layer-batch/MeshBasicMaterial/InstancedMesh', draws: 1, materials: 1, programs: 1, triangles: 3400 },
      ],
    },
    { pass: 'afterAo', draws: 2, programSwitches: 0, groups: [{ group: 'g/MeshStandardMaterial/Mesh', draws: 2, materials: 1, programs: 1, triangles: 999 }] },
  ],
}

test('fmtTriangles adds K/M suffixes', () => {
  assert.equal(fmtTriangles(999), '999')
  assert.equal(fmtTriangles(3400), '3k')
  assert.equal(fmtTriangles(1_500_000), '1.5M')
  assert.equal(fmtTriangles(Number.NaN), '-')
})

test('censusLines prints a header, one line per pass, then the top groups', () => {
  const lines = censusLines(result, 15)
  assert.equal(lines[0], '5 draws over 2 passes:')
  assert.equal(lines[1], 'scene: 3 draws, 2 program switches')
  assert.match(lines[2], /2 draws\s+2 mat\s+1 prog\s+1\.5M tri\s+map\/structure\/MeshStandardMaterial\/Mesh$/)
  assert.match(lines[3], /1 draws\s+1 mat\s+1 prog\s+3k tri\s+layer-batch\/MeshBasicMaterial\/InstancedMesh$/)
  assert.equal(lines[4], 'afterAo: 2 draws, 0 program switches')
})

test('censusLines cuts to topN groups and notes the rest', () => {
  const lines = censusLines(result, 1)
  // One group data line per pass: scene cut from 2 groups to 1, afterAo has exactly 1.
  assert.equal(lines.filter((l) => l.includes(' tri ')).length, 2)
  assert.ok(lines.includes('    (+1 more groups)'))
})

test('censusLines handles a missing result', () => {
  assert.deepEqual(censusLines(null), ['(no census result)'])
  assert.deepEqual(censusLines(undefined), ['(no census result)'])
})