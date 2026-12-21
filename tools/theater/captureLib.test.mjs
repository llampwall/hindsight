// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { jpegSize, proveJpeg, viewportLabel, viewportPixels } from './captureLib.mjs'

/** A JPEG's header bytes: SOI, APP0, a DHT (0xC4, a SOF-range marker that is not a frame), SOF<n> w x h, SOS. */
function fakeJpeg(width, height, sof = 0xc0) {
  const seg = (m, body) => Buffer.concat([Buffer.from([0xff, m, (body.length + 2) >> 8, (body.length + 2) & 0xff]), body])
  const sofBody = Buffer.from([8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0])
  return Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')), seg(0xc4, Buffer.alloc(5)), Buffer.from([0xff]), seg(sof, sofBody), seg(0xda, Buffer.alloc(4)), Buffer.from([0x12, 0x34, 0xff, 0xd9])])
}

test('jpegSize reads the frame header past APP0, a DHT and a fill byte', () => {
  assert.deepEqual(jpegSize(fakeJpeg(1920, 1080)), { width: 1920, height: 1080 })
  assert.deepEqual(jpegSize(fakeJpeg(390, 844, 0xc2)), { width: 390, height: 844 }, 'progressive SOF2')
  assert.match(jpegSize(Buffer.from('\x89PNG....', 'latin1')).error, /no SOI/)
  assert.match(jpegSize(fakeJpeg(10, 10).subarray(0, 30)).error, /truncated|ends before/)
  assert.match(jpegSize(Buffer.from([0xff, 0xd8, 0xff, 0xda, 0, 2])).error, /SOF missing/)
})

test('proveJpeg: written, decodes, and the size wanted (within a pixel)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capturelib-'))
  try {
    const f = path.join(dir, 'a.jpg')
    assert.match(proveJpeg(f).line, /was not written/)
    fs.writeFileSync(f, '')
    assert.match(proveJpeg(f).line, /is empty/)
    fs.writeFileSync(f, 'not a picture')
    assert.match(proveJpeg(f).line, /does not decode/)
    fs.writeFileSync(f, fakeJpeg(1921, 1080))
    const vp = { w: 1280, h: 720, dpr: 1.5 }
    assert.deepEqual(viewportPixels(vp), { width: 1920, height: 1080 })
    const ok = proveJpeg(f, viewportPixels(vp), viewportLabel(vp))
    assert.equal(ok.ok, true, ok.line)
    assert.match(ok.line, /a 1921x1080 JPEG, .* the size of the viewport 1280x720 CSS px at 1.5x/)
    const bad = proveJpeg(f, { width: 390, height: 844 }, 'the asked 390x844')
    assert.equal(bad.ok, false)
    assert.match(bad.line, /is 1921x1080, not 390x844 \(the asked 390x844\)/)
  } finally {
    // The one file, then the emptied folder (never a recursive delete).
    try { fs.unlinkSync(path.join(dir, 'a.jpg')) } catch {}
    fs.rmdirSync(dir)
  }
})
