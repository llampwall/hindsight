// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// Scratch: count every WebGL2 call by name over N animation frames, then restore the prototype.
(async () => {
  const P = WebGL2RenderingContext.prototype
  const counts = {}
  const saved = {}
  const floats = { n: 0 }
  for (const k of Object.getOwnPropertyNames(P)) {
    const d = Object.getOwnPropertyDescriptor(P, k)
    if (!d || typeof d.value !== 'function') continue
    saved[k] = d.value
    const f = d.value
    P[k] = function (...a) {
      counts[k] = (counts[k] || 0) + 1
      if (k.startsWith('uniform') && k.endsWith('v')) {
        const v = k.startsWith('uniformMatrix') ? a[2] : a[1]
        if (v && v.length) floats.n += v.length
      }
      return f.apply(this, a)
    }
  }
  const frames = 60
  const t0 = performance.now()
  for (let i = 0; i < frames; i++) await new Promise((r) => requestAnimationFrame(r))
  const ms = performance.now() - t0
  for (const k of Object.keys(saved)) P[k] = saved[k]
  const rows = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 30)
  const total = Object.values(counts).reduce((a, b) => a + b, 0)
  return JSON.stringify({ frames, msPerFrame: +(ms / frames).toFixed(1), callsPerFrame: Math.round(total / frames), uniformFloatsPerFrame: Math.round(floats.n / frames), top: rows.map(([k, v]) => `${k} ${Math.round(v / frames)}`) })
})()
