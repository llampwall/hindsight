// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * threeInternals.ts: three r170's WebGLRenderer keeps its parts in closure variables, and our draw path
 * (src/features/match-replay/scene3d/flatDraw3d.ts) needs a few of them. This build-time patch adds one
 * accessor object, `renderer.__it3dInternals`; nothing else in three changes. Listed in
 * third_party/README.md. A three upgrade that moves the anchor fails the build here, rather than turning
 * the path off unseen. The dev server pre-bundles three without it: three then draws everything.
 */
const FILE = /[\\/]three[\\/]build[\\/]three\.module\.js$/
const ANCHOR = '\t\tinitGLContext();\n\n\t\t// xr\n'
const PATCH = `\t\tinitGLContext();

\t\t// it3d (web/threeInternals.ts): what our own draw path reads.
\t\tthis.__it3dInternals = {
\t\t\tget renderState() { return currentRenderState; },
\t\t\tget textures() { return textures; },
\t\t\tget materials() { return materials; },
\t\t\tget clipping() { return clipping; },
\t\t\tget clippingEnabled() { return _clippingEnabled; },
\t\t\tget envMaps() { return cubeuvmaps; },
\t\t\tget cubeMaps() { return cubemaps; },
\t\t\tforget() { _currentMaterialId = - 1; _currentCamera = null; },
\t\t\tunwind() { const left = renderStateStack.length; renderStateStack.length = 0; renderListStack.length = 0; currentRenderState = null; currentRenderList = null; return left; },
\t\t};

\t\t// xr
`

export function patchThree(code: string): string {
  const parts = code.replace(/\r\n/g, '\n').split(ANCHOR)
  if (parts.length !== 2) throw new Error('threeInternals: the WebGLRenderer anchor is not in three.module.js exactly once (three upgraded?)')
  return parts.join(PATCH)
}

export function threeInternals() {
  return {
    name: 'it3d-three-internals',
    enforce: 'pre' as const,
    transform(code: string, id: string) {
      return FILE.test(id.split('?')[0]) ? { code: patchThree(code), map: null } : null
    },
  }
}
