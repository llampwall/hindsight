// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { MERGED_ORDER, painterSortStable, programGroupSort, rendererProgramKey, type OpaqueSortItem } from './opaqueSort3d'

/** One render item: the fields the sorts read, the rest defaulted. */
function item(id: number, materialId: number, over: Partial<OpaqueSortItem> = {}): OpaqueSortItem {
  return { id, material: { id: materialId, type: 'MeshStandardMaterial' }, groupOrder: 0, renderOrder: 0, z: 0, ...over }
}

/** The program key a material's id picks: 1 for materials 1 and 5, 2 for 2-4 (two programs, five materials). */
const twoPrograms = (m: { id: number }) => (m.id === 1 || m.id === 5 ? 1 : 2)

describe('opaqueSort3d', () => {
  it('groups the draws of one program into one contiguous run', () => {
    // Scattered materials of two programs: three's painter order (by material.id) interleaves them
    // (1, 1, 2, 3, 4, 5 -> programs 1, 1, 2, 2, 2, 1), the grouped order does not.
    const items = [item(1, 3), item(2, 1), item(3, 4), item(4, 2), item(5, 5), item(6, 1)]
    const sorted = [...items].sort(programGroupSort(twoPrograms))
    const runs: number[] = []
    for (const it of sorted) {
      const key = twoPrograms(it.material)
      if (runs[runs.length - 1] !== key) runs.push(key)
    }
    expect(runs).toEqual([1, 2]) // each program's draws sit together: one switch, not four
    // Under three's own order the same materials scatter across programs.
    const painterRuns: number[] = []
    for (const it of [...items].sort(painterSortStable)) {
      const key = twoPrograms(it.material)
      if (painterRuns[painterRuns.length - 1] !== key) painterRuns.push(key)
    }
    expect(painterRuns.length).toBeGreaterThan(runs.length)
  })

  it('keeps renderOrder ahead of the program', () => {
    const low = item(1, 3, { renderOrder: 0 }) // program 2, drawn first by renderOrder
    const high = item(2, 1, { renderOrder: 1 }) // program 1, drawn after
    const sorted = [high, low].sort(programGroupSort(twoPrograms))
    expect(sorted.map((it) => it.id)).toEqual([1, 2])
  })

  it('keeps groupOrder ahead of everything', () => {
    const first = item(1, 3, { groupOrder: 0 })
    const last = item(2, 1, { groupOrder: 1 }) // program 1, but a later group
    const sorted = [last, first].sort(programGroupSort(twoPrograms))
    expect(sorted.map((it) => it.id)).toEqual([1, 2])
  })

  it('falls to material.id, then z, then the object id inside one program', () => {
    const sameProgram = programGroupSort(() => 1)
    // Same program, different materials: material.id decides.
    const byMaterial = [item(1, 4), item(2, 2)].sort(sameProgram)
    expect(byMaterial.map((it) => it.material.id)).toEqual([2, 4])
    // Same program and material: z decides (three's order, front to back).
    const byZ = [item(1, 2, { z: 5 }), item(2, 2, { z: 1 })].sort(sameProgram)
    expect(byZ.map((it) => it.z)).toEqual([1, 5])
    // Everything equal: the object id keeps it stable.
    const byId = [item(7, 2, { z: 1 }), item(3, 2, { z: 1 })].sort(sameProgram)
    expect(byId.map((it) => it.id)).toEqual([3, 7])
  })

  it('matches three\'s painter order when every material shares one program', () => {
    const items = [item(5, 9, { z: 2 }), item(1, 9), item(3, 4, { z: 2 }), item(2, 4), item(4, 9, { z: 1 })]
    const grouped = [...items].sort(programGroupSort(() => 1))
    const painter = [...items].sort(painterSortStable)
    expect(grouped).toEqual(painter)
  })

  it('sorts a material split off for a rare feature right after the one it was split from', () => {
    // As three writes a key: the shader's name, the material's own key, the settings.
    const keyOf = (features: string) => `physical,highp,layers-arrays-v19-12${features}|level-fog4|baked-v8,512,3`
    const common = { id: 90, cacheKey: keyOf('') }
    const other = { id: 96, cacheKey: 'physical,highp,standard,512,3' }
    const rare = { id: 100, cacheKey: keyOf('-fforge.wet') }
    const lone = { id: 101, cacheKey: `depth,${keyOf('-fwet')}` }
    const used = [common, other, rare, lone]
    let programs = [other, rare, lone]
    const key = rendererProgramKey({ get: (o: unknown) => ({ currentProgram: used[(o as { id: number }).id] }) }, () => programs)
    const place = (i: number) => key({ id: i, type: 'MeshStandardMaterial' })
    expect(place(2)).toBe(100) // its origin is not compiled yet
    programs = used
    expect([0, 1, 2, 3].map(place)).toEqual([90, 96, 90, 101]) // the last one's origin has other settings
    // Two common materials, then their split ones, then a surface of its own: each split one beside its own.
    used.push(common, rare)
    const merged = (id: number, order: number) => item(id, id, { material: { id, type: 'MeshStandardMaterial', userData: { [MERGED_ORDER]: order } } })
    const items = [item(1, 1), merged(2, 0.5), merged(5, 1.5), merged(4, 1), merged(0, 0)]
    expect(items.sort(programGroupSort(key)).map((x) => x.id)).toEqual([0, 2, 4, 5, 1])
  })

  it('orders by the notes taken before a sort as by asking at every comparison', () => {
    let seed = 7
    const next = (n: number) => { seed = (seed * 16807) % 2147483647; return seed % n }
    const materials = Array.from({ length: 40 }, (_, id) => ({ id, type: 'MeshStandardMaterial', userData: id % 3 === 0 ? { [MERGED_ORDER]: next(9) } : {} }))
    const key = (m: { id: number }) => (m.id % 11 === 0 ? 'none yet' : m.id % 7)
    for (let round = 0; round < 20; round++) {
      const items = Array.from({ length: 120 }, (_, id) => item(id, 0, { material: materials[next(40)], groupOrder: next(2), renderOrder: next(3), z: next(5) }))
      const asked = [...items].sort(programGroupSort(key)).map((x) => x.id)
      const noting = programGroupSort(key)
      noting.noteKeys!(items)
      expect([...items].sort(noting).map((x) => x.id)).toEqual(asked)
    }
  })

  it('keys by the program three last used, falling back to the cache key or the type', () => {
    const props = new Map<number, { currentProgram?: { id: number } }>([
      [1, { currentProgram: { id: 7 } }],
      [2, {}], // never drawn: no program yet
    ])
    const key = rendererProgramKey({ get: (o: unknown) => props.get((o as { id: number }).id) })
    expect(key({ id: 1, type: 'MeshStandardMaterial' })).toBe(7)
    expect(key({ id: 2, type: 'MeshStandardMaterial', customProgramCacheKey: () => 'my-key' })).toBe('my-key')
    expect(key({ id: 2, type: 'ShaderMaterial' })).toBe('ShaderMaterial')
    // A key that throws falls to the type, so a sort never dies on a material.
    const broken = key({ id: 2, type: 'MeshBasicMaterial', customProgramCacheKey: () => { throw new Error('x') } })
    expect(broken).toBe('MeshBasicMaterial')
  })
})