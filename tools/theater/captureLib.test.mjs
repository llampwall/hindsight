// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { captureFormat, jpegSize, pngSize, proveJpeg, viewportLabel, viewportPixels } from './captureLib.mjs'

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

/** A PNG's first bytes: the signature and its IHDR chunk. */
function fakePng(width, height) {
  const b = Buffer.alloc(33)
  Buffer.from('89504e470d0a1a0a0000000d', 'hex').copy(b)
  b.write('IHDR', 12, 'latin1')
  b.writeUInt32BE(width, 16)
  b.writeUInt32BE(height, 20)
  return b
}

test('a .png name is captured and proven as a PNG, any other as a JPEG', () => {
  assert.deepEqual(captureFormat('C:\\x\\a.PNG'), { format: 'png' })
  assert.deepEqual(captureFormat('a.jpg'), { format: 'jpeg', quality: 80 })
  assert.deepEqual(captureFormat('a.png.bak'), { format: 'jpeg', quality: 80 })
  assert.deepEqual(pngSize(fakePng(1904, 1021)), { width: 1904, height: 1021 })
  assert.match(pngSize(fakeJpeg(10, 10)).error, /no signature/)
  assert.match(pngSize(fakePng(0, 5)).error, /header of 0x5/)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capturelib-'))
  const f = path.join(dir, 'a.png')
  try {
    fs.writeFileSync(f, fakePng(1920, 1080))
    const p = proveJpeg(f, { width: 1920, height: 1080 })
    assert.equal(p.ok, true, p.line)
    assert.match(p.line, /a 1920x1080 PNG/)
    // A JPEG under a .png name is what `shot` wrote before: refused now.
    fs.writeFileSync(f, fakeJpeg(1920, 1080))
    assert.match(proveJpeg(f).line, /does not decode: not a PNG/)
  } finally {
    try { fs.unlinkSync(f) } catch {}
    fs.rmdirSync(dir)
  }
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
