// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// registry.mjs — every move of tools/theater.mjs, one entry each, and everything generated from
// them: `help`, `help <move>`, `moves --md` (docs/theater-moves.md), a skill file's moves block,
// the drill's order, and the closest names for an unknown verb. Nothing about a move is written
// anywhere else by hand.
//
// A move is ONE entry in tools/theater/moves/<letter>.mjs, grouped by letter (LETTERS):
//
//   { name, args: '<usage>', does: '<one line>', verdict: '<how it proves its result>' | null,
//     detail?: ['<usage line>', ...],
//     drill: { needs: 'none' | 'app' | 'match', run: async (ctx) => ({ ok, detail }) } | null,
//     run?: async (ctx, argv) => exitCode, legacy?: true }
//
// - `run` present: theater.mjs dispatches the move here (ctx: port, server, page, match, data,
//   toolPath, repoRoot, registry; argv: the words after the verb). Absent: a `legacy: true` move
//   still runs from theater.mjs's own if-chain or switch, until its letter is moved.
// - `verdict` says how the move proves what it did (an exit code from a readback, a page
//   verdict); null means it does not yet, and help and the drill print `no proof yet`. Only a
//   legacy entry may have none.
// - `drill` is the move's own check, run by `theater.mjs drill` (drill.mjs) when its need is met.
//   Only a legacy entry may have none: the drill reports it as NO CASE, a failure, so the debt
//   shows. A case that needs a match uses --match or the open one, arena matches only.
// - `detail` is the longer usage text (for the legacy moves, the old hand usage comment at the
//   top of theater.mjs, word for word).
//
// registry.test.mjs enforces it: every verb theater.mjs dispatches has an entry, names are
// unique, every non-legacy entry has a verdict and a drill case, docs/theater-moves.md is fresh.
//
// The feature moves: an OPTIONAL tools/theater/moves/features.mjs, whose default export is a list of
// entries of the same shape, each with its own `letter`. A checkout whose features are not on its
// branch has no such file, and that is normal, not an error: the core moves stand alone, and
// `help`, the docs and the drill list what this checkout has.
import fs from 'node:fs'
import { HEAVY_MOVES, loadsPage } from './heavyLib.mjs'
import find from './moves/find.mjs'
import look from './moves/look.mjs'
import pov from './moves/pov.mjs'
import layers from './moves/layers.mjs'
import act from './moves/act.mjs'
import capture from './moves/capture.mjs'
import state from './moves/state.mjs'
import slot from './moves/slot.mjs'
import diag from './moves/diag.mjs'

export const LETTERS = ['find', 'look', 'pov', 'layers', 'act', 'capture', 'state', 'slot', 'diag']
const BY_LETTER = { find, look, pov, layers, act, capture, state, slot, diag }
export const LETTER_TITLES = {
  find: 'the moments a match holds',
  look: 'framing and reading what is in the 3D view',
  pov: 'whose eyes, which camera, where in the film',
  layers: 'what the view draws on top of the match',
  act: 'real input on the page, and page scripting',
  capture: 'pictures and video written to disk',
  state: 'what the page and the app report about themselves',
  slot: 'the app itself: open, install, launch, close, priority, builds',
  diag: 'profiling, memory, loads and freezes, and the tool\'s own moves',
}

// `drives: true` marks a move that drives the app: theater.mjs checks the app slot before it runs
// (slotLib.mjs: exit 9 while another lane holds it) and writes its mark. The layers letter's
// driving moves are marked here until moves/layers.mjs carries the flag itself.
const LAYER_DRIVES = new Set(['aid', 'defaults', 'layer', 'clean'])

