// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildLacksLayer, duplicateNames, lacksLayerLine, LAYERS_SOURCE, layerListLines, mismatches, needsLayerDetail, onOff, parseWith, registryLayerNames, resolveLayer, resolveWith, switchCaseResult } from './layersLib.mjs'
import LAYER_MOVES from './moves/layers.mjs'

const ROWS = [
  { name: 'hud', label: 'HUD', group: 'hud', on: true, default: true },
  { name: 'team-outline', label: 'Team outline', group: 'overlay', on: false, default: true },
  { name: 'shot-lines', label: 'Shot lines', group: 'aid', on: false, default: false },
  { name: 'death-markers', label: 'Death markers', group: 'aid', on: true, default: false },
  { name: 'bloom', label: 'Bloom', group: 'post', on: true, default: true },
]

test('resolveLayer takes the name, the folded name or the drawer label words', () => {
  assert.equal(resolveLayer('shot-lines', ROWS).row.name, 'shot-lines')
  assert.equal(resolveLayer('Shot lines', ROWS).row.name, 'shot-lines')
  assert.equal(resolveLayer('shotLines', ROWS).row.name, 'shot-lines')
  assert.equal(resolveLayer('death markers', ROWS).row.name, 'death-markers')
  assert.equal(resolveLayer('team outline', ROWS).row.name, 'team-outline')
  assert.match(resolveLayer('nope', ROWS).error, /no layer "nope"; have: hud, team-outline/)
  assert.match(resolveLayer('bloom', ROWS, 'aid').error, /no aid layer "bloom"; have: shot-lines, death-markers/)
})

test('onOff and parseWith', () => {
  assert.equal(onOff('on'), true)
  assert.equal(onOff('OFF'), false)
  assert.equal(onOff('maybe'), null)
  assert.deepEqual(parseWith('minimap=off,shot lines=on'), { pairs: [{ words: 'minimap', on: false }, { words: 'shot lines', on: true }] })
  assert.match(parseWith('minimap').error, /use name=on or name=off/)
  assert.match(parseWith('').error, /--with takes/)
  assert.deepEqual(resolveWith([{ words: 'Shot lines', on: true }], ROWS), { sets: [{ name: 'shot-lines', on: true }] })
  assert.match(resolveWith([{ words: 'x', on: true }], ROWS).error, /^--with: no layer "x"/)
})

test('layerListLines groups, marks the changed ones and counts them', () => {
  const lines = layerListLines(ROWS)
  assert.equal(lines[0], 'hud:')
  assert.ok(lines.some((l) => /^ {2}\* team-outline\s+off\s+\(default on\)/.test(l)))
  assert.ok(lines.some((l) => /^ {4}hud\s+on\s+\(default on\)/.test(l)))
  assert.equal(lines.at(-1), '5 layers, 2 changed from the default (marked *)')
})

test('duplicateNames and mismatches', () => {
  assert.deepEqual(duplicateNames([...ROWS, ROWS[0]]), ['hud'])
  assert.deepEqual(duplicateNames(ROWS), [])
  assert.deepEqual(mismatches({ a: true, b: false }, { a: true, b: true }), ['b is on, wanted off'])
})

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

test('registryLayerNames reads the names layersHook.ts declares', () => {
  assert.deepEqual(registryLayerNames(`levelLayer(p, { name: 'hud', label: 'HUD' }), flag('minimap', 'Minimap'), switchLayer({ name: 'scoreboard', label: 'S' }), flag('minimap', 'again')`), ['hud', 'minimap', 'scoreboard'])
})

// The page's layer registry is page code: a checkout without it (the tool ahead of its page side) skips this read.
const NO_SOURCE = !fs.existsSync(path.join(REPO, LAYERS_SOURCE)) && `no ${LAYERS_SOURCE} in this checkout`
test('the checkout\'s layersHook.ts declares the core layers', { skip: NO_SOURCE }, () => {
  const real = registryLayerNames(fs.readFileSync(path.join(REPO, LAYERS_SOURCE), 'utf8'))
  for (const n of ['hud', 'scoreboard', 'page-chrome', 'timeline', 'bloom']) assert.ok(real.includes(n), n)
})

