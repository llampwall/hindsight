// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * mapCullGl3d.ts — THE QUERY BOXES IN RAW GL (docs/design/hidden-map-culling.md, 2a round 3).
 *
 * Round 2 drew each query box as its own three mesh (onBeforeRender/onAfterRender around each), 7.46 ms
 * of CPU per 1,000 queries. Here every node's box lives in ONE static vertex buffer (36 vertices a
 * node: the tight box's corner plus the corner's sign on each axis, so the shader inflates it by one
 * per-frame uniform), rebuilt only when the nodes are rebuilt. One tiny program, linked at
 * construction (load, before the warm-up) and drawn once there with a zero box so ANGLE builds its
 * executable then, not after ready. Each query is one `drawArrays` on its node's 36 vertices.
 *
 * WHERE. One hook mesh (no triangles: draw range 0) on `DEPTH_PREPASS_LAYER` alone at render order
 * between the depth prepass (-1) and the map (0): three reaches it right after the prepass, inside the
 * scene pass's one render (the only camera that sees that layer), and its `onAfterRender` issues the
 * frame's queries against the opaque map depth the prepass laid.
 *
 * GL STATE. Blending, color and depth masks, depth test and func, cull face and front face, polygon
 * offset, stencil test and the program go through three's own `WebGLState` (`renderer.state`), so its
 * cache stays true and the next three draw sets whatever its material needs (three's `setMaterial`
 * covers all of them, and a program change makes three refresh its uniforms). The vertex array and the
 * ARRAY_BUFFER binding are raw GL: read before (`getParameter`, answered by the browser's own state,
 * no GPU round trip) and bound back after, so three's binding cache stays true. The viewport, scissor
 * and framebuffer are never touched; `renderer.resetState()` is NOT used (it rebinds framebuffer
 * null and the canvas viewport, which would break the pass's render target mid-pass).
 */
import * as THREE from 'three'

import { DEPTH_PREPASS_LAYER, DEPTH_PREPASS_ORDER } from './depthPrepass3d'

/** Vertices per node box (12 triangles). */
export const BOX_VERTS = 36
/** Floats per vertex: tight corner xyz, sign xyz. */
const STRIDE = 6

/** The hook mesh's name (a census or the inspector skips it). */
export const QUERY_HOOK_NAME = 'map-cull-query-hook'

/**
 * The cube's 36 corner signs (-1 min, +1 max per axis), 12 triangles wound counter-clockwise seen
 * from outside (three's front faces), so back faces can be culled.
 */
export const CUBE_SIGNS: Int8Array = (() => {
  const out = new Int8Array(BOX_VERTS * 3)
  let v = 0
  const put = (p: number[]) => {
    out[v++] = p[0]
    out[v++] = p[1]
    out[v++] = p[2]
  }
  for (let a = 0; a < 3; a++) {
    const u = (a + 1) % 3
    const w = (a + 2) % 3
    for (const s of [-1, 1]) {
      const corner = (cu: number, cw: number) => {
        const p = [0, 0, 0]
        p[a] = s
        p[u] = cu
        p[w] = cw
        return p
      }
      // (u x w) is +a (cyclic axes): counter-clockwise from outside on the + face, swapped on the - face.
      const q = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)]
      if (s > 0) {
        put(q[0]); put(q[1]); put(q[2])
        put(q[0]); put(q[2]); put(q[3])
      } else {
        put(q[0]); put(q[2]); put(q[1])
        put(q[0]); put(q[3]); put(q[2])
      }
    }
  }
  return out
})()

/** boxVertices: `nodes` boxes (6 floats each, min xyz then max xyz) as 36 vertices each (corner, sign). */
export function boxVertices(box: ArrayLike<number>, nodes: number): Float32Array {
  const out = new Float32Array(Math.max(1, nodes) * BOX_VERTS * STRIDE)
  for (let n = 0; n < nodes; n++) {
    const o = n * 6
    for (let i = 0; i < BOX_VERTS; i++) {
      const at = (n * BOX_VERTS + i) * STRIDE
      for (let a = 0; a < 3; a++) {
        const s = CUBE_SIGNS[i * 3 + a]
        out[at + a] = s < 0 ? box[o + a] : box[o + a + 3]
        out[at + 3 + a] = s
      }
    }
  }
  return out
}

