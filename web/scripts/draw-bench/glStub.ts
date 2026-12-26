// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * glStub.ts: a WebGL2 context that draws nothing, for timing the SCRIPT of a draw path in Node
 * (`draw-bench.mjs`). Three's own WebGLRenderer runs on it unchanged: programs report the uniforms and
 * attributes their source really declares and uses, after the preprocessor, so three builds the same
 * uniform lists it builds on a real context. Every call is counted; `record` keeps the calls themselves,
 * which is how two draw paths are shown to send the same thing.
 */

const GL: Record<string, number> = {
  DEPTH_BUFFER_BIT: 0x100, STENCIL_BUFFER_BIT: 0x400, COLOR_BUFFER_BIT: 0x4000, POINTS: 0, LINES: 1, LINE_LOOP: 2, LINE_STRIP: 3, TRIANGLES: 4,
  ZERO: 0, ONE: 1, SRC_COLOR: 0x300, ONE_MINUS_SRC_COLOR: 0x301, SRC_ALPHA: 0x302, ONE_MINUS_SRC_ALPHA: 0x303, DST_ALPHA: 0x304, ONE_MINUS_DST_ALPHA: 0x305,
  DST_COLOR: 0x306, ONE_MINUS_DST_COLOR: 0x307, SRC_ALPHA_SATURATE: 0x308, FUNC_ADD: 0x8006, FUNC_SUBTRACT: 0x800a, FUNC_REVERSE_SUBTRACT: 0x800b, MIN: 0x8007, MAX: 0x8008,
  CONSTANT_COLOR: 0x8001, ONE_MINUS_CONSTANT_COLOR: 0x8002, CONSTANT_ALPHA: 0x8003, ONE_MINUS_CONSTANT_ALPHA: 0x8004,
  ARRAY_BUFFER: 0x8892, ELEMENT_ARRAY_BUFFER: 0x8893, UNIFORM_BUFFER: 0x8a11, STREAM_DRAW: 0x88e0, STATIC_DRAW: 0x88e4, DYNAMIC_DRAW: 0x88e8,
  CULL_FACE: 0xb44, BLEND: 0xbe2, DITHER: 0xbd0, STENCIL_TEST: 0xb90, DEPTH_TEST: 0xb71, SCISSOR_TEST: 0xc11, POLYGON_OFFSET_FILL: 0x8037, SAMPLE_ALPHA_TO_COVERAGE: 0x809e,
  FRONT: 0x404, BACK: 0x405, FRONT_AND_BACK: 0x408, CW: 0x900, CCW: 0x901, NEVER: 0x200, LESS: 0x201, EQUAL: 0x202, LEQUAL: 0x203, GREATER: 0x204, NOTEQUAL: 0x205, GEQUAL: 0x206, ALWAYS: 0x207,
  BYTE: 0x1400, UNSIGNED_BYTE: 0x1401, SHORT: 0x1402, UNSIGNED_SHORT: 0x1403, INT: 0x1404, UNSIGNED_INT: 0x1405, FLOAT: 0x1406, HALF_FLOAT: 0x140b,
  RGBA: 0x1908, RGB: 0x1907, RED: 0x1903, RG: 0x8227, DEPTH_COMPONENT: 0x1902, DEPTH_STENCIL: 0x84f9, RGBA8: 0x8058, SRGB8_ALPHA8: 0x8c43, RGBA16F: 0x881a, RGBA32F: 0x8814, R32F: 0x822e, R8: 0x8229,
  FRAGMENT_SHADER: 0x8b30, VERTEX_SHADER: 0x8b31, COMPILE_STATUS: 0x8b81, LINK_STATUS: 0x8b82, ACTIVE_UNIFORMS: 0x8b86, ACTIVE_ATTRIBUTES: 0x8b89,
  VERSION: 0x1f02, SHADING_LANGUAGE_VERSION: 0x8b8c, MAX_TEXTURE_IMAGE_UNITS: 0x8872, MAX_VERTEX_TEXTURE_IMAGE_UNITS: 0x8b4c, MAX_TEXTURE_SIZE: 0xd33, MAX_CUBE_MAP_TEXTURE_SIZE: 0x851c,
  MAX_VERTEX_ATTRIBS: 0x8869, MAX_VERTEX_UNIFORM_VECTORS: 0x8dfb, MAX_VARYING_VECTORS: 0x8dfc, MAX_FRAGMENT_UNIFORM_VECTORS: 0x8dfd, MAX_SAMPLES: 0x8d57, MAX_UNIFORM_BUFFER_BINDINGS: 0x8a2f,
  SCISSOR_BOX: 0xc10, VIEWPORT: 0xba2, TEXTURE_2D: 0xde1, TEXTURE_3D: 0x806f, TEXTURE_CUBE_MAP: 0x8513, TEXTURE_2D_ARRAY: 0x8c1a, TEXTURE0: 0x84c0, TEXTURE_CUBE_MAP_POSITIVE_X: 0x8515,
  TEXTURE_MAG_FILTER: 0x2800, TEXTURE_MIN_FILTER: 0x2801, TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803, TEXTURE_WRAP_R: 0x8072, TEXTURE_COMPARE_FUNC: 0x884d, TEXTURE_COMPARE_MODE: 0x884c,
  NEAREST: 0x2600, LINEAR: 0x2601, NEAREST_MIPMAP_NEAREST: 0x2700, LINEAR_MIPMAP_NEAREST: 0x2701, NEAREST_MIPMAP_LINEAR: 0x2702, LINEAR_MIPMAP_LINEAR: 0x2703, REPEAT: 0x2901, CLAMP_TO_EDGE: 0x812f, MIRRORED_REPEAT: 0x8370,
  UNPACK_FLIP_Y_WEBGL: 0x9240, UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241, UNPACK_COLORSPACE_CONVERSION_WEBGL: 0x9243, UNPACK_ALIGNMENT: 0xcf5, UNPACK_ROW_LENGTH: 0xcf2, UNPACK_IMAGE_HEIGHT: 0x806e, UNPACK_SKIP_PIXELS: 0xcf4, UNPACK_SKIP_ROWS: 0xcf3, UNPACK_SKIP_IMAGES: 0x806d,
  FRAMEBUFFER: 0x8d40, DRAW_FRAMEBUFFER: 0x8ca9, READ_FRAMEBUFFER: 0x8ca8, RENDERBUFFER: 0x8d41, COLOR_ATTACHMENT0: 0x8ce0, DEPTH_ATTACHMENT: 0x8d00, DEPTH_STENCIL_ATTACHMENT: 0x821a, FRAMEBUFFER_COMPLETE: 0x8cd5,
  NONE: 0, KEEP: 0x1e00, REPLACE: 0x1e01, INCR: 0x1e02, DECR: 0x1e03, INVERT: 0x150a, INCR_WRAP: 0x8507, DECR_WRAP: 0x8508, HIGH_FLOAT: 0x8df2, MEDIUM_FLOAT: 0x8df1, INVALID_INDEX: 0xffffffff,
  UNIFORM_BLOCK_DATA_SIZE: 0x8a40, SYNC_GPU_COMMANDS_COMPLETE: 0x9117,
}

