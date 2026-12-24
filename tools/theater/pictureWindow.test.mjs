// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// pictureWindow.test.mjs — the tool finds the picture's own window, reaches the app's hooks from it,
// and the pop-out's drill says what broke (node --test).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { APP_JS, pageOf, PICTURE_JS } from './cdp.mjs'
import moves from './moves/actMoves.mjs'

const page = (title, url = 'about:blank') => ({ type: 'page', title, url })
const main = page('Hindsight', 'http://127.0.0.1:8177/')

test('--page output is the picture window under its title now and before; the main page is never it', () => {
  const now = page('Hindsight picture')
  assert.equal(pageOf([now, main], 'output'), now)
  assert.equal(pageOf([now, main]), main)
  for (const old of ['Hindsight output', 'Installation 08 output']) assert.equal(pageOf([main, page(old)], 'output')?.title, old)
  assert.equal(pageOf([main, page('Downloads', 'edge://downloads')], 'output'), undefined)
  assert.equal(pageOf([now]), undefined)
})

test("the title the tool looks for is the one the app gives the window", () => {
  const src = fs.readFileSync(new URL('../../web/src/screens/pictureWindow.ts', import.meta.url), 'utf8')
  const title = /doc\.title = '([^']+)'/.exec(src)?.[1]
  assert.ok(pageOf([page(title)], 'output'), title)
})

test("a picture taken in that window waits for the app's own draw", async () => {
  const seen = []
  const app = { __it3dState: {}, __it3dWake: () => seen.push('wake'), __it3dDraw: { settle: async () => seen.push('settle') } }
  const run = (window) => new Function('window', 'requestAnimationFrame', `return ${PICTURE_JS}`)(window, (f) => f())
  await run({ opener: app })
  await run(app)
  assert.deepEqual(seen, ['wake', 'settle', 'wake', 'settle'])
  // A page some other site opened keeps to itself.
  const alone = { opener: {} }
  assert.equal(new Function('window', `return ${APP_JS}`)(alone), alone)
})

test("the pop-out's drill puts the picture back and says what broke", async () => {
  const drill = moves.find((m) => m.name === 'popout').drill
  const calls = []
  const tool = async (args) => {
    calls.push(args.join(' '))
    if (args[0] === 'eval') return { code: 0, last: 'false', out: 'false' }
    if (args[0] === 'shot') return { code: 5, last: 'FAIL no window', out: '' }
    return { code: 0, last: 'ok', out: 'ok' }
  }
  const r = await drill.run({ tool })
  assert.equal(r.ok, false)
  assert.match(r.detail, /shot of that window exit 5: FAIL no window \/ Space in that window: playing reads false, not true/)
  assert.equal(calls.at(-1), 'popout off')
  assert.ok(calls.includes('key Space --page output'))
})
