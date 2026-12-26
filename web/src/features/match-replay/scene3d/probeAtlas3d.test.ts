// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * probeAtlas3d.test.ts — the atlas's pure half (no GL): the tile packer and the chunk rewrite.
 */
import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import { ATLAS_ENVMAP_STATEMENTS, NEAREST_SLOT, PROBE_SPOTS, atlasCacheKey, atlasChunk, fillProbePlace, fillProbeSpots, fillProbeTables, packProbeTiles, probeFragmentVectors, probeSlotOf, probeTablePlan, probeTables, probeTablesSlots, setDeferredReflection, setProbeSlot, setUncoveredFill, uncoveredFillValue } from './probeAtlas3d'

const CAPTURED = { width: 768, height: 1024 }
const LEVEL = { width: 336, height: 256 }

describe('packProbeTiles', () => {
  it('returns the tiles in the input order, the level probes listed first', () => {
    const sizes = [...Array(57)].map(() => LEVEL).concat([...Array(7)].map(() => CAPTURED))
    const packed = packProbeTiles(sizes, 8192)!
    packed.tiles.forEach((t, i) => expect([t.width, t.height]).toEqual([sizes[i].width, sizes[i].height]))
  })
  it('fits Streets (7 x 768x1024 + 57 x 336x256) in 4096 wide, no overlaps, integer offsets', () => {
    const sizes = [...Array(7)].map(() => CAPTURED).concat([...Array(57)].map(() => LEVEL))
    const packed = packProbeTiles(sizes, 8192)
    expect(packed).not.toBeNull()
    const p = packed!
    expect(p.tiles).toHaveLength(64)
    const seen = new Set<number>()
    for (const t of p.tiles) {
      for (const axis of ['x', 'y', 'width', 'height'] as const) expect(Number.isInteger(t[axis])).toBe(true)
      for (let y = t.y; y < t.y + t.height; y += 8) {
        for (let x = t.x; x < t.x + t.width; x += 8) {
          const cell = y * p.width + x
          expect(seen.has(cell)).toBe(false)
          seen.add(cell)
        }
      }
    }
    expect(p.width).toBeLessThanOrEqual(4096)
    expect(p.height).toBeLessThanOrEqual(8192)
  })

  it('never makes the atlas height 4 * 2^n', () => {
    // 16 level probes: 12 fit one 4096-px row (12 x 336 = 4032), the rest wrap to a second;
    // 2 rows x 256 = 512 = 4 * 2^7, so a padding row goes in (513, not a PMREM height).
    const packed = packProbeTiles([...Array(16)].map(() => LEVEL), 8192)
    expect(packed).not.toBeNull()
    const h = packed!.height
    expect(h > 0 && (h & (h - 1)) === 0 && (h / 4 & (h / 4 - 1)) === 0).toBe(false)
    // And the tiles do not use the padding row.
    for (const t of packed!.tiles) expect(t.y + t.height).toBeLessThan(512 + 1)
  })

  it('returns null when a tile is wider than the row or over maxSize', () => {
    expect(packProbeTiles([{ width: 4097, height: 16 }], 8192)).toBeNull()
    expect(packProbeTiles([{ width: 32, height: 8193 }], 8192)).toBeNull()
  })

  it('returns null when the stack over maxSize', () => {
    // 40 rows of 1024 px: 40960 px, over 8192.
    expect(packProbeTiles([...Array(40)].map(() => CAPTURED), 8192)).toBeNull()
  })
})