/**
 * boxScreenArea: the fraction of the screen covered by the screen rectangle of node `o`'s box grown by
 * `grow` (its 8 corners projected by `viewProj`, column-major 16, the rectangle clamped to the
 * screen). A box holding the camera, or with a corner at or behind the camera plane, counts as 1.
 */
export function boxScreenArea(box: ArrayLike<number>, o: number, grow: number, viewProj: ArrayLike<number>, holdsCamera: boolean): number {
  if (holdsCamera) return 1
  const m = viewProj
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (let c = 0; c < 8; c++) {
    const x = c & 1 ? box[o + 3] + grow : box[o] - grow
    const y = c & 2 ? box[o + 4] + grow : box[o + 1] - grow
    const z = c & 4 ? box[o + 5] + grow : box[o + 2] - grow
    const w = m[3] * x + m[7] * y + m[11] * z + m[15]
    if (w <= 1e-6) return 1
    const px = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w
    const py = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w
    if (px < minX) minX = px
    if (px > maxX) maxX = px
    if (py < minY) minY = py
    if (py > maxY) maxY = py
  }
  const dx = Math.min(1, maxX) - Math.max(-1, minX)
  const dy = Math.min(1, maxY) - Math.max(-1, minY)
  return dx > 0 && dy > 0 ? (dx * dy) / 4 : 0
}

const VERTEX = `#version 300 es
in vec3 aCorner;
in vec3 aSign;
uniform mat4 uViewProj;
uniform float uGrow;
void main() {
  gl_Position = uViewProj * vec4(aCorner + aSign * uGrow, 1.0);
}`

const FRAGMENT = `#version 300 es
precision lowp float;
out vec4 oColor;
void main() {
  oColor = vec4(0.0);
}`

/** One query to issue: its node and its query object. */
export interface QueryDraw {
  node: number
  query: WebGLQuery
}

/** The query boxes: one buffer, one program, one hook in the scene pass. */
export class QueryBoxes {
  readonly hook: THREE.Mesh
  private readonly gl: WebGL2RenderingContext
  private readonly state: THREE.WebGLRenderer['state']
  private readonly program: WebGLProgram | null
  private readonly vao: WebGLVertexArrayObject | null
  private readonly buffer: WebGLBuffer | null
  private readonly uViewProj: WebGLUniformLocation | null
  private readonly uGrow: WebGLUniformLocation | null
  private readonly viewProj = new THREE.Matrix4()
  /** This frame's queries, drawn by the hook (then emptied). */
  readonly pending: QueryDraw[] = []
  grow = 0
  /** Called after the hook issued queries: how many, CPU ms from first to last. */
  onIssued: ((count: number, ms: number) => void) | null = null
  /** Whether the hook may issue now (the main scene pass only). */
  gate: () => boolean = () => true

