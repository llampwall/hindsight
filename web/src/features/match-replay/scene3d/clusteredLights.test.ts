// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { buildLampGrid, cameraFadeFactor, cellLamps, coneCosines, gameF0, intersects, LAMP_SCALE, lampAttenuation, lampFalloff, lampSpecularLobe, MAX_CELL_LAMPS, nearWindow, spotCone } from './clusteredLights'
import { readPlacedLights, type PlacedLight } from './placedLights'

function lamp(x: number, range = 1, energy = 1): PlacedLight {
  return { kind: 'omni', position: new THREE.Vector3(x, 0, 0), direction: new THREE.Vector3(0, -1, 0), color: new THREE.Color(1, 1, 1), energy, range, cone: [0, 90], fogIntensity: 0 }
}

describe('lamp grid', () => {
  it('assigns cells touched by the sphere and excludes distant cells', () => {
    const grid = buildLampGrid([lamp(0, 2)], 1)
    expect(cellLamps(grid, new THREE.Vector3(0, 0, 0))).toEqual([0])
    expect(cellLamps(grid, new THREE.Vector3(1.5, 0, 0))).toEqual([0])
    expect(cellLamps(grid, new THREE.Vector3(9, 0, 0))).toEqual([])
  })
  it('keeps the strongest at the center and counts overflows', () => {
    const grid = buildLampGrid(Array.from({ length: 33 }, (_, i) => lamp(0, 2, i + 1)), 2)
    expect(grid.overflow).toBeGreaterThan(0)
    const indices = cellLamps(grid, new THREE.Vector3(0, 0, 0))
    expect(indices).toHaveLength(MAX_CELL_LAMPS)
    expect(indices).not.toContain(0)
    expect(indices).toContain(32)
  })
  it("lists a Forge light only in cells its OBB touches (the game's bounding volume)", () => {
    const boxed = lamp(0, 4)
    boxed.box = new THREE.Box3(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(2.5, 0.5, 0.5))
    const grid = buildLampGrid([boxed], 1)
    expect(cellLamps(grid, new THREE.Vector3(2, 0, 0))).toEqual([0])
    expect(cellLamps(grid, new THREE.Vector3(0, 0, 0))).toEqual([0])
    // Inside the range sphere, outside the box: unlit.
    expect(cellLamps(grid, new THREE.Vector3(-2, 0, 0))).toEqual([])
    expect(cellLamps(grid, new THREE.Vector3(0, 2, 0))).toEqual([])
    // Inside the box, outside the range sphere: still unlit.
    boxed.box = new THREE.Box3(new THREE.Vector3(-9, -1, -1), new THREE.Vector3(9, 1, 1))
    expect(cellLamps(buildLampGrid([boxed], 1), new THREE.Vector3(7, 0, 0))).toEqual([])
  })
  it('lists a spot only in cells its outer cone reaches, and a dark lamp nowhere', () => {
    const spot: PlacedLight = { ...lamp(0, 8), kind: 'spot', direction: new THREE.Vector3(0, -1, 0), cone: [20, 40] }
    const off = { ...lamp(0, 8), energy: 0 }
    const grid = buildLampGrid([spot, off], 1)
    expect(cellLamps(grid, new THREE.Vector3(0.1, -5, 0.1))).toEqual([0]) // below, on the axis
    expect(cellLamps(grid, new THREE.Vector3(0.1, 5, 0.1))).toEqual([]) // above: behind the cone
    expect(cellLamps(grid, new THREE.Vector3(6, -1, 0.1))).toEqual([]) // in range, outside the cone
    expect(grid.indices).not.toContain(1)
  })
  it('lists every lamp that lights a cell (cone and near culls are a superset of the shading)', () => {
    let seed = 12345
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
    const lamps: PlacedLight[] = Array.from({ length: 16 }, (_, i) => {
      const direction = new THREE.Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5).normalize()
      const outer = 10 + rand() * 170
      return {
        kind: i % 3 === 0 ? 'omni' : 'spot',
        position: new THREE.Vector3(rand() * 10 - 5, rand() * 10 - 5, rand() * 10 - 5),
        direction, color: new THREE.Color(1, 0.5, 0.25), energy: i === 5 ? 0 : 1 + rand(),
        range: 1.5 + rand() * 3.5, cone: [outer * rand(), outer] as [number, number], fogIntensity: 0,
        near: i % 4 === 0 ? [rand() * 2, 2 + rand() * 2] as [number, number] : undefined,
      }
    })
    const size = 1
    const grid = buildLampGrid(lamps, size)
    expect(grid.overflow).toBe(0)
    const { x: nx, y: ny } = grid.dims
    const point = new THREE.Vector3()
    const toPoint = new THREE.Vector3()
    const corner = new THREE.Vector3()
    // Samples across a cell (a 3^3 lattice and two opposite corners), in cell units.
    const samples = [...Array.from({ length: 27 }, (_, s) => [(s % 3 + 0.5) / 3, (Math.floor(s / 3) % 3 + 0.5) / 3, (Math.floor(s / 9) + 0.5) / 3]), [0, 0, 0], [1, 1, 1]]
    const missed: string[] = []
    const extra: string[] = []
    let lit = 0, culled = 0
    for (let k = 0; k < grid.cells.length; k++) {
      corner.set(k % nx, Math.floor(k / nx) % ny, Math.floor(k / (nx * ny))).multiplyScalar(size).add(grid.min)
      const listed = grid.cells[k]
      for (let i = 0; i < lamps.length; i++) {
        const isListed = listed.includes(i)
        if (!intersects(lamps[i], corner, size)) { if (isListed) extra.push(`${i}@${k}`); continue }
        if (isListed) continue
        culled++
        // Any nonzero shading in a cell the lamp is not listed in is a dropped lamp.
        for (const [sx, sy, sz] of samples) {
          point.set(sx, sy, sz).multiplyScalar(size).add(corner)
          if (lamps[i].energy * lampAttenuation(lamps[i], toPoint.copy(point).sub(lamps[i].position)) > 0) missed.push(`lamp ${i} cell ${k} at ${point.toArray()}`)
        }
      }
      for (const i of listed) {
        for (const [sx, sy, sz] of samples) {
          point.set(sx, sy, sz).multiplyScalar(size).add(corner)
          if (lamps[i].energy * lampAttenuation(lamps[i], toPoint.copy(point).sub(lamps[i].position)) > 0) { lit++; break }
        }
      }
    }
    expect(missed).toEqual([])
    expect(extra).toEqual([])
    expect(lit).toBeGreaterThan(0)
    expect(culled).toBeGreaterThan(0) // the cone, near and dark culls removed some sphere entries
    expect(grid.indices).not.toContain(5)
  })
  it('produces an empty grid with no lamp', () => {
    const grid = buildLampGrid([], 2)
    expect(grid.cells).toHaveLength(0)
    expect(grid.indices).toHaveLength(0)
    expect(grid.overflow).toBe(0)
  })
})