const UNIFORM_TYPES: Record<string, number> = {
  float: 0x1406, int: 0x1404, uint: 0x1405, bool: 0x8b56, vec2: 0x8b50, vec3: 0x8b51, vec4: 0x8b52, ivec2: 0x8b53, ivec3: 0x8b54, ivec4: 0x8b55, uvec4: 0x8dc8, mat3: 0x8b5b, mat4: 0x8b5c, mat2: 0x8b5a,
  sampler2D: 0x8b5e, sampler3D: 0x8b5f, samplerCube: 0x8b60, sampler2DShadow: 0x8b62, sampler2DArray: 0x8dc1, usampler2D: 0x8dd2, isampler2D: 0x8dca,
}

/** preprocess: the source's live lines after #if, #ifdef and object-like #define. */
export function preprocess(source: string): string {
  const defs = new Map<string, string>()
  const live: boolean[] = []
  const taken: boolean[] = []
  const on = () => live.every(Boolean)
  const expand = (s: string): string => {
    for (let i = 0; i < 8; i++) {
      const next = s.replace(/\b[A-Za-z_]\w*\b/g, (w) => (defs.has(w) ? defs.get(w)! : w))
      if (next === s) break
      s = next
    }
    return s
  }
  const test = (e: string): boolean => {
    const named = e.replace(/\/\/.*$/, '').replace(/defined\s*\(\s*(\w+)\s*\)|defined\s+(\w+)/g, (_, a, b) => (defs.has(a ?? b) ? '1' : '0'))
    const plain = expand(named).replace(/\b[A-Za-z_]\w*\b/g, '0')
    return Boolean(new Function(`return (${plain || '0'})`)())
  }
  const out: string[] = []
  for (const raw of source.split('\n')) {
    const line = raw.trim()
    const m = /^#\s*(\w+)\s*(.*)$/.exec(line)
    if (!m) { if (on()) out.push(raw); continue }
    const [, word, rest] = m
    if (word === 'ifdef' || word === 'ifndef' || word === 'if') {
      const v = on() && (word === 'if' ? test(rest) : defs.has(rest.trim().split(/\s/)[0]) === (word === 'ifdef'))
      live.push(v); taken.push(v)
    } else if (word === 'elif') {
      const i = live.length - 1
      live[i] = false
      if (!taken[i] && on2(live, i)) { live[i] = test(rest); taken[i] = live[i] }
    } else if (word === 'else') { const i = live.length - 1; live[i] = !taken[i]; taken[i] = true } else if (word === 'endif') { live.pop(); taken.pop() } else if (on()) {
      if (word === 'define') { const d = /^(\w+)(\()?\s*(.*)$/.exec(rest); if (d && !d[2]) defs.set(d[1], d[3]) } else if (word === 'undef') defs.delete(rest.trim())
    }
  }
  return expandArrays(out.join('\n'), defs)
}
const on2 = (live: boolean[], i: number) => live.slice(0, i).every(Boolean)
const expandArrays = (s: string, defs: Map<string, string>) => s.replace(/\[\s*([A-Z_][A-Z0-9_]*)\s*\]/g, (w, n) => (defs.has(n) ? `[${defs.get(n)}]` : w))

export interface Active { name: string; type: number; size: number }

/** activeUniforms: the uniforms a program's two sources declare and use, structs taken apart as WebGL names them. */
export function activeUniforms(sources: string[]): Active[] {
  const found = new Map<string, Active>()
  for (const src of sources) {
    const text = preprocess(src).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    const structs = new Map<string, [string, string][]>()
    for (const m of text.matchAll(/struct\s+(\w+)\s*\{([^}]*)\}/g)) {
      structs.set(m[1], [...m[2].matchAll(/(?:highp|mediump|lowp)?\s*(\w+)\s+(\w+)\s*;/g)].map((f) => [f[1], f[2]]))
    }
    for (const m of text.matchAll(/uniform\s+(?:(?:highp|mediump|lowp)\s+)?(\w+)\s+(\w+)\s*(?:\[\s*([^\]]+)\s*\])?\s*;/g)) {
      const [, type, name, count] = m
      if ((text.match(new RegExp(`\\b${name}\\b`, 'g')) ?? []).length < 2) continue
      const size = count === undefined ? 1 : Number(new Function(`return (${count})`)())
      const fields = structs.get(type)
      if (fields) {
        for (let i = 0; i < size; i++) for (const [ft, fn] of fields) if (UNIFORM_TYPES[ft]) { const n = `${name}${count === undefined ? '' : `[${i}]`}.${fn}`; found.set(n, { name: n, type: UNIFORM_TYPES[ft], size: 1 }) }
      } else if (UNIFORM_TYPES[type]) { const n = count === undefined ? name : `${name}[0]`; found.set(n, { name: n, type: UNIFORM_TYPES[type], size }) }
    }
  }
  return [...found.values()]
}

