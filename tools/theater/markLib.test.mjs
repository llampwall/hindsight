// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// node --test tools/theater/markLib.test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { jpegSize } from './captureLib.mjs'
import { barArgs, clearShots, markedPath, notEvidenceLine, wrapText, writeMarked } from './markLib.mjs'

test('a marked picture never has the asked name', () => {
  assert.equal(markedPath('C:\\x\\above.jpg', 'FAILED'), 'C:\\x\\above.FAILED.jpg')
  assert.equal(markedPath('above.JPEG', 'FAILED'), 'above.FAILED.jpg')
  assert.equal(markedPath('routes-95.5', 'FAILED'), 'routes-95.5.FAILED.jpg')
})

test('the reason wraps at spaces, a long word is broken, nothing is lost', () => {
  assert.deepEqual(wrapText('near geometry covers 85% of the frame', 16), ['near geometry', 'covers 85% of', 'the frame'])
  assert.deepEqual(wrapText('abcdefghij kl', 4), ['abcd', 'efgh', 'ij', 'kl'])
  assert.deepEqual(wrapText('', 10), [])
})

test('the bar draws a percent sign and a colon as text', () => {
  const f = barArgs('a.jpg', 'b.jpg', ['covers 85%: no'], 20).join(' ')
  assert.match(f, /expansion=none:text='covers 85%\\: no'/)
  assert.match(f, /pad=iw:ih\+47:0:47/)
})

test('clearShots removes the asked picture and its marked one, and nothing else', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mark-'))
  const at = (n) => path.join(dir, n)
  for (const n of ['a.jpg', 'a.FAILED.jpg', 'a.UNPROVEN.jpg', 'ab.jpg']) fs.writeFileSync(at(n), 'x')
  clearShots(at('a.jpg'))
  assert.deepEqual(fs.readdirSync(dir), ['ab.jpg'])
  clearShots(at('a.jpg'))
})

test('writeMarked draws the bar on a picture of an odd size', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mark-'))
  const src = path.join(dir, 'src.jpg')
  if (spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x204060:s=640x360', '-vf', 'format=yuvj444p,crop=639:357', '-frames:v', '1', src], { windowsHide: true }).status !== 0) return t.skip('no ffmpeg')
  const { width, height } = jpegSize(fs.readFileSync(src))
  assert.deepEqual([width, height], [639, 357])
  assert.equal(writeMarked(fs.readFileSync(src), path.join(dir, 'odd.jpg'), 'UNPROVEN', 'no look').bar, true)
})

test('writeMarked: the bar is above the picture, and the asked name stays empty', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mark-'))
  const src = path.join(dir, 'src.jpg')
  if (spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x204060:s=640x360', '-frames:v', '1', src], { windowsHide: true }).status !== 0) return t.skip('no ffmpeg')
  const asked = path.join(dir, 'above.jpg')
  const r = writeMarked(fs.readFileSync(src), asked, 'FAILED', "near geometry covers 85% of the frame; the subject's point 2 is hidden by the map: 1.20 u")
  assert.deepEqual(r, { file: path.join(dir, 'above.FAILED.jpg'), bar: true })
  assert.equal(fs.existsSync(asked), false)
  assert.deepEqual(fs.readdirSync(dir).sort(), ['above.FAILED.jpg', 'src.jpg'])
  const s = jpegSize(fs.readFileSync(r.file))
  assert.equal(s.width, 640)
  assert.ok(s.height > 380, `${s.height}`)
  assert.match(notEvidenceLine(asked, r), /^NOT EVIDENCE: .*above\.FAILED\.jpg, and nothing is at/)
  assert.match(notEvidenceLine(asked, null), /no picture was saved/)
})