import { packAtlas } from './bakedLight'
import { appendLampData, fitLampGrid, LAMP_CELL_SIZE, LAMP_RECORD_TEXELS, lampAtlasCoord, lampGridStats } from './clusteredLights'
import { LAMP_HEAD as LAMP_HEAD_TEXT } from './clusteredLightShader'

describe('lampAtlasCoord (the shader lampTexelIn without an integer divide)', () => {
  const exact = (o: number, w: number): [number, number] => [o % w, Math.floor(o / w)]
  it('matches the integer row and column across the atlas, even with the quotient a row off', () => {
    const widths = [7, 256, 1000, 1023, 1024, 2048, 4096, 8192]
    for (const w of widths) {
      const last = 16777216 - 1 // ATLAS_MAX_TEXELS - 1
      const offsets = [0, 1, w - 1, w, w + 1, 2 * w - 1, last, last - w, Math.floor(last / w) * w, Math.floor(last / w) * w - 1]
      for (let i = 0; i < 2000; i++) offsets.push(Math.floor(((i * 2654435761) % 4294967296) / 4294967296 * last))
      for (const o of offsets) {
        for (const err of [-1, 0, 1]) expect(lampAtlasCoord(o, w, err)).toEqual(exact(o, w))
      }
    }
  })
  it('the shader reads the atlas with no integer divide or modulo', () => {
    const body = LAMP_HEAD_TEXT.slice(LAMP_HEAD_TEXT.indexOf('vec4 lampTexelIn'), LAMP_HEAD_TEXT.indexOf('vec4 lampTexel('))
    expect(body).toContain('float(offset) / float(width)')
    expect(body).not.toMatch(/offset\s*[%/]\s*width/)
  })
})

