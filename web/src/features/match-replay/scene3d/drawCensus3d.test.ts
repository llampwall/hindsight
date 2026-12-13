// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import {
  accumulateFrameCensus, aggregateDraws, diffMaterialSnapshots, emptyDraw, groupKeyOf, materialContentFields,
  materialContentHash, materialIdentOf, materialSnapshot, namedAncestorPath, objectPathOf, originOf,
  sceneChildLabel, sceneChildOf, sameMaterialValue, trianglesOf, userDataKeysOf, whyMaterialsDistinct,
  CONTENT_FIELDS,
  type DrawRecord, type FrameDrawRecord, type ProgramMaterialGroup,
} from './drawCensus3d'

interface FakeMaterial {
  uuid: string
  name?: string
  type?: string
  [key: string]: unknown
}

function fieldsOf(m: FakeMaterial): string[] {
  return materialContentFields(m as never)
}

function rec(
  pass: string,
  program: string,
  material: string,
  materialType = 'MeshStandardMaterial',
  materialName = '',
  extra: Partial<DrawRecord> = {},
): DrawRecord {
  return {
    pass, program, material, materialType, materialName,
    kind: 'Mesh', objectName: 'o', origin: 'map', family: '', indexCount: 10, content: 'c',
    ...extra,
  }
}

