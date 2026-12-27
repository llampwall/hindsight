// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// Three adds its material label after onBeforeCompile. Change only the final source sent
// to the driver, leaving Three's program keys, material names and JS diagnostics intact.
// Keep the line break for compiler diagnostics. If the token occurs again, even in a
// conditional or another definition, leave the shader alone.
function withoutName(source: string): string {
  const first = source.indexOf('SHADER_NAME')
  if (first < 0 || source.indexOf('SHADER_NAME', first + 1) >= 0) return source
  return source.replace(/^#define SHADER_NAME[ \t]+[^\r\n\\]*$/m, '')
}

// The atlas splice replaces every dimension read with a tile lookup. Three still
// prefixes the fragment with map-specific numbers. Keep them all on a partial splice.
function withoutAtlasDimensions(source: string): string {
  if (!source.includes('#define PROBE_SLOTS ') || !source.includes('uniform vec4 uProbeTiles[')) return source
  const stripped = source.replace(/^#define CUBEUV_(?:TEXEL_WIDTH|TEXEL_HEIGHT|MAX_MIP)[ \t]+[0-9.eE+-]+$/gm, '')
  return /\bCUBEUV_(?:TEXEL_WIDTH|TEXEL_HEIGHT|MAX_MIP)\b/.test(stripped) ? source : stripped
}

const installed = new WeakSet<WebGL2RenderingContext>()

/** Read switches at submission. A new session is needed to retest already linked programs. */
export function installShaderSource(gl: WebGL2RenderingContext): void {
  if (installed.has(gl)) return
  installed.add(gl)
  const submit = gl.shaderSource.bind(gl)
  gl.shaderSource = (shader, source) => {
    const flags = typeof window === 'undefined' ? undefined : window.__it3dPerfToggles
    if (flags?.omitShaderName === true) source = withoutName(source)
    if (flags?.omitAtlasCubeUV === true) source = withoutAtlasDimensions(source)
    submit(shader, source)
  }
}
