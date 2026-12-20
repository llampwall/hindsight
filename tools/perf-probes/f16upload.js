// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// Scratch probe (docs/FRAME-RATE.md Round 5 step 1): the scope light layer's readback against a direct
// half-float upload. Paints a scope-like additive layer (strokes, a radial glow, a gradient fill, 'lighter')
// into canvases like `reticleScreens.ts` `layerOf` makes (float16 and 8-bit, willReadFrequently on and
// off), then per canvas: getImageData time (as the paint reads it), texImage2D time into an RGBA16F
// HALF_FLOAT texture on its own WebGL2 context (main-thread time, and with a finish), and the fidelity of
// that upload: the texture drawn into an RGBA32F target and read back, against getImageData's float values
// (both unpremultiplied and premultiplied upload). Result in window.__f16 (JSON string).
// node tools/theater.mjs eval "$(Get-Content -Raw tools/perf-probes/f16upload.js)"; then eval window.__f16
window.__f16 = 'running'
;(() => {
  const W = 900, H = 620, REPS = 8
  const out = { size: [W, H], rows: [] }
  const paint = (g) => {
    g.clearRect(0, 0, W, H)
    g.globalCompositeOperation = 'lighter'
    const rg = g.createRadialGradient(W / 2, H / 2, 10, W / 2, H / 2, 300)
    rg.addColorStop(0, 'rgba(255,120,80,0.9)')
    rg.addColorStop(1, 'rgba(255,120,80,0)')
    g.fillStyle = rg
    g.fillRect(0, 0, W, H)
    g.lineWidth = 3
    for (let i = 0; i < 40; i++) {
      g.strokeStyle = `rgba(${(i * 37) % 255},200,${(i * 91) % 255},${0.2 + (i % 5) * 0.15})`
      g.beginPath(); g.moveTo(20 + i * 20, 30); g.lineTo(W - 20 - i * 7, H - 30); g.stroke()
    }
    const lg = g.createLinearGradient(0, 0, W, 0)
    lg.addColorStop(0, 'rgba(40,255,255,0.05)')
    lg.addColorStop(1, 'rgba(40,255,255,0.6)')
    g.fillStyle = lg
    g.fillRect(100, 200, W - 200, 120)
    g.globalCompositeOperation = 'source-over'
  }
  const gc = document.createElement('canvas')
  gc.width = W; gc.height = H
  const gl = gc.getContext('webgl2', { premultipliedAlpha: false })
  if (!gl) { window.__f16 = JSON.stringify({ error: 'no webgl2' }); return }
  const floatTarget = gl.getExtension('EXT_color_buffer_float')
  const vs = '#version 300 es\nin vec2 p; out vec2 uv; void main(){ uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }'
  const fs = '#version 300 es\nprecision highp float; uniform sampler2D t; in vec2 uv; out vec4 o; void main(){ o = texelFetch(t, ivec2(gl_FragCoord.xy), 0); }'
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s }
  const prog = gl.createProgram()
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(prog)
  const buf = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, buf)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  const loc = gl.getAttribLocation(prog, 'p')
  gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)
  const tex = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, tex)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  const rt = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, rt)
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, W, H)
  const fb = gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, rt, 0)
  out.floatTarget = !!floatTarget && gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE
  const med = (xs) => { const s = [...xs].sort((a, b) => a - b); return Math.round(s[s.length >> 1] * 1000) / 1000 }
  for (const f16 of [true, false]) {
    for (const wrf of [true, false]) {
      const c = document.createElement('canvas')
      c.width = W; c.height = H
      const g = c.getContext('2d', { willReadFrequently: wrf, ...(f16 ? { colorType: 'float16' } : {}) })
      const isF16 = g.getContextAttributes().colorType === 'float16'
      const row = { f16Asked: f16, f16: isF16, willReadFrequently: wrf, readMs: [], uploadMs: [], uploadFinishMs: [] }
      let ref = null
      for (let i = 0; i < REPS; i++) {
        paint(g)
        const t0 = performance.now()
        const d = isF16 ? g.getImageData(0, 0, W, H, { pixelFormat: 'rgba-float16' }).data : g.getImageData(0, 0, W, H).data
        row.readMs.push(performance.now() - t0)
        ref = d
        paint(g)
        gl.bindTexture(gl.TEXTURE_2D, tex)
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
        const t1 = performance.now()
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, c)
        row.uploadMs.push(performance.now() - t1)
        gl.finish()
        row.uploadFinishMs.push(performance.now() - t1)
      }
      row.readMs = med(row.readMs); row.uploadMs = med(row.uploadMs); row.uploadFinishMs = med(row.uploadFinishMs)
      // Fidelity: draw the unpremultiplied upload into the float target and compare with getImageData.
      if (out.floatTarget && ref) {
        const scale = isF16 ? 1 : 255
        for (const premul of [false, true]) {
          paint(g)
          gl.bindTexture(gl.TEXTURE_2D, tex)
          gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premul)
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, c)
          gl.bindFramebuffer(gl.FRAMEBUFFER, fb)
          gl.viewport(0, 0, W, H)
          gl.useProgram(prog)
          gl.drawArrays(gl.TRIANGLES, 0, 3)
          const px = new Float32Array(W * H * 4)
          gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, px)
          let maxD = 0, sumD = 0, n = 0, maxA = 0
          for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
              const i = (y * W + x) * 4
              const j = ((H - 1 - y) * W + x) * 4 // the upload is not flipped: texture row 0 is the canvas's top
              const jj = (y * W + x) * 4
              const a = ref[jj + 3] / scale
              for (let k = 0; k < 4; k++) {
                let want = ref[jj + k] / scale
                if (premul && k < 3) want *= a
                const got = px[i + k]
                const dd = Math.abs(got - want)
                if (dd > maxD) maxD = dd
                sumD += dd; n++
              }
              maxA = Math.max(maxA, a)
              void j
            }
          }
          row[premul ? 'premul' : 'straight'] = { maxAbs: Math.round(maxD * 1e5) / 1e5, meanAbs: Math.round((sumD / n) * 1e6) / 1e6, maxAlpha: maxA }
        }
      }
      out.rows.push(row)
    }
  }
  out.glError = gl.getError()
  gl.getExtension('WEBGL_lose_context')?.loseContext()
  window.__f16 = JSON.stringify(out)
})()
'started'
