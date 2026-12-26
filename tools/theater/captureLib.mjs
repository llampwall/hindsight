// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// captureLib.mjs — the file proof of the CAPTURE moves (moves/capture.mjs): a capture is done
// only when the file it names is on disk, decodes as a JPEG (a PNG under a .png name), and is the
// size the page was laid out at. Before this, `shot` wrote whatever the page returned and printed its name, and the
// drill showed it as NO PROOF.
//
// jpegSize reads the frame header (SOF0..SOF15 but DHT, JPG and DAC) for its dimensions: a small
// pure parser, no image library. proveJpeg checks a written file against the size it should be:
// the page's viewport in device pixels (CSS size times devicePixelRatio, which is what
// Page.captureScreenshot returns), within one pixel for the rounding of a fractional ratio.
// captureLib.test.mjs covers both.
import fs from 'node:fs'

/** A JPEG's { width, height } from its SOF marker, or { error } when the bytes are no JPEG. */
export function jpegSize(buf) {
  if (!buf || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return { error: 'not a JPEG (no SOI marker)' }
  let i = 2
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) return { error: `not a JPEG (no marker at byte ${i})` }
    const m = buf[i + 1]
    if (m === 0xff) { i++; continue } // fill byte
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue } // no length
    if (m === 0xd9 || m === 0xda) return { error: 'no frame header before the scan (SOF missing)' }
    const len = buf.readUInt16BE(i + 2)
    if (len < 2 || i + 2 + len > buf.length) return { error: `a truncated segment at byte ${i}` }
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      if (len < 7) return { error: 'a truncated frame header' }
      const height = buf.readUInt16BE(i + 5)
      const width = buf.readUInt16BE(i + 7)
      if (!width || !height) return { error: `a frame header of ${width}x${height}` }
      return { width, height }
    }
    i += 2 + len
  }
  return { error: 'the file ends before a frame header' }
}

/** A PNG's { width, height } from its first chunk, or { error } when the bytes are no PNG. */
export function pngSize(buf) {
  if (!buf || buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) return { error: 'not a PNG (no signature)' }
  if (buf.toString('latin1', 12, 16) !== 'IHDR') return { error: 'not a PNG (no IHDR first)' }
  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  return width && height ? { width, height } : { error: `a header of ${width}x${height}` }
}

/** A name that ends in .png asks for every pixel as it was drawn; any other for a JPEG. */
export const isPng = (file) => /\.png$/i.test(file)

/** What Page.captureScreenshot is asked for under this file name. */
export const captureFormat = (file) => (isPng(file) ? { format: 'png' } : { format: 'jpeg', quality: 80 })

/**
 * The proof of one written picture: { ok, line }, a JPEG, or a PNG under a .png name. <want> is
 * { width, height } in image pixels (null: any size that decodes); `label` names what the size is
 * ("the viewport 1280x800 CSS px at 1x").
 */
export function proveJpeg(file, want = null, label = '') {
  let buf
  try { buf = fs.readFileSync(file) } catch { return { ok: false, line: `${file} was not written` } }
  if (!buf.length) return { ok: false, line: `${file} is empty` }
  const s = isPng(file) ? pngSize(buf) : jpegSize(buf)
  if (s.error) return { ok: false, line: `${file} does not decode: ${s.error}` }
  const kb = `${Math.round(buf.length / 1024)} KB`
  if (want && (Math.abs(s.width - want.width) > 1 || Math.abs(s.height - want.height) > 1)) {
    return { ok: false, line: `${file} is ${s.width}x${s.height}, not ${want.width}x${want.height}${label ? ` (${label})` : ''}` }
  }
  return { ok: true, line: `${file}: a ${s.width}x${s.height} ${isPng(file) ? 'PNG' : 'JPEG'}, ${kb}${want ? `, the size of ${label || `${want.width}x${want.height}`}` : ''}` }
}

/** The image size a viewport read ({ w, h, dpr }: CSS px and devicePixelRatio) captures at. */
export const viewportPixels = (vp) => ({ width: Math.round(vp.w * (vp.dpr || 1)), height: Math.round(vp.h * (vp.dpr || 1)) })

/** The viewport read as a phrase: "the viewport 1280x800 CSS px at 1.5x". */
export const viewportLabel = (vp) => `the viewport ${vp.w}x${vp.h} CSS px at ${vp.dpr || 1}x`