  constructor(renderer: THREE.WebGLRenderer, gl: WebGL2RenderingContext) {
    this.gl = gl
    this.state = renderer.state
    this.program = link(gl)
    this.uViewProj = this.program ? gl.getUniformLocation(this.program, 'uViewProj') : null
    this.uGrow = this.program ? gl.getUniformLocation(this.program, 'uGrow') : null
    this.vao = gl.createVertexArray()
    this.buffer = gl.createBuffer()
    if (this.program && this.vao && this.buffer) {
      const prevVao = gl.getParameter(gl.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject | null
      const prevBuf = gl.getParameter(gl.ARRAY_BUFFER_BINDING) as WebGLBuffer | null
      gl.bindVertexArray(this.vao)
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
      gl.bufferData(gl.ARRAY_BUFFER, boxVertices(new Float32Array(6), 1), gl.STATIC_DRAW)
      const corner = gl.getAttribLocation(this.program, 'aCorner')
      const sign = gl.getAttribLocation(this.program, 'aSign')
      if (corner >= 0) {
        gl.enableVertexAttribArray(corner)
        gl.vertexAttribPointer(corner, 3, gl.FLOAT, false, STRIDE * 4, 0)
      }
      if (sign >= 0) {
        gl.enableVertexAttribArray(sign)
        gl.vertexAttribPointer(sign, 3, gl.FLOAT, false, STRIDE * 4, 12)
      }
      gl.bindVertexArray(prevVao)
      gl.bindBuffer(gl.ARRAY_BUFFER, prevBuf)
      // Warm draw: one zero box, nothing written (color and depth masks off), so the driver builds the
      // program's executable at load and never inside a frame after ready.
      this.withState(() => gl.drawArrays(gl.TRIANGLES, 0, BOX_VERTS))
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(9), 3))
    geometry.setDrawRange(0, 0)
    const material = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false })
    const hook = new THREE.Mesh(geometry, material)
    hook.name = QUERY_HOOK_NAME
    hook.layers.set(DEPTH_PREPASS_LAYER)
    hook.renderOrder = DEPTH_PREPASS_ORDER + 0.5
    hook.frustumCulled = false
    hook.matrixAutoUpdate = false
    hook.castShadow = hook.receiveShadow = false
    hook.raycast = () => {}
    hook.onAfterRender = (_r, _s, camera) => this.issue(camera)
    this.hook = hook
  }

  /** upload: the nodes' boxes (rebuilt with the nodes only). */
  upload(box: ArrayLike<number>, nodes: number): void {
    const gl = this.gl
    if (!this.buffer) return
    const prevBuf = gl.getParameter(gl.ARRAY_BUFFER_BINDING) as WebGLBuffer | null
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
    gl.bufferData(gl.ARRAY_BUFFER, boxVertices(box, nodes), gl.STATIC_DRAW)
    gl.bindBuffer(gl.ARRAY_BUFFER, prevBuf)
  }

  /** withState: three's state set for a depth-tested, write-nothing box draw, our program and VAO; the VAO bound back after. */
  private withState(draw: () => void): void {
    const gl = this.gl
    const state = this.state
    const prevVao = gl.getParameter(gl.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject | null
    state.setBlending(THREE.NoBlending)
    state.buffers.color.setMask(false)
    state.buffers.depth.setTest(true)
    state.buffers.depth.setFunc(THREE.LessEqualDepth)
    state.buffers.depth.setMask(false)
    state.buffers.stencil.setTest(false)
    state.setPolygonOffset(false)
    state.setFlipSided(false)
    state.setCullFace(THREE.CullFaceBack)
    state.useProgram(this.program!)
    gl.bindVertexArray(this.vao)
    try {
      draw()
    } finally {
      gl.bindVertexArray(prevVao)
    }
  }

  /** issue: the hook's turn in the scene pass: every pending query, one drawArrays each. */
  private issue(camera: THREE.Camera): void {
    const n = this.pending.length
    if (n === 0 || !this.program || !this.gate()) return
    const gl = this.gl
    const t0 = performance.now()
    this.viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    this.withState(() => {
      gl.uniformMatrix4fv(this.uViewProj, false, this.viewProj.elements)
      gl.uniform1f(this.uGrow, this.grow)
      for (let i = 0; i < n; i++) {
        const p = this.pending[i]
        gl.beginQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE, p.query)
        gl.drawArrays(gl.TRIANGLES, p.node * BOX_VERTS, BOX_VERTS)
        gl.endQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE)
      }
    })
    this.pending.length = 0
    this.onIssued?.(n, performance.now() - t0)
  }

  dispose(): void {
    const gl = this.gl
    this.hook.removeFromParent()
    this.hook.geometry.dispose()
    ;(this.hook.material as THREE.Material).dispose()
    if (this.program) gl.deleteProgram(this.program)
    if (this.vao) gl.deleteVertexArray(this.vao)
    if (this.buffer) gl.deleteBuffer(this.buffer)
  }
}

function link(gl: WebGL2RenderingContext): WebGLProgram | null {
  const vs = gl.createShader(gl.VERTEX_SHADER)
  const fs = gl.createShader(gl.FRAGMENT_SHADER)
  const program = gl.createProgram()
  if (!vs || !fs || !program) return null
  gl.shaderSource(vs, VERTEX)
  gl.compileShader(vs)
  gl.shaderSource(fs, FRAGMENT)
  gl.compileShader(fs)
  gl.attachShader(program, vs)
  gl.attachShader(program, fs)
  gl.linkProgram(program)
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn('[mapCull] query program did not link:', gl.getProgramInfoLog(program))
    gl.deleteProgram(program)
    return null
  }
  return program
}
