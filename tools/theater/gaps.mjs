// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// gaps.mjs — the theater tool's gap intake: what a lane tried with the tool, what happened, and
// what it wanted, filed in one line so the next move fixes it once (`theater.mjs gap`, `gaps`,
// `gap close`).
//
// Where: <data>/logs/gaps/gaps.jsonl, one JSON line per record, append-only, never in the repo.
// Three lanes on three worktrees must see each other's gaps at once, and a gap line carries app
// state (a match id, a gamertag, a private feature's name) that never goes in a tracked file.
// <data> is the app's data root, resolved as the Go server resolves it (datadir.go dataDirFrom):
// --data, then IT3D_DATA_DIR, then the `data` folder of the repo checkout this file sits in (a
// worktree under `.worktrees` resolves to the main checkout, so every worktree shares one), then
// %LOCALAPPDATA%\infinite-theater-3d\data. The freeze and load records sit next to it under
// <data>/logs.
//
// Records: `{ type: 'gap', id, date, lane, build, app, text, seed? }` files one;
// `{ type: 'close', id, date, commit, move }` closes it. Append-only, so two lanes filing at the
// same moment never overwrite each other; `foldGaps` reads the file back into gaps.
//
// A gap closes only with a commit and the registry move that solved it, and only when that move
// has a drill case: "solved once" means a regression fails the drill (`closeProblem`).
import fs from 'node:fs'
import path from 'node:path'

const MODULE = 'github.com/llampwall/infinite-theater-3d'

function declaresModule(file) {
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const f = line.trim().split(/\s+/)
      if (f.length === 2 && f[0] === 'module') return f[1] === MODULE
    }
  } catch {}
  return false
}

/** datadir.go repoRoot: the first checkout up from <start>, climbing out of `.worktrees` folders. */
export function repoRoot(start) {
  for (let dir = path.resolve(start); ;) {
    if (declaresModule(path.join(dir, 'go.mod'))) {
      for (;;) {
        const parent = path.dirname(path.dirname(dir))
        if (path.basename(path.dirname(dir)).toLowerCase() !== '.worktrees' || !declaresModule(path.join(parent, 'go.mod'))) return dir
        dir = parent
      }
    }
    const up = path.dirname(dir)
    if (up === dir) return ''
    dir = up
  }
}

/**
 * datadir.go dataDirFrom: --data, IT3D_DATA_DIR, the data folder of the first checkout above one of
 * <starts>, LOCALAPPDATA. Returns { dir, how }; how is 'flag', 'env', 'checkout' or 'user'.
 */
export function dataRootOf({ flag = null, env = process.env, starts }) {
  if (flag) return { dir: flag, how: 'flag' }
  if (env.IT3D_DATA_DIR) return { dir: env.IT3D_DATA_DIR, how: 'env' }
  for (const start of starts) {
    const root = repoRoot(start)
    if (root) return { dir: path.join(root, 'data'), how: 'checkout' }
  }
  if (!env.LOCALAPPDATA) throw new Error('no data directory: pass --data or set IT3D_DATA_DIR')
  return { dir: path.join(env.LOCALAPPDATA, 'infinite-theater-3d', 'data'), how: 'user' }
}

/** dataRootOf's folder alone, for one start. */
export const dataRoot = ({ flag = null, env = process.env, start }) => dataRootOf({ flag, env, starts: [start] }).dir

export const gapsFile = (data) => path.join(data, 'logs', 'gaps', 'gaps.jsonl')