describe('aggregateDraws', () => {
  it('counts draws, distinct programs and materials, and per-frame averages per pass', () => {
    const records = [
      rec('scene', 'P1', 'M1'),
      rec('scene', 'P1', 'M1'),
      rec('scene', 'P2', 'M2'),
      rec('shadow', 'P1', 'M1'),
      rec('none', 'P3', 'M3'),
    ]
    const report = aggregateDraws(records, 5)
    expect(report.frames).toBe(5)
    const scene = report.perFrame.find((r) => r.pass === 'scene')!
    expect(scene.draws).toBe(3 / 5)
    expect(scene.programs).toBe(2)
    expect(scene.materials).toBe(2)
    const shadow = report.perFrame.find((r) => r.pass === 'shadow')!
    expect(shadow.draws).toBe(1 / 5)
    expect(shadow.programs).toBe(1)
    const none = report.perFrame.find((r) => r.pass === 'none')!
    expect(none.draws).toBe(1 / 5)
    // Most draws first.
    expect(report.perFrame.map((r) => r.pass)).toEqual(['scene', 'shadow', 'none'])
  })

  it('counts a switch where the program or material differs from the pass previous draw', () => {
    const records = [
      rec('scene', 'P1', 'M1'),
      rec('scene', 'P1', 'M2'),
      rec('scene', 'P1', 'M2'),
      rec('scene', 'P2', 'M2'),
    ]
    const { scene } = Object.fromEntries(aggregateDraws(records, 1).perFrame.map((r) => [r.pass, r]))
    expect(scene.programSwitches).toBe(2)
    expect(scene.materialSwitches).toBe(2)
    expect(scene.draws).toBe(4)
  })

  it('keeps the switch counts per pass, not across passes', () => {
    const records = [
      rec('scene', 'P1', 'M1'),
      rec('bloom', 'P1', 'M1'),
    ]
    const report = aggregateDraws(records, 1)
    const scene = report.perFrame.find((r) => r.pass === 'scene')!
    const bloom = report.perFrame.find((r) => r.pass === 'bloom')!
    expect(scene.programSwitches).toBe(1)
    expect(bloom.programSwitches).toBe(1)
    expect(bloom.materialSwitches).toBe(1)
  })

  it('lists the top programs by draws with materials, types, examples and the passes they draw in', () => {
    const records = [
      rec('scene', 'P2', 'M1', 'Standard', 'splat'),
      rec('scene', 'P2', 'M1', 'Standard', 'splat'),
      rec('scene', 'P2', 'M2', 'Basic', 'basic'),
      rec('shadow', 'P2', 'M3', 'Standard', 'shadow-copy'),
      rec('scene', 'P1', 'M3', 'Standard', 'skin'),
      rec('scene', 'P3', 'M4', 'Unlit', 'flat'),
    ]
    const report = aggregateDraws(records, 2)
    expect(report.topPrograms.map((r) => r.key)).toEqual(['P2', 'P1', 'P3'])
    const p2 = report.topPrograms[0]
    expect(p2.draws).toBe(4 / 2)
    expect(p2.detail).toEqual(['Standard x3', 'Basic x1'])
    // 'basic' and 'shadow-copy' tie at 1 draw; insertion order breaks the tie.
    expect(p2.examples).toEqual(['splat', 'basic', 'shadow-copy'])
    expect(p2.passes).toEqual([{ pass: 'scene', draws: 3 / 2 }, { pass: 'shadow', draws: 1 / 2 }])
  })

  it('lists the top materials by draws with their program and name, at most 15 rows each', () => {
    const records: DrawRecord[] = []
    for (let i = 0; i < 20; i++) records.push(rec('scene', `P${i}`, `M${i}`, 'T', `m${i}`))
    records.push(rec('scene', 'P0', 'M0'))
    records.push(rec('scene', 'P0', 'M0'))
    const report = aggregateDraws(records, 1)
    expect(report.topPrograms.length).toBe(15)
    expect(report.topMaterials.length).toBe(15)
    const m0 = report.topMaterials[0]
    expect(m0.key).toBe('M0')
    expect(m0.draws).toBe(3)
    expect(m0.detail).toEqual(['P0'])
    expect(m0.examples).toEqual(['m0'])
  })

  it('reports byOrigin per pass and origin: draws, materials, contents, classes and an index histogram', () => {
    const records = [
      rec('scene', 'P1', 'M1', 'Standard', '', { origin: 'map/structure', kind: 'Mesh', indexCount: 50, content: 'A' }),
      rec('scene', 'P1', 'M1', 'Standard', '', { origin: 'map/structure', kind: 'Mesh', indexCount: 500, content: 'A' }),
      rec('scene', 'P1', 'M2', 'Standard', '', { origin: 'map/structure', kind: 'Mesh', indexCount: 50_000, content: 'B' }),
      rec('scene', 'P2', 'M3', 'Standard', '', { origin: 'layer-batch', kind: 'BatchedMesh', indexCount: 50_000, content: 'A' }),
      rec('shadow', 'P1', 'M1', 'Standard', '', { origin: 'map/structure', kind: 'Mesh', indexCount: 50, content: 'A' }),
    ]
    const report = aggregateDraws(records, 2)
    const row = report.byOrigin.find((r) => r.pass === 'scene' && r.origin === 'map/structure')!
    expect(row.draws).toBe(3 / 2)
    expect(row.materials).toBe(2)
    expect(row.contents).toBe(2)
    expect(row.classes).toEqual(['Mesh x3'])
    // Absolute draw counts (not per-frame): the histogram is about how the draws break down.
    expect(row.indexHistogram).toEqual({ lt100: 1, lt1k: 1, lt10k: 0, gte10k: 1 })
    const batch = report.byOrigin.find((r) => r.pass === 'scene' && r.origin === 'layer-batch')!
    expect(batch.draws).toBe(1 / 2)
    expect(batch.materials).toBe(1)
    expect(batch.contents).toBe(1)
    expect(batch.classes).toEqual(['BatchedMesh x1'])
    expect(batch.indexHistogram).toEqual({ lt100: 0, lt1k: 0, lt10k: 0, gte10k: 1 })
    // Sorted by draws, most first: scene's map origin leads.
    expect(report.byOrigin[0]).toMatchObject({ pass: 'scene', origin: 'map/structure' })
  })

  it('reports contentCollapse per pass: distinct materials vs contents, and the top contents by shared materials', () => {
    const records = [
      rec('scene', 'P1', 'M1', 'Standard', '', { origin: 'map/structure', content: 'A' }),
      rec('scene', 'P1', 'M2', 'Standard', '', { origin: 'map/structure', content: 'A' }),
      rec('scene', 'P1', 'M3', 'Standard', '', { origin: 'map/structure', content: 'A' }),
      rec('scene', 'P1', 'M4', 'Standard', '', { origin: 'map/structure', content: 'B' }),
      rec('scene', 'P1', 'M4', 'Standard', '', { origin: 'layer-batch', content: 'B' }),
    ]
    const report = aggregateDraws(records, 2)
    const row = report.contentCollapse.find((r) => r.pass === 'scene')!
    expect(row.materials).toBe(4)
    expect(row.contents).toBe(2)
    expect(row.topContents[0]).toEqual({ content: 'A', materials: 3, origins: ['map/structure'], draws: 3 / 2 })
    expect(row.topContents[1]).toEqual({ content: 'B', materials: 1, origins: ['layer-batch', 'map/structure'], draws: 2 / 2 })
  })

  it('reports fieldsThatDiffer for the scene pass top origin: which content fields vary across its materials', () => {
    // One value per CONTENT_FIELDS entry (21 fields: the reflection's three last).
    // Index 8 = emissive, index 9 = roughness, index 10 = metalness.
    const same = ['x', 'x', 'x', 'x', 'x', 'x', 'x', 'x', '0x000000', '0.8', '0.1', '1', '1', 'false', 'false', 'false', '', 'false', '', '1', '0']
    const f = (i: number, v: string): string[] => same.map((s, j) => (j === i ? v : s))
    expect(same.length).toBe(CONTENT_FIELDS.length)
    const records = [
      rec('scene', 'P1', 'M1', 'Standard', '', { origin: 'map/structure', content: 'A', contentFields: f(8, '0.9') }),
      rec('scene', 'P1', 'M2', 'Standard', '', { origin: 'map/structure', content: 'B', contentFields: f(10, '0.5') }),
      rec('scene', 'P1', 'M3', 'Standard', '', { origin: 'map/structure', content: 'C', contentFields: same }),
      // A different origin's materials are not counted.
      rec('scene', 'P1', 'M4', 'Standard', '', { origin: 'other', content: 'D', contentFields: f(0, 'tex') }),
      // Another pass's materials are not counted.
      rec('shadow', 'P1', 'M5', 'Standard', '', { origin: 'map/structure', content: 'E', contentFields: f(1, 'tex2') }),
    ]
    const report = aggregateDraws(records, 1)
    // M1 has emissive 0.9 (index 8), M2 has metalness 0.5 (index 10), M3 is the baseline.
    expect(report.fieldsThatDiffer).toEqual([
      { origin: 'map/structure', fields: [{ field: 'emissive', values: 2 }, { field: 'metalness', values: 2 }] },
    ])
  })
})

