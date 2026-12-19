// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// Scratch: three's material upload in isolation. Captures, during one frame, the programs and material
// uniform lists of the plain lit map draws (MeshStandardMaterial on a plain Mesh) and three's WebGLTextures
// (through WebGLUniforms.upload's own argument). Then, between frames, for pairs of materials that share a
// program, times: the full upload; the upload of only the entries whose uniform object differs between the
// materials (the "varying" set); and the samplers alone. Result in window.__ub.
window.__ub = 'running'
;(async () => {
  const r = window.__it3dView.renderer
  const gl = r.getContext()
  const props = r.properties
  const orig = r.renderBufferDirect
  const byProg = new Map()
  let Ctor = null, textures = null
  r.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
    const out = orig.apply(this, arguments)
    try {
      if (object.isMesh && !object.isSkinnedMesh && !object.isInstancedMesh && !object.isBatchedMesh && material.isMeshStandardMaterial) {
        const mp = props.get(material)
        const prog = mp.currentProgram
        if (prog && mp.uniformsList) {
          if (!Ctor) {
            Ctor = prog.getUniforms().constructor
            const up = Ctor.upload
            Ctor.upload = function (g, seq, values, t) { if (t && !textures) { textures = t; Ctor.upload = up } return up.call(this, g, seq, values, t) }
          }
          const s = byProg.get(prog) || new Map()
          s.set(material, mp)
          byProg.set(prog, s)
        }
      }
    } catch (e) { /* census only */ }
    return out
  }
  for (let i = 0; i < 3; i++) await new Promise((res) => requestAnimationFrame(res))
  r.renderBufferDirect = orig
  if (!textures) return (window.__ub = 'no textures captured')
  const pairs = []
  for (const [prog, mats] of byProg) { const ms = [...mats.values()]; if (ms.length >= 2) pairs.push({ prog, a: ms[0], b: ms[1], n: ms.length }) }
  if (!pairs.length) return (window.__ub = 'no program shared by two materials')
  const isSampler = (e) => { const t = e.type; return t === 0x8b5e || t === 0x8b60 || t === 0x8dc1 || t === 0x8b5f || t === 0x8dcf || t === 0x8dd2 }
  const rows = []
  for (const { prog, a, b, n } of pairs.slice(0, 4)) {
    const listA = a.uniformsList, listB = b.uniformsList
    const varying = (list, mine, other) => list.filter((e) => mine.uniforms[e.id] !== other.uniforms[e.id])
    const vA = varying(listA, a, b), vB = varying(listB, b, a)
    const sA = listA.filter(isSampler), sB = listB.filter(isSampler)
    r.state.useProgram(prog.program)
    const time = (la, ua, lb, ub, reps = 400) => {
      const t0 = performance.now()
      for (let i = 0; i < reps; i++) {
        textures.resetTextureUnits(); Ctor.upload(gl, la, ua, textures)
        textures.resetTextureUnits(); Ctor.upload(gl, lb, ub, textures)
      }
      return (1000 * (performance.now() - t0)) / (2 * reps)
    }
    time(listA, a.uniforms, listB, b.uniforms, 50)
    const full = time(listA, a.uniforms, listB, b.uniforms)
    const vary = time(vA, a.uniforms, vB, b.uniforms)
    const samp = time(sA, a.uniforms, sB, b.uniforms)
    rows.push(`program with ${n} mats: list ${listA.length} entries (${sA.length} samplers), varying ${vA.length}: full ${full.toFixed(2)} us, varying-only ${vary.toFixed(2)} us, samplers-only ${samp.toFixed(2)} us`)
  }
  r.resetState()
  window.__ub = rows.join('\n')
})()
'started'