/** "2026-12-21 14:03 PT": the date and time in Pacific time. */
export function pacificStamp(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute} PT`
}

/** The records of a gaps.jsonl text (bad lines skipped, counted). */
export function parseRecords(text) {
  const records = []
  let bad = 0
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    try { records.push(JSON.parse(line)) } catch { bad++ }
  }
  return { records, bad }
}

/** Gaps in filing order, each with `closed` ({ date, commit, move }) or null. */
export function foldGaps(records) {
  const byId = new Map()
  for (const r of records) {
    if (r.type === 'gap' && !byId.has(r.id)) byId.set(r.id, { ...r, closed: null })
    else if (r.type === 'close' && byId.has(r.id)) byId.get(r.id).closed = { date: r.date, commit: r.commit, move: r.move }
  }
  return [...byId.values()]
}

/** The next id: G1, G2, ... after the highest filed. */
export function nextId(gaps) {
  const n = gaps.reduce((m, g) => Math.max(m, Number(/^G(\d+)$/.exec(g.id)?.[1] ?? 0)), 0)
  return `G${n + 1}`
}

/** `<tried> | <happened> | <wanted>`: null when the text has the three parts, else the reason. */
export function textProblem(text) {
  const parts = String(text ?? '').split('|').map((s) => s.trim())
  if (parts.length !== 3 || parts.some((p) => !p)) return 'a gap is "<what I tried> | <what happened> | <what I wanted>" (three parts split by |)'
  return null
}

/** Why a close is refused (null: it may close). `findMove(name)` is the registry's lookup. */
export function closeProblem(gaps, id, commit, moveName, findMove) {
  const g = gaps.find((x) => x.id === id)
  if (!g) return `no gap ${id}`
  if (g.closed) return `gap ${id} is already closed (${g.closed.commit}, ${g.closed.move})`
  if (!commit || !/^[0-9a-f]{7,40}$/i.test(commit)) return 'gap close <id> <commit> <move>: the commit is a hash'
  if (!moveName) return `gap close ${id} ${commit} <move>: name the registry move that solved it`
  const move = findMove(moveName)
  if (!move) return `no move "${moveName}" in the registry`
  if (!move.drill) return `move "${moveName}" has no drill case: a gap closes only on a move the drill checks, so a regression fails the drill`
  return null
}

/** One gap as a listing line. */
export function gapLine(g) {
  const head = `${g.id.padEnd(4)} ${g.date}  [${g.lane}]  ${g.text}`
  const tail = `      build ${g.build ?? '-'}; app ${g.app ?? '-'}`
  return g.closed ? `${head}\n${tail}\n      CLOSED ${g.closed.date} by ${g.closed.commit} (${g.closed.move})` : `${head}\n${tail}`
}

export function readGaps(file) {
  let text = ''
  try { text = fs.readFileSync(file, 'utf8') } catch (e) { if (e.code !== 'ENOENT') throw e }
  const { records, bad } = parseRecords(text)
  return { gaps: foldGaps(records), bad }
}

export function appendRecord(file, record) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.appendFileSync(file, JSON.stringify(record) + '\n')
}

// The seed: the tool's starting gaps, from a sweep of every verb against the standard (each move
// one command that proves its result). `gap seed` files each once, under the lane SEED_LANE.
export const SEED_LANE = 'seed'
export const SEED = [
  ['C2', 'Moments the ledger can\'t name: jumps (actions[]), shots by weapon, who is alive and on screen at t.'],
  ['C6', 'No film time in `state`.'],
  ['C7', '`pick` doesn\'t hit player bodies.'],
  ['C8', 'Profiling one action needs a Start-Job wrapper; wants `profile --during "<verb>"` and `profile chains <fn>`.'],
  ['C9', '`loads <id>` shows only the top 10 steps; wants `--steps <name>`.'],
  ['C10', 'Freeze rows tie to actions only by wall clock; wants `mark` and `freezes --since mark`.'],
  ['C11', 'Crops by hand; wants `shot --crop <selector|subject>`.'],
  ['C12', 'After an autoexport crash the page wedged and `close` refused; wants the tool to detect an unmounted root.'],
  ['C13', 'No verb says which build or session holds the app; wants `who`.'],
  ['find-cross-match', 'find: no search across copied matches by map, mode, weapon, medal or event kind (the match list is a dump with no filter).'],
  ['find-roster', 'find: no roster verb for a match (team, weapons, alive spans); it has to be pieced together from several `events` calls.'],
  ['look-hud-subject', 'look: a name plate, a HUD element or a UI element is not a subject; only ledger ids, players, points and map objects.'],
  ['look-two-subjects', 'look: frames exactly one subject; no "frame both A and B".'],
  ['look-path', 'look: one instant only; no framing along a path between two times.'],
  ['look-callouts', 'look: the map callouts (serve_callouts.go) are decoded but never used to name or resolve a subject.'],
  ['look-lens', 'look: no --lens (field of view) option.'],
  ['pov-wait', 'pov: `follow` and `view` call the setter and return; neither waits for nor proves the view switched (the caller polls `state`).'],
  ['layers-all', 'layers: no verb lists or sets every visibility switch (HUD, name plates, outlines, shot lines, minimap, chrome, bloom, post); only the aids and resolution/fov.'],
  ['state-build', 'state: the build (version, commit, exe hash) is not in `state`; only in `loads`/`freezes` reports.'],
]