describe('atlasChunk', () => {
  const chunk = THREE.ShaderChunk.cube_uv_reflection_fragment

  it('rewrites the three statements on the shipped chunk and declares the shared tables', () => {
    const out = atlasChunk(chunk, 64)
    expect(out).not.toBeNull()
    // The rewrites read the slot's rows resolved once per fragment (probeSlotInit), never probeSlot().
    expect(out!).toContain('uv.y += 4.0 * ( exp2( gProbeParam.x ) - faceSize );')
    expect(out!).toContain('uv = ( uv + gProbeTile.xy ) * gProbeTile.zw;')
    expect(out!).toContain('clamp( roughnessToMip( roughness ), cubeUV_m0, gProbeParam.x )')
    expect(out!).toContain('void probeSlotInit() {\n\tgProbeSlot = probeSlot();\n\tgProbeTile = probeTiles( gProbeSlot );\n\tgProbeParam = probeParams( gProbeSlot );\n}')
    // The two vec4 tables, one entry per slot (the slot IS the tile index).
    expect(out!).toContain('#define PROBE_SLOTS 64')
    expect(out!).toContain('uniform vec4 uProbeTiles[ PROBE_SLOTS ];')
    expect(out!).toContain('uniform vec4 uProbeParams[ PROBE_SLOTS ];')
    expect(out!).toContain('uniform float uProbeSlot;')
    // probeSlotRaw() unless PROBE_SLOT_OVERRIDE; the tile and max mip come from the tables.
    expect(out!).toContain('float probeSlotRaw() { return uProbeSlot; }')
    // The spots table and the per-fragment nearest pick: a slot below -1.5 (NEAREST_SLOT)
    // resolves through probeNearest(), a real tile slot keeps it.
    expect(out!).toContain('#define PROBE_SPOTS 8')
    expect(out!).toContain('uniform vec4 uProbeSpots[ PROBE_SPOTS ];')
    expect(out!).toContain('float probeNearest() {')
    expect(out!).toContain('float s = probeSlotRaw();')
    // A slot whose entry redirects (w: a level probe that did not load) takes the nearest captured probe.
    expect(out!).toContain('if ( s > -0.5 && uProbeParams[ int( s + 0.5 ) ].w > 0.5 ) s = -2.0;')
    expect(out!).toContain('return s < -1.5 ? probeNearest() : s;')
    expect(out!).toContain('uniform float uProbeRows;')
    expect(out!).toContain('vec4 probeTiles( float slot ) { return uProbeTiles[ int( slot + 0.5 ) ]; }')
    expect(out!).toContain('vec4 probeParams( float slot ) { return uProbeParams[ int( slot + 0.5 ) ]; }')
    expect(out!).not.toContain('CUBEUV_TEXEL_WIDTH')
    expect(out!).not.toContain('CUBEUV_TEXEL_HEIGHT')
    expect(out!).not.toContain('CUBEUV_MAX_MIP')
    expect(out!).not.toContain('sampler2DArray')
    // The samplers it declares are the ones the chunk already had (the envMap sampler, twice): no new unit.
    expect(out!.match(/sampler2D/g)!.length).toBe(chunk.match(/sampler2D/g)!.length)
    // The other defines keep their names (macros that the rewritten body no longer references).
    expect(out!).toContain('#define cubeUV_minMipLevel 4.0')
  })

  it('returns null when an expected statement is missing', () => {
    const missing = chunk.replace('uv.y += 4.0 * ( exp2( CUBEUV_MAX_MIP ) - faceSize );', 'uv.y += 0.0;')
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(atlasChunk(missing, 64)).toBeNull()
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })

  it('returns null when a CUBEUV_* name would survive the rewrites', () => {
    // A chunk with a fourth use of a CUBEUV_ name: all three rewrites still match, the leftover check must refuse.
    const extra = chunk.replace('float mip = clamp', 'float extra = CUBEUV_TEXEL_WIDTH;\n\t\tfloat mip = clamp')
    expect(atlasChunk(extra, 64)).toBeNull()
  })
})

describe('ATLAS_ENVMAP_STATEMENTS', () => {
  const physical = THREE.ShaderChunk.envmap_physical_pars_fragment

  it('rewrites three envMapIntensity reads and is refused when a statement is missing', () => {
    expect(ATLAS_ENVMAP_STATEMENTS).not.toBeNull()
    // The irradiance and radiance reads, both rewritten to the table's slot y.
    expect(physical).toContain(ATLAS_ENVMAP_STATEMENTS![0][0])
    expect(physical).toContain(ATLAS_ENVMAP_STATEMENTS![1][0])
    expect(ATLAS_ENVMAP_STATEMENTS![0][1]).toBe('return PI * envMapColor.rgb * gProbeParam.y;')
    // The radiance goes through the level's volumes, the material's probe filling what they leave.
    expect(ATLAS_ENVMAP_STATEMENTS![1][1]).toBe('return levelReflection( envMapColor.rgb * gProbeParam.y, viewDir, normal, roughness );')
    // The volume functions land before the radiance function, after the envMap uniform they read.
    expect(physical).toContain(ATLAS_ENVMAP_STATEMENTS![2][0])
    expect(ATLAS_ENVMAP_STATEMENTS![2][1].endsWith(ATLAS_ENVMAP_STATEMENTS![2][0])).toBe(true)
    expect(ATLAS_ENVMAP_STATEMENTS![2][1]).toContain('vec3 levelReflection(')
    // Refused when a statement is missing: the same decision against a broken chunk (a chunk
    // missing either one would not pass the includes check that builds these pairs).
    const broken = physical.replace('return PI * envMapColor.rgb * envMapIntensity;', 'return PI * envMapColor.rgb;')
    const probe = (text: string, pairs: [string, string][]) => pairs.every(([from]) => text.includes(from))
    expect(probe(physical, ATLAS_ENVMAP_STATEMENTS!)).toBe(true)
    expect(probe(broken, ATLAS_ENVMAP_STATEMENTS!)).toBe(false)
  })
})

