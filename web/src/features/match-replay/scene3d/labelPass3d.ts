// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * labelPass3d.ts — THE LABELS' ONE DRAW: every name tag, icon and digit of a picture as quads over
 * the finished picture, each reading its tile of the labels' sheet (`labelSheet3d`).
 *
 * It draws after everything else and blends as the page does (in the picture's own display colors),
 * so a label looks the same as the HTML one it stands for.
 */
import * as THREE from 'three'

import { compileReady } from './compileReady3d'
import type { LabelSheet, Tile } from './labelSheet3d'

/** The most quads a picture draws; an arena match shows well under a hundred. */
export const MAX_LABEL_QUADS = 1024
const FLOATS = 16

/** What a quad does with its tile: shows it, fills its letters with an ink, or fills a ring up to a share. */
export const QUAD_IMAGE = 0
export const QUAD_TEXT = 1
/** The capture ring's kind is this plus its fill (0..1). */
export const QUAD_RING = 2

/** An ink as the shader takes it: display (sRGB) red, green, blue and alpha, 0..1. */
export type Ink = readonly [number, number, number, number]
const NO_INK: Ink = [1, 1, 1, 1]

const VERTEX = `
uniform vec2 uView;
in vec2 position;
in vec4 aPlace;
in vec4 aAxes;
in vec4 aSheet;
in vec4 aInk;
out vec2 vAt;
flat out vec4 vInk;
flat out vec2 vLook;
void main() {
  vAt = mix(aSheet.xy, aSheet.zw, position * 0.5 + 0.5);
  vInk = aInk;
  vLook = aPlace.zw;
  vec2 px = aPlace.xy + aAxes.xy * position.x + aAxes.zw * position.y;
  gl_Position = vec4(px.x / uView.x * 2.0 - 1.0, 1.0 - px.y / uView.y * 2.0, 0.0, 1.0);
}`

const FRAGMENT = `
precision highp float;
uniform sampler2D uSheet;
in vec2 vAt;
flat in vec4 vInk;
flat in vec2 vLook;
out vec4 outColor;
void main() {
  // One size sharper than the card would pick: a tile is painted about twice as large as it is
  // drawn, and each pixel then reads its own width of it, wherever the label falls.
  vec4 t = texture(uSheet, vAt, -1.0);
  float sweep = t.b / max(t.a, 0.004);
  float edge = clamp(fwidth(sweep), 0.0001, 0.03);
  vec4 c = t;
  if (vLook.y >= ${QUAD_RING}.0) {
    float fill = vLook.y - ${QUAD_RING}.0;
    c = vec4(vInk.rgb, 1.0) * (t.a * vInk.a * (1.0 - smoothstep(fill, fill + edge, sweep)));
  } else if (vLook.y >= ${QUAD_TEXT}.0) {
    // The letters over their shadow.
    float ink = t.r * vInk.a;
    c = vec4(vInk.rgb * ink, ink + t.g * (1.0 - ink));
  }
  outColor = c * vLook.x;
}`

/** The labels' draw: quads added back to front, then drawn at once. */
export class LabelPass3d {
  readonly material: THREE.RawShaderMaterial
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.Camera()
  private readonly geometry = new THREE.InstancedBufferGeometry()
  private readonly data = new THREE.InstancedInterleavedBuffer(new Float32Array(MAX_LABEL_QUADS * FLOATS), FLOATS)
  /** The quads added since the last draw. */
  count = 0

  constructor() {
    this.data.setUsage(THREE.DynamicDrawUsage)
    this.geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 1, -1, -1, 1, 1, 1], 2))
    this.geometry.setIndex([0, 2, 1, 1, 2, 3])
    this.geometry.boundingSphere = new THREE.Sphere() // three would measure it, from corners that have no depth
    for (const [i, name] of ['aPlace', 'aAxes', 'aSheet', 'aInk'].entries()) {
      this.geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(this.data, 4, i * 4))
    }
    this.material = new THREE.RawShaderMaterial({
      name: 'labels',
      glslVersion: THREE.GLSL3,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: { uView: { value: new THREE.Vector2(1, 1) }, uSheet: { value: null } },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      // The tiles carry their color times their alpha; the picture's own alpha is left alone.
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneFactor,
    })
    const mesh = new THREE.Mesh(this.geometry, this.material)
    mesh.frustumCulled = false
    this.scene.add(mesh)
    // Nothing here moves: the quads carry their place.
    this.scene.matrixWorldAutoUpdate = false
    this.camera.matrixWorldAutoUpdate = false
  }

  /** Those quads' values, 16 each (tests). */
  get quads(): Float32Array { return (this.data.array as Float32Array).subarray(0, this.count * FLOATS) }

  /** compile links the program off this thread, as `draw` will use it. */
  compile(renderer: THREE.WebGLRenderer): Promise<unknown> {
    const target = renderer.getRenderTarget()
    renderer.setRenderTarget(null)
    try {
      return compileReady(renderer, this.scene, this.camera)
    } finally {
      renderer.setRenderTarget(target)
    }
  }

  /**
   * add: `tile` with its point at (x, y) px of the drawing buffer, `scale` px a unit, turned by
   * `turn` radians clockwise about that point.
   */
  add(sheet: { width: number; height: number }, tile: Tile, x: number, y: number, scale: number, opacity: number, kind = QUAD_IMAGE, ink: Ink = NO_INK, turn = 0): void {
    if (this.count >= MAX_LABEL_QUADS || !(opacity > 0)) return
    const f = scale / tile.density
    const cos = Math.cos(turn) * f
    const sin = Math.sin(turn) * f
    const [hw, hh] = [tile.w / 2, tile.h / 2]
    const [ox, oy] = [hw - tile.px, hh - tile.py]
    ;(this.data.array as Float32Array).set([
      x + ox * cos - oy * sin, y + ox * sin + oy * cos, opacity, kind,
      hw * cos, hw * sin, -hh * sin, hh * cos,
      tile.x / sheet.width, tile.y / sheet.height, (tile.x + tile.w) / sheet.width, (tile.y + tile.h) / sheet.height,
      ink[0], ink[1], ink[2], ink[3],
    ], this.count * FLOATS)
    this.count++
  }

  /** draw puts the quads added on the screen's picture of `width` by `height` px, and forgets them. */
  draw(renderer: THREE.WebGLRenderer, sheet: LabelSheet, width: number, height: number): void {
    const count = this.count
    this.count = 0
    if (count === 0) return
    this.geometry.instanceCount = count
    this.data.addUpdateRange(0, count * FLOATS)
    this.data.needsUpdate = true
    ;(this.material.uniforms.uView.value as THREE.Vector2).set(width, height)
    this.material.uniforms.uSheet.value = sheet.texture
    const saved = { autoClear: renderer.autoClear, target: renderer.getRenderTarget() }
    renderer.setRenderTarget(null)
    renderer.autoClear = false
    try {
      renderer.render(this.scene, this.camera)
    } finally {
      renderer.setRenderTarget(saved.target)
      renderer.autoClear = saved.autoClear
    }
  }

  dispose(): void {
    this.geometry.dispose()
    this.material.dispose()
  }
}
