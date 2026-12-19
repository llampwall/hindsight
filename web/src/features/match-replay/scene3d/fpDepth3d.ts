// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'

/**
 * The game's first-person depth squish (Library `oddball-fp-depth.md` 1.1, CONFIRMED): the
 * first-person view's projection has its depth row rewritten to `z' = 0.85 z + 0.15 w`, in the game's
 * reversed Z (1 at the near plane, 0 at the far one), so a first-person depth `d' = 0.85 d + 0.15`
 * is never below 0.15 and draws over every world surface farther than near / 0.15.
 *
 * This viewer's depth is three's standard WebGL convention (`sessionRenderer3d.ts:47`: a plain
 * `WebGLRenderer`, no `logarithmicDepthBuffer`, no `reverseDepthBuffer`): NDC z in [-1, 1], -1 at the
 * near plane, window depth `(z / w + 1) / 2`. The same rule there, with `s = 1 - d` the standard
 * window depth: `s' = 1 - (0.85 (1 - s) + 0.15) = 0.85 s`, near stays at 0, far lands at 0.85, the
 * last 15% of the range (beyond near / 0.15) is left to the world. In clip space:
 * `z' / w = 2 (0.85 (z / w + 1) / 2) - 1`, so `z' = 0.85 z - 0.15 w`.
 */
export const FP_DEPTH_SCALE = 0.85
export const FP_DEPTH_BIAS = 0.15

/** fpWindowDepth: a standard window depth (0 near, 1 far) squished as the game's first-person view's. */
export function fpWindowDepth(depth: number): number {
  return FP_DEPTH_SCALE * depth
}

/** fpClipZ: clip-space `z` of a first-person vertex in three's convention, from its unsquished `z` and `w`. */
export function fpClipZ(z: number, w: number): number {
  return FP_DEPTH_SCALE * z - FP_DEPTH_BIAS * w
}

/** The define a first-person rig material carries; its program squishes the clip depth. */
export const FP_SQUISH_DEFINE = 'FIRST_PERSON_SQUISH'

/** The vertex statement, after `gl_Position` is final. */
export const FP_SQUISH_VERTEX = /* glsl */ `
#ifdef ${FP_SQUISH_DEFINE}
gl_Position.z = ${FP_DEPTH_SCALE.toFixed(2)} * gl_Position.z - ${FP_DEPTH_BIAS.toFixed(2)} * gl_Position.w;
#endif`

/** The userData key marking a subtree as the first-person view (the holder, each rig root). */
export const FP_SQUISH_MARK = 'firstPersonSquish'

/**
 * The userData key marking a subtree hung on a first-person rig that keeps its own materials (a held
 * gadget, `HeldGadget`): the rig's paint (`rigPaint3d`: baked, painted and energy copies of every
 * mesh under the rig root) leaves it alone. Swapped for the rig's baked copies, the gadget drew with
 * materials its owner neither squished nor fades (e67b8f52, 2026-12-18: the camo module hidden by
 * the hand it sits in).
 */
export const FP_OWN_MATERIALS_MARK = 'firstPersonOwnMaterials'

/** ownMaterialsUnder: is `object` inside a subtree marked `FP_OWN_MATERIALS_MARK` (`object` itself included)? */
export function ownMaterialsUnder(object: THREE.Object3D): boolean {
  for (let o: THREE.Object3D | null = object; o; o = o.parent) if (o.userData[FP_OWN_MATERIALS_MARK]) return true
  return false
}

let installed = false

/**
 * installFirstPersonSquish appends the squish to three's `project_vertex` chunk (once, before any
 * program is compiled: `sessionRenderer3d`, as `installEmissionMarks`). It is behind
 * `FIRST_PERSON_SQUISH`, so only a material carrying that define (a first-person rig's) changes;
 * the define is part of the program key, so the same mesh in third person (its own materials,
 * without the define) keeps its own program.
 */
export function installFirstPersonSquish(): void {
  if (installed) return
  installed = true
  const chunks = THREE.ShaderChunk as unknown as Record<string, string>
  if (!chunks.project_vertex?.includes('gl_Position')) {
    console.error("3D replay: three's project_vertex has no gl_Position; the first-person rig is not squished in depth")
    return
  }
  if (!chunks.project_vertex.includes(FP_SQUISH_DEFINE)) chunks.project_vertex = `${chunks.project_vertex}${FP_SQUISH_VERTEX}`
}

/** squishVertexSource: a custom vertex shader without `project_vertex`, with the squish at the end of `main`. */
export function squishVertexSource(source: string): string {
  if (source.includes(FP_SQUISH_DEFINE) || source.includes('<project_vertex>')) return source
  const end = source.lastIndexOf('}')
  if (end < 0) return source
  return `${source.slice(0, end)}${FP_SQUISH_VERTEX}\n${source.slice(end)}`
}

/**
 * squishMaterial gives `material` the first-person depth: the define (and, for a custom shader that
 * does not include `project_vertex`, the statement in its own source). True when it changed it (its
 * program is then rebuilt at its next compile).
 */
export function squishMaterial(material: THREE.Material): boolean {
  const withDefines = material as THREE.Material & { defines?: Record<string, unknown> }
  if (withDefines.defines && FP_SQUISH_DEFINE in withDefines.defines) return false
  withDefines.defines = { ...(withDefines.defines ?? {}), [FP_SQUISH_DEFINE]: '' }
  if (material instanceof THREE.ShaderMaterial) material.vertexShader = squishVertexSource(material.vertexShader)
  material.needsUpdate = true
  return true
}

/** isFirstPersonView: whether `object` or one of its ancestors is marked as the first-person view. */
export function isFirstPersonView(object: THREE.Object3D): boolean {
  let o: THREE.Object3D | null = object
  while (o) {
    if (o.userData[FP_SQUISH_MARK]) return true
    o = o.parent
  }
  return false
}

/**
 * squishFirstPersonIn gives every material drawn inside a marked first-person subtree of `root`
 * (`FP_SQUISH_MARK`) the squish, and leaves everything else alone. Every compile door calls it
 * before compiling (the warm-up, `compileLate`, `compileIfCached`, `compileCloaked`), so a rig
 * material (an original, a paint or baked copy, a charm, a gadget, the held skull) has the define
 * when its program is first built: never a variant switched on at its first draw. Answers how many
 * materials it changed.
 */
export function squishFirstPersonIn(root: THREE.Object3D): number {
  let changed = 0
  const walk = (o: THREE.Object3D, inside: boolean) => {
    const here = inside || !!o.userData[FP_SQUISH_MARK]
    if (here) {
      const material = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined
      if (material) for (const m of Array.isArray(material) ? material : [material]) if (squishMaterial(m)) changed++
    }
    for (const child of o.children) walk(child, here)
  }
  walk(root, isFirstPersonView(root))
  return changed
}