// `needsHooks`: the page hooks a move reads before it can do anything (hooksLib.mjs), a
// `window.__it3d<X>` name or one method of one. theater.mjs tests them all in one evaluate before
// the move runs (exit 6 naming the missing one) and the drill SKIPs the move by name. An entry
// carries its own list; the legacy verbs still run from theater.mjs's switch carry theirs here
// until their letter moves. hooksLib.test.mjs checks every body's reads against these.
const LEGACY_HOOKS = {
  event: ['__it3dPlayer.frameLedgerEvent'],
  look: ['__it3dPlayer.look'],
  goto: ['__it3dPlayer.goto'],
  seek: ['__it3dPlayer.seek'],
  play: ['__it3dPlayer.play'],
  pause: ['__it3dPlayer.play'],
  speed: ['__it3dPlayer.speed'],
  record: ['__it3dPlayer.play'],
  warmpass: ['__it3dPlayer.seek', '__it3dPlayer.follow'],
  defaults: ['__it3dPrefs'],
}
// `measures`: the move prints or judges numbers taken from the app (true, or a test of its words), so
// theater.mjs refuses to run it off the measuring settings (defaultsLib.mjs settingsGate, exit 7).
const MEASURES = new Set(['links', 'loads', 'freezes', 'effects', 'draws', 'profile', 'trace', 'heap', 'memdump', 'retainers', 'retained', 'warmpass', 'readycheck', 'drill'])
/** A move whose own text speaks of these says whether it measures: `measures: false`, or a line here with why. */
const NUMBERS = /\b(ms|MB|GB|fps|frame rate|freezes?|stalls?|stalled|CPU|GPU|memory|audit|lint)\b/
const NOT_MEASURING = {
  pov: 'reads the camera back', view: 'reads the camera back', drawer: 'a click; the freezes it lists are only a note', popout: 'a click; the size it reads is the window\'s',
  mark: 'writes a mark', open: 'applies the settings itself', heavy: 'the PC, not the app', watch: 'the PC, not the app',
  diag: 'a switch', check: 'the code, not the app', events: 'the film\'s times, not the app\'s',
}
// `heavy`: the move opens, reloads, exports or records (true, or a test of its words), so it holds the
// PC's heavy-job lock before it touches anything (heavyLib.mjs, exit 10 with nothing changed).
const HEAVY = {
  defaults: (argv) => argv[0] === 'on' || argv.includes('--reload'),
  eval: (argv) => loadsPage(argv.join(' ')),
}
const FEATURES_FILE = new URL('./moves/features.mjs', import.meta.url)
const FEATURE_MOVES = fs.existsSync(FEATURES_FILE) ? (await import(FEATURES_FILE.href)).default : []

/** The core entries by letter with the feature entries added under their own letters; throws on a feature entry with no known letter. */
export function withFeatures(byLetter, features = []) {
  for (const e of features) if (!LETTERS.includes(e?.letter)) throw new Error(`features.mjs: ${e?.name ?? 'an entry'} has no known letter (${e?.letter})`)
  return Object.fromEntries(LETTERS.map((l) => [l, [...(byLetter[l] ?? []), ...features.filter((e) => e.letter === l)]]))
}
const ALL_BY_LETTER = withFeatures(BY_LETTER, FEATURE_MOVES)

export const MOVES = LETTERS.flatMap((letter) => ALL_BY_LETTER[letter].map((e) => ({
  ...e,
  letter,
  ...(e.drives === undefined && LAYER_DRIVES.has(e.name) ? { drives: true } : {}),
  ...(e.needsHooks === undefined && LEGACY_HOOKS[e.name] ? { needsHooks: LEGACY_HOOKS[e.name] } : {}),
  ...(e.measures === undefined && MEASURES.has(e.name) ? { measures: true } : {}),
  ...(e.heavy === undefined && (HEAVY[e.name] || HEAVY_MOVES.includes(e.name)) ? { heavy: HEAVY[e.name] ?? true } : {}),
})))

