// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { patchThree } from '../../../../threeInternals.ts'
import { drawSpan, installFlatDraw, refusal } from './flatDraw3d'

const box = () => new THREE.BoxGeometry(1, 1, 1)

describe('flatDraw3d', () => {
  it('leaves to three what it does not know how to draw', () => {
    const m = new THREE.MeshBasicMaterial()
    expect(refusal(new THREE.Mesh(box(), m), m, box())).toBeNull()
    expect(refusal(new THREE.Points(), new THREE.PointsMaterial(), box())).toBe('notMesh')
    expect(refusal(new THREE.Mesh(), new THREE.MeshBasicMaterial({ wireframe: true }), box())).toBe('wireframe')
    const morph = box()
    morph.morphAttributes.position = [morph.attributes.position]
    expect(refusal(new THREE.Mesh(), m, morph)).toBe('morph')
  })

  it("takes a draw's range by three's rule", () => {
    const out = { start: 0, count: 0 }
    const g = box()
    expect(drawSpan(g, null, out)).toBe(true)
    expect(out).toEqual({ start: 0, count: 36 })
    g.setDrawRange(6, 12)
    expect(drawSpan(g, { start: 12, count: 100 }, out)).toBe(true)
    expect(out).toEqual({ start: 12, count: 6 })
    g.setDrawRange(40, 0)
    expect(drawSpan(g, null, out)).toBe(false)
  })

  it('stays off on a three without the patch', () => {
    const drawn: unknown[] = []
    const renderer = { renderBufferDirect: (...a: unknown[]) => { drawn.push(a) } } as unknown as THREE.WebGLRenderer
    expect(installFlatDraw(renderer).patched).toBe(false)
    const mesh = new THREE.Mesh(box(), new THREE.MeshBasicMaterial()), camera = new THREE.Camera(), scene = new THREE.Scene()
    renderer.renderBufferDirect(camera, scene, mesh.geometry, mesh.material, mesh, null as never)
    expect(drawn).toEqual([[camera, scene, mesh.geometry, mesh.material, mesh, null]])
  })

  it("finds the patch's place in the three we ship", () => {
    const three = path.resolve('node_modules/three/build/three.module.js')
    expect(patchThree(fs.readFileSync(three, 'utf8'))).toContain('this.__it3dInternals = {')
    expect(() => patchThree('nothing here')).toThrow(/three upgraded/)
  })

  // The whole path against three's own, on a context that records every call: the program, every uniform,
  // texture, attribute, buffer and fixed state at each draw must be the same (scripts/draw-bench).
  it('gives the card the same as three at every draw', () => {
    const run = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', path.resolve('scripts/draw-bench.mjs'), '--check'], { encoding: 'utf8', windowsHide: true })
    expect(run.stdout + run.stderr).toMatch(/hard cases: \d{5} draws, 0 differ/)
    expect(run.stdout).toMatch(/failed pictures: 3 threw, 3 left unfinished and dropped, 0 after the next one/)
    expect(run.status).toBe(0)
  }, 90_000)

  // A mark or a hook put on some of three's objects and missing from FIELDS (threeInternals.ts) splits a class into many
  // layouts, and every line that reads such objects goes the engine's slow way (docs/FRAME-RATE.md section 17).
  it('gives the objects of a class one layout, whatever is put on them later', () => {
    const run = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', path.resolve('scripts/draw-bench.mjs'), '--layouts'], { encoding: 'utf8', windowsHide: true })
    expect(run.stdout + run.stderr).toMatch(/layouts, object: \d+ .*\bMesh 1\b.*SkinnedMesh 1\b/)
    expect(run.status).toBe(0)
  }, 60_000)
})