describe('lampGridStats', () => {
  it('counts the cells, their lists and the histogram', () => {
    const grid = buildLampGrid([lamp(0, 3), { ...lamp(0, 3), position: new THREE.Vector3(1, 0, 0) }])
    const s = lampGridStats(grid, 2, 0)
    expect(s.lamps).toBe(2)
    expect(s.cellSize).toBe(LAMP_CELL_SIZE)
    expect(s.cells).toBe(grid.cells.length)
    expect(s.nonEmpty).toBe(grid.cells.filter((c) => c.length).length)
    expect(s.maxPerCell).toBe(2)
    expect(s.histogram.reduce((a, b) => a + b, 0)).toBe(s.nonEmpty)
  })
})

describe('fitLampGrid', () => {
  const at = (x: number, y: number, z: number): PlacedLight => ({ ...lamp(0, 15), position: new THREE.Vector3(x, y, z) })
  // A large map's lamps (Bazaar: 235): at 2 m cells, their box needs more atlas rows than
  // WebGL2 guarantees.
  const spread = Array.from({ length: 235 }, (_, i) => at((i * 37) % 600, ((i * 11) % 6) * 10, (i * 53) % 600))

  it('keeps 2 m cells when they fit', () => {
    expect(fitLampGrid([lamp(0, 2)], 1024, 0)?.size).toBe(LAMP_CELL_SIZE)
  })
  it('coarsens the cells until the tables fit, and the atlas then takes them', () => {
    const grid = fitLampGrid(spread, 1024, 0)
    expect(grid).not.toBeNull()
    expect(grid!.size).toBeGreaterThan(LAMP_CELL_SIZE)
    const atlas = packAtlas([])
    expect(() => appendLampData(atlas, grid!, spread)).not.toThrow()
    expect(atlas.irradiance.image.height).toBeLessThanOrEqual(2048)
    expect(cellLamps(grid!, spread[7].position)).toContain(7)
    atlas.irradiance.dispose()
  })
  it('answers null when even the coarsest cells do not fit, and with no lamp', () => {
    expect(fitLampGrid(spread, 1024, 1024 * 2048 - 10)).toBeNull() // the probes fill the atlas
    expect(fitLampGrid([], 1024, 0)).toBeNull()
  })
})

it('files cells and indices into a shared float atlas', () => {
  const lamps = [{ ...lamp(0, 2), near: [1.5, 2] as [number, number] }]
  const grid = buildLampGrid(lamps)
  const atlas = packAtlas([])
  const offsets = appendLampData(atlas, grid, lamps)
  expect(atlas.irradiance.type).toBe(THREE.FloatType)
  expect(atlas.irradiance.image.width).toBe(1024)
  expect(atlas.irradiance.image.height).toBe(Math.ceil((offsets.records + LAMP_RECORD_TEXELS) / 1024))
  const data = atlas.irradiance.image.data as unknown as Float32Array
  const cell = cellLamps(grid, new THREE.Vector3(0, 0, 0))
  const k = grid.cells.indexOf(cell)
  const offset = data[(offsets.table + k) * 4]
  expect(data[(offsets.table + k) * 4 + 1]).toBe(1)
  expect(data[offsets.list * 4 + offset]).toBe(0)
  expect(data[(offsets.records + 1) * 4]).toBeCloseTo(Math.PI)
  expect(Array.from(data.slice((offsets.records + 3) * 4, (offsets.records + 3) * 4 + 2))).toEqual([1.5, 2])
  atlas.irradiance.dispose()
})

it("applies the exe's cubic near window, from its start to its end", () => {
  // begin = sat((d - start) / max(end - start, 0.0001)) (the record builder 0x1405b24a4).
  expect(nearWindow(1, [1.5, 2.5])).toBe(0)
  expect(nearWindow(2, [1.5, 2.5])).toBeCloseTo(0.125)
  expect(nearWindow(3.5, [1.5, 2.5])).toBe(1)
  expect(nearWindow(0, [0, 0])).toBe(1)
  // An end at or before the start: the width is 0.0001, a step at the start.
  expect(nearWindow(1.99, [2, 0])).toBe(0)
  expect(nearWindow(2.01, [2, 0])).toBe(1)
  // A start at 0 with an end: a fade in from the lamp.
  expect(nearWindow(0.5, [0, 1])).toBeCloseTo(0.125)
})

