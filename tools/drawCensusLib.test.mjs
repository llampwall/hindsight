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
        { group: 'map/structure/MeshStandardMaterial/Mesh', draws: 2, empty: 2, materials: 2, programs: 1, triangles: 1_500_000 },
        { group: 'layer-batch/MeshBasicMaterial/InstancedMesh', draws: 1, empty: 0, materials: 1, programs: 1, triangles: 3400 },
      ],
    },
    { pass: 'afterAo', draws: 2, programSwitches: 0, groups: [{ group: 'g/MeshStandardMaterial/Mesh', draws: 2, empty: 0, materials: 1, programs: 1, triangles: 999 }] },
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
  assert.match(lines[2], /2 draws\s+2 mat\s+1 prog\s+1\.5M tri\s+2 empty\s+map\/structure\/MeshStandardMaterial\/Mesh$/)
  assert.match(lines[3], /1 draws\s+1 mat\s+1 prog\s+3k tri\s+layer-batch\/MeshBasicMaterial\/InstancedMesh$/)
  assert.equal(lines[4], 'afterAo: 2 draws, 0 program switches')
})

test('censusLines prints "N empty" on a group with draws that had nothing to draw, and none otherwise', () => {
  const lines = censusLines(result, 15)
  // The first scene group has 2 empty draws; the segment sits between the triangles and the group.
  assert.match(lines[2], /2 draws\s+2 mat\s+1 prog\s+1\.5M tri\s+2 empty\s+map\/structure\/MeshStandardMaterial\/Mesh$/)
  // A group with no empty draws prints no segment (its line ends at the group key).
  assert.ok(!lines[3].includes('empty'))
  assert.ok(!lines[5].includes('empty'))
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
    {
      pass: 'scene', program: 'std', materials: 38, compared: 38, sample: 'Mesh_04',
      differences: [{ name: 'color', count: 37 }, { name: 'roughness', count: 30 }],
      objectPath: 'map/structure/Mesh_04', userDataKeys: ['surface'],
      material: { name: 'mat_a', type: 'MeshStandardMaterial', uniformNames: [], shaderHead: '' },
    },
    {
      pass: 'scene', program: 'glow', materials: 5, compared: 5, sample: '',
      differences: [], objectPath: 'Group/Glow', userDataKeys: [],
      material: { name: '', type: 'ShaderMaterial', uniformNames: ['uTime', 'uTex'], shaderHead: 'void main() { gl_Position' },
    },
    {
      pass: 'afterAo', program: 'ao', materials: 75, compared: 64, sample: 'pad',
      differences: [{ name: 'uStrength', count: 60 }], objectPath: 'Group/pad', userDataKeys: ['strength'],
      material: { name: '', type: 'ShaderMaterial', uniformNames: Array.from({ length: 25 }, (_, i) => `u${i}`), shaderHead: 'void main() {' },
    },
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

test('whyLines prints the object and material identification lines under each row', () => {
  const lines = whyLines(whyResult, 12)
  // The object line: scene path plus userData keys when present.
  assert.ok(lines.some((l) => l === '      obj: map/structure/Mesh_04  userData: surface'))
  assert.ok(lines.some((l) => l === '      obj: Group/Glow')) // no userData keys: no tail
  assert.ok(lines.some((l) => l === '      obj: Group/pad  userData: strength'))
  // The material line: name (or unnamed), type, uniforms, shader head.
  assert.ok(lines.some((l) => l === '      mat: mat_a MeshStandardMaterial')) // built-in: no uniforms/vert
  assert.ok(lines.some((l) => l === '      mat: (unnamed) ShaderMaterial  uniforms: uTime, uTex  vert: void main() { gl_Position'))
})

test('whyLines cuts a shader material uniform list to 20 and notes the rest', () => {
  const lines = whyLines(whyResult, 12)
  const matLine = lines.find((l) => l.includes('uniforms: u0'))
  assert.ok(matLine.includes('u0, u1, u2, u3, u4, u5, u6, u7, u8, u9, u10, u11, u12, u13, u14, u15, u16, u17, u18, u19 +5'))
  assert.ok(!matLine.includes('u20'))
  assert.ok(matLine.endsWith('vert: void main() {'))
})

test('whyLines prints no identification lines for a row from a build without them', () => {
  const result = { draws: 1, passes: [], why: [{ pass: 'scene', program: 'p', materials: 2, compared: 2, sample: '', differences: [] }] }
  const lines = whyLines(result, 12)
  assert.ok(!lines.some((l) => l.includes('obj:')))
  assert.ok(!lines.some((l) => l.includes('mat:')))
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