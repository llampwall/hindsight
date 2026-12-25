// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * threeInternals.ts: three r170's WebGLRenderer keeps its parts in closure variables, and our draw path
 * (src/features/match-replay/scene3d/flatDraw3d.ts) needs a few of them. This build-time patch adds one
 * accessor object, `renderer.__it3dInternals`, and declares in three's constructors every field that three or
 * we put on an object later (`FIELDS`). Listed in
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

/**
 * An object's fields in the order they were added are its layout, and a line of code that has met more than four layouts
 * looks every field up in a table from then on. Marks and hooks put on some objects and not on others, in whatever order,
 * gave plain meshes alone 38 layouts: a fifth of the draw thread went into those lookups (docs/FRAME-RATE.md, section 17).
 * Declared here, all objects of a class have one. A new mark on three's objects goes into this list.
 */
const symbols = (...names: string[]) => names.map((n) => `this[ Symbol.for( '${n}' ) ] = undefined;`)
const itself = (...names: string[]) => names.map((n) => `this.${n} = this.${n};`)
const empty = (...names: string[]) => names.map((n) => `this.${n} = undefined;`)
const lines = (l: string[]) => l.map((s) => `\t\t${s}\n`).join('')
const FIELDS: [anchor: string, patch: string][] = [
  ['\t\tthis.animations = [];\n\n\t\tthis.userData = {};\n', lines([
    ...empty('_listeners', 'customDepthMaterial', 'customDistanceMaterial'), ...itself('onBeforeRender', 'onAfterRender', 'onBeforeShadow', 'onAfterShadow', 'raycast'),
    ...symbols('it3dWalkReached', 'it3dRigRefreshed', 'it3dBareBone', 'afterAoMoved', 'flatDraws'),
  ])],
  ['\t\tthis.bindMatrixInverse = new Matrix4();\n', lines(empty('skeleton'))],
  ['\t\tthis.drawRange = { start: 0, count: Infinity };\n\n\t\tthis.userData = {};\n', lines([...empty('_listeners', 'boundsTree', '_maxInstanceCount'), ...symbols('flatDrawGeometry')])],
  ['\t\tthis._alphaTest = 0;\n', lines([...empty('_listeners', 'defaultAttributeValues'), ...itself('onBeforeCompile', 'customProgramCacheKey'), ...symbols('flatDrawStill')])],
  ['\t\tthis.version = 0;\n\t\tthis.onUpdate = null;\n', lines([...empty('_listeners'), ...symbols('flatDrawTexture', 'flatDrawPinned')])],
]
/** Three's own two stand-in meshes are made before anyone gives `Mesh` another `raycast` (mapModel.ts does): they ask the class, not the field above. */
const SWAPS: [from: string, to: string][] = [
  ['_mesh$1.raycast( raycaster', 'Mesh.prototype.raycast.call( _mesh$1, raycaster'],
  ['_mesh.raycast( raycaster', 'Mesh.prototype.raycast.call( _mesh, raycaster'],
  ['delete geometry._maxInstanceCount;', 'geometry._maxInstanceCount = undefined;'],
]

export function patchThree(code: string, fields = true): string {
  let out = code.replace(/\r\n/g, '\n')
  const swap = (from: string, to: string) => {
    const parts = out.split(from)
    if (parts.length !== 2) throw new Error(`threeInternals: ${JSON.stringify(from)} is not in three.module.js exactly once (three upgraded?)`)
    out = parts.join(to)
  }
  swap(ANCHOR, PATCH)
  if (fields) for (const [anchor, patch] of FIELDS) swap(anchor, anchor + patch)
  for (const [from, to] of SWAPS) swap(from, to)
  return out
}

/** `fields` off: without the declared fields, for the drawing bench to time what they save. */
export function threeInternals(fields = true) {
  return {
    name: 'it3d-three-internals',
    enforce: 'pre' as const,
    transform(code: string, id: string) {
      return FILE.test(id.split('?')[0]) ? { code: patchThree(code, fields), map: null } : null
    },
  }
}
