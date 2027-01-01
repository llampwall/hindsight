// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * levelOverrides3d.ts — JORDAN'S OWN LEVEL MARKS (docs/PERFORMANCE.md 7.1, the first row type).
 *
 * The map draws what the game data says; a row here is Jordan's deliberate departure from it, for
 * frame rate, one row per mark, with his words and the date. A row names a map (the GLB's
 * `asset.extras.module`) and the instanced meshes it covers, by the game's own ids (the node's
 * `levelupPlant` extras: an rtgo tag id and optionally its mesh index, or the rtgo's asset category),
 * and the level they draw everywhere, in place of the distance pick (`plantBatch3d`). The batch's own
 * draw list carries the pinned level, so its shadows, backs and depth prepass draw it too.
 *
 * Applied at load in the viewer (every level is already in the export): an edit shows on the next
 * open, with no map rebuild. Only instanced meshes (placed 16+ times) can be marked this way.
 */

/** What a row pins: the mesh's coarsest drawn level, or level k (0 the finest), clamped to the coarsest. */
export type LevelChoice = 'coarsest' | number

export interface LevelOverride {
  /** The map's module (`ctf_aquarius`), as the GLB names it. */
  map: string
  /** Every instanced mesh of this asset category (`foliage_decorators` is the only one the export tells apart). */
  category?: 'foliage_decorators'
  /** Or one rtgo tag (its GlobalID), and optionally one of its meshes. */
  rtgo?: number
  mesh?: number
  level: LevelChoice
  /** Why, in plain words: this text ships with the page. */
  note: string
  date: string
}

export const LEVEL_OVERRIDES: readonly LevelOverride[] = [
  {
    map: 'ctf_aquarius',
    category: 'foliage_decorators',
    level: 'coarsest',
    note: 'Most of these plants stand behind glass: always at their lowest detail.',
    date: '2026-12-05',
  },
]

/**
 * TRIAL ROWS (diagnostics only, the live-hook pattern): rows read at each map load from
 * `localStorage['it3d.levelMarks.trial']`, a JSON array of `{ map, rtgo: '<8 hex>' | number, mesh?,
 * level: 'coarsest' | k }`, layered after the checked-in rows, so a candidate mark can be measured
 * and looked at before Jordan picks it. An empty or unreadable key adds nothing. Never shipped as a
 * mark: a kept row goes into LEVEL_OVERRIDES with its reason.
 */
export const LEVEL_TRIAL_KEY = 'it3d.levelMarks.trial'

/** parseTrialRows: the trial rows in `raw` (the key's text); malformed rows are dropped. */
export function parseTrialRows(raw: string | null): LevelOverride[] {
  if (!raw) return []
  let list: unknown
  try { list = JSON.parse(raw) } catch { return [] }
  if (!Array.isArray(list)) return []
  const rows: LevelOverride[] = []
  for (const r of list as Record<string, unknown>[]) {
    if (!r || typeof r !== 'object' || typeof r.map !== 'string') continue
    const rtgo = typeof r.rtgo === 'number' ? r.rtgo >>> 0 : typeof r.rtgo === 'string' && /^[0-9a-f]{8}$/i.test(r.rtgo) ? Number.parseInt(r.rtgo, 16) >>> 0 : null
    const level = r.level === 'coarsest' ? 'coarsest' : typeof r.level === 'number' && Number.isFinite(r.level) && r.level >= 0 ? Math.floor(r.level) : null
    if (rtgo === null || level === null) continue
    const mesh = typeof r.mesh === 'number' && Number.isInteger(r.mesh) && r.mesh >= 0 ? r.mesh : undefined
    rows.push({ map: r.map, rtgo, ...(mesh !== undefined ? { mesh } : {}), level, note: 'TRIAL (localStorage it3d.levelMarks.trial), not a mark', date: '' })
  }
  return rows
}

function trialText(): string | null {
  try { return typeof localStorage !== 'undefined' ? localStorage.getItem(LEVEL_TRIAL_KEY) : null } catch { return null }
}

/** activeLevelOverrides: the checked-in rows, then the trial rows (none unless the key is set). */
export function activeLevelOverrides(): LevelOverride[] {
  return [...LEVEL_OVERRIDES, ...parseTrialRows(trialText())]
}

/**
 * levelTrialSignature: '' with no trial rows, else a short tag of the key's text. The session cache
 * keys the map by it (`mapModelKey`), so a changed trial rebuilds the map's batches instead of
 * reusing the ones built with other rows.
 */
export function levelTrialSignature(): string {
  const raw = trialText()
  if (!raw || parseTrialRows(raw).length === 0) return ''
  let h = 2166136261
  for (let i = 0; i < raw.length; i++) h = Math.imul(h ^ raw.charCodeAt(i), 16777619)
  return (h >>> 0).toString(16)
}

/** The identity of an instanced node, as its `levelupPlant` extras give it. */
export interface MarkedMesh {
  rtgo: number | null
  mesh: number | null
  foliage: boolean
}

/** levelOverrideFor: the first row of `rows` for map `map` that covers `node`, or null. */
export function levelOverrideFor(map: string | null, node: MarkedMesh, rows: readonly LevelOverride[] = LEVEL_OVERRIDES): LevelOverride | null {
  if (!map) return null
  for (const row of rows) {
    if (row.map !== map) continue
    if (row.category === 'foliage_decorators' && node.foliage) return row
    if (row.rtgo !== undefined && row.rtgo === node.rtgo && (row.mesh === undefined || row.mesh === node.mesh)) return row
  }
  return null
}

/**
 * pinnedLevel: the level a choice draws for a mesh whose level k draws `levelGeometry[k]` (-1:
 * nothing): `coarsest` is the last level that draws something, a number is that level or the
 * coarsest one if it draws nothing or is past the end. -1 when no level draws anything.
 */
export function pinnedLevel(choice: LevelChoice, levelGeometry: readonly number[]): number {
  const levels = levelGeometry.length > 0 ? levelGeometry : [0]
  let coarsest = -1
  for (let k = 0; k < levels.length; k++) if (levels[k] >= 0) coarsest = k
  if (choice === 'coarsest' || coarsest < 0) return coarsest
  const k = Math.max(0, Math.floor(choice))
  return k < levels.length && levels[k] >= 0 && k <= coarsest ? k : coarsest
}
