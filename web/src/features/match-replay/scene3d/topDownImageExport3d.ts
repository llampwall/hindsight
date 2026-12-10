// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * topDownImageExport3d.ts — THE MAP ALONE, SEEN FROM ABOVE, AS AN IMAGE FILE IN A FRAME A HOST
 * IMPOSES: the world rectangle and the pixel size of the host's own 2D map (`topDownFrameLogic`),
 * so the image lies on the host's background pixel for pixel.
 *
 * It draws what the top-down view draws of the map and nothing else: the map staged for the
 * top-down views (`topDownStage3d`: no sky, no foliage, no decals, flat light shaded by height, no
 * player), through an orthographic camera straight down whose rectangle is the world bounds, cut at
 * the heights asked. The render goes into a half-float target with an alpha (empty where nothing is
 * drawn), then through the same output the 3D view ends with (tone mapping, output color space,
 * the grade) into 8-bit targets, is read back, and is encoded by the browser.
 *
 * It renders synchronously on the scene's renderer between two frames and gives back every
 * renderer state and every target it made.
 */
import * as THREE from 'three'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js'

import { shaderGrade } from './postFx3d'
import { renderTopImage, topTarget } from './topDownImage3d'
import { flipRows, requestProblem, topFrameOf, unpremultiply, type HeightRange, type TopDownImageRequest } from './topDownFrameLogic'
import type { TopDownStage } from './topDownStage3d'

/** The multisampling of the render when the request does not say (clamped to the GPU's maximum). */
export const DEFAULT_SAMPLES = 4
/** WebP's quality when the request does not say. */
export const DEFAULT_WEBP_QUALITY = 0.92

/** What the render is built on: the scene's renderer and top-down stage, the heights the match walked. */
export interface TopImageSetup {
  renderer: THREE.WebGLRenderer
  stage: TopDownStage
  /** The cut's range when the request gives none (scene Y of the walked feet). */
  walked: HeightRange
}

/** An 8-bit target holding screen colors (no conversion on write or read). */
function screenTarget(width: number, height: number): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(width, height, { type: THREE.UnsignedByteType, colorSpace: THREE.NoColorSpace, depthBuffer: false })
}

/** encode — a canvas as a file: PNG, or WebP at `quality`. Rejects when the browser cannot make that type. */
function encode(canvas: HTMLCanvasElement, format: 'png' | 'webp', quality: number): Promise<Blob> {
  const type = format === 'webp' ? 'image/webp' : 'image/png'
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob && blob.type === type ? resolve(blob) : reject(new Error(`renderTopDownImage: the browser cannot encode ${type}`))),
      type,
      format === 'webp' ? quality : undefined,
    )
  })
}

/**
 * renderTopDownBlob — the map from above in the frame of `req`, as a PNG or WebP file; transparent
 * where the map draws nothing. Throws a RangeError for a request `requestProblem` refuses or a size
 * the GPU cannot hold.
 */
export async function renderTopDownBlob(setup: TopImageSetup, req: TopDownImageRequest): Promise<Blob> {
  const problem = requestProblem(req)
  if (problem) throw new RangeError(`renderTopDownImage: ${problem}`)
  const { renderer, stage } = setup
  const { widthPx: width, heightPx: height } = req
  const limit = renderer.capabilities.maxTextureSize
  if (Math.max(width, height) > limit) throw new RangeError(`renderTopDownImage: ${width}x${height} exceeds the GPU's texture size (${limit})`)
  const frame = topFrameOf(req.worldBounds, req.zRange ?? setup.walked)
  const samples = Math.min(Math.max(0, Math.floor(req.samples ?? DEFAULT_SAMPLES)), renderer.capabilities.maxSamples)

  const hdr = topTarget(width, height, samples)
  const first = screenTarget(width, height)
  const second = screenTarget(width, height)
  const output = new OutputPass()
  const grade = new ShaderPass(shaderGrade)
  const savedTarget = renderer.getRenderTarget()
  try {
    renderTopImage({
      renderer,
      stage,
      camera: new THREE.OrthographicCamera(),
      target: hdr,
      square: { center: frame.center, side: 2 * Math.max(frame.halfWidth, frame.halfHeight) },
      rect: { center: frame.center, halfWidth: frame.halfWidth, halfHeight: frame.halfHeight },
      cutY: frame.cutY,
      lowestY: frame.lowestY,
      clear: false,
      span: frame.span,
    })
    // The 3D view's own ending: output (tone mapping, color space), then the grade. Alpha passes through.
    output.render(renderer, first, hdr, 0, false)
    grade.render(renderer, second, first, 0, false)
    const raw = new Uint8Array(width * height * 4)
    renderer.readRenderTargetPixels(second, 0, 0, width, height, raw)
    const rows = flipRows(raw, width, height)
    unpremultiply(rows)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('renderTopDownImage: 2D context unavailable')
    ctx.putImageData(new ImageData(rows, width, height), 0, 0)
    return await encode(canvas, req.format ?? 'png', req.quality ?? DEFAULT_WEBP_QUALITY)
  } finally {
    renderer.setRenderTarget(savedTarget)
    grade.dispose()
    output.dispose()
    second.dispose()
    first.dispose()
    hdr.dispose()
  }
}