describe('lampAttenuation (the game pass: spot^2 x begin^3 x far, d in game units)', () => {
  const omni = (near: [number, number] = [0, 0], range = 100): PlacedLight => ({ ...lamp(0, range), near })
  const along = (d: number) => new THREE.Vector3(d, 0, 0)

  it('cubes begin: half way through the near ramp gives 1/8, not 1/2 or 1/4', () => {
    // Streets' energy-60 magenta spot: Near Begin 0, Near Attenuation 3.
    const near: [number, number] = [0, 3]
    const free = lampAttenuation(omni(), along(1.5))
    expect(lampAttenuation(omni(near), along(1.5)) / free).toBeCloseTo(0.125, 6)
    expect(lampAttenuation(omni(near), along(0.75)) / lampAttenuation(omni(), along(0.75))).toBeCloseTo(0.25 ** 3, 6)
    expect(lampAttenuation(omni(near), along(3)) / lampAttenuation(omni(), along(3))).toBeCloseTo(1, 6)
  })

  it('opens the near window at its start and ramps to its end', () => {
    // An end at or before the start (0.0001 here): a step at the start.
    expect(lampAttenuation(omni([1, 0.0001]), along(0.99))).toBe(0)
    expect(lampAttenuation(omni([1, 0.0001]), along(1.01))).toBeCloseTo(lampAttenuation(omni(), along(1.01)), 6)
    expect(lampAttenuation(omni([1.5, 2.5]), along(2)) / lampAttenuation(omni(), along(2))).toBeCloseTo(0.125, 6)
  })

  it('is an inverse square in game units, with no 3.048^2 meters factor', () => {
    expect(lampAttenuation(omni(), along(1))).toBeCloseTo(1, 4)
    expect(lampAttenuation(omni(), along(2))).toBeCloseTo(0.25, 4)
    // Measured in meters the same point would read 1 / 3.048^2 = 0.108; it must not.
    expect(lampAttenuation(omni(), along(1))).toBeGreaterThan(9 * (1 / 3.048 ** 2))
    expect(LAMP_SCALE).toBeCloseTo(Math.PI, 12)
  })

  it('gives the game specular lobe four times three.js GGX at normal incidence', () => {
    // three.js, color x pi: pi x F0 x D x V with D = 1 / (pi a^2) and V = 1/4 at N.L = N.V = 1.
    for (const r of [0.2, 0.3, 0.6]) {
      const a2 = r ** 4
      const three = Math.PI * 0.04 * (1 / (Math.PI * a2)) * 0.25
      expect(lampSpecularLobe(1, 1, 1, 1, r, 0.04) / three).toBeCloseTo(4, 9)
    }
    // Fresnel rises to max(1 - r, F0) at grazing L.H, not to 1.
    expect(lampSpecularLobe(1, 1, 1, 0, 0.3, 0.04) / lampSpecularLobe(1, 1, 1, 1, 0.3, 0.04)).toBeCloseTo(0.7 / 0.04, 9)
    expect(lampSpecularLobe(0, 1, 1, 1, 0.3, 0.04)).toBe(0)
  })

  it('remaps F0 by roughness only where F0 passes 1 - r, and never on metal', () => {
    // A dielectric's 0.04 is untouched below r 0.96.
    for (const r of [0, 0.3, 0.9, 0.96]) expect(gameF0(0.04, r, 0)).toBeCloseTo(0.04, 12)
    // At r 0.98: m = 0.02, 0.02 + 0.02 x 0.02.
    expect(gameF0(0.04, 0.98, 0)).toBeCloseTo(0.0204, 12)
    // A bright F0 on a rough surface: m = 0.4, 0.4 + 0.5 x 0.4 at r 0.6.
    expect(gameF0(0.9, 0.6, 0)).toBeCloseTo(0.6, 12)
    expect(gameF0(0.9, 0.6, 1)).toBeCloseTo(0.9, 12)
    expect(gameF0(0.9, 0.6, 0.5)).toBeCloseTo(0.75, 12)
  })

  it('draws the far window of the game: flat inside its start, 0 at its end, an inverse square minus a line', () => {
    // Streets' lobby ceiling lamp: far start 4 (+0xBC), end 6 (+0x40).
    const line = (c: number) => (c - 4) / (36 * 2) + 1e-4 / 36
    expect(lampFalloff(6, 6, 4)).toBe(0)
    expect(lampFalloff(7, 6, 4)).toBe(0)
    expect(lampFalloff(1, 6, 4)).toBeCloseTo(1 / 16 - line(4), 9)
    expect(lampFalloff(3, 6, 4)).toBeCloseTo(lampFalloff(1, 6, 4), 12)
    expect(lampFalloff(5, 6, 4)).toBeCloseTo(1 / 25 - line(5), 9)
    // No start: an inverse square, the viewer's guard at c^2 = 0.01.
    expect(lampFalloff(1, 4.6)).toBeCloseTo(1 - 1 / (4.6 * 4.6 * 4.6) - 1e-4 / 4.6 ** 2, 9)
    expect(lampFalloff(0, 4.6)).toBeCloseTo(100, 3)
  })

  it('bounds a light whose far start equals its end at its range (Serenity light cube, .19 = .20 = 0.2)', () => {
    // The formula alone holds c at 0.2 and stays (1 - 0.0001) / 0.04 at every distance.
    expect(lampFalloff(0.1, 0.2, 0.2)).toBeCloseTo((1 - 1e-4) / 0.04, 6)
    expect(lampFalloff(0.2, 0.2, 0.2)).toBe(0)
    expect(lampFalloff(1.5, 0.2, 0.2)).toBe(0)
  })

  it('squares the spot ramp as the game does, 0 at the outer half-angle', () => {
    const spot: PlacedLight = { ...omni(), kind: 'spot', direction: new THREE.Vector3(1, 0, 0), cone: [0, 90] }
    const [cosOuter, cosInner] = coneCosines(spot.cone)
    expect(cosOuter).toBeCloseTo(Math.cos(Math.PI / 4), 9)
    expect(cosInner).toBe(1)
    const at = (deg: number) => new THREE.Vector3(Math.cos(THREE.MathUtils.degToRad(deg)), Math.sin(THREE.MathUtils.degToRad(deg)), 0).multiplyScalar(2)
    const t = (Math.cos(THREE.MathUtils.degToRad(30)) - cosOuter) / (1 - cosOuter)
    expect(spotCone(Math.cos(THREE.MathUtils.degToRad(30)), cosOuter, cosInner)).toBeCloseTo(t * t, 9)
    expect(lampAttenuation(spot, at(30)) / lampAttenuation(omni(), at(30))).toBeCloseTo(t * t, 6)
    expect(lampAttenuation(spot, at(0)) / lampAttenuation(omni(), at(0))).toBeCloseTo(1, 6)
    expect(lampAttenuation(spot, at(46))).toBe(0)
  })
})

