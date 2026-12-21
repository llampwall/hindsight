// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// layersLib.mjs — the pure part of the LAYERS moves (moves/layers.mjs, the --with wrapper in
// cdp.mjs): naming a layer the way the drawer does, parsing --with, printing the list. The list
// itself always comes from the page (`window.__it3dLayers.list()`, web/src/features/match-replay/ui/
// layerRegistry.ts), never a copy here, so the names cannot drift.

// The core groups in list order (layerRegistry.ts CORE_LAYER_GROUPS); a group a feature module
// registers with its rows lists after them, in the order the page's rows name it.
export const GROUPS = ['hud', 'overlay', 'aid', 'chrome', 'post']

/** Letters and digits only, lower case: "Shot lines", "shot-lines" and "shotLines" fold the same. */
export const fold = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')

/**
 * The layer row <words> names among <rows> ({ name, label, group }): its name, or its name or
 * drawer label folded; restricted to <group> when given. { row } or { error } naming the choices.
 */
export function resolveLayer(words, rows, group = null) {
  const pool = group ? rows.filter((r) => r.group === group) : rows
  const w = String(words ?? '').trim()
  if (!w) return { error: `name a layer: ${pool.map((r) => r.name).join(', ')}` }
  const exact = pool.find((r) => r.name === w)
  if (exact) return { row: exact }
  const f = fold(w)
  const hits = pool.filter((r) => fold(r.name) === f || fold(r.label) === f)
  if (hits.length === 1) return { row: hits[0] }
  if (hits.length > 1) return { error: `"${w}" names ${hits.map((r) => r.name).join(' and ')}; use the name` }
  return { error: `no ${group ? `${group} ` : ''}layer "${w}"; have: ${pool.map((r) => r.name).join(', ')}` }
}

/** on|off (also true/false, 1/0) -> boolean; null when neither. */
export function onOff(word) {
  const w = String(word ?? '').toLowerCase()
  if (['on', 'true', '1'].includes(w)) return true
  if (['off', 'false', '0'].includes(w)) return false
  return null
}

/** `--with name=on|off[,name=on|off]` -> { pairs: [{ words, on }] } or { error }. */
export function parseWith(spec) {
  const parts = String(spec ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  if (!parts.length) return { error: '--with takes name=on|off[,name=on|off]' }
  const pairs = []
  for (const p of parts) {
    const i = p.lastIndexOf('=')
    const on = i > 0 ? onOff(p.slice(i + 1)) : null
    if (on === null) return { error: `--with ${p}: use name=on or name=off` }
    pairs.push({ words: p.slice(0, i), on })
  }
  return { pairs }
}

/** The --with pairs resolved against the page's rows: { sets: [{ name, on }] } or { error }. */
export function resolveWith(pairs, rows) {
  const sets = []
  for (const { words, on } of pairs) {
    const r = resolveLayer(words, rows)
    if (r.error) return { error: `--with: ${r.error}` }
    sets.push({ name: r.row.name, on })
  }
  return { sets }
}

const word = (on) => (on ? 'on' : 'off')

/** `layers`: grouped, `name on|off (default …)`, a `*` before a layer not on its default. */
export function layerListLines(rows) {
  const out = []
  const w = Math.max(0, ...rows.map((r) => r.name.length))
  for (const g of [...GROUPS, ...new Set(rows.map((r) => r.group).filter((x) => !GROUPS.includes(x)))]) {
    const list = rows.filter((r) => r.group === g)
    if (!list.length) continue
    out.push(`${g}:`)
    for (const r of list) out.push(`  ${r.on !== r.default ? '*' : ' '} ${r.name.padEnd(w)}  ${word(r.on).padEnd(3)}  (default ${word(r.default)})  ${r.label}`)
  }
  const changed = rows.filter((r) => r.on !== r.default).length
  out.push(`${rows.length} layers, ${changed} changed from the default${changed ? ' (marked *)' : ''}`)
  return out
}

/** The names that appear more than once in <rows>. */
export const duplicateNames = (rows) => [...new Set(rows.map((r) => r.name).filter((n, i, a) => a.indexOf(n) !== i))]

// A build older than a layer: the page's list lacks a name the registry's source knows.
//
// The drill ran the `layer` case on a build older than step 1d and printed "scoreboard not
// listed; page-chrome not listed; ..." as FAIL: the move was fine, the build predated those
// layers. The names the registry knows come from its own source in this checkout
// (web/src/features/match-replay/ui/layersHook.ts, pageLayers: `name: '<x>'` and `flag('<x>', ...)`),
// still never a copy here, so a name the build lacks but the source has is "the build is older
// than it" (the drill's SKIP, the `layer` move's exit 6), and a name neither knows stays an error.

/** The layer source the registry is built from, relative to the repo root. */
export const LAYERS_SOURCE = 'web/src/features/match-replay/ui/layersHook.ts'

/** The layer names a layersHook.ts source declares (`name: 'x'`, `flag('x', ...)`), in order, once each. */
export function registryLayerNames(src) {
  const names = [...String(src ?? '').matchAll(/\bname: '([a-z0-9-]+)'|\bflag\('([a-z0-9-]+)'/g)].map((m) => m[1] ?? m[2])
  return [...new Set(names)]
}

/**
 * The registry name <words> folds to, when the page's <rows> do not list it: the build is older
 * than that layer. null when the page lists it, or when the registry does not know it either.
 */
export function buildLacksLayer(words, rows, known) {
  const f = fold(words)
  if (!f) return null
  if ((rows ?? []).some((r) => fold(r.name) === f || fold(r.label) === f)) return null
  return (known ?? []).find((n) => fold(n) === f) ?? null
}

/** The drill's SKIP detail for a layer the build lacks. */
export const needsLayerDetail = (name) => `needs layer ${name} (the build is older than it)`

/** The `layer` move's exit-6 line for a layer the build lacks (hooksLib.mjs missingHookLine's wording). */
export const lacksLayerLine = (name, move) => `this build has no layer ${name} (needed by ${move}; the build is older than ${name}); package a current build`

/**
 * The `layer` drill case's result from its round trips: FAIL when a listed layer did not read
 * back ({ ok: false }); SKIP naming each layer the build lacks when nothing failed
 * ({ ok: true, skip: true }, "needs layer <name> (the build is older than it)"); else PASS.
 */
export function switchCaseResult({ aid, held = [], skipped = [], lacks = [], bad = [] }) {
  const lacking = lacks.map(needsLayerDetail).join('; ')
  if (bad.length) return { ok: false, detail: `${bad.join('; ')}${lacking ? `; ${lacking}` : ''}` }
  const passed = `${aid} by its label${held.length ? `, then ${held.join(', ')} by name` : ''}: each read back and put back${skipped.length ? `; skipped ${skipped.join('; ')}` : ''}`
  if (lacks.length) return { ok: true, skip: true, detail: `${lacking}; ${passed}` }
  return { ok: true, detail: passed }
}

/** A state map's difference: the names whose state is not what <want> says. */
export function mismatches(want, got) {
  return Object.entries(want).filter(([k, v]) => got[k] !== v).map(([k, v]) => `${k} is ${word(got[k])}, wanted ${word(v)}`)
}