describe('materialContentHash', () => {
  it('hashes two materials with the same content equal, whatever their uuid or name', () => {
    const a = fieldsOf({ uuid: 'u1', name: 'mat_a' })
    const b = fieldsOf({ uuid: 'u2', name: 'mat_b' })
    expect(a).toEqual(b)
    expect(materialContentHash(a)).toBe(materialContentHash(b))
  })

  it('hashes materials that differ in one field differently', () => {
    const a = fieldsOf({ uuid: 'u1', roughness: 0.8 })
    const b = fieldsOf({ uuid: 'u1', roughness: 0.9 })
    expect(materialContentHash(a)).not.toBe(materialContentHash(b))
    const c = fieldsOf({ uuid: 'u1', emissive: { getHexString: () => 'ffffff' } })
    const d = fieldsOf({ uuid: 'u1', emissive: { getHexString: () => '000000' } })
    expect(materialContentHash(c)).not.toBe(materialContentHash(d))
  })

  it('takes a texture hash from its source uuid, not the texture uuid', () => {
    const a = fieldsOf({ uuid: 'u1', map: { uuid: 'tex1', source: { uuid: 'src1' } } })
    const b = fieldsOf({ uuid: 'u2', map: { uuid: 'tex2', source: { uuid: 'src1' } } })
    expect(materialContentHash(a)).toBe(materialContentHash(b))
  })
})

describe('originOf', () => {
  it('joins the first two named ancestors below the scene root, closest first', () => {
    const scene = { name: 'scene', parent: null, isScene: true }
    const map = { name: 'map', parent: scene }
    const structure = { name: 'structure', parent: map }
    const mesh = { name: '', parent: structure }
    expect(originOf(mesh as never)).toBe('structure/map')
  })
  it('skips unnamed ancestors and falls back to root', () => {
    const scene = { name: 'scene', parent: null, isScene: true }
    const onlyNamed = { name: 'only-named', parent: scene }
    const mesh = { name: 'fallback', parent: onlyNamed }
    expect(originOf(mesh as never)).toBe('only-named')
    expect(originOf({ name: '', parent: scene } as never)).toBe('root')
  })
})

