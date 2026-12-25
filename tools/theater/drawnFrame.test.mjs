// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// drawnFrame.test.mjs — every picture waits for the draw thread to draw the page's frame, and one
// it never draws is marked UNPROVEN with exit 7 (cdp.mjs awaitPicture, writePicture) (node --test).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { awaitPicture, DRAWN_JS, drawnGap, PICTURE_JS, PICTURE_UNPROVEN_EXIT, writePicture } from './cdp.mjs'

/**
 * A fake page over `send`: PICTURE_JS answers at once; DRAWN_JS runs against `app` (a window), whose
 * draw thread draws the next frame of `drawnSeq` at each read (the last one stays).
 */
function fakePage({ asked, drawnSeq, thread = true, playing = false }) {
  const calls = []
  let i = 0
  const app = { __it3dState: {}, __it3dWake: () => {}, __it3dPlayer: { now: () => ({ frame: asked, seconds: asked / 60, playing, speed: 1 }) } }
  if (thread) app.__it3dDraw = { frame: null }
  const send = async (method, params) => {
    calls.push(params.expression === PICTURE_JS ? 'picture' : params.expression === DRAWN_JS ? 'drawn' : method)
    if (params.expression === DRAWN_JS) {
      if (thread) app.__it3dDraw.frame = { film: drawnSeq[Math.min(i++, drawnSeq.length - 1)] }
      return { result: { result: { value: new Function('window', `return ${DRAWN_JS}`)(app) } } }
    }
    return { result: { result: {} } }
  }
  return { send, calls }
}

/** A clock that moves only when the wait sleeps, so a 30 s wait runs at once. */
function fakeTime() {
  let t = 0
  return { clock: () => t, sleep: async (ms) => { t += ms } }
}

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9])

test('frames equal: the picture is proven at once and written under its name', async () => {
  const { send, calls } = fakePage({ asked: 46782, drawnSeq: [46782] })
  const said = []
  const pic = await awaitPicture(send, { log: (l) => said.push(l), ...fakeTime() })
  assert.equal(pic.thread, true)
  assert.equal(pic.proven, true)
  assert.equal(pic.waitedMs, 0)
  assert.deepEqual(calls, ['picture', 'drawn'])
  assert.deepEqual(said, [])
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drawn-frame-'))
  const w = writePicture(path.join(dir, 'a.jpg'), jpeg, pic, { log: () => {} })
  assert.equal(w.code, 0)
  assert.ok(fs.existsSync(path.join(dir, 'a.jpg')))
})

test('frames differ, then the draw thread catches up inside the wait: proven, and the wait is said', async () => {
  const drawnSeq = [1740, ...Array(20).fill(1740), 46782]
  const { send } = fakePage({ asked: 46782, drawnSeq })
  const said = []
  const pic = await awaitPicture(send, { log: (l) => said.push(l), ...fakeTime() })
  assert.equal(pic.proven, true)
  assert.equal(pic.drawn, 46782)
  assert.ok(pic.waitedMs > 0 && pic.waitedMs < 30000, String(pic.waitedMs))
  // A progress line every few seconds with both frames, then the line that it was drawn.
  assert.match(said[0], /it drew frame 1740, the page's frame is 46782/)
  assert.match(said.at(-1), /^drawn: the draw thread drew frame 46782, the page's frame is 46782 \(waited [\d.]+ s/)
})

test('frames never meet: UNPROVEN name, exit 7, both frames on the last line, nothing at the asked name', async () => {
  const { send } = fakePage({ asked: 46782, drawnSeq: [1740] })
  const said = []
  const pic = await awaitPicture(send, { log: (l) => said.push(l), ...fakeTime() })
  assert.equal(pic.proven, false)
  assert.ok(pic.waitedMs >= 30000)
  // One line every 3 s across the 30 s.
  assert.ok(said.length >= 9, String(said.length))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drawn-frame-'))
  const file = path.join(dir, 'score.jpg')
  const out = []
  const w = writePicture(file, jpeg, pic, { log: (l) => out.push(l) })
  assert.equal(w.code, PICTURE_UNPROVEN_EXIT)
  assert.equal(w.code, 7)
  assert.equal(fs.existsSync(file), false)
  assert.ok(fs.existsSync(path.join(dir, 'score.UNPROVEN.jpg')))
  assert.match(out[0], /^FAIL not drawn: the draw thread drew frame 1740, the page's frame is 46782 after 30 s/)
  assert.match(out.at(-1), /^NOT EVIDENCE: the draw thread drew frame 1740, not the page's frame 46782; its picture is .*score\.UNPROVEN\.jpg/)
})

test('no draw thread: nothing waits and nothing changes', async () => {
  const { send, calls } = fakePage({ asked: 46782, drawnSeq: [0], thread: false })
  const said = []
  const pic = await awaitPicture(send, { log: (l) => said.push(l), ...fakeTime() })
  assert.deepEqual(pic, { thread: false, proven: true, drawn: null, asked: null, waitedMs: 0, line: null, why: null })
  assert.deepEqual(calls, ['picture', 'drawn'])
  assert.deepEqual(said, [])
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drawn-frame-'))
  assert.equal(writePicture(path.join(dir, 'b.jpg'), jpeg, pic, { log: () => {} }).code, 0)
  assert.ok(fs.existsSync(path.join(dir, 'b.jpg')))
})

test('the gap: one frame apart passes, two do not; a playing film also allows one poll of film; no answer is not proven', () => {
  assert.equal(drawnGap(null), null)
  assert.equal(drawnGap({ drawn: 100, asked: 101 }).ok, true)
  assert.equal(drawnGap({ drawn: 100, asked: 102 }).ok, false)
  assert.equal(drawnGap({ drawn: null, asked: 102 }).ok, false)
  // 60 frames a second at speed 1: 15 frames in a 250 ms poll, plus the one.
  assert.equal(drawnGap({ drawn: 100, asked: 115, playing: true, fps: 60, speed: 1 }).ok, true)
  assert.equal(drawnGap({ drawn: 100, asked: 130, playing: true, fps: 60, speed: 1 }).ok, false)
  assert.equal(drawnGap(undefined).ok, false)
})