function activeAttributes(vertex: string): Active[] {
  const text = preprocess(vertex)
  const out: Active[] = []
  for (const m of text.matchAll(/^\s*(?:in|attribute)\s+(?:(?:highp|mediump|lowp)\s+)?(\w+)\s+(\w+)\s*;/gm)) {
    if ((text.match(new RegExp(`\\b${m[2]}\\b`, 'g')) ?? []).length >= 2) out.push({ name: m[2], type: UNIFORM_TYPES[m[1]] ?? 0x8b52, size: 1 })
  }
  return out
}

interface StubProgram { shaders: { src: string; type: number }[]; uniforms: Active[]; attributes: Active[] }

export interface StubGl {
  gl: WebGL2RenderingContext
  /** Calls made since the last `reset`. */
  calls(): number
  reset(): void
  /** record: the calls `run` makes, as `name(args)` lines; uniform locations by their program and name. */
  record(run: () => void): string[]
  /** `program.name` of every sampler uniform handed out so far. */
  samplers: ReadonlySet<string>
}

const show = (a: unknown): string => {
  if (a === null || a === undefined) return String(a)
  if (typeof a === 'number') return String(Math.fround(a))
  if (typeof a !== 'object') return String(a)
  const o = a as { __h?: string; length?: number }
  if (o.__h !== undefined) return o.__h
  if (typeof o.length === 'number') return `[${Array.from(a as ArrayLike<number>, (x) => (typeof x === 'number' ? Math.fround(x) : String(x))).join(' ')}]`
  return Object.prototype.toString.call(a)
}

