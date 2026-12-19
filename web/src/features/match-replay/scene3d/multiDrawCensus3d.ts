// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * multiDrawCensus3d.ts — one frame's multi-draw submissions, counted (docs/FRAME-RATE.md, Round 1).
 *
 * The instanced map batches (`plantBatch3d`, `layerBatch3d`: three r170 BatchedMesh) submit one
 * `multiDrawElementsWEBGL` call per batch per pass, with one entry per placed instance; `mapCull3d`
 * writes count 0 for the hidden ones and keeps the list's length. One call is one GL call to every
 * census we had (`glcount.js` wrapped `WebGL2RenderingContext.prototype` only, and the extension's
 * methods live on the extension object), while ANGLE's D3D11 backend is believed to loop over the
 * entries (INFERRED from upstream; this census does not see inside ANGLE). Without the extension,
 * three itself loops in JavaScript, one `drawElements` per entry.
 *
 * Per call it records the pass, the batch, the entries, the nonzero entries, the instances drawn, and
 * how far grouping could cut the entries:
 *  - `runs`: maximal runs of consecutive nonzero entries with the same start and count (the same
 *    geometry and level), skipping the zero entries between them: what an instanced draw per run
 *    in the list's own order would submit;
 *  - `runsConsecutiveIds`: the same, but a run also breaks where the next entry's instance id
 *    (three's indirect map, draw k to instance) is not the previous one's plus one: what a run
 *    addressed by a base id plus `gl_InstanceID` would submit with no new lookup table;
 *  - `ranges`: the distinct (start, count) pairs among the nonzero entries: the floor if the list
 *    could be reordered freely.
 * And the call's own main-thread time.
 *
 * Off by default: `window.__it3dMultiDrawCensus = true` arms the next rendered frame (the render
 * loop's one check), the result lands on `window.__it3dMultiDrawCensusResult`, the flag resets.
 * Nothing is wrapped otherwise. The census never changes what is drawn: the original call runs with
 * the same arguments, the wrapper only reads them.
 */
import type * as THREE from 'three'

/** One multi-draw call as the census saw it. */
export interface MultiDrawCallRecord {
  pass: string
  batch: string
  /** 'multi' (`multiDrawElementsWEBGL`), 'multiInstanced', or 'fallback' (three's JavaScript loop, no extension). */
  path: 'multi' | 'multiInstanced' | 'fallback'
  entries: number
  nonzero: number
  /** Indices drawn: the sum of the nonzero entries' counts (times their instances on the instanced path). */
  indices: number
  runs: number
  /** Null where the batch's indirect map could not be read. */
  runsConsecutiveIds: number | null
  ranges: number
  /** The call's own time, ms. */
  ms: number
}

/** entryRuns: the census's arithmetic for one call, pure (see the header). `ids` may be null. */
export function entryRuns(starts: ArrayLike<number>, counts: ArrayLike<number>, drawCount: number, ids: ArrayLike<number> | null): { nonzero: number; indices: number; runs: number; runsConsecutiveIds: number | null; ranges: number } {
  let nonzero = 0
  let indices = 0
  let runs = 0
  let idRuns = 0
  let prevStart = -1
  let prevCount = -1
  let prevId = -2
  const ranges = new Set<string>()
  for (let k = 0; k < drawCount; k++) {
    const c = counts[k]
    if (c <= 0) continue
    const s = starts[k]
    nonzero++
    indices += c
    ranges.add(`${s}:${c}`)
    const same = s === prevStart && c === prevCount
    if (!same) runs++
    const id = ids ? ids[k] : -1
    if (!same || id !== prevId + 1) idRuns++
    prevStart = s
    prevCount = c
    prevId = id
  }
  return { nonzero, indices, runs, runsConsecutiveIds: ids ? idRuns : null, ranges: ranges.size }
}

/** One (pass, batch) row of the result: the calls summed. */
export interface MultiDrawRow {
  pass: string
  batch: string
  path: string
  calls: number
  entries: number
  nonzero: number
  indices: number
  runs: number
  runsConsecutiveIds: number | null
  ranges: number
  ms: number
}

/** The census's result (`window.__it3dMultiDrawCensusResult`). */
export interface MultiDrawCensusResult {
  /** Whether `WEBGL_multi_draw` is available to three (null when it could not be asked). */
  extension: boolean | null
  /** Whether the exposure meter drew on the census frame (its scene draws the batches from three's full list). */
  metered: boolean | null
  calls: number
  entries: number
  nonzero: number
  runs: number
  runsConsecutiveIds: number
  ranges: number
  ms: number
  /** Per pass: the same totals. */
  passes: { pass: string; calls: number; entries: number; nonzero: number; runs: number; runsConsecutiveIds: number; ranges: number; ms: number }[]
  /** Per (pass, batch), most entries first. */
  rows: MultiDrawRow[]
}

/** summarizeMultiDraw: the result from the frame's call records, pure. */
export function summarizeMultiDraw(records: readonly MultiDrawCallRecord[], extension: boolean | null, metered: boolean | null): MultiDrawCensusResult {
  const rows = new Map<string, MultiDrawRow>()
  const passes = new Map<string, MultiDrawCensusResult['passes'][number]>()
  const total = { calls: 0, entries: 0, nonzero: 0, runs: 0, runsConsecutiveIds: 0, ranges: 0, ms: 0 }
  for (const r of records) {
    const key = `${r.pass}|${r.batch}|${r.path}`
    let row = rows.get(key)
    if (!row) rows.set(key, (row = { pass: r.pass, batch: r.batch, path: r.path, calls: 0, entries: 0, nonzero: 0, indices: 0, runs: 0, runsConsecutiveIds: 0, ranges: 0, ms: 0 }))
    row.calls++
    row.entries += r.entries
    row.nonzero += r.nonzero
    row.indices += r.indices
    row.runs += r.runs
    row.runsConsecutiveIds = row.runsConsecutiveIds === null || r.runsConsecutiveIds === null ? null : row.runsConsecutiveIds + r.runsConsecutiveIds
    row.ranges += r.ranges
    row.ms += r.ms
    let p = passes.get(r.pass)
    if (!p) passes.set(r.pass, (p = { pass: r.pass, calls: 0, entries: 0, nonzero: 0, runs: 0, runsConsecutiveIds: 0, ranges: 0, ms: 0 }))
    const idRuns = r.runsConsecutiveIds ?? r.nonzero // unknown ids: no grouping by id assumed
    for (const t of [p, total]) {
      t.calls++
      t.entries += r.entries
      t.nonzero += r.nonzero
      t.runs += r.runs
      t.runsConsecutiveIds += idRuns
      t.ranges += r.ranges
      t.ms += r.ms
    }
  }
  const round = (x: number) => Math.round(x * 1000) / 1000
  return {
    extension,
    metered,
    ...total,
    ms: round(total.ms),
    passes: [...passes.values()].map((p) => ({ ...p, ms: round(p.ms) })).sort((a, b) => b.entries - a.entries),
    rows: [...rows.values()].map((r) => ({ ...r, ms: round(r.ms) })).sort((a, b) => b.entries - a.entries),
  }
}

interface MultiDrawExt {
  multiDrawElementsWEBGL: (...args: unknown[]) => void
  multiDrawElementsInstancedWEBGL: (...args: unknown[]) => void
}

/** The pass a draw belongs to (`PassGpuTimer.currentPass`). */
export interface MultiDrawPassSource {
  currentPass(): string
}

declare global {
  interface Window {
    /** `true` arms the multi-draw census for the next rendered frame; reset to `false` when it finishes. */
    __it3dMultiDrawCensus?: boolean
    __it3dMultiDrawCensusResult?: MultiDrawCensusResult
  }
}

/** The indirect map of a batch: draw k to instance id (three r170 keeps it in `_indirectTexture`'s data). */
function indirectIds(object: THREE.Object3D | null): ArrayLike<number> | null {
  const t = (object as unknown as { _indirectTexture?: { image?: { data?: ArrayLike<number> } } } | null)?._indirectTexture
  return t?.image?.data ?? null
}

/** A batch's label: its name, else its parent's, else its type. */
function batchLabel(object: THREE.Object3D | null): string {
  if (!object) return '?'
  return object.name || (object.parent?.name ? `${object.parent.name}/${object.type}` : object.type)
}

/**
 * armMultiDrawCensus: wraps, for the frame in progress, the renderer's `renderBufferDirect` (to know
 * the batch being drawn) and the `WEBGL_multi_draw` extension's two element calls (or, without the
 * extension, counts three's per-entry fallback through the batch's own list); returns the finish
 * function that restores everything and writes the result. Every read is wrapped: the census must
 * never break the draw.
 */
export function armMultiDrawCensus(renderer: THREE.WebGLRenderer, passSource: MultiDrawPassSource, metered: () => boolean): () => void {
  const records: MultiDrawCallRecord[] = []
  let current: THREE.Object3D | null = null
  let ext: MultiDrawExt | null = null
  try { ext = renderer.extensions.get('WEBGL_multi_draw') as MultiDrawExt | null } catch { ext = null }
  const extension = ext !== null
  const originalRbd = renderer.renderBufferDirect
  const originalMulti = ext?.multiDrawElementsWEBGL
  const originalInst = ext?.multiDrawElementsInstancedWEBGL
  renderer.renderBufferDirect = function (this: THREE.WebGLRenderer, ...args: Parameters<typeof originalRbd>) {
    const object = (args[4] as THREE.Object3D | null) ?? null
    const prev = current
    current = object
    try {
      if (!extension && object && (object as unknown as { isBatchedMesh?: boolean }).isBatchedMesh) {
        // Three's fallback loops the entries itself: record the list it will loop over.
        const b = object as unknown as { _multiDrawStarts: ArrayLike<number>; _multiDrawCounts: ArrayLike<number>; _multiDrawCount: number }
        const t0 = performance.now()
        const ret = originalRbd.apply(this, args)
        const ms = performance.now() - t0
        try {
          const r = entryRuns(b._multiDrawStarts, b._multiDrawCounts, b._multiDrawCount, indirectIds(object))
          records.push({ pass: passSource.currentPass(), batch: batchLabel(object), path: 'fallback', entries: b._multiDrawCount, ...r, ms })
        } catch { /* never break the draw */ }
        return ret
      }
      return originalRbd.apply(this, args)
    } finally {
      current = prev
    }
  } as typeof originalRbd
  if (ext && originalMulti && originalInst) {
    // multiDrawElementsWEBGL(mode, counts, countsOffset, type, offsets, offsetsOffset, drawcount)
    ext.multiDrawElementsWEBGL = function (this: unknown, ...a: unknown[]) {
      const t0 = performance.now()
      originalMulti.apply(this, a)
      const ms = performance.now() - t0
      try {
        const counts = a[1] as ArrayLike<number>, starts = a[4] as ArrayLike<number>, drawCount = a[6] as number
        const r = entryRuns(starts, counts, drawCount, indirectIds(current))
        records.push({ pass: passSource.currentPass(), batch: batchLabel(current), path: 'multi', entries: drawCount, ...r, ms })
      } catch { /* never break the draw */ }
    }
    // multiDrawElementsInstancedWEBGL(mode, counts, countsOffset, type, offsets, offsetsOffset, instances, instancesOffset, drawcount)
    ext.multiDrawElementsInstancedWEBGL = function (this: unknown, ...a: unknown[]) {
      const t0 = performance.now()
      originalInst.apply(this, a)
      const ms = performance.now() - t0
      try {
        const counts = a[1] as ArrayLike<number>, starts = a[4] as ArrayLike<number>, inst = a[6] as ArrayLike<number>, drawCount = a[8] as number
        const r = entryRuns(starts, counts, drawCount, indirectIds(current))
        let indices = 0
        for (let k = 0; k < drawCount; k++) indices += counts[k] * inst[k]
        records.push({ pass: passSource.currentPass(), batch: batchLabel(current), path: 'multiInstanced', entries: drawCount, ...r, indices, ms })
      } catch { /* never break the draw */ }
    }
  }
  return () => {
    renderer.renderBufferDirect = originalRbd
    if (ext && originalMulti && originalInst) {
      ext.multiDrawElementsWEBGL = originalMulti
      ext.multiDrawElementsInstancedWEBGL = originalInst
    }
    let m: boolean | null = null
    try { m = metered() } catch { m = null }
    window.__it3dMultiDrawCensusResult = summarizeMultiDraw(records, extension, m)
    window.__it3dMultiDrawCensus = false
  }
}