describe('setUncoveredFill', () => {
  it('zeroes the uncovered share on a level with no global cube, behind the live switch', () => {
    const fn = ATLAS_ENVMAP_STATEMENTS![2][1]
    expect(fn).toContain('result = c + ( 1.0 - w ) * fill * uDeferredReflection.z;')
    setDeferredReflection(0.8, 0, 0.5)
    setUncoveredFill(true)
    expect(uncoveredFillValue()).toBe(1)
    setUncoveredFill(false)
    expect(uncoveredFillValue()).toBe(0)
    // The cfxs Fade to Cubemap no longer lands in z.
    setDeferredReflection(0.8, 0, 0.5)
    expect(uncoveredFillValue()).toBe(0)
    window.__it3dProbeSpecFix = false
    expect(uncoveredFillValue()).toBe(1)
    window.__it3dProbeSpecFix = true
    expect(uncoveredFillValue()).toBe(0)
    setUncoveredFill(true)
    expect(uncoveredFillValue()).toBe(1)
  })
})

describe('setProbeSlot and the shared tables', () => {
  it('stores the slot per material', () => {
    const a = new THREE.MeshStandardMaterial()
    const b = new THREE.MeshStandardMaterial()
    setProbeSlot(a, 3)
    setProbeSlot(b, 11)
    expect(probeSlotOf(a).value).toBe(3)
    expect(probeSlotOf(b).value).toBe(11)
    // Re-setting overwrites, it does not accumulate.
    setProbeSlot(a, 5)
    expect(probeSlotOf(a).value).toBe(5)
  })

  it('fills the tables: (mip 8, 1.5, 0) for a 1024-high captured probe, (6, 1, 1) for a 256-high level probe', () => {
    probeTablesSlots(2)
    const { tiles, params } = probeTables()
    expect(tiles.value).toHaveLength(2)
    expect(params.value).toHaveLength(2)
    // A captured probe (1024 high, maxMip 8, intensity 1.5, not a level reflection).
    fillProbeTables(0, { x: 0, y: 0 }, 8, 1.5, false, 4096, 2048)
    expect(tiles.value[0].toArray()).toEqual([0, 0, 1 / 4096, 1 / 2048])
    expect(params.value[0].toArray()).toEqual([8, 1.5, 0, 0])
    // A level probe (256 high, maxMip 6, intensity 1, level reflection).
    fillProbeTables(1, { x: 768, y: 1024 }, 6, 1, true, 4096, 2048)
    expect(tiles.value[1].toArray()).toEqual([768, 1024, 1 / 4096, 1 / 2048])
    expect(params.value[1].toArray()).toEqual([6, 1, 1, 0])
    // Re-filling a slot overwrites in place (a recapture rewrites a slot's values).
    fillProbeTables(0, { x: 0, y: 0 }, 8, 1.5, false, 4096, 2048)
    expect(params.value[0].toArray()).toEqual([8, 1.5, 0, 0])
  })

  it('grows the tables to the slot count, keeping the entries', () => {
    probeTablesSlots(2)
    fillProbeTables(1, { x: 8, y: 16 }, 6, 1, true, 4096, 2048)
    const { params } = probeTables()
    probeTablesSlots(3)
    expect(params.value).toHaveLength(3)
    expect(params.value[1].toArray()).toEqual([6, 1, 1, 0])
  })
  it('excludes unused places from the face search, including after a larger map', () => {
    const places = probeTables().places.value
    const small = () => {
      probeTablesSlots(2 + PROBE_SPOTS, 3)
      fillProbePlace(0, new THREE.Vector3(-2, 0, 0))
      fillProbePlace(1, new THREE.Vector3(10, 0, 0))
      fillProbePlace(2, null)
      // With the first probe behind a face at x = -1 looking along +x, only
      // slot 1 should be in front. The shader searches the full table.
      expect(places.flatMap((p, i) => p.w > 0.5 && p.x > -1 ? [i] : [])).toEqual([1])
      expect(places.slice(3).every((p) => p.w === 0)).toBe(true)
    }
    small()
    expect(places).toHaveLength(10)
    expect(probeFragmentVectors(10)).toBe(3 * 10 + PROBE_SPOTS + 64)
    probeTablesSlots(7 + PROBE_SPOTS, 15)
    fillProbePlace(4, new THREE.Vector3(-0.5, 0, 0))
    small()
    expect(places).toHaveLength(15)
    expect(probeFragmentVectors(10)).toBe(3 * 15 + PROBE_SPOTS + 64)
    expect(probeFragmentVectors(20)).toBe(3 * 20 + PROBE_SPOTS + 64)
  })
})