export const HEAD = [
  'theater.mjs — drive Jordan\'s running Hindsight app over CDP (port 9333) from the command line.',
  'Plain Node 22 (built-in fetch and WebSocket), no Playwright. Never closes or reloads the app.',
]
export const OPTIONS = [
  'Options: --port <cdp port, 9333>, --server <app url, http://127.0.0.1:8177>, --page <main|output>',
  '(which app window: the main one, or the picture window `popout on` opens). --priority <idle|below|normal|above>',
  '(default below): the Windows priority class `install` launches the app\'s whole tree at; raise it',
  '(--priority normal or above) for frame-rate measurement work.',
  'Every match a move opens is opened on the measuring settings (1080p, fov 104, nothing else stored), with',
  'the player\'s own saved first and put back at the app\'s next start or by `defaults off`. --my-settings',
  'opens it on the player\'s own settings instead.',
  '--rig <name> (or $env:THEATER_RIG): drive the app that runs as a service on a rig, named in the',
  'private <data>/theater/rigs.json (tools/theater/rigs.example.json): one ssh tunnel per command to free',
  'local ports, ended with the command; launch, close and install run the rig\'s control command; a move that assumes',
  'this PC exits 11 naming why (`rig` lists the rigs, rigLib.mjs classifies the moves).',
  'An id a move starts with (<matchId>) may be its first characters: it is looked up and named, and one',
  'that names nothing, or several, exits 2 at once.',
]

export const NO_PROOF = 'no proof yet'

export function findMove(name, entries = MOVES) {
  return entries.find((e) => e.name === name) ?? null
}

function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
  }
  return d[a.length][b.length]
}

/** The n names closest to <name>: a prefix or substring match first, then by edit distance. */
export function closest(name, entries = MOVES, n = 3) {
  const w = String(name ?? '').toLowerCase()
  const score = (e) => (e.name.startsWith(w) || w.startsWith(e.name) ? 0 : e.name.includes(w) ? 1 : 2) * 100 + editDistance(w, e.name)
  return [...entries].sort((a, b) => score(a) - score(b) || a.name.localeCompare(b.name)).filter((e) => score(e) < 200 || editDistance(w, e.name) <= Math.max(2, w.length / 2)).slice(0, n).map((e) => e.name)
}

const drillWord = (e) => (e.drill ? `drill: needs ${e.drill.needs}` : 'drill: NO CASE')

/** `help`: every move by letter, one line each. */
export function helpTable(entries = MOVES) {
  const lines = [...HEAD, '', 'Every move is one registry entry (tools/theater/moves); `help <move>` for its usage, verdict and drill.', '']
  const w = Math.max(...entries.map((e) => e.name.length))
  for (const letter of LETTERS) {
    const list = entries.filter((e) => e.letter === letter)
    if (!list.length) continue
    lines.push(`${letter.toUpperCase()}: ${LETTER_TITLES[letter]}`)
    for (const e of list) lines.push(`  ${e.name.padEnd(w)}  ${e.does}${e.verdict ? '' : `  [${NO_PROOF}]`}${e.drill ? '' : '  [no drill case]'}`)
    lines.push('')
  }
  lines.push(...OPTIONS)
  return lines
}

/** `help <move>`: its usage, what it does, its detail, its verdict and its drill. */
export function helpMove(e) {
  return [
    `node tools/theater.mjs ${e.name}${e.args ? ` ${e.args}` : ''}`,
    `  ${e.does}`,
    ...(e.detail?.length ? ['', ...e.detail] : []),
    '',
    `verdict: ${e.verdict ?? NO_PROOF}`,
    drillWord(e),
    ...(e.needsHooks?.length ? [`needs page hooks: ${e.needsHooks.join(', ')} (checked before it runs: exit 6 naming a missing one)`] : []),
    ...(e.drives ? ['drives the app: checks the app slot first (exit 9 while another lane holds it) and writes a mark'] : []),
    ...(e.measures ? ['measures: refuses to run off the measuring settings (exit 7 with the command to run); --current-settings runs it on the settings as they are'] : []),
    ...(e.heavy ? [`${e.heavy === true ? 'heavy' : 'heavy when it loads, exports or records'}: takes the PC's heavy-job lock before it changes anything (exit 10 when it cannot)`] : []),
    `letter:${e.letter}${e.legacy ? ' (legacy: dispatched by theater.mjs itself)' : ''}`,
  ]
}

const cell = (s) => String(s ?? '').replace(/\|/g, '\\|')

