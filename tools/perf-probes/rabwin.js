// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// Scratch: one window of the retained A/B, called after a seek and play: 1 s settle, then 4 s of the
// page's own rAF deltas and the stage medians sampled each frame. Result in window.__fw.
window.__fw = 'running'
;(async () => {
  const raf = () => new Promise((r) => requestAnimationFrame(r))
  const t0 = performance.now()
  while (performance.now() - t0 < 1000) await raf()
  const d = [], draw = [], script = [], scene = [], gpu = [], fast = [], blk = [], fb = []
  let last = performance.now()
  const end = last + 4000
  while (performance.now() < end) {
    await raf()
    const now = performance.now()
    d.push(now - last)
    last = now
    const p = window.__it3dPerf
    draw.push(p.stagesMs?.draw ?? NaN)
    script.push(p.scriptMs ?? NaN)
    scene.push(p.passes?.scene?.cpuMs ?? NaN)
    gpu.push(p.gpuMs ?? NaN)
    const L = window.__it3dRetained?.lastFrame; fast.push(L?.drawn ?? 0); blk.push(L?.replayMs ?? 0); fb.push(L?.fallback ?? 0)
  }
  const med = (a) => { const s = a.filter((x) => !Number.isNaN(x)).sort((x, y) => x - y); return s.length ? +s[Math.floor(s.length / 2)].toFixed(2) : null }
  const p90 = (a) => { const s = [...a].sort((x, y) => x - y); return +s[Math.floor(s.length * 0.9)].toFixed(1) }
  window.__fw = JSON.stringify({ retained: window.__it3dPerfToggles.retained, fps: +(1000 * d.length / d.reduce((a, b) => a + b, 0)).toFixed(1), p50: med(d), p90: p90(d), draw: med(draw), script: med(script), sceneCpu: med(scene), gpu: med(gpu), drawnPerFrame: med(fast), replayMs: med(blk), fallbackPerFrame: med(fb) })
})()
'started'