test('buildLacksLayer: a name the registry knows and the page does not list', () => {
  const known = ['hud', 'scoreboard', 'page-chrome']
  assert.equal(buildLacksLayer('scoreboard', ROWS, known), 'scoreboard')
  assert.equal(buildLacksLayer('Page chrome', ROWS, known), 'page-chrome', 'by its folded words')
  assert.equal(buildLacksLayer('hud', ROWS, known), null, 'listed: not lacking')
  assert.equal(buildLacksLayer('nonsense', ROWS, known), null, 'unknown to both: an error, not an older build')
  assert.equal(needsLayerDetail('scoreboard'), 'needs layer scoreboard (the build is older than it)')
  assert.match(lacksLayerLine('scoreboard', 'layer'), /^this build has no layer scoreboard \(needed by layer; the build is older than scoreboard\)/)
})

test('switchCaseResult: lacking layers SKIP, a listed one that does not hold FAILs', () => {
  const skip = switchCaseResult({ aid: 'shot-lines', held: ['timeline'], lacks: ['scoreboard', 'page-chrome'] })
  assert.equal(skip.skip, true)
  assert.match(skip.detail, /^needs layer scoreboard \(the build is older than it\); needs layer page-chrome/)
  const fail = switchCaseResult({ aid: 'shot-lines', lacks: ['scoreboard'], bad: ['timeline off: exit 7 (x), reads on'] })
  assert.equal(fail.ok, false)
  assert.match(fail.detail, /^timeline off/)
  assert.deepEqual(switchCaseResult({ aid: 'shot-lines', held: ['scoreboard'] }), { ok: true, detail: 'shot-lines by its label, then scoreboard by name: each read back and put back' })
})

/** A fake page for the `layer` drill case: a list without the step 1d layers; `stuck` names a layer whose set does not hold. */
function fakeLayerCtx(rows, stuck = null) {
  const list = rows.map((r) => ({ ...r }))
  return {
    repoRoot: REPO,
    tool: async (args) => {
      if (args[0] === 'eval') { const out = JSON.stringify(list); return { code: 0, out: `${out}\n`, last: out } }
      if (args[0] === 'layer') {
        const on = args.at(-1) === 'on'
        const words = args.slice(1, -1).join(' ')
        const row = list.find((r) => r.name === words || r.label === words)
        if (!row) return { code: 1, out: '', last: `FAIL no layer ${words}` }
        if (row.name !== stuck) row.on = on
        return { code: 0, out: '', last: `${row.name} ${on ? 'on' : 'off'}` }
      }
      return { code: 1, out: '', last: 'unexpected' }
    },
  }
}

// The case tells an older build from a missing layer by the checkout's layersHook.ts: without it, skipped.
test('the layer drill case: a build without the switch layers is SKIP naming each, a listed one that does not hold is FAIL', { skip: NO_SOURCE }, async () => {
  const layer = LAYER_MOVES.find((e) => e.name === 'layer')
  const old = [{ name: 'shot-lines', label: 'Shot lines', group: 'aid', on: false, default: false }, { name: 'hud', label: 'HUD', group: 'hud', on: true, default: true }]
  const a = await layer.drill.run(fakeLayerCtx(old))
  assert.equal(a.skip, true, a.detail)
  for (const n of ['scoreboard', 'page-chrome', 'timeline']) assert.match(a.detail, new RegExp(`needs layer ${n} \\(the build is older than it\\)`))
  const withTimeline = [...old, { name: 'timeline', label: 'Timeline', group: 'chrome', on: true, default: true }]
  const b = await layer.drill.run(fakeLayerCtx(withTimeline, 'timeline'))
  assert.equal(b.ok, false)
  assert.match(b.detail, /^timeline off/)
})