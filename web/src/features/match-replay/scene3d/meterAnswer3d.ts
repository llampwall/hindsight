// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * meterAnswer3d.ts — THE EXPOSURE METER'S IMAGE, READ ON ANOTHER THREAD.
 *
 * The meter's `getBufferSubData` stood the drawing thread still for 6 to 7 ms about three times a second
 * (Live Fire, 2026-12-24): the call answers only after every command queued before it. Here the metered
 * image goes the depth pyramid's way (`cullAnswer3d`): drawn into the canvas's bottom left corner before the
 * frame's passes, which cover it, taken as a picture and read elsewhere.
 *
 * A canvas pixel holds three bytes that survive the trip (its alpha stays opaque), so each metered texel is
 * two pixels: the four bytes of its red float, and whether anything was drawn there. No value is rounded.
 */
import * as THREE from 'three'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'

import { CullAnswerReader } from './cullAnswer3d'

/** Canvas pixels a metered texel takes. */
export const PIXELS_PER_TEXEL = 2

const VERTEX = `
uniform vec2 uPart;
void main() { gl_Position = vec4((position.xy * 0.5 + 0.5) * uPart * 2.0 - 1.0, 0.0, 1.0); }`
const FRAGMENT = `
uniform highp sampler2D tMeter;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  highp vec4 t = texelFetch(tMeter, ivec2(p.x / ${PIXELS_PER_TEXEL}, p.y), 0);
  highp uint bits = floatBitsToUint(t.r);
  bool first = (p.x & 1) == 0;
  uvec2 two = first ? uvec2(bits & 255u, (bits >> 8) & 255u) : uvec2((bits >> 16) & 255u, bits >> 24);
  gl_FragColor = vec4(vec2(two) / 255.0, t.a > 0.01 ? 1.0 : 0.0, 1.0);
}`

/**
 * unpackMeter: the bytes `FRAGMENT` drew (bottom row first) back to the metered image's red values, row 0 at
 * the top, NaN where nothing was drawn (`meteredLight`'s skip) and 0 where what was drawn is no number (its rule too).
 */
export function unpackMeter(bytes: Uint8Array<ArrayBuffer>, width: number, height: number, red: Float32Array): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const row = width * PIXELS_PER_TEXEL * 4
  for (let y = 0; y < height; y++) {
    let at = (height - 1 - y) * row
    for (let x = 0; x < width; x++, at += PIXELS_PER_TEXEL * 4) {
      if (bytes[at + 2] < 128) { red[y * width + x] = Number.NaN; continue }
      const v = asFloat(view.getUint16(at, true) | (view.getUint16(at + 4, true) << 16))
      red[y * width + x] = Number.isNaN(v) ? 0 : v
    }
  }
}
const word = new Int32Array(1)
const float = new Float32Array(word.buffer)
function asFloat(bits: number): number { word[0] = bits; return float[0] }

/** meterLandBuffer: the console asks for the old read, on the drawing thread (`__it3dPerfToggles.meterLand = 'buffer'`). */
export function meterLandBuffer(): boolean {
  return typeof window !== 'undefined' && (window.__it3dPerfToggles as { meterLand?: unknown } | undefined)?.meterLand === 'buffer'
}

export class MeterAnswer {
  private readonly reader: CullAnswerReader
  private readonly material: THREE.ShaderMaterial
  private readonly quad: FullScreenQuad
  private readonly width: number
  private readonly height: number

  constructor(meter: THREE.Texture, width: number, height: number, reader = new CullAnswerReader()) {
    this.width = width * PIXELS_PER_TEXEL
    this.height = height
    this.reader = reader
    this.material = new THREE.ShaderMaterial({ vertexShader: VERTEX, fragmentShader: FRAGMENT, uniforms: { tMeter: { value: meter }, uPart: { value: new THREE.Vector2(1, 1) } }, depthTest: false, depthWrite: false, blending: THREE.NoBlending })
    this.material.name = 'meter-answer'
    this.material.toneMapped = false
    this.quad = new FullScreenQuad(this.material)
  }

  /** usable: another thread can read this renderer's canvas, and it is large enough to hold the image. */
  usable(renderer: THREE.WebGLRenderer): boolean {
    const canvas = renderer.domElement
    return !this.reader.failed && canvas !== undefined && canvas.width >= this.width && canvas.height >= this.height
  }

  /** show draws the packed image into the canvas's bottom left corner; the frame's last pass covers it. */
  show(renderer: THREE.WebGLRenderer): void {
    const canvas = renderer.domElement
    ;(this.material.uniforms.uPart.value as THREE.Vector2).set(this.width / canvas.width, this.height / canvas.height)
    const target = renderer.getRenderTarget()
    const clear = renderer.autoClear
    renderer.autoClear = false
    renderer.setRenderTarget(null)
    try {
      this.quad.render(renderer)
    } finally {
      renderer.setRenderTarget(target)
      renderer.autoClear = clear
    }
  }

  /** read shows the image and hands its picture over; `done` gets the bytes later, or null when it broke. */
  read(renderer: THREE.WebGLRenderer, done: (bytes: Uint8Array<ArrayBuffer> | null) => void): void {
    this.show(renderer)
    this.reader.read(renderer.domElement, this.width, this.height, done)
  }

  dispose(): void {
    this.reader.dispose()
    this.material.dispose()
    this.quad.dispose()
  }
}
