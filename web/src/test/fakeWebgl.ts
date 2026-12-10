// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * fakeWebgl.ts — A WEBGL2 CONTEXT THAT DRAWS NOTHING, for tests that build a whole scene in jsdom
 * (which has no WebGL): three's renderer creates, compiles, binds and draws against it without
 * error, so a test can follow a scene's life (mount, frames, teardown) and what it leaves behind.
 * Nothing is drawn and no pixel is read back meaningfully.
 *
 * `installFakeWebgl()` makes every canvas answer `getContext('webgl2' | 'webgl')` with a fresh
 * fake context, and returns a function that restores the original `getContext`.
 */

/** fakeWebgl2: one fake context. Unknown constants read as distinct numbers; unknown methods do nothing and return an object. */
export function fakeWebgl2(): WebGL2RenderingContext {
  const constants = new Map<string, number>()
  const constant = (name: string): number => {
    let value = constants.get(name)
    if (value === undefined) {
      value = 0x9000 + constants.size
      constants.set(name, value)
    }
    return value
  }
  const own: Record<string, unknown> = {
    canvas: document.createElement('canvas'),
    drawingBufferWidth: 1,
    drawingBufferHeight: 1,
    getParameter: (p: number) => {
      if (p === constant('VERSION')) return 'WebGL 2.0'
      if (p === constant('SHADING_LANGUAGE_VERSION')) return 'WebGL GLSL ES 3.00'
      if (p === constant('VIEWPORT') || p === constant('SCISSOR_BOX')) return new Int32Array([0, 0, 1, 1])
      return 16
    },
    getExtension: () => null,
    getSupportedExtensions: () => [],
    getShaderPrecisionFormat: () => ({ precision: 23, rangeMin: 127, rangeMax: 127 }),
    getContextAttributes: () => ({ alpha: true, antialias: true, depth: true, stencil: false, premultipliedAlpha: true, preserveDrawingBuffer: false }),
    getProgramParameter: (_program: unknown, p: number) => (p === constant('ACTIVE_UNIFORMS') || p === constant('ACTIVE_ATTRIBUTES') ? 0 : true),
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    getProgramInfoLog: () => '',
    getAttribLocation: () => -1,
    getUniformLocation: () => null,
    isContextLost: () => false,
    getError: () => 0,
    checkFramebufferStatus: () => constant('FRAMEBUFFER_COMPLETE'),
    clientWaitSync: () => constant('ALREADY_SIGNALED'),
    getSyncParameter: () => constant('SIGNALED'),
    getQueryParameter: () => 0,
    readPixels: () => {},
  }
  return new Proxy(own, {
    get(_target, p) {
      if (typeof p === 'symbol') return undefined
      if (p in own) return own[p]
      if (/^[A-Z0-9_]+$/.test(p)) return constant(p)
      return () => ({})
    },
  }) as unknown as WebGL2RenderingContext
}

/** installFakeWebgl: every canvas's WebGL context is a fake one (`fakeWebgl2`); returns the restore. */
export function installFakeWebgl(): () => void {
  const original = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
    if (type === 'webgl2' || type === 'webgl') return fakeWebgl2()
    return (original as (...args: unknown[]) => unknown).call(this, type, ...rest)
  } as typeof HTMLCanvasElement.prototype.getContext
  return () => {
    HTMLCanvasElement.prototype.getContext = original
  }
}