describe('accumulateFrameCensus', () => {
  const rec = (pass: string, group: string, material: string, program: string, triangles = 0, empty = false): FrameDrawRecord =>
    ({ pass, group, material, program, triangles, empty })

  it('counts draws, distinct materials and programs and triangles per (pass, group), passes and groups most draws first', () => {
    const records = [
      rec('scene', 'A', 'M1', 'P1', 100),
      rec('scene', 'A', 'M2', 'P1', 200),
      rec('scene', 'B', 'M1', 'P2', 50),
      rec('afterAo', 'A', 'M1', 'P1', 10),
    ]
    const result = accumulateFrameCensus(records)
    expect(result.draws).toBe(4)
    expect(result.passes.map((p) => p.pass)).toEqual(['scene', 'afterAo'])
    const scene = result.passes[0]
    expect(scene.draws).toBe(3)
    expect(scene.groups.map((g) => g.group)).toEqual(['A', 'B'])
    expect(scene.groups[0]).toEqual({ group: 'A', draws: 2, empty: 0, materials: 2, programs: 1, triangles: 300 })
    expect(scene.groups[1]).toEqual({ group: 'B', draws: 1, empty: 0, materials: 1, programs: 1, triangles: 50 })
  })

  it('counts the draws with nothing to draw per (pass, group)', () => {
    const records = [
      rec('afterAo', 'particles', 'M1', 'P1', 0, true),
      rec('afterAo', 'particles', 'M2', 'P1', 0, true),
      rec('afterAo', 'particles', 'M3', 'P1', 400, false),
      rec('scene', 'particles', 'M1', 'P1', 0, true),
    ]
    const result = accumulateFrameCensus(records)
    const afterAo = result.passes.find((p) => p.pass === 'afterAo')!
    expect(afterAo.groups[0]).toEqual({ group: 'particles', draws: 3, empty: 2, materials: 3, programs: 1, triangles: 400 })
    expect(result.passes.find((p) => p.pass === 'scene')!.groups[0].empty).toBe(1)
  })

  it('counts a program switch only between two draws of the same pass, never the first', () => {
    const records = [
      rec('scene', 'A', 'M1', 'P1'),
      rec('scene', 'A', 'M1', 'P1'),
      rec('scene', 'A', 'M1', 'P2'),
      rec('bloom', 'A', 'M1', 'P3'),
    ]
    const result = accumulateFrameCensus(records)
    expect(result.passes.find((p) => p.pass === 'scene')!.programSwitches).toBe(1)
    expect(result.passes.find((p) => p.pass === 'bloom')!.programSwitches).toBe(0)
  })

  it('returns no passes for no records', () => {
    expect(accumulateFrameCensus([])).toEqual({ draws: 0, passes: [] })
  })
})

describe('emptyDraw', () => {
  const geo = (over: Record<string, unknown> = {}) => ({
    index: null,
    drawRange: { start: 0, count: Infinity },
    attributes: { position: { count: 12 } },
    ...over,
  })
  const obj = (over: Record<string, unknown> = {}) => ({ type: 'Mesh', ...over })

  it('a draw with indices or vertices inside its draw range is not empty', () => {
    expect(emptyDraw(geo() as never, obj() as never)).toBe(false)
    expect(emptyDraw(geo({ index: { count: 6 } }) as never, obj() as never)).toBe(false)
  })

  it('a zero draw range count is empty', () => {
    expect(emptyDraw(geo({ drawRange: { start: 0, count: 0 } }) as never, obj() as never)).toBe(true)
  })

  it('a draw range starting past the attribute is empty', () => {
    expect(emptyDraw(geo({ drawRange: { start: 20, count: Infinity } }) as never, obj() as never)).toBe(true)
    expect(emptyDraw(geo({ index: { count: 6 }, drawRange: { start: 6, count: Infinity } }) as never, obj() as never)).toBe(true)
  })

  it('an instanced draw with no instances is empty', () => {
    expect(emptyDraw(geo({ isInstancedBufferGeometry: true, instanceCount: 0 }) as never, obj() as never)).toBe(true)
    expect(emptyDraw(geo({ isInstancedBufferGeometry: true, instanceCount: 5 }) as never, obj() as never)).toBe(false)
    expect(emptyDraw(geo() as never, obj({ isInstancedMesh: true, count: 0 }) as never)).toBe(true)
    expect(emptyDraw(geo() as never, obj({ isInstancedMesh: true, count: 3 }) as never)).toBe(false)
  })

  it('a geometry with no position attribute draws its draw range (never empty by count)', () => {
    expect(emptyDraw(geo({ attributes: {}, index: null }) as never, obj() as never)).toBe(false)
  })
})

