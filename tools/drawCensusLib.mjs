// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// drawCensusLib — pure formatting of the one-frame draw census result, shared by `theater.mjs draws`.
//
// The result is `window.__it3dDrawCensusResult`, the shape `accumulateFrameCensus` returns in
// `web/src/features/match-replay/scene3d/drawCensus3d.ts`: `{ draws, passes: [{ pass, draws,
// programSwitches, groups: [{ group, draws, materials, programs, triangles }] }] }`. Passes already
// arrive sorted by draws (most first) and each pass's groups by draws (most first); this library only
// turns them into lines, so the ordering and the top-N cut are testable without a browser.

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
 * draws, each indented: `<draws> draws  <materials> mat  <programs> prog  <triangles> tri  <group>`.
 * A pass with no groups prints nothing under its header. Returns an array of strings (no trailing
 * newline); the caller prints them.
 */
export function censusLines(result, topN = 15) {
  if (!result || !Array.isArray(result.passes)) return ['(no census result)']
  const lines = [`${result.draws ?? 0} draws over ${result.passes.length} pass${result.passes.length === 1 ? '' : 'es'}:`]
  for (const p of result.passes) {
    lines.push(`${p.pass}: ${p.draws} draws, ${p.programSwitches} program switches`)
    for (const g of (p.groups ?? []).slice(0, topN)) {
      lines.push(`    ${pad(g.draws, 5)} draws  ${pad(g.materials, 3)} mat  ${pad(g.programs, 3)} prog  ${pad(fmtTriangles(g.triangles), 6)} tri  ${g.group}`)
    }
    const extra = (p.groups?.length ?? 0) - topN
    if (extra > 0) lines.push(`    (+${extra} more groups)`)
  }
  return lines
}