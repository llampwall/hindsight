// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// drawCensusLib — pure formatting of the one-frame draw census result, shared by `theater.mjs draws`.
//
// The result is `window.__it3dDrawCensusResult`, the shape `accumulateFrameCensus` returns in
// `web/src/features/match-replay/scene3d/drawCensus3d.ts`: `{ draws, passes: [{ pass, draws,
// programSwitches, groups: [{ group, draws, materials, programs, triangles }] }] }`. Passes already
// arrive sorted by draws (most first) and each pass's groups by draws (most first); this library only
// turns them into lines, so the ordering and the top-N cut are testable without a browser.
//
// With `--why` the result also carries `why: [{ pass, program, materials, compared, differences:
// [{ name, count }], sample, objectPath, userDataKeys, material: { name, type, uniformNames,
// shaderHead } }]` (`whyMaterialsDistinct` in the same web module): per (pass, program) used by 2 or
// more materials, which properties differ between them, and what the row's sample object (its scene
// path and userData keys) and material (its name, type, uniform names, shader head) are, so a group
// of unnamed objects and materials is identifiable. `whyLines` formats that.

/** A count with a K/M suffix for triangles (draws, materials and programs stay plain integers). */
export function fmtTriangles(n) {
  if (!Number.isFinite(n)) return '-'
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`
  return String(Math.round(n))
}

const pad = (s, w) => String(s).padStart(w)

/**
 * censusLines: the `draws` output. One header line (`N draws over M passes`), then per pass a line
 * `<pass>: <draws> draws, <switches> program switches`, then the top `topN` groups of that pass by
 * draws, each indented: `<draws> draws  <materials> mat  <programs> prog  <triangles> tri  <group>`,
 * and on a group with any, `<empty> empty`: draws three submitted with nothing to draw (an empty
 * draw range or no instances), which still cost the material's full setup (drawCensus3d's
 * `emptyDraw`). A pass with no groups prints nothing under its header. Returns an array of strings
 * (no trailing newline); the caller prints them.
 */
export function censusLines(result, topN = 15) {
  if (!result || !Array.isArray(result.passes)) return ['(no census result)']
  const lines = [`${result.draws ?? 0} draws over ${result.passes.length} pass${result.passes.length === 1 ? '' : 'es'}:`]
  for (const p of result.passes) {
    lines.push(`${p.pass}: ${p.draws} draws, ${p.programSwitches} program switches`)
    for (const g of (p.groups ?? []).slice(0, topN)) {
      const empty = g.empty > 0 ? `  ${g.empty} empty` : ''
      lines.push(`    ${pad(g.draws, 5)} draws  ${pad(g.materials, 3)} mat  ${pad(g.programs, 3)} prog  ${pad(fmtTriangles(g.triangles), 6)} tri${empty}  ${g.group}`)
    }
    const extra = (p.groups?.length ?? 0) - topN
    if (extra > 0) lines.push(`    (+${extra} more groups)`)
  }
  return lines
}

const WHY_DIFF_N = 8
const WHY_UNIFORMS_N = 20

/**
 * whyIdentLines: the two lines that identify a `--why` row's sample, printed under the row. The
 * object line: the sample object's scene path (`objectPath`, unnamed nodes by type) and its sorted
 * `userData` keys (when any). The material line: the sample material's name and type, then for a
 * shader material its sorted uniform names (the first `WHY_UNIFORMS_N`, then `+N`) and the head of
 * its vertex shader. Short, one line each. A row from a build without the ident fields (no
 * `objectPath` and no `material`) prints nothing.
 */
function whyIdentLines(row) {
  if (row.objectPath === undefined && row.material === undefined) return []
  const keys = row.userDataKeys ?? []
  const objTail = keys.length ? `  userData: ${keys.join(', ')}` : ''
  const obj = `      obj: ${row.objectPath || '(no path)'}${objTail}`
  const m = row.material
  let mat
  if (!m) {
    mat = '      mat: (no material)'
  } else {
    const uniforms = m.uniformNames ?? []
    let line = `      mat: ${m.name || '(unnamed)'} ${m.type}`
    if (uniforms.length) {
      const shown = uniforms.slice(0, WHY_UNIFORMS_N)
      const extra = uniforms.length - WHY_UNIFORMS_N
      line += `  uniforms: ${shown.join(', ')}${extra > 0 ? ` +${extra}` : ''}`
    }
    if (m.shaderHead) line += `  vert: ${m.shaderHead}`
    mat = line
  }
  return [obj, mat]
}

/**
 * whyLines: the `draws --why` output. One header, then per pass a line `<pass>:`, then the top
 * `topN` programs of that pass by material count: `<materials> mat  <program>  sample <object name>`
 * (the compared count when the 64-material cap cut), then the two identification lines (the sample
 * object's scene path and userData keys; the sample material's name, type, uniforms and shader head),
 * then the top `diffN` differing names with their counts, most first. Rows arrive sorted by material
 * count (most first) from `whyMaterialsDistinct`; this only groups them per pass and cuts. A result
 * without `why` (a census run without `--why`, or an older build) prints one hint line. Returns an
 * array of strings (no trailing newline).
 */
export function whyLines(result, topN = 12, diffN = WHY_DIFF_N) {
  if (!result || !Array.isArray(result.why)) return ['(no why data: this result was recorded without --why, or by a build without it)']
  const lines = [`why materials differ (${result.why.length} program${result.why.length === 1 ? '' : 's'} used by 2+ materials):`]
  const byPass = new Map()
  for (const row of result.why) {
    if (!byPass.has(row.pass)) byPass.set(row.pass, [])
    byPass.get(row.pass).push(row)
  }
  for (const [pass, rows] of byPass) {
    lines.push(`${pass}:`)
    for (const row of rows.slice(0, topN)) {
      const capped = row.compared < row.materials ? ` (${row.compared} compared)` : ''
      // A program key can hold whole shader sources (an onBeforeCompile body): print its tail, where
      // the graft names sit (`|level-fog4|baked-v8|...`), cut to one line.
      const key = String(row.program).replace(/\s+/g, ' ')
      const shortKey = key.length > 90 ? `…${key.slice(-89)}` : key
      lines.push(`  ${pad(row.materials, 3)} mat${capped}  ${shortKey}  sample ${row.sample || '(unnamed)'}`)
      lines.push(...whyIdentLines(row))
      const diffs = (row.differences ?? []).slice(0, diffN).map((d) => `${d.name} x${d.count}`).join(', ')
      lines.push(`      ${diffs || '(no differences: materials equal on the compared fields)'}`)
      const extraNames = (row.differences?.length ?? 0) - diffN
      if (extraNames > 0) lines.push(`      (+${extraNames} more names)`)
    }
    const extra = rows.length - topN
    if (extra > 0) lines.push(`  (+${extra} more programs)`)
  }
  return lines
}