describe('sceneChildOf, sceneChildLabel and groupKeyOf', () => {
  it('walks up to the node whose parent is the scene', () => {
    const scene = { name: 'scene', parent: null }
    const map = { name: 'map', parent: scene }
    const structure = { name: 'structure', parent: map }
    const mesh = { name: '', parent: structure, type: 'Mesh' }
    expect(sceneChildOf(mesh as never, scene as never)).toBe(map as never)
    // A direct scene child is its own scene child.
    expect(sceneChildOf(map as never, scene as never)).toBe(map as never)
  })

  it('labels a scene child by name, else userData.label, else type', () => {
    const scene = { name: 'scene', parent: null }
    expect(sceneChildLabel({ name: 'map', parent: scene, type: 'Group' } as never)).toBe('map')
    expect(sceneChildLabel({ name: '', parent: scene, userData: { label: 'lbl' }, type: 'Group' } as never)).toBe('lbl')
    expect(sceneChildLabel({ name: '', parent: scene, userData: {}, type: 'Group' } as never)).toBe('Group')
  })

  it('paths the named ancestors between the scene and the object, the 3 nearest to the scene', () => {
    const scene = { name: 'scene', parent: null }
    const map = { name: 'map', parent: scene }
    const structure = { name: 'structure', parent: map }
    const mesh = { name: '', parent: structure, type: 'Mesh' }
    expect(namedAncestorPath(mesh as never, scene as never)).toBe('map/structure')
    // More named ancestors than 3: the 3 nearest to the scene, top-down; unnamed ones are skipped.
    const a = { name: 'a', parent: scene }
    const b = { name: 'b', parent: a }
    const c = { name: 'c', parent: b }
    const d = { name: '', parent: c }
    const e = { name: 'e', parent: d }
    const leaf = { name: '', parent: e, type: 'Mesh' }
    expect(namedAncestorPath(leaf as never, scene as never)).toBe('a/b/c')
  })

  it('falls back to the scene child label where no ancestor is named', () => {
    const scene = { name: 'scene', parent: null }
    const group = { name: '', parent: scene, type: 'Group', userData: {} }
    const mesh = { name: '', parent: group, type: 'Mesh' }
    expect(namedAncestorPath(mesh as never, scene as never)).toBe('Group')
    const labelled = { name: '', parent: scene, type: 'Group', userData: { label: 'lbl' } }
    expect(namedAncestorPath({ name: '', parent: labelled, type: 'Mesh' } as never, scene as never)).toBe('lbl')
  })

  it('groups by the named ancestor path, material type and mesh kind', () => {
    const scene = { name: 'scene', parent: null }
    const map = { name: 'map', parent: scene }
    const mat = { type: 'MeshStandardMaterial', uuid: 'M1' }
    const structure = { name: 'structure', parent: map }
    const mesh = { name: '', parent: structure, type: 'Mesh' }
    expect(groupKeyOf(mesh as never, mat as never, scene as never)).toBe('map/structure/MeshStandardMaterial/Mesh')
    const inst = { name: '', parent: map, type: 'Mesh', isInstancedMesh: true }
    expect(groupKeyOf(inst as never, mat as never, scene as never)).toBe('map/MeshStandardMaterial/InstancedMesh')
    const skin = { name: '', parent: map, type: 'Mesh', isSkinnedMesh: true }
    expect(groupKeyOf(skin as never, mat as never, scene as never)).toBe('map/MeshStandardMaterial/SkinnedMesh')
    const batch = { name: '', parent: map, type: 'Mesh', isBatchedMesh: true }
    expect(groupKeyOf(batch as never, mat as never, scene as never)).toBe('map/MeshStandardMaterial/BatchedMesh')
  })

  it('appends the drawn object\'s own name and the material\'s name, each when non-empty', () => {
    const scene = { name: 'scene', parent: null }
    const map = { name: 'map', parent: scene }
    const both = { name: 'shell-3', parent: map, type: 'Mesh', isSkinnedMesh: true }
    const mat = { type: 'ShaderMaterial', uuid: 'M1', name: 'shield-shell' }
    expect(groupKeyOf(both as never, mat as never, scene as never)).toBe('map/ShaderMaterial/SkinnedMesh/shell-3/shield-shell')
    // Either name empty: only the other is appended; both empty: the plain key.
    const noMatName = { name: 'shell-3', parent: map, type: 'Mesh' }
    expect(groupKeyOf(noMatName as never, { type: 'MeshStandardMaterial', uuid: 'M2' } as never, scene as never)).toBe('map/MeshStandardMaterial/Mesh/shell-3')
    const noObjName = { name: '', parent: map, type: 'Mesh' }
    expect(groupKeyOf(noObjName as never, mat as never, scene as never)).toBe('map/ShaderMaterial/Mesh/shield-shell')
  })

  it('caches the path per object for one frame: the census passes one Map, nothing is kept after', () => {
    const scene = { name: 'scene', parent: null }
    const map = { name: 'map', parent: scene }
    const mat = { type: 'MeshStandardMaterial', uuid: 'M1' }
    const mesh = { name: '', parent: map, type: 'Mesh' }
    const paths = new Map<object, string>()
    expect(groupKeyOf(mesh as never, mat as never, scene as never, paths as never)).toBe('map/MeshStandardMaterial/Mesh')
    expect(paths.get(mesh)).toBe('map')
    // A later rename does not change the frame's key: the cached path is used.
    map.name = 'renamed'
    expect(groupKeyOf(mesh as never, mat as never, scene as never, paths as never)).toBe('map/MeshStandardMaterial/Mesh')
    // Without the cache the same object keys by its current ancestors.
    expect(groupKeyOf(mesh as never, mat as never, scene as never)).toBe('renamed/MeshStandardMaterial/Mesh')
  })
})