it('packs distinct spot gobos once into the shared atlas and writes their offset and side', () => {
  const gobo = { size: 2, data: new Float32Array([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 0.9, 0.8]) }
  const spotA: PlacedLight = { ...lamp(0, 4, 2), kind: 'spot', cone: [30, 60], gobo }
  const spotB: PlacedLight = { ...lamp(1, 4, 2), kind: 'spot', cone: [30, 60], gobo }
  const omni: PlacedLight = { ...lamp(2, 4, 2), kind: 'omni', gobo }
  const lamps = [spotA, spotB, omni]
  const grid = buildLampGrid(lamps)
  const atlas = packAtlas([])
  const offsets = appendLampData(atlas, grid, lamps)
  const data = atlas.irradiance.image.data as unknown as Float32Array
  const baseA = data[(offsets.records + 3) * 4 + 3]
  const baseB = data[(offsets.records + LAMP_RECORD_TEXELS + 3) * 4 + 3]
  const baseOmni = data[(offsets.records + 2 * LAMP_RECORD_TEXELS + 3) * 4 + 3]
  expect(offsets.goboSide).toBe(2)
  expect(baseA).toBe(offsets.records + lamps.length * LAMP_RECORD_TEXELS)
  expect(baseB).toBe(baseA)
  expect(baseOmni).toBe(0)
  expect(data[baseA * 4]).toBeCloseTo(0.1)
  expect(data[(baseA + 1) * 4 + 2]).toBeCloseTo(0.6)
  expect(data[(baseA + 3) * 4]).toBeCloseTo(1)
  atlas.irradiance.dispose()
})

