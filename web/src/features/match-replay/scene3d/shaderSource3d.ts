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

const installed = new WeakSet<WebGL2RenderingContext>()

/** Read switches at submission. A new session is needed to retest already linked programs. */
export function installShaderSource(gl: WebGL2RenderingContext): void {
  if (installed.has(gl)) return
  installed.add(gl)
  const submit = gl.shaderSource.bind(gl)
  gl.shaderSource = (shader, source) => {
    const flags = typeof window === 'undefined' ? undefined : window.__it3dPerfToggles
    if (flags?.omitShaderName === true) source = withoutName(source)
    submit(shader, source)
  }
}