describe('trianglesOf', () => {
  it('counts indexed geometry over three, times the instance count', () => {
    const geo = { index: { count: 300 }, attributes: {} }
    expect(trianglesOf(geo as never, { type: 'Mesh' } as never)).toBe(100)
    expect(trianglesOf(geo as never, { isInstancedMesh: true, count: 4 } as never)).toBe(400)
  })

  it('falls back to the position count for non-indexed geometry', () => {
    const geo = { index: null, attributes: { position: { count: 90 } } }
    expect(trianglesOf(geo as never, { type: 'Mesh' } as never)).toBe(30)
  })
})

describe('sameMaterialValue', () => {
  it('compares identical references and numbers, with two NaNs equal', () => {
    const tex = { uuid: 't' }
    expect(sameMaterialValue(tex, tex)).toBe(true)
    expect(sameMaterialValue(1, 1)).toBe(true)
    expect(sameMaterialValue(1, 2)).toBe(false)
    expect(sameMaterialValue(Number.NaN, Number.NaN)).toBe(true)
    expect(sameMaterialValue(undefined, undefined)).toBe(true)
    expect(sameMaterialValue(null, undefined)).toBe(false)
  })

  it('compares colors by r/g/b and vectors by x/y/z(/w), so equal copies are equal', () => {
    expect(sameMaterialValue({ r: 1, g: 0, b: 0 }, { r: 1, g: 0, b: 0 })).toBe(true)
    expect(sameMaterialValue({ r: 1, g: 0, b: 0 }, { r: 1, g: 0, b: 0.5 })).toBe(false)
    expect(sameMaterialValue({ x: 1, y: 2, z: 3 }, { x: 1, y: 2, z: 3 })).toBe(true)
    expect(sameMaterialValue({ x: 1, y: 2, z: 3 }, { x: 1, y: 2, z: 4 })).toBe(false)
    expect(sameMaterialValue({ x: 1, y: 2, z: 3, w: 4 }, { x: 1, y: 2, z: 3, w: 5 })).toBe(false)
  })

  it('compares arrays elementwise and falls back to identity for anything else', () => {
    expect(sameMaterialValue([1, 2], [1, 2])).toBe(true)
    expect(sameMaterialValue([1, 2], [1, 3])).toBe(false)
    expect(sameMaterialValue([1, 2], [1, 2, 3])).toBe(false)
    // Two distinct texture-like objects (no r/x) are distinct unless the same reference.
    expect(sameMaterialValue({ uuid: 'a' }, { uuid: 'a' })).toBe(false)
  })
})

describe('materialSnapshot', () => {
  it('unwraps ShaderMaterial uniform values and keeps the fixed props, hook and sorted userData keys', () => {
    const tex = { uuid: 't' }
    const mat = {
      uuid: 'm1', type: 'ShaderMaterial',
      uniforms: { uTime: { value: 1.5 }, uTex: { value: tex }, uRaw: 7 },
      map: tex, color: { r: 1, g: 0, b: 0 }, roughness: 0.8, side: 2, transparent: true,
      onBeforeRender: () => {},
      userData: { b: 2, a: 1 },
    }
    const s = materialSnapshot(mat as never)
    expect(s.uniforms).toEqual([['uTime', 1.5], ['uTex', tex], ['uRaw', 7]])
    expect(s.props).toContainEqual(['map', tex])
    expect(s.props).toContainEqual(['color', { r: 1, g: 0, b: 0 }])
    expect(s.props).toContainEqual(['roughness', 0.8])
    expect(s.props).toContainEqual(['side', 2])
    expect(s.props).toContainEqual(['transparent', true])
    expect(s.hook).toBe(true)
    expect(s.userDataKeys).toEqual(['a', 'b'])
  })

  it('handles a built-in material with no uniforms, no hook and no userData', () => {
    const s = materialSnapshot({ uuid: 'm2', type: 'MeshStandardMaterial', roughness: 0.5 } as never)
    expect(s.uniforms).toEqual([])
    expect(s.hook).toBe(false)
    expect(s.userDataKeys).toEqual([])
    expect(s.props).toContainEqual(['roughness', 0.5])
    expect(s.props).toContainEqual(['map', undefined])
  })
})

