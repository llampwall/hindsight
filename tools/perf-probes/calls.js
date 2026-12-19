// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// Scratch: each renderer.render call of 3 frames with the main camera: scene, target, the retained
// block's drawn and fallback counts inside it, and its CPU ms. Result in window.__rc.
window.__rc = 'running'
;(async () => {
  const v = window.__it3dView, r = v.renderer
  const orig = r.render
  const rows = []
  let frame = 0
  r.render = function (scene, camera) {
    const f = window.__it3dRetained.frame
    const d0 = f.drawn, b0 = f.fallback
    const t = r.getRenderTarget()
    const t0 = performance.now()
    try { return orig.apply(this, arguments) } finally {
      if (camera === v.camera) rows.push(`${frame} ${scene.name || scene.type}#${scene.id} target ${t ? t.width + 'x' + t.height + (t.texture?.name ? ' ' + t.texture.name : '') : 'screen'} override ${!!scene.overrideMaterial} layers ${camera.layers.mask} drawn ${f.drawn - d0} fallback ${f.fallback - b0} ${(performance.now() - t0).toFixed(2)} ms`)
    }
  }
  for (let i = 0; i < 3; i++) { await new Promise((res) => requestAnimationFrame(res)); frame++ }
  r.render = orig
  window.__rc = rows.join('\n')
})()
'started'
