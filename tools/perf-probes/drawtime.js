// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// Scratch: time every renderBufferDirect call for N frames, grouped by family (material type, object
// type, the nearest named ancestor of up to two levels), and by pass (__it3dPerf's current pass is not
// exposed, so the render target's size class stands in). Restores the renderer's function after.
(async () => {
  const r = window.__it3dView.renderer
  const orig = r.renderBufferDirect
  const rows = new Map()
  const fam = (mat, obj) => {
    const m = Array.isArray(mat) ? mat[0] : mat
    let named = ''
    for (let o = obj, i = 0; o && i < 4; o = o.parent, i++) if (o.name && !/^structure_\d+$|^mat_/.test(o.name)) { named = o.name; break }
    const kind = obj.isBatchedMesh ? 'Batched' : obj.isInstancedMesh ? 'Instanced' : obj.isSkinnedMesh ? 'Skinned' : obj.type
    return `${m?.type ?? '?'}/${kind}/${named.slice(0, 40)}`
  }
  let total = 0, n = 0
  r.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
    const t0 = performance.now()
    try { return orig.apply(this, arguments) } finally {
      const dt = performance.now() - t0
      total += dt; n++
      const k = fam(material, object)
      const row = rows.get(k) || { ms: 0, n: 0, mats: new Set() }
      row.ms += dt; row.n++; row.mats.add(material)
      rows.set(k, row)
    }
  }
  const frames = 60
  for (let i = 0; i < frames; i++) await new Promise((res) => requestAnimationFrame(res))
  r.renderBufferDirect = orig
  const out = [...rows].sort((a, b) => b[1].ms - a[1].ms).slice(0, 30)
    .map(([k, v]) => `${(v.ms / frames).toFixed(2).padStart(6)} ms ${String(Math.round(v.n / frames)).padStart(4)} draws ${String(v.mats.size).padStart(4)} mats ${((1000 * v.ms) / v.n).toFixed(1).padStart(6)} us/draw  ${k}`)
  return `renderBufferDirect: ${(total / frames).toFixed(2)} ms/frame, ${Math.round(n / frames)} calls/frame, ${((1000 * total) / n).toFixed(1)} us/call\n` + out.join('\n')
})()
