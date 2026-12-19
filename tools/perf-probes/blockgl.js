// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// Scratch: GL calls by method over 30 frames, split by whether the retained block was drawing
// (globalThis.__it3dInBlock), with the block's own counters summed. Wraps the context instance's methods
// for the window only and restores them. Result in window.__bg.
window.__bg = 'running'
;(async () => {
  const gl = window.__it3dView.renderer.getContext()
  const names = ['uniform1f', 'uniform1i', 'uniform2f', 'uniform3f', 'uniform4f', 'uniform1fv', 'uniform2fv', 'uniform3fv', 'uniform4fv', 'uniform1iv', 'uniformMatrix3fv', 'uniformMatrix4fv', 'bindTexture', 'activeTexture', 'useProgram', 'bindVertexArray', 'drawElements', 'drawArrays', 'enable', 'disable', 'depthMask', 'blendFunc', 'blendFuncSeparate', 'stencilFunc', 'stencilOp', 'cullFace', 'frontFace', 'colorMask', 'depthFunc', 'polygonOffset']
  const saved = {}
  const inside = {}, outside = {}
  const floats = { inside: 0, outside: 0 }
  for (const n of names) {
    if (typeof gl[n] !== 'function') continue
    const own = Object.prototype.hasOwnProperty.call(gl, n) ? gl[n] : undefined
    const f = gl[n]
    saved[n] = own
    gl[n] = function (...a) {
      const b = globalThis.__it3dInBlock === true
      const t = b ? inside : outside
      t[n] = (t[n] || 0) + 1
      for (const x of a) if (x && x.length !== undefined && typeof x !== 'string') floats[b ? 'inside' : 'outside'] += x.length
      return f.apply(this, a)
    }
  }
  const sums = { drawn: 0, switches: 0, full: 0, entries: 0, replayMs: 0, fallback: 0 }
  const frames = 30
  for (let i = 0; i < frames; i++) {
    await new Promise((r) => requestAnimationFrame(r))
    const L = window.__it3dRetained?.lastFrame
    if (L) for (const k of Object.keys(sums)) sums[k] += L[k] || 0
  }
  for (const n of Object.keys(saved)) { if (saved[n] === undefined) delete gl[n]; else gl[n] = saved[n] }
  const per = (t) => Object.entries(t).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${(v / frames).toFixed(1)}`).join(', ')
  const total = (t) => Object.values(t).reduce((a, b) => a + b, 0) / frames
  window.__bg = JSON.stringify({
    block: Object.fromEntries(Object.entries(sums).map(([k, v]) => [k, +(v / frames).toFixed(2)])),
    insideCalls: +total(inside).toFixed(1), insideFloats: +(floats.inside / frames).toFixed(0), inside: per(inside),
    outsideCalls: +total(outside).toFixed(1), outsideFloats: +(floats.outside / frames).toFixed(0),
  })
})()
'started'