/** docs/theater-moves.md, generated: a table per letter, then each move's usage. */
export function movesMarkdown(entries = MOVES) {
  const out = [
    '<!-- Generated by `node tools/theater.mjs moves --md` from tools/theater/moves/*.mjs. Do not edit by hand. -->',
    '',
    '# Theater moves',
    '',
    'Every move of `node tools/theater.mjs` is one entry in the move registry (`tools/theater/registry.mjs`).',
    `A move without a verdict does not prove its result yet ("${NO_PROOF}"); a move without a drill case is NO CASE in \`theater.mjs drill\`.`,
    '',
  ]
  for (const letter of LETTERS) {
    const list = entries.filter((e) => e.letter === letter)
    if (!list.length) continue
    out.push(`## ${letter}: ${LETTER_TITLES[letter]}`, '', '| move | args | does | verdict | drill |', '| --- | --- | --- | --- | --- |')
    for (const e of list) out.push(`| \`${e.name}\` | ${e.args ? `\`${cell(e.args)}\`` : ''} | ${cell(e.does)} | ${cell(e.verdict ?? NO_PROOF)} | ${e.drill ? e.drill.needs : 'NO CASE'} |`)
    out.push('')
  }
  out.push('## Usage', '')
  for (const e of entries) {
    if (!e.detail?.length) continue
    out.push(`### ${e.name}`, '', '```', ...e.detail, '```', '')
  }
  out.push(...OPTIONS.map((l) => l), '')
  return out.join('\n')
}

export const SKILL_BEGIN = '<!-- theater-moves:begin -->'
export const SKILL_END = '<!-- theater-moves:end -->'

/** <text> with the block between the theater-moves markers replaced by <block>; throws without both markers. */
export function withSkillBlock(text, block) {
  const a = text.indexOf(SKILL_BEGIN)
  const b = text.indexOf(SKILL_END)
  if (a < 0 || b < 0 || b < a) throw new Error(`no ${SKILL_BEGIN} ... ${SKILL_END} block in the file`)
  return `${text.slice(0, a + SKILL_BEGIN.length)}\n${block.trimEnd()}\n${text.slice(b)}`
}

/** A skill's compact block: one line per move, by letter. */
export function skillBlock(entries = MOVES) {
  const lines = []
  for (const letter of LETTERS) {
    const list = entries.filter((e) => e.letter === letter)
    if (!list.length) continue
    lines.push(`**${letter}**: ${LETTER_TITLES[letter]}`, '')
    for (const e of list) lines.push(`- \`${e.name}${e.args ? ` ${e.args}` : ''}\`: ${e.does}${e.verdict ? '' : ` (${NO_PROOF})`}`)
    lines.push('')
  }
  return lines.join('\n')
}

/** Whether <entry> with these words takes the heavy-job lock. */
export const isHeavy = (entry, argv) => (typeof entry.heavy === 'function' ? !!entry.heavy(argv) : !!entry.heavy)

/** What is wrong with the entries (empty: nothing). */
export function registryProblems(entries = MOVES) {
  const out = []
  const seen = new Set()
  for (const e of entries) {
    if (!e.name || typeof e.name !== 'string') { out.push(`an entry without a name in ${e.letter}`); continue }
    if (seen.has(e.name)) out.push(`${e.name}: the name is used twice`)
    seen.add(e.name)
    if (typeof e.args !== 'string') out.push(`${e.name}: args is not a string`)
    if (!e.does) out.push(`${e.name}: no does line`)
    if (!LETTERS.includes(e.letter)) out.push(`${e.name}: unknown letter ${e.letter}`)
    if (e.drill && (!['none', 'app', 'match'].includes(e.drill.needs) || typeof e.drill.run !== 'function')) out.push(`${e.name}: a drill case needs needs: none|app|match and a run function`)
    if (e.measures === undefined && !NOT_MEASURING[e.name] && NUMBERS.test(`${e.does} ${e.verdict ?? ''}`)) out.push(`${e.name}: speaks of numbers from the app; say measures: true, false or (argv) => boolean`)
    if (!e.legacy) {
      if (!e.verdict) out.push(`${e.name}: a non-legacy move needs a verdict`)
      if (!e.drill) out.push(`${e.name}: a non-legacy move needs a drill case`)
      if (typeof e.run !== 'function') out.push(`${e.name}: a non-legacy move needs a run function`)
    }
  }
  return out
}