describe('diffMaterialSnapshots', () => {
  // One shared material: two snapshots of it are equal down to texture identity; tests mutate the
  // snapshots (fresh arrays per snapshot), never this material.
  const sharedMat = {
    uuid: 'm', type: 'ShaderMaterial',
    uniforms: { uTime: { value: 1 }, uTex: { value: { uuid: 't' } } },
    map: { uuid: 'map' }, color: { r: 1, g: 0, b: 0 }, roughness: 0.5, side: 2,
    userData: { a: 1 },
  }
  const base = () => materialSnapshot(sharedMat as never)

  it('returns nothing for two equal snapshots', () => {
    expect(diffMaterialSnapshots(base(), base())).toEqual([])
  })

  it('names a uniform whose value differs, and one present on only one side', () => {
    const a = base()
    const b = base()
    ;(b.uniforms.find((u) => u[0] === 'uTime') as unknown[])[1] = 2
    expect(diffMaterialSnapshots(a, b)).toContain('uTime')
    const c = base()
    c.uniforms.push(['uExtra', 1])
    expect(diffMaterialSnapshots(a, c)).toContain('uExtra')
    expect(diffMaterialSnapshots(c, a)).toContain('uExtra')
  })

  it('names a prop whose value differs (texture by identity, color by components)', () => {
    const a = base()
    const b = base()
    ;(b.props.find((p) => p[0] === 'map') as unknown[])[1] = { uuid: 'other' }
    expect(diffMaterialSnapshots(a, b)).toContain('map')
    const c = base()
    ;(c.props.find((p) => p[0] === 'color') as unknown[])[1] = { r: 0, g: 1, b: 0 }
    expect(diffMaterialSnapshots(a, c)).toContain('color')
    const d = base()
    ;(d.props.find((p) => p[0] === 'roughness') as unknown[])[1] = 0.9
    expect(diffMaterialSnapshots(a, d)).toContain('roughness')
  })

  it('names onBeforeRender when the hook presence differs and userData keys present on one side only', () => {
    const a = base()
    const b = base()
    b.hook = true
    expect(diffMaterialSnapshots(a, b)).toContain('onBeforeRender')
    const c = base()
    c.userDataKeys = ['a', 'z']
    expect(diffMaterialSnapshots(a, c)).toContain('userData.z')
    expect(diffMaterialSnapshots(c, a)).not.toContain('userData.a')
  })
})

describe('whyMaterialsDistinct', () => {
  const mat = (uuid: string, colorR: number, roughness = 0.5) =>
    ({ uuid, type: 'MeshStandardMaterial', color: { r: colorR, g: 0, b: 0 }, roughness } as never)

  it('counts, per program, how many materials differ from the first on each name', () => {
    const group: ProgramMaterialGroup = {
      pass: 'scene', program: 'P1', sample: 'mesh-a',
      materials: [mat('m1', 1), mat('m2', 0), mat('m3', 0)],
    }
    const rows = whyMaterialsDistinct([group])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ pass: 'scene', program: 'P1', materials: 3, compared: 3, sample: 'mesh-a' })
    expect(rows[0].differences).toEqual([{ name: 'color', count: 2 }])
  })

  it('skips a program used by fewer than 2 materials', () => {
    const rows = whyMaterialsDistinct([{ pass: 'scene', program: 'P1', sample: '', materials: [mat('m1', 1)] }])
    expect(rows).toEqual([])
  })

  it('sorts differences by count (most first, ties by name) and rows by material count', () => {
    const roughGroup: ProgramMaterialGroup = {
      pass: 'scene', program: 'PR', sample: '',
      materials: [mat('m1', 1, 0.5), mat('m2', 0, 0.9), mat('m3', 1, 0.7)],
    }
    const colorGroup: ProgramMaterialGroup = {
      pass: 'scene', program: 'PC', sample: '',
      materials: [mat('n1', 1), mat('n2', 0), mat('n3', 0), mat('n4', 0)],
    }
    const rows = whyMaterialsDistinct([roughGroup, colorGroup])
    // colorGroup has 4 materials, roughGroup 3: most materials first.
    expect(rows.map((r) => r.program)).toEqual(['PC', 'PR'])
    const rough = rows.find((r) => r.program === 'PR')!
    expect(rough.differences).toEqual([{ name: 'roughness', count: 2 }, { name: 'color', count: 1 }])
  })

  it('caps the compared materials at 64 but reports the true material count', () => {
    const materials = Array.from({ length: 70 }, (_, i) => mat(`m${i}`, 1))
    const rows = whyMaterialsDistinct([{ pass: 'scene', program: 'P1', sample: '', materials }])
    expect(rows[0].materials).toBe(70)
    expect(rows[0].compared).toBe(64)
    expect(rows[0].differences).toEqual([])
  })

  it('identifies the row sample: the object scene path, its userData keys and its material', () => {
    const scene = { name: 'scene', parent: null }
    const group = { name: '', parent: scene, type: 'Group' }
    const mesh = { name: '', parent: group, type: 'Mesh', userData: { surface: 1 } }
    const shader = {
      uuid: 'm1', name: '', type: 'ShaderMaterial',
      uniforms: { uB: { value: 2 }, uA: { value: 1 } }, vertexShader: 'void main(){}',
    }
    const group2: ProgramMaterialGroup = {
      pass: 'scene', program: 'P1', sample: '',
      materials: [shader as never, shader as never],
      sampleObject: mesh as never, scene: scene as never, sampleMaterial: shader as never,
    }
    const rows = whyMaterialsDistinct([group2])
    expect(rows[0].objectPath).toBe('Group/Mesh')
    expect(rows[0].userDataKeys).toEqual(['surface'])
    expect(rows[0].material).toEqual({ name: '', type: 'ShaderMaterial', uniformNames: ['uA', 'uB'], shaderHead: 'void main(){}' })
  })

  it('leaves the ident empty when the group carries no sample object or material', () => {
    const rows = whyMaterialsDistinct([{ pass: 'scene', program: 'P1', sample: 'x', materials: [mat('m1', 1), mat('m2', 0)] }])
    expect(rows[0].objectPath).toBe('')
    expect(rows[0].userDataKeys).toEqual([])
    expect(rows[0].material).toBeNull()
  })
})

