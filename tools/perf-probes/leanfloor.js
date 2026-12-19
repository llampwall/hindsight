// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// Scratch: the floor of a lean WebGL2 draw on this browser. Builds 4 small programs, 1 VAO with a tiny
// index buffer, 8 small textures, 1 UBO, on the app's own context, then times N "draws" that each issue
// what a retained renderer would: switch program every 4th draw, bind the VAO, bind 8 textures, bind a
// UBO range, set 3 mat4 uniforms, drawElements of 3 indices into an offscreen 1x1 target. Restores the
// context's bindings after (three's state is reset by the caller: renderer.resetState()).
(() => {
  const r = window.__it3dView.renderer
  const gl = r.getContext()
  const vs = `#version 300 es
  layout(std140) uniform B { vec4 k[16]; };
  uniform mat4 uA; uniform mat4 uB; uniform mat4 uC;
  in vec3 p; void main(){ gl_Position = uA * uB * uC * vec4(p, 1.0) + k[0]; }`
  const fs = (n) => `#version 300 es
  precision highp float; ${Array.from({ length: 8 }, (_, i) => `uniform sampler2D t${i};`).join('')}
  out vec4 o; void main(){ o = vec4(${n}.0) ${Array.from({ length: 8 }, (_, i) => `+ texture(t${i}, vec2(0.5))`).join('')}; }`
  const mk = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s }
  const progs = [0, 1, 2, 3].map((n) => {
    const p = gl.createProgram()
    gl.attachShader(p, mk(gl.VERTEX_SHADER, vs)); gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs(n)))
    gl.bindAttribLocation(p, 0, 'p'); gl.linkProgram(p)
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p))
    gl.useProgram(p)
    for (let i = 0; i < 8; i++) gl.uniform1i(gl.getUniformLocation(p, `t${i}`), i)
    gl.uniformBlockBinding(p, gl.getUniformBlockIndex(p, 'B'), 22)
    return { p, a: gl.getUniformLocation(p, 'uA'), b: gl.getUniformLocation(p, 'uB'), c: gl.getUniformLocation(p, 'uC') }
  })
  const vao = gl.createVertexArray(); gl.bindVertexArray(vao)
  const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0)
  const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2]), gl.STATIC_DRAW)
  gl.bindVertexArray(null)
  const texs = Array.from({ length: 16 }, () => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([10, 20, 30, 255])); return t })
  const ubo = gl.createBuffer(); gl.bindBuffer(gl.UNIFORM_BUFFER, ubo); gl.bufferData(gl.UNIFORM_BUFFER, 256 * 1024, gl.DYNAMIC_DRAW)
  const fb = gl.createFramebuffer(); const ct = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, ct); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, ct, 0)
  gl.viewport(0, 0, 1, 1); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.SCISSOR_TEST)
  const m = new Float32Array(16); m[0] = m[5] = m[10] = m[15] = 1
  const run = (n) => {
    const t0 = performance.now()
    for (let i = 0; i < n; i++) {
      const pr = progs[(i >> 2) & 3]
      if ((i & 3) === 0) gl.useProgram(pr.p)
      gl.bindVertexArray(vao)
      for (let u = 0; u < 8; u++) { gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(gl.TEXTURE_2D, texs[(i + u) & 15]) }
      gl.bindBufferRange(gl.UNIFORM_BUFFER, 22, ubo, (i & 255) * 256, 256)
      m[12] = i * 1e-6
      gl.uniformMatrix4fv(pr.a, false, m); gl.uniformMatrix4fv(pr.b, false, m); gl.uniformMatrix4fv(pr.c, false, m)
      gl.drawElements(gl.TRIANGLES, 3, gl.UNSIGNED_SHORT, 0)
    }
    gl.flush()
    return performance.now() - t0
  }
  run(200) // warm
  const res = []
  for (const n of [700, 700, 700, 3000]) res.push(`${n} draws: ${run(n).toFixed(2)} ms (${(1000 * run(n) / n).toFixed(2)} us/draw)`)
  // clean up and hand the context back to three
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.bindVertexArray(null); gl.useProgram(null)
  for (const p of progs) gl.deleteProgram(p.p)
  for (const t of texs) gl.deleteTexture(t)
  gl.deleteTexture(ct); gl.deleteFramebuffer(fb); gl.deleteBuffer(vb); gl.deleteBuffer(ib); gl.deleteBuffer(ubo); gl.deleteVertexArray(vao)
  r.resetState()
  return res.join('\n')
})()
