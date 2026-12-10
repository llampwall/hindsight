// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { toThree } from './tracks3d'
import { placeTopCameraOn } from './topDownImage3d'
import { CUT_HEADROOM, FLOOR_MARGIN } from './topDownLogic'
import { TOP_IMAGE_MAX_PX, flipRows, requestProblem, topFrameOf, unitsPerPixel, unpremultiply, type TopDownImageRequest, type WorldBounds } from './topDownFrameLogic'

/** A 2D map's calibration as a host publishes it: pixel (px, py) is at xMonde = originX + (px + 0.5) * scale, yMonde = originY - (py + 0.5) * scale. */
const CAL = { originX: -29.283, originY: 21.81000305175781, scale: 0.027, widthPx: 2169, heightPx: 1582 }
const BOUNDS: WorldBounds = {
  minX: CAL.originX,
  maxX: CAL.originX + CAL.widthPx * CAL.scale,
  maxY: CAL.originY,
  minY: CAL.originY - CAL.heightPx * CAL.scale,
}

/** The pixel (fractional) the calibration puts a world point at. */
function pixelOfCalibration(x: number, y: number): [number, number] {
  return [(x - CAL.originX) / CAL.scale - 0.5, (CAL.originY - y) / CAL.scale - 0.5]
}

/** The pixel (fractional) a camera draws a world point at, in an image of widthPx x heightPx: the projection a render applies. */
function pixelOfCamera(camera: THREE.OrthographicCamera, x: number, y: number, z: number, widthPx: number, heightPx: number): [number, number] {
  camera.updateMatrixWorld()
  const ndc = new THREE.Vector3(...toThree(x, y, z)).project(camera)
  return [((ndc.x + 1) / 2) * widthPx - 0.5, ((1 - ndc.y) / 2) * heightPx - 0.5]
}

function cameraOf(bounds: WorldBounds, range = { min: 0.4, max: 4.72 }): { camera: THREE.OrthographicCamera; cutY: number; lowestY: number } {
  const frame = topFrameOf(bounds, range)
  const camera = new THREE.OrthographicCamera()
  placeTopCameraOn(camera, { center: frame.center, halfWidth: frame.halfWidth, halfHeight: frame.halfHeight }, frame.cutY, frame.lowestY)
  return { camera, cutY: frame.cutY, lowestY: frame.lowestY }
}

describe('topFrameOf — the world bounds become the orthographic camera\'s rectangle', () => {
  it('centers on the bounds, scene Z being minus world Y, with half the width and height', () => {
    const frame = topFrameOf({ minX: -10, maxX: 30, minY: 4, maxY: 14 }, { min: 0, max: 3 })
    expect(frame.center).toEqual([10, -9])
    expect(frame.halfWidth).toBe(20)
    expect(frame.halfHeight).toBe(5)
  })

  it('cuts a headroom over the highest height and a margin under the lowest, like the top-down view does', () => {
    const frame = topFrameOf(BOUNDS, { min: 0.4, max: 4.72 })
    expect(frame.cutY).toBeCloseTo(4.72 + CUT_HEADROOM, 10)
    expect(frame.lowestY).toBeCloseTo(0.4 - FLOOR_MARGIN, 10)
    expect(frame.span).toEqual({ low: 0.4, high: 4.72 })
  })

  it('lays every pixel where the host\'s calibration says: the corners, the center and an interior point', () => {
    const { camera } = cameraOf(BOUNDS)
    const { widthPx, heightPx } = CAL
    const points: [number, number][] = [
      [BOUNDS.minX + 0.5 * CAL.scale, BOUNDS.maxY - 0.5 * CAL.scale], // pixel (0, 0)
      [BOUNDS.maxX - 0.5 * CAL.scale, BOUNDS.minY + 0.5 * CAL.scale], // pixel (w-1, h-1)
      [(BOUNDS.minX + BOUNDS.maxX) / 2, (BOUNDS.minY + BOUNDS.maxY) / 2],
      [-3.5, 7.25],
    ]
    for (const [x, y] of points) {
      const [ex, ey] = pixelOfCalibration(x, y)
      const [gx, gy] = pixelOfCamera(camera, x, y, 2, widthPx, heightPx)
      expect(gx).toBeCloseTo(ex, 6)
      expect(gy).toBeCloseTo(ey, 6)
    }
    expect(pixelOfCamera(camera, BOUNDS.minX, BOUNDS.maxY, 2, widthPx, heightPx)).toEqual([expect.closeTo(-0.5, 6), expect.closeTo(-0.5, 6)])
  })

  it('does not depend on the height of the point: a straight-down orthographic view has no parallax', () => {
    const { camera } = cameraOf(BOUNDS)
    const low = pixelOfCamera(camera, 5, -4, 0.4, CAL.widthPx, CAL.heightPx)
    const high = pixelOfCamera(camera, 5, -4, 4.7, CAL.widthPx, CAL.heightPx)
    expect(high[0]).toBeCloseTo(low[0], 6)
    expect(high[1]).toBeCloseTo(low[1], 6)
  })

  it('keeps the heights between the bottom and the cut inside the camera\'s depth, and the cut at the near plane', () => {
    const { camera, cutY, lowestY } = cameraOf(BOUNDS)
    const depthOf = (y: number) => camera.position.y - y
    expect(depthOf(cutY)).toBeCloseTo(camera.near, 10)
    expect(depthOf(lowestY)).toBeLessThanOrEqual(camera.far + 1e-9)
    expect(depthOf(4.72)).toBeGreaterThan(camera.near)
  })

  it('looks straight down with screen right on world +X and screen up on world +Y', () => {
    const { camera } = cameraOf(BOUNDS)
    camera.updateMatrixWorld()
    const forward = camera.getWorldDirection(new THREE.Vector3())
    expect(forward.x).toBeCloseTo(0, 6)
    expect(forward.y).toBeCloseTo(-1, 6)
    expect(forward.z).toBeCloseTo(0, 6)
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0)
    const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1)
    expect(right.x).toBeCloseTo(1, 6)
    expect(toThree(0, 1, 0)).toEqual([0, 0, -1])
    expect(up.z).toBeCloseTo(-1, 6) // scene -Z is world +Y
  })

  it('gives a pixel of the same world size on both axes when the image keeps the bounds\' aspect ratio', () => {
    const px = unitsPerPixel(BOUNDS, CAL.widthPx, CAL.heightPx)
    expect(px.x).toBeCloseTo(CAL.scale, 10)
    expect(px.y).toBeCloseTo(CAL.scale, 10)
  })
})