it("gives a Forge light's gobo (its GobS published as the spot's texture) an atlas entry, with its box", () => {
  // Light 15 on Solitude: a switched-on Forge spot whose gobo the GLB publishes as `texture`.
  const [forge] = readPlacedLights({
    levelupLights: [
      { type: 'spot', position: [0, 0, 0], direction: [0, 0, -1], color: [1, 0.69, 0.5], energy: 1000, range: 15, cone: [0, 70], near: [0, 2], farStart: 0, texture: 4, forge: { active: true, gobo: 'c55779fd', box: { min: [0, -7.5, -5.3], max: [7.951, 0, 0] } } },
    ],
  })
  expect(forge.texture).toBe(4)
  expect(forge.box).toBeDefined()
  forge.gobo = { size: 2, data: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 1]) } // loadLightGobos' result
  const grid = buildLampGrid([forge])
  const atlas = packAtlas([])
  const offsets = appendLampData(atlas, grid, [forge])
  const data = atlas.irradiance.image.data as unknown as Float32Array
  const base = data[(offsets.records + 3) * 4 + 3]
  expect(offsets.goboSide).toBe(2)
  expect(base).toBe(offsets.records + LAMP_RECORD_TEXELS)
  expect(data[base * 4]).toBeCloseTo(1)
  expect(data[(base + 3) * 4 + 2]).toBeCloseTo(1)
  // No up axis exported: the record's fifth texel says none (world-up roll).
  expect(Array.from(data.slice((offsets.records + 4) * 4, (offsets.records + 5) * 4))).toEqual([0, 0, 0, 2]) // w 2: a Forge light (its static shadow and gobo fade, lampShadows3d)
  atlas.irradiance.dispose()
})