describe('probe table capacity', () => {
  it('shares 112 rows only within the fragment budget and never drops a real slot', () => {
    const budget = 3 * 112 + PROBE_SPOTS + 64
    expect(probeTablePlan(57, budget, false)).toEqual({ slots: 65 })
    expect(probeTablePlan(57, budget - 1, true)).toEqual({ slots: 65 })
    expect(probeTablePlan(57, budget, true)).toEqual({ slots: 112, levelLimit: 57 })
    expect(probeTablePlan(0, budget, true)).toEqual({ slots: 112, levelLimit: 0 })
    expect(probeTablePlan(104, budget, true)).toEqual({ slots: 112, levelLimit: 104 })
    expect(probeTablePlan(105, 1024, true)).toEqual({ slots: 113 })
  })
})

describe('fillProbeSpots', () => {
  it('writes each spot\'s world position and its probe\'s tile, padding unused entries with 1e9 and the first tile', () => {
    const spots = [new THREE.Vector3(1, 2, 3), new THREE.Vector3(4, 5, 6)]
    fillProbeSpots(spots, (i) => i * 10)
    const { spots: table } = probeTables()
    expect(table.value).toHaveLength(PROBE_SPOTS)
    expect(table.value[0].toArray()).toEqual([1, 2, 3, 0])
    expect(table.value[1].toArray()).toEqual([4, 5, 6, 10])
    for (let i = 2; i < PROBE_SPOTS; i++) expect(table.value[i].toArray()).toEqual([1e9, 1e9, 1e9, 0])
    // Re-filling overwrites in place (a recapture keeps the table valid, same spots and tiles).
    fillProbeSpots([new THREE.Vector3(9, 9, 9)], () => 7)
    expect(table.value[0].toArray()).toEqual([9, 9, 9, 7])
    for (let i = 1; i < PROBE_SPOTS; i++) expect(table.value[i].toArray()).toEqual([1e9, 1e9, 1e9, 7])
  })

  it('never picks a padded entry as the first tile: an empty spot list keeps tile 0', () => {
    fillProbeSpots([], () => 0)
    const { spots: table } = probeTables()
    expect(table.value).toHaveLength(PROBE_SPOTS)
    for (const entry of table.value) expect(entry.toArray()).toEqual([1e9, 1e9, 1e9, 0])
  })
})

describe('NEAREST_SLOT', () => {
  it('is the distinct sentinel below the -1.5 threshold the chunk tests', () => {
    expect(NEAREST_SLOT).toBe(-2)
    expect(NEAREST_SLOT < -1.5).toBe(true)
  })
})

describe('atlasCacheKey', () => {
  it('is |probe-atlas2 with no live atlas (the count is read from the live atlas when one is set)', () => {
    expect(atlasCacheKey()).toBe('|probe-atlas2')
  })
})

describe('the atlas graft', () => {
  it('has every rewrite it needs for this three and this FRAGMENT_APPLY', async () => {
    // Seen live 2026-11-28: a refused level-reflection rewrite still let the atlas bind, and 48
    // programs compiled three's CUBEUV defines for the atlas and failed.
    const { probeAtlasGraftReady } = await import('./bakedLightShader')
    expect(probeAtlasGraftReady()).toBe(true)
  })
})