describe('requestProblem — what a host may ask', () => {
  const good: TopDownImageRequest = { worldBounds: BOUNDS, widthPx: CAL.widthPx, heightPx: CAL.heightPx, zRange: { min: 0.4, max: 4.72 } }

  it('accepts the calibration of a real map, with or without a height range', () => {
    expect(requestProblem(good)).toBeNull()
    expect(requestProblem({ ...good, zRange: null })).toBeNull()
    expect(requestProblem({ ...good, zRange: undefined })).toBeNull()
  })

  it('refuses empty, inverted or non-finite bounds', () => {
    expect(requestProblem({ ...good, worldBounds: { ...BOUNDS, maxX: BOUNDS.minX } })).toMatch(/positive width and height/)
    expect(requestProblem({ ...good, worldBounds: { ...BOUNDS, maxY: BOUNDS.minY - 1 } })).toMatch(/positive width and height/)
    expect(requestProblem({ ...good, worldBounds: { ...BOUNDS, minX: Number.NaN } })).toMatch(/finite/)
  })

  it('refuses a size that is not a whole number of pixels within the limit', () => {
    expect(requestProblem({ ...good, widthPx: 0 })).toMatch(/widthPx/)
    expect(requestProblem({ ...good, heightPx: 10.5 })).toMatch(/heightPx/)
    expect(requestProblem({ ...good, widthPx: TOP_IMAGE_MAX_PX + 1 })).toMatch(/widthPx/)
    expect(requestProblem({ ...good, widthPx: TOP_IMAGE_MAX_PX })).toBeNull()
  })

  it('refuses a height range that is inverted or not finite', () => {
    expect(requestProblem({ ...good, zRange: { min: 5, max: 1 } })).toMatch(/zRange/)
    expect(requestProblem({ ...good, zRange: { min: 0, max: Number.POSITIVE_INFINITY } })).toMatch(/zRange/)
  })
})

describe('flipRows — WebGL rows come bottom first', () => {
  it('reverses the rows and keeps the pixels of a row in order', () => {
    // 2 x 3 image, one distinct byte per pixel in the red channel; row 0 of the raw data is the BOTTOM row.
    const raw = new Uint8Array(2 * 3 * 4)
    for (let i = 0; i < 6; i++) raw[i * 4] = i + 1
    const out = flipRows(raw, 2, 3)
    expect([0, 1, 2, 3, 4, 5].map((i) => out[i * 4])).toEqual([5, 6, 3, 4, 1, 2])
    expect(out).toBeInstanceOf(Uint8ClampedArray)
    expect(out).toHaveLength(raw.length)
  })
})

describe('unpremultiply — the half-empty edge of a multisampled render', () => {
  it('restores a partly covered pixel\'s color and leaves opaque and empty ones alone', () => {
    const px = new Uint8ClampedArray([50, 100, 25, 128, 10, 20, 30, 255, 0, 0, 0, 0, 200, 200, 200, 64])
    unpremultiply(px)
    expect([...px.slice(0, 4)]).toEqual([100, 199, 50, 128])
    expect([...px.slice(4, 8)]).toEqual([10, 20, 30, 255])
    expect([...px.slice(8, 12)]).toEqual([0, 0, 0, 0])
    expect([...px.slice(12, 16)]).toEqual([255, 255, 255, 64])
  })
})