describe('objectPathOf, userDataKeysOf and materialIdentOf', () => {
  it('paths the object from the scene down, unnamed nodes by type, the object last', () => {
    const scene = { name: 'scene', parent: null }
    const map = { name: 'map', parent: scene }
    const unnamed = { name: '', parent: map, type: 'Group' }
    const mesh = { name: 'leaf', parent: unnamed, type: 'Mesh' }
    expect(objectPathOf(mesh as never, scene as never)).toBe('map/Group/leaf')
  })

  it('keeps only the 6 nearest the object on a deeper chain, top-down', () => {
    const scene = { name: 'scene', parent: null }
    let prev: { name: string; parent: unknown; type: string } = { name: 'n0', parent: scene, type: 'Group' }
    for (let i = 1; i <= 8; i++) prev = { name: `n${i}`, parent: prev, type: 'Group' }
    expect(objectPathOf(prev as never, scene as never)).toBe('n3/n4/n5/n6/n7/n8')
  })

  it('walks to the root with no scene, and is empty for the scene itself or nothing', () => {
    expect(objectPathOf({ name: '', parent: null, type: 'Mesh' } as never)).toBe('Mesh')
    const scene = { name: 'scene', parent: null }
    expect(objectPathOf(scene as never, scene as never)).toBe('')
    expect(objectPathOf(null)).toBe('')
  })

  it('lists the object userData keys sorted, at most 6', () => {
    const obj = { userData: { c: 1, a: 2, b: 3, d: 4, e: 5, f: 6, g: 7 } }
    expect(userDataKeysOf(obj as never)).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
    expect(userDataKeysOf({ userData: {} } as never)).toEqual([])
    expect(userDataKeysOf({} as never)).toEqual([])
    expect(userDataKeysOf(null)).toEqual([])
  })

  it('identifies a shader material by name, type, sorted uniform names and the collapsed shader head', () => {
    const mat = {
      name: 'shield', type: 'ShaderMaterial',
      uniforms: { uTime: { value: 1 }, uAlpha: { value: 0.5 }, uMap: { value: null } },
      vertexShader: 'void   main() {\n  gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );\n}',
    }
    const id = materialIdentOf(mat as never)
    expect(id!.name).toBe('shield')
    expect(id!.type).toBe('ShaderMaterial')
    expect(id!.uniformNames).toEqual(['uAlpha', 'uMap', 'uTime'])
    const collapsed = 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }'
    expect(id!.shaderHead).toBe(collapsed.slice(0, 60))
    expect(id!.shaderHead.length).toBeLessThanOrEqual(60)
  })

  it('treats RawShaderMaterial as a shader material', () => {
    const mat = { name: '', type: 'RawShaderMaterial', uniforms: { uX: { value: 1 } }, vertexShader: 'void main(){}' }
    const id = materialIdentOf(mat as never)
    expect(id!.uniformNames).toEqual(['uX'])
    expect(id!.shaderHead).toBe('void main(){}')
  })

  it('identifies a built-in material by name and type only, no uniforms or shader', () => {
    const id = materialIdentOf({ name: 'steel', type: 'MeshStandardMaterial' } as never)
    expect(id).toEqual({ name: 'steel', type: 'MeshStandardMaterial', uniformNames: [], shaderHead: '' })
  })

  it('returns null for no material', () => {
    expect(materialIdentOf(null)).toBeNull()
    expect(materialIdentOf(undefined)).toBeNull()
  })
})
