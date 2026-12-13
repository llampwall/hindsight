// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import test from 'node:test'
import assert from 'node:assert/strict'
import { censusLines, fmtTriangles, whyLines } from './drawCensusLib.mjs'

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

const whyResult = {
  draws: 10,
  passes: [],
  why: [
    { pass: 'scene', program: 'std', materials: 38, compared: 38, differences: [{ name: 'color', count: 37 }, { name: 'roughness', count: 30 }], sample: 'Mesh_04' },
    { pass: 'scene', program: 'glow', materials: 5, compared: 5, differences: [], sample: '' },
    { pass: 'afterAo', program: 'ao', materials: 75, compared: 64, differences: [{ name: 'uStrength', count: 60 }], sample: 'pad' },
  ],
}

test('whyLines prints a header, then per pass the programs with their sample and differing names', () => {
  const lines = whyLines(whyResult, 12)
  assert.equal(lines[0], 'why materials differ (3 programs used by 2+ materials):')
  assert.ok(lines.includes('scene:'))
  assert.ok(lines.includes('afterAo:'))
  assert.ok(lines.some((l) => l.includes('38 mat') && l.includes('std') && l.includes('sample Mesh_04')))
  assert.ok(lines.some((l) => l.includes('color x37, roughness x30')))
  // A program whose materials are equal on the compared fields says so; an unnamed sample shows as such.
  assert.ok(lines.some((l) => l.includes('5 mat') && l.includes('glow') && l.includes('sample (unnamed)')))
  assert.ok(lines.some((l) => l.includes('(no differences:')))
  // The cap's compared count shows when it cut.
  assert.ok(lines.some((l) => l.includes('75 mat (64 compared)') && l.includes('ao') && l.includes('sample pad')))
})

test('whyLines cuts each pass to topN programs and notes the rest', () => {
  const lines = whyLines(whyResult, 1)
  assert.ok(lines.includes('  (+1 more programs)')) // scene had 2 programs
  assert.ok(!lines.some((l) => l.includes('glow')))
})

test('whyLines cuts the differing names to diffN and notes the rest', () => {
  const result = {
    ...whyResult,
    why: [{ pass: 'scene', program: 'std', materials: 3, compared: 3, sample: '', differences: [
      { name: 'a', count: 2 }, { name: 'b', count: 2 }, { name: 'c', count: 1 },
    ] }],
  }
  const lines = whyLines(result, 12, 2)
  assert.ok(lines.some((l) => l.includes('a x2, b x2')))
  assert.ok(lines.some((l) => l.includes('(+1 more names)')))
})

test('whyLines handles a result without why data', () => {
  assert.match(whyLines({ draws: 1, passes: [] })[0], /no why data/)
  assert.match(whyLines(null)[0], /no why data/)
  assert.match(whyLines(undefined)[0], /no why data/)
})