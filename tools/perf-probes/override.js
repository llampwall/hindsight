// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// Scratch: the same scene and draw list with one plain material for every draw (scene.overrideMaterial),
// against the normal materials, alternating, while playing. Reads __it3dPerf after each window.
(async () => {
  const v = window.__it3dView
  const scene = v.scene
  let basicCtor = null
  for (const c of scene.children) {
    const m = c.material
    if (m && !Array.isArray(m) && m.isMeshBasicMaterial) { basicCtor = m.constructor; break }
    for (const d of c.children || []) {
      const dm = d.material
      if (dm && !Array.isArray(dm) && dm.isMeshBasicMaterial) { basicCtor = dm.constructor; break }
    }
    if (basicCtor) break
  }
  if (!basicCtor) return 'no MeshBasicMaterial found near the top of the scene'
  const plain = new basicCtor({ color: 0x808080 })
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const read = () => {
    const p = window.__it3dPerf
    const s = p.stagesMs || {}
    return { fps: p.playbackFps ?? p.fps, script: p.scriptMs, draw: s.draw, av: s.av, act: s.act, gpu: p.gpuMs, sceneCpu: p.passes?.scene?.cpuMs?.toFixed(2), sceneCalls: p.passes?.scene?.calls }
  }
  const out = []
  for (const on of [false, true, false, true, false]) {
    scene.overrideMaterial = on ? plain : null
    await sleep(3500)
    out.push({ plain: on, ...read() })
  }
  scene.overrideMaterial = null
  return out.map((r) => JSON.stringify(r)).join('\n')
})()
