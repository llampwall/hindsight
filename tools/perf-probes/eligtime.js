// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// Scratch: with the retained knob off, three's own time on the draws the replay would take (main camera,
// plain Mesh, non-physical MeshStandardMaterial, no wireframe, no morphs, no own render hooks), and on
// all others, over 60 frames. Result in window.__et.
window.__et = 'running'
;(async () => {
  const v = window.__it3dView, r = v.renderer
  const orig = r.renderBufferDirect
  const O = THREE_O()
  function THREE_O() { let p = v.camera; while (p && !Object.prototype.hasOwnProperty.call(p, 'onBeforeRender')) p = Object.getPrototypeOf(p); return p }
  const objHook = O ? O.onBeforeRender : null
  let elig = 0, eligMs = 0, other = 0, otherMs = 0
  r.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
    const ma = geometry.morphAttributes
    const e = camera === v.camera && object.isMesh && !object.isSkinnedMesh && !object.isInstancedMesh && !object.isBatchedMesh && material.isMeshStandardMaterial && !material.isMeshPhysicalMaterial && !material.wireframe && !(ma && (ma.position || ma.normal || ma.color)) && object.onBeforeRender === objHook && !Object.prototype.hasOwnProperty.call(material, 'onBeforeRender')
    const t0 = performance.now()
    try { return orig.apply(this, arguments) } finally {
      const dt = performance.now() - t0
      if (e) { elig++; eligMs += dt } else { other++; otherMs += dt }
    }
  }
  const frames = 60
  for (let i = 0; i < frames; i++) await new Promise((res) => requestAnimationFrame(res))
  r.renderBufferDirect = orig
  window.__et = JSON.stringify({ eligPerFrame: elig / frames, eligMsPerFrame: +(eligMs / frames).toFixed(2), eligUs: +(1000 * eligMs / elig).toFixed(1), otherPerFrame: other / frames, otherMsPerFrame: +(otherMs / frames).toFixed(2), otherUs: +(1000 * otherMs / other).toFixed(1) })
})()
'started'
