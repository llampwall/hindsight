// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * arrayUniformCache3d.ts — a uniform array is sent to a program only when its content differs from
 * what that program last received.
 *
 * three re-uploads every uniform of a material each time the draw's material changes, and keeps a
 * "same value as last time" check only for single values (`SingleUniform`'s cache), never for arrays
 * (`PureArrayUniform`, which flattens and sends the whole array on every call). The shared tables (the
 * probe atlas's `uProbeTiles` / `uProbeParams` / `uProbePlaces` / `uProbeSpots`, the baked regions'
 * `uBaked`, the hero lights, the rig paint) are drawn by every map, rig and weapon material, so on
 * Live Fire the main thread sent about 245,000 floats a frame through 2,650 uniform calls (136 times
 * each probe table, 166 times `uBaked`) for values that change a few times a match
 * (2026-12-05, counted by wrapping the GL uniform calls in Jordan's app: `upload` was 18% of the main
 * thread).
 *
 * A GL program keeps its uniform values between draws, so each program's array uniform gets the
 * check three gives single values: compare the value with a copy of the last one sent to this
 * program, element by element, and skip the upload (and its flatten) when nothing changed. The copy
 * is per program, so two materials sharing a program with different arrays still upload on each
 * switch. Any value shape the check does not read (a sampler array, an unknown object) uploads as before.
 * The probe atlas's tables are registered values (`trackArrayValue` / `touchArrayValue`): checked by
 * identity and version instead of element by element.
 */
import type * as THREE from 'three'

interface UniformEntry {
  id: string | number
  size?: number
  type?: number
  seq?: UniformEntry[]
  setValue?: (gl: WebGL2RenderingContext, v: unknown, textures?: unknown) => void
}

/** Floats per element of the GL uniform types the check reads; other types are left to three. */
const WIDTH: Record<number, number> = {
  0x1406: 1, // FLOAT
  0x8b50: 2, // FLOAT_VEC2
  0x8b51: 3, // FLOAT_VEC3
  0x8b52: 4, // FLOAT_VEC4
  0x8b5b: 9, // FLOAT_MAT3
  0x8b5c: 16, // FLOAT_MAT4
}

interface VecLike { x?: number; y?: number; z?: number; w?: number; r?: number; g?: number; b?: number; elements?: ArrayLike<number> }

/**
 * sameAndStore compares `v` (the uniform's value: a flat number array, or an array of vectors,
 * colors or matrices) with `cache` over `size` elements of `width` floats, writing `v` into the
 * cache. Returns true when every float matched (nothing to upload), false when any differed or the
 * shape is one it does not read (`null` cache contents are then unreliable: the caller marks it stale).
 */
export function sameAndStore(cache: Float64Array, v: unknown, width: number, size: number): boolean | null {
  if (v === null || typeof v !== 'object' || typeof (v as ArrayLike<unknown>).length !== 'number') return null
  const arr = v as ArrayLike<unknown>
  const n = width * size
  let same = true
  if (arr.length === 0) return null
  if (typeof arr[0] === 'number') {
    // A flat array: three sends it as is (its own length), so compare that many floats.
    const flat = arr as ArrayLike<number>
    if (flat.length > n) return null
    for (let i = 0; i < flat.length; i++) {
      const f = flat[i]
      if (cache[i] !== f) { same = false; cache[i] = f }
    }
    return same
  }
  if (arr.length < size) return null
  for (let e = 0; e < size; e++) {
    const o = arr[e] as VecLike | null
    if (o === null || typeof o !== 'object') return null
    const base = e * width
    if (width >= 9) {
      const el = o.elements
      if (!el || el.length < width) return null
      for (let k = 0; k < width; k++) {
        const f = el[k]
        if (cache[base + k] !== f) { same = false; cache[base + k] = f }
      }
      continue
    }
    const isColor = o.x === undefined && o.r !== undefined
    const a = isColor ? o.r : o.x
    if (typeof a !== 'number') return null
    if (cache[base] !== a) { same = false; cache[base] = a }
    if (width >= 2) {
      const b = isColor ? o.g : o.y
      if (typeof b !== 'number') return null
      if (cache[base + 1] !== b) { same = false; cache[base + 1] = b }
    }
    if (width >= 3) {
      const c = isColor ? o.b : o.z
      if (typeof c !== 'number') return null
      if (cache[base + 2] !== c) { same = false; cache[base + 2] = c }
    }
    if (width === 4) {
      const d = o.w
      if (typeof d !== 'number') return null
      if (cache[base + 3] !== d) { same = false; cache[base + 3] = d }
    }
  }
  return same
}

/**
 * The big shared tables skip even the comparison: their owner registers the value object
 * (`trackArrayValue`) and bumps its version on every write (`touchArrayValue`), so a program checks
 * identity and version, O(1), instead of hundreds of floats on every draw (the element check on the
 * four probe tables cost about 1 ms a frame on Aquarius's busiest window).
 */
const versions = new WeakMap<object, number>()

/** trackArrayValue registers `value` (a shared array uniform's value object) for the O(1) check. */
export function trackArrayValue<T extends object>(value: T): T {
  if (!versions.has(value)) versions.set(value, 0)
  return value
}

/** touchArrayValue: a registered value's content (or length) changed; every program uploads it again. */
export function touchArrayValue(value: object): void {
  const v = versions.get(value)
  if (v !== undefined) versions.set(value, v + 1)
}

const wrapped = new WeakSet<object>()

/**
 * wrapArrayUniform gives one program's array uniform the per-program check: identity and version
 * for a registered value, element by element otherwise. Exported for the tests. A uniform of a type
 * the check does not read is left alone.
 */
export function wrapArrayUniform(u: UniformEntry): void {
  if (wrapped.has(u) || typeof u.setValue !== 'function' || typeof u.size !== 'number' || u.size < 2) return
  const width = u.type !== undefined ? WIDTH[u.type] : undefined
  if (width === undefined) return
  wrapped.add(u)
  const upload = u.setValue
  const size = u.size
  // Float64: the values are JS numbers (1 / atlasWidth, 9.64); a float32 copy would round them and
  // never compare equal again, so every draw would still upload.
  const cache = new Float64Array(width * size)
  // The program's state is known only after an upload through the same path: each path's upload
  // makes the other path's memory stale.
  let contentValid = false
  let lastTracked: object | null = null
  let lastVersion = -1
  u.setValue = function (gl, v, textures) {
    const version = v !== null && typeof v === 'object' ? versions.get(v) : undefined
    if (version !== undefined) {
      if (v === lastTracked && version === lastVersion) return
      lastTracked = v as object
      lastVersion = version
      contentValid = false
      upload.call(this, gl, v, textures)
      return
    }
    const same = sameAndStore(cache, v, width, size)
    if (same === true && contentValid) return
    contentValid = same !== null
    lastTracked = null
    upload.call(this, gl, v, textures)
  }
}

function wrapSeq(seq: readonly UniformEntry[]): void {
  for (const u of seq) {
    if (u.seq) wrapSeq(u.seq)
    else wrapArrayUniform(u)
  }
}

interface ProgramLike {
  getUniforms(): { seq: UniformEntry[] }
}

const seenPrograms = new WeakSet<object>()
let lastCount = -1
let framesSinceScan = 0

/**
 * coverArrayUniforms wraps the array uniforms of every program the renderer has not shown here yet.
 * Called once per frame before the draws: it scans only when the program list changed length (and
 * every 120 frames, for a swap that kept the length). A program's draws before its scan upload as
 * three always did.
 */
export function coverArrayUniforms(renderer: THREE.WebGLRenderer): void {
  const programs = renderer.info?.programs as unknown as ProgramLike[] | null | undefined
  if (!programs) return
  framesSinceScan++
  if (programs.length === lastCount && framesSinceScan < 120) return
  lastCount = programs.length
  framesSinceScan = 0
  for (const p of programs) {
    if (seenPrograms.has(p)) continue
    seenPrograms.add(p)
    wrapSeq(p.getUniforms().seq)
  }
}