export function makeGl(): StubGl {
  let count = 0
  let log: string[] | null = null
  const samplers = new Set<string>()
  const SAMPLERS = new Set(Object.entries(UNIFORM_TYPES).filter(([k]) => /sampler/.test(k)).map(([, v]) => v))
  const made = new Map<string, number>()
  const h = (kind: string) => { const n = (made.get(kind) ?? 0) + 1; made.set(kind, n); return { __h: `${kind}#${n}` } }
  const values: Record<string, (...a: never[]) => unknown> = {
    getContextAttributes: () => ({ alpha: true, antialias: true, depth: true, stencil: true }),
    isContextLost: () => false,
    getExtension: (name: string) => {
      if (name === 'WEBGL_multi_draw') return multi
      if (['EXT_color_buffer_float', 'OES_texture_float_linear', 'EXT_color_buffer_half_float', 'EXT_texture_filter_anisotropic', 'KHR_parallel_shader_compile'].includes(name)) return { MAX_TEXTURE_MAX_ANISOTROPY_EXT: 0x84ff, COMPLETION_STATUS_KHR: 0x91b1 }
      return null
    },
    getParameter: (p: number) => {
      if (p === GL.VERSION) return 'WebGL 2.0 (stub)'
      if (p === GL.SHADING_LANGUAGE_VERSION) return 'WebGL GLSL ES 3.00 (stub)'
      if (p === GL.SCISSOR_BOX || p === GL.VIEWPORT) return new Int32Array([0, 0, 1920, 1080])
      if (p === GL.MAX_TEXTURE_IMAGE_UNITS) return 32
      if (p === GL.MAX_VERTEX_ATTRIBS) return 16
      return 16384
    },
    getShaderPrecisionFormat: () => ({ precision: 23, rangeMin: 127, rangeMax: 127 }),
    createShader: (type: number) => ({ ...h('shader'), type, src: '' }),
    shaderSource: (s: { src: string }, src: string) => { s.src = src },
    createProgram: () => ({ ...h('program'), shaders: [], uniforms: [], attributes: [] }),
    attachShader: (p: StubProgram, s: { src: string; type: number }) => { p.shaders.push(s) },
    linkProgram: (p: StubProgram) => {
      p.uniforms = activeUniforms(p.shaders.map((s) => s.src))
      p.attributes = activeAttributes(p.shaders.find((s) => s.type === GL.VERTEX_SHADER)?.src ?? '')
    },
    getProgramParameter: (p: StubProgram, q: number) => (q === GL.ACTIVE_UNIFORMS ? p.uniforms.length : q === GL.ACTIVE_ATTRIBUTES ? p.attributes.length : true),
    getShaderParameter: () => true,
    getProgramInfoLog: () => '',
    getShaderInfoLog: () => '',
    getActiveUniform: (p: StubProgram, i: number) => p.uniforms[i],
    getActiveAttrib: (p: StubProgram, i: number) => p.attributes[i],
    getUniformLocation: (p: StubProgram & { __h: string }, name: string) => {
      const loc = `${p.__h}.${name}`
      const u = p.uniforms.find((x) => x.name === name)
      if (u !== undefined && SAMPLERS.has(u.type)) samplers.add(loc)
      return { __h: loc, size: u?.size ?? 1 }
    },
    getAttribLocation: (p: StubProgram, name: string) => p.attributes.findIndex((a) => a.name === name),
    checkFramebufferStatus: () => GL.FRAMEBUFFER_COMPLETE,
    getError: () => 0,
    fenceSync: () => h('sync'),
    clientWaitSync: () => 0x911a,
    getUniformBlockIndex: () => 0,
  }
  for (const kind of ['Buffer', 'Texture', 'Framebuffer', 'Renderbuffer', 'VertexArray', 'Query', 'Sampler', 'TransformFeedback']) values[`create${kind}`] = () => h(kind.toLowerCase())
  const wrap = (name: string, f: ((...a: never[]) => unknown) | undefined) => function (this: unknown, ...a: unknown[]) {
    count++
    if (log !== null) log.push(`${name}(${a.map(show).join(', ')})`)
    return f ? f(...(a as never[])) : undefined
  }
  // The hot calls take fixed arguments and do nothing but count, so the stub's own cost stays flat.
  const hot = (name: string) => function (a: unknown, b: unknown, c: unknown, d: unknown, e: unknown) {
    count++
    // Numbers past the uniform's own array never reach the card (three sends its whole buffer of clip planes, however few are in use).
    if (log !== null && name === 'uniform4fv') b = Array.prototype.slice.call(b, 0, (a as { size: number }).size * 4)
    if (log !== null) log.push(`${name}(${[a, b, c, d, e].filter((x) => x !== undefined).map(show).join(', ')})`)
  }
  const HOT = ['useProgram', 'bindVertexArray', 'activeTexture', 'bindTexture', 'uniform1f', 'uniform2f', 'uniform3f', 'uniform4f', 'uniform1i', 'uniform1iv', 'uniform1fv', 'uniform2fv', 'uniform3fv', 'uniform4fv',
    'uniformMatrix3fv', 'uniformMatrix4fv', 'drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced', 'enable', 'disable', 'depthMask', 'depthFunc', 'cullFace', 'frontFace', 'colorMask',
    'bindBuffer', 'blendEquation', 'blendFunc', 'polygonOffset', 'stencilMask', 'stencilFunc', 'stencilOp', 'bufferSubData', 'bindBufferRange']
  const gl: Record<string, unknown> = { ...GL, canvas: { width: 1920, height: 1080 } }
  for (const n of HOT) gl[n] = hot(n)
  for (const n of Object.keys(values)) gl[n] = wrap(n, values[n])
  for (const n of ['viewport', 'scissor', 'clear', 'clearColor', 'clearDepth', 'clearStencil', 'compileShader', 'deleteShader', 'deleteProgram', 'bindAttribLocation', 'bufferData', 'enableVertexAttribArray',
    'disableVertexAttribArray', 'vertexAttribPointer', 'vertexAttribIPointer', 'vertexAttribDivisor', 'texParameteri', 'texParameterf', 'pixelStorei', 'texStorage2D', 'texStorage3D', 'texSubImage2D', 'texSubImage3D',
    'texImage2D', 'texImage3D', 'generateMipmap', 'bindFramebuffer', 'framebufferTexture2D', 'framebufferRenderbuffer', 'bindRenderbuffer', 'renderbufferStorage', 'renderbufferStorageMultisample', 'drawBuffers',
    'blendFuncSeparate', 'blendEquationSeparate', 'blendColor', 'lineWidth', 'deleteTexture', 'deleteBuffer', 'deleteFramebuffer', 'deleteRenderbuffer', 'deleteVertexArray', 'uniformBlockBinding', 'bindBufferBase',
    'invalidateFramebuffer', 'blitFramebuffer', 'finish', 'flush', 'deleteSync', 'validateProgram', 'uniform1ui', 'uniform1uiv', 'uniformMatrix2fv', 'uniform2iv', 'uniform3iv', 'uniform4iv']) gl[n] = wrap(n, undefined)
  const multi = { multiDrawElementsWEBGL: wrap('multiDrawElementsWEBGL', undefined), multiDrawArraysWEBGL: wrap('multiDrawArraysWEBGL', undefined), multiDrawElementsInstancedWEBGL: wrap('multiDrawElementsInstancedWEBGL', undefined), multiDrawArraysInstancedWEBGL: wrap('multiDrawArraysInstancedWEBGL', undefined) }
  return {
    gl: gl as unknown as WebGL2RenderingContext,
    samplers,
    calls: () => count,
    reset: () => { count = 0 },
    record(run) { const kept: string[] = []; log = kept; try { run() } finally { log = null } return kept },
  }
}
