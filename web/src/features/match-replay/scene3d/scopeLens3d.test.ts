// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * The picture on the S7's hip scope screen is the right way up: what is above the view's axis is in
 * the lens's upper half. The mapping is the shader's own text, evaluated here; the same check on the
 * GPU, through the real target and material, is `node web/scripts/scope-lens-check.mjs`.
 */
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { SCOPE_LENS, scopeLensMaterial } from './scopeLens3d'

interface V2 { x: number; y: number }
const vec2 = (x: number, y: number): V2 => ({ x, y })
const mix = (a: V2, b: V2, t: V2): V2 => vec2(a.x + (b.x - a.x) * t.x, a.y + (b.y - a.y) * t.y)

/**
 * Where the fragment shader reads `sampler` for the lens point `vUv`: the coordinate it passes to
 * texture2D, through the vec2s declared before it (each a vec2/mix expression, so valid JS as it stands).
 */
function readAt(sampler: string, vUv: V2): V2 {
  const { fragmentShader, uniforms } = scopeLensMaterial()
  const known: Record<string, unknown> = { vec2, mix, vUv, screenMin: uniforms.screenMin!.value, screenMax: uniforms.screenMax!.value }
  const value = (expression: string): V2 => new Function(...Object.keys(known), `return ${expression}`)(...Object.values(known)) as V2
  const body = fragmentShader.slice(fragmentShader.indexOf('void main()'))
  const coordinate = new RegExp(`texture2D\\(${sampler}, (\\w+)\\)`).exec(body)![1]!
  if (coordinate in known) return value(coordinate)
  for (const [, name, expression] of body.matchAll(/vec2 (\w+) = ([^;]+);/g)) {
    known[name!] = value(expression!)
    if (name === coordinate) break
  }
  return value(coordinate)
}

/** A view that is neither at the origin nor level: "up" is the view's own. */
function view(): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.05, 500)
  camera.position.set(3, 2, 5)
  camera.rotation.set(0.3, 0.8, 0, 'YXZ')
  camera.updateMatrixWorld(true)
  return camera
}

/** The framebuffer uv (v up from the bottom row) the camera draws a camera-space point at. */
function drawnAt(camera: THREE.PerspectiveCamera, x: number, y: number, z: number): V2 {
  const p = new THREE.Vector3(x, y, z).applyMatrix4(camera.matrixWorld).project(camera)
  return vec2(p.x * 0.5 + 0.5, p.y * 0.5 + 0.5)
}

/** The lens point that shows framebuffer uv `at`, across and up from the lens's bottom left. */
function shownAt(at: V2): V2 {
  // The mapping is linear in each axis: two lens points give it. The mesh's v is 0 at the lens's top edge.
  const a = readAt('tDepth', vec2(0, 0)), b = readAt('tDepth', vec2(1, 1))
  return vec2((at.x - a.x) / (b.x - a.x), 1 - (at.y - a.y) / (b.y - a.y))
}

describe('the S7 scope lens picture', () => {
  it('shows what is above the axis in its upper half, and left on the left', () => {
    const camera = view()
    const head = shownAt(drawnAt(camera, -0.5, 0.3, -8))
    const feet = shownAt(drawnAt(camera, -0.5, -0.3, -8))
    expect(head.y).toBeGreaterThan(0.5)
    expect(feet.y).toBeLessThan(0.5)
    expect(head.x).toBeLessThan(0.5)
    expect(head.x).toBeCloseTo(feet.x)
    const center = shownAt(drawnAt(camera, 0, 0, -8))
    expect(center.x).toBeCloseTo(0.5)
    expect(center.y).toBeCloseTo(0.5)
  })

  it("reads the players' mask at the same place of the view as the depth", () => {
    const [x0, y0] = SCOPE_LENS.screenMin, [x1, y1] = SCOPE_LENS.screenMax
    for (const p of [vec2(0.1, 0.2), vec2(0.8, 0.9)]) {
      const depth = readAt('tDepth', p), mask = readAt('tCvwDepth', p)
      // The mask holds the crop alone: its uv is the depth's place inside the crop.
      expect(mask.x).toBeCloseTo((depth.x - x0) / (x1 - x0))
      expect(mask.y).toBeCloseTo((depth.y - (1 - y1)) / (y1 - y0))
    }
  })

  it("reads the lens's own bitmaps as stored, first row at the lens's top edge", () => {
    expect(scopeLensMaterial().fragmentShader).toContain('vec2 uv = fract(vUv);')
  })
})