it("writes a Forge light's own up axis (the gobo's roll) into its record's fifth texel", () => {
  const [forge] = readPlacedLights({
    levelupLights: [{ type: 'spot', position: [0, 0, 0], direction: [0.612, -0.612, -0.5], up: [0.707, 0.707, 0], color: [1, 1, 1], energy: 10, range: 15, cone: [0, 70] }],
  })
  // Halo (x, y, z) -> three (x, z, -y).
  expect(forge.up!.x).toBeCloseTo(Math.SQRT1_2, 3)
  expect(forge.up!.y).toBeCloseTo(0, 6)
  expect(forge.up!.z).toBeCloseTo(-Math.SQRT1_2, 3)
  const atlas = packAtlas([])
  const offsets = appendLampData(atlas, buildLampGrid([forge]), [forge])
  const data = atlas.irradiance.image.data as unknown as Float32Array
  const t = (offsets.records + 4) * 4
  expect(data[t]).toBeCloseTo(Math.SQRT1_2, 3)
  expect(data[t + 2]).toBeCloseTo(-Math.SQRT1_2, 3)
  expect(data[t + 3]).toBe(1)
  atlas.irradiance.dispose()
})
// The Library's worked examples (forge-light-bag.md section 5, `libtool lamp`, CONFIRMED arithmetic):
// the game's record falloff at N.L 1 on the beam, color x energy x attenuation.
describe("the game's light record (fix/placed-lights)", () => {
  const spot = (cone: [number, number], range: number, farStart: number, color: [number, number, number], energy: number): PlacedLight => ({
    kind: 'spot', position: new THREE.Vector3(), direction: new THREE.Vector3(0, -1, 0), color: new THREE.Color(...color), energy, range, cone, near: [0, 0], farStart, fogIntensity: 1,
  })
  const at = (l: PlacedLight, d: number, offDeg = 0) => {
    const a = THREE.MathUtils.degToRad(offDeg)
    return lampAttenuation(l, new THREE.Vector3(Math.sin(a) * d, -Math.cos(a) * d, 0))
  }
  it('Solitude light 1026: .19 2, .20 15, cone 70, Brightness 1000 x (1, 0.6875, 0.5)', () => {
    const l = spot([0, 70], 15, 2, [1, 0.6875, 0.5], 1000)
    expect(at(l, 3)).toBeCloseTo(0.11077, 5)
    expect(at(l, 6)).toBeCloseTo(0.02641, 5)
    const rgb = (d: number) => [l.color.r, l.color.g, l.color.b].map((c) => c * l.energy * at(l, d))
    rgb(3).forEach((v, i) => expect(v).toBeCloseTo([110.8, 76.15, 55.38][i], 1))
    rgb(6).forEach((v, i) => expect(v).toBeCloseTo([26.41, 18.16, 13.2][i], 1))
    // 17.5 degrees off the beam: spot 0.744, spot^2 0.554.
    expect(at(l, 3, 17.5)).toBeCloseTo(0.06133, 4)
    // Inside F0 the far window is flat at 1/F0^2.
    expect(at(l, 1)).toBeCloseTo(0.25 - (2 / (225 * 13) + (1e-4 / 225 - 2 / (225 * 13))), 5)
  })
  it('Recharge light #62: F0 2.5, F1 10, cone 60/120, color x energy (30, 28.16, 22.14)', () => {
    const l = spot([60, 120], 10, 2.5, [30, 28.16, 22.14], 1)
    expect(at(l, 3)).toBeCloseTo(0.11044, 5)
    expect(at(l, 6)).toBeCloseTo(0.02311, 5)
    expect(30 * at(l, 3)).toBeCloseTo(3.313, 2)
    expect(22.14 * at(l, 3)).toBeCloseTo(2.445, 2)
    // 45 degrees off the beam, between the 30 degree core and the 60 degree edge: spot 0.566.
    expect(at(l, 3, 45)).toBeCloseTo(0.03536, 4)
  })
  it('keeps an outer half-angle past 90 degrees (no clamp)', () => {
    const [cosOuter, cosInner] = coneCosines([0, 240])
    expect(cosOuter).toBeCloseTo(Math.cos(THREE.MathUtils.degToRad(120)), 6)
    expect(cosInner).toBe(1)
  })
  it('fades the color with the camera distance and skips the light past the end', () => {
    const l = { cameraFade: [55, 65] as [number, number] }
    expect(cameraFadeFactor(l, 30)).toBe(1)
    expect(cameraFadeFactor(l, 60)).toBeCloseTo(0.5, 6)
    expect(cameraFadeFactor(l, 65)).toBe(0)
    expect(cameraFadeFactor({}, 1000)).toBe(1)
  })
  it('reads the record terms from the extras', () => {
    const [l] = readPlacedLights({ levelupLights: [{ type: 'omni', position: [0, 0, 0], color: [1, 1, 1], energy: 1, range: 5, farStart: 0.1, cameraFade: [55, 65], minRoughness: 0.01, diffuse: 1, specular: 0 }] })
    expect(l.cameraFade).toEqual([55, 65])
    expect(l.minRoughness).toBe(0.05)
    expect([l.diffuse, l.specular]).toEqual([1, 0])
  })
})

import { LAMP_APPLY, LAMP_HEAD } from './clusteredLightShader'
import { LIGHT_TERM_UNIFORMS, syncLightTerms } from './lightTerms3d'

describe("the lamp diffuse's game factors (78ba01f6 L1827-L1859)", () => {
  it('multiplies the Lambert by (1 - r/3) x Burley x (1 - F.a), switched by uLampDiffuseGame', () => {
    expect(LAMP_HEAD).toContain('uniform float uLampDiffuseGame;')
    expect(LAMP_APPLY).toContain('float lampDiffuseGame = mix(1.0, (1.0 - lampRoughness / 3.0) * lampBurley * (1.0 - lampFa), uLampDiffuseGame);')
    expect(LAMP_APPLY).toContain('reflectedLight.directDiffuse += lampDiffuseScalar * lampNoL * lampDiffuseGame * clusteredLamp.color * lampLambert;')
  })

  it('reads window.__it3dLampDiffuseGame each frame: 0 the old Lambert, anything else the game', () => {
    window.__it3dLampDiffuseGame = 0
    syncLightTerms()
    expect(LIGHT_TERM_UNIFORMS.uLampDiffuseGame.value).toBe(0)
    delete window.__it3dLampDiffuseGame
    syncLightTerms()
    expect(LIGHT_TERM_UNIFORMS.uLampDiffuseGame.value).toBe(1)
  })
})
