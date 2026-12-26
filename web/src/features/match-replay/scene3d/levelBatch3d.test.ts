// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { bandOf, geometryForLevel, isPlantNode, LevelBatch, LevelCells, levelAt, type LevelTarget } from './levelBatch3d'

describe('isPlantNode', () => {
  it('names the export plant nodes and nothing else', () => {
    expect(isPlantNode('plante')).toBe(true)
    expect(isPlantNode('decorPlante')).toBe(true)
    expect(isPlantNode('decorHerbe0')).toBe(false)
    expect(isPlantNode('structure')).toBe(false)
  })
})

function stubTarget() {
  const geometry = new Map<number, number>()
  const visible = new Map<number, boolean>()
  const t: LevelTarget = {
    setGeometryIdAt: (i, g) => geometry.set(i, g),
    setVisibleAt: (i, v) => visible.set(i, v),
  }
  return { t, geometry, visible }
}

describe('levelAt', () => {
  it('follows O[k] <= d < O[k+1], the last level to infinity', () => {
    const o = [0, 4, 10, 25]
    expect(levelAt(0, o)).toBe(0)
    expect(levelAt(3.99, o)).toBe(0)
    expect(levelAt(4, o)).toBe(1)
    expect(levelAt(24.9, o)).toBe(2)
    expect(levelAt(1000, o)).toBe(3)
    expect(levelAt(50, [])).toBe(0)
  })
  it('scales the starts by the multiplier', () => {
    expect(levelAt(5, [0, 4, 10], 2)).toBe(0)
    expect(levelAt(8, [0, 4, 10], 2)).toBe(1)
  })
})

describe('geometryForLevel', () => {
  it('clamps past the last level and keeps -1 for a level that draws nothing', () => {
    expect(geometryForLevel(0, [7, 8])).toBe(7)
    expect(geometryForLevel(5, [7, 8])).toBe(8)
    expect(geometryForLevel(1, [7, -1])).toBe(-1)
    expect(geometryForLevel(0, [])).toBe(-1)
  })
})

describe('bandOf', () => {
  it('counts the edges at or below the distance', () => {
    expect(bandOf(0, [4, 10])).toBe(0)
    expect(bandOf(4, [4, 10])).toBe(1)
    expect(bandOf(11, [4, 10])).toBe(2)
  })
})

describe('LevelCells', () => {
  const box = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(2, 2, 2))
  const plants = [
    { instanceId: 0, starts: [0, 4, 10], levelGeometry: [10, 11, 12] },
    { instanceId: 1, starts: [0, 6], levelGeometry: [20, 21] },
  ]

  it('picks each instance by its own starts against the distance to the cell', () => {
    const cells = new LevelCells()
    cells.addCell(box, plants)
    const { t, geometry, visible } = stubTarget()
    expect(cells.update(new THREE.Vector3(1, 1, 1), t)).toBe(2) // inside: finest
    expect(geometry.get(0)).toBe(10)
    expect(geometry.get(1)).toBe(20)
    cells.update(new THREE.Vector3(2 + 7, 1, 1), t) // 7 from the box
    expect(geometry.get(0)).toBe(11)
    expect(geometry.get(1)).toBe(21)
    cells.update(new THREE.Vector3(2 + 50, 1, 1), t)
    expect(geometry.get(0)).toBe(12)
    expect(visible.get(0)).toBe(true)
  })

  it('walks no instance while the camera stays inside one band', () => {
    const cells = new LevelCells()
    cells.addCell(box, plants)
    const { t } = stubTarget()
    cells.update(new THREE.Vector3(2 + 4.5, 1, 1), t)
    expect(cells.update(new THREE.Vector3(2 + 5.5, 1, 1), t)).toBe(0) // still between 4 and 6
    expect(cells.update(new THREE.Vector3(2 + 6.5, 1, 1), t)).toBe(2) // crossed 6
  })

  it('hides an instance whose level draws nothing', () => {
    const cells = new LevelCells()
    cells.addCell(box, [{ instanceId: 3, starts: [0, 4], levelGeometry: [5, -1] }])
    const { t, visible } = stubTarget()
    cells.update(new THREE.Vector3(2 + 9, 1, 1), t)
    expect(visible.get(3)).toBe(false)
    cells.update(new THREE.Vector3(1, 1, 1), t)
    expect(visible.get(3)).toBe(true)
  })

  it('leaves cells alone only while the camera cannot have reached their next edge', () => {
    let seed = 11
    const next = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
    const cells = new LevelCells(1.3), all: { box: THREE.Box3; id: number; starts: number[] }[] = []
    for (let id = 0; id < 60; id++) {
      const min = new THREE.Vector3(next() * 80 - 40, next() * 10, next() * 80 - 40), first = 2 + next() * 20
      const cell = { box: new THREE.Box3(min, min.clone().addScalar(1 + next() * 6)), id, starts: [0, first, first + next() * 30] }
      all.push(cell)
      cells.addCell(cell.box, [{ instanceId: id, starts: cell.starts, levelGeometry: [0, 1, 2] }])
    }
    const { t, geometry } = stubTarget()
    const camera = new THREE.Vector3(0, 2, 0), heading = new THREE.Vector3()
    let wrong = 0
    for (let i = 0; i < 4000; i++) {
      // Steps and creeping, a standstill now and then, and a jump across the map.
      if (i % 40 === 0) heading.set(next() - 0.5, (next() - 0.5) * 0.2, next() - 0.5).multiplyScalar(i % 3 === 0 ? 0.002 : next())
      if (i % 700 === 699) camera.set(next() * 80 - 40, 3, next() * 80 - 40)
      else if (i % 9 !== 0) camera.add(heading)
      if (i === 2500) cells.pinFinest(t)
      cells.update(camera, t)
      for (const c of all) if (geometry.get(c.id) !== levelAt(c.box.distanceToPoint(camera), c.starts, 1.3)) wrong++
    }
    expect(wrong).toBe(0)
    // One that is no number (a camera not placed yet) asks every cell again afterwards.
    cells.update(new THREE.Vector3(NaN, 0, 0), t)
    cells.update(camera, t)
    for (const c of all) expect(geometry.get(c.id)).toBe(levelAt(c.box.distanceToPoint(camera), c.starts, 1.3))
  })

  it('pins every instance to its finest level for the gate', () => {
    const cells = new LevelCells()
    cells.addCell(box, plants)
    const { t, geometry } = stubTarget()
    cells.update(new THREE.Vector3(100, 1, 1), t)
    cells.pinFinest(t)
    expect(geometry.get(0)).toBe(10)
    expect(geometry.get(1)).toBe(20)
  })
})

describe('LevelBatch', () => {
  it('raises the draw-list flag on a geometry swap (three r170 gap)', () => {
    const batch = new LevelBatch(4, 64, 128, new THREE.MeshBasicMaterial())
    batch.perObjectFrustumCulled = false
    batch.sortObjects = false
    const a = batch.addGeometry(new THREE.BoxGeometry())
    const b = batch.addGeometry(new THREE.PlaneGeometry())
    const inst = batch.addInstance(a)
    const flag = batch as unknown as { _visibilityChanged: boolean }
    flag._visibilityChanged = false
    batch.setGeometryIdAt(inst, b)
    expect(batch.getGeometryIdAt(inst)).toBe(b)
    expect(flag._visibilityChanged).toBe(true)
  })
})
