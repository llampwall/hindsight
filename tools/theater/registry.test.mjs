// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// registry.test.mjs — the move registry's rules (node --test): every verb theater.mjs dispatches
// (each `case '<x>'` of its switch, each `cmd === '<x>'` of its if-chain) has an entry, names are
// unique, every non-legacy entry has a verdict, a drill case and a run, and docs/theater-moves.md
// is what `moves --md` would write now.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MOVES, LETTERS, withFeatures, findMove, closest, registryProblems, movesMarkdown, withSkillBlock, skillBlock, helpMove, SKILL_BEGIN, SKILL_END } from './registry.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const theater = fs.readFileSync(path.join(here, '..', 'theater.mjs'), 'utf8')

/** The verbs theater.mjs dispatches itself: its switch's cases and its if-chain's `cmd === '<x>'` blocks. */
function dispatchedVerbs(src) {
  const verbs = new Set()
  for (const m of src.matchAll(/^\s*case '([^']+)':/gm)) verbs.add(m[1])
  for (const m of src.matchAll(/^if \(cmd === '([^']+)'\)/gm)) verbs.add(m[1])
  return verbs
}

test('every verb theater.mjs dispatches has a registry entry', () => {
  const verbs = dispatchedVerbs(theater)
  // The core verbs alone (no moves/features.mjs) are about 40: fewer than 30 means the scan broke.
  assert.ok(verbs.size > 30, `found only ${verbs.size} verbs: the scan is broken`)
  const missing = [...verbs].filter((v) => !findMove(v))
  assert.deepEqual(missing, [])
})

test('every legacy entry is a verb theater.mjs still dispatches', () => {
  const verbs = dispatchedVerbs(theater)
  const stale = MOVES.filter((e) => e.legacy && !e.run && !verbs.has(e.name)).map((e) => e.name)
  assert.deepEqual(stale, [])
})

test('the registry has no problems: unique names, verdict and drill on every non-legacy entry', () => {
  assert.deepEqual(registryProblems(), [])
})

test('registryProblems names a duplicate, and a non-legacy entry without verdict or drill', () => {
  const run = async () => 0
  const fake = [
    { name: 'a', letter: 'find', args: '', does: 'x', verdict: 'v', drill: { needs: 'none', run }, run },
    { name: 'a', letter: 'find', args: '', does: 'x', verdict: null, drill: null, legacy: true },
    { name: 'b', letter: 'look', args: '', does: 'x', verdict: null, drill: null, run },
  ]
  const p = registryProblems(fake)
  assert.ok(p.some((l) => l.startsWith('a: the name is used twice')))
  assert.ok(p.some((l) => l.startsWith('b: a non-legacy move needs a verdict')))
  assert.ok(p.some((l) => l.startsWith('b: a non-legacy move needs a drill case')))
})

test('every entry belongs to a letter, in letter order', () => {
  const order = MOVES.map((e) => LETTERS.indexOf(e.letter))
  assert.ok(order.every((x, i) => x >= 0 && (i === 0 || x >= order[i - 1])))
})

test('docs/theater-moves.md is fresh (run: node tools/theater.mjs moves --md)', () => {
  const disk = fs.readFileSync(path.join(here, '..', '..', 'docs', 'theater-moves.md'), 'utf8')
  assert.equal(disk.replace(/\r\n/g, '\n'), movesMarkdown().replace(/\r\n/g, '\n'))
})

test('closest names the near moves for a typo', () => {
  assert.equal(closest('lok')[0], 'look')
  assert.equal(closest('frezes')[0], 'freezes')
  assert.ok(closest('layr').includes('layer'))
})

test('withSkillBlock replaces only the marked block, and refuses a file without markers', () => {
  const text = `# skill\n\nbefore\n${SKILL_BEGIN}\nold\n${SKILL_END}\nafter\n`
  const out = withSkillBlock(text, 'new block\n')
  assert.equal(out, `# skill\n\nbefore\n${SKILL_BEGIN}\nnew block\n${SKILL_END}\nafter\n`)
  assert.throws(() => withSkillBlock('no markers', 'x'), /theater-moves:begin/)
  assert.ok(skillBlock().includes('`look '))
})

test('help for a move prints its usage, verdict or no proof yet, and its drill', () => {
  const look = helpMove(findMove('look')).join('\n')
  assert.match(look, /^node tools\/theater\.mjs look <subject>/)
  assert.match(look, /^verdict: exit 7/m)
  assert.match(helpMove(findMove('seek')).join('\n'), /^verdict: no proof yet$/m)
  assert.match(helpMove(findMove('state')).join('\n'), /^drill: needs app$/m)
})

test('withFeatures: feature entries join their letters after the core ones; an unknown letter throws; none is the core alone', () => {
  const core = { find: [{ name: 'a' }], look: [{ name: 'b' }] }
  const got = withFeatures(core, [{ name: 'f', letter: 'look' }])
  assert.deepEqual(got.look.map((e) => e.name), ['b', 'f'])
  assert.deepEqual(got.find.map((e) => e.name), ['a'])
  assert.deepEqual(withFeatures(core).look.map((e) => e.name), ['b'])
  assert.throws(() => withFeatures(core, [{ name: 'x', letter: 'nope' }]), /x has no known letter/)
})
