// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import {
  accumulateFrameCensus, aggregateDraws, groupKeyOf, materialContentFields, materialContentHash,
  namedAncestorPath, originOf, sceneChildLabel, sceneChildOf, trianglesOf, CONTENT_FIELDS,
  type DrawRecord, type FrameDrawRecord,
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
  const rec = (pass: string, group: string, material: string, program: string, triangles = 0): FrameDrawRecord =>
    ({ pass, group, material, program, triangles })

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
    expect(scene.groups[0]).toEqual({ group: 'A', draws: 2, materials: 2, programs: 1, triangles: 300 })
    expect(scene.groups[1]).toEqual({ group: 'B', draws: 1, materials: 1, programs: 1, triangles: 50 })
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
