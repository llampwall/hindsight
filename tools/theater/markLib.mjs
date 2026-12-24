// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// markLib.mjs — a picture that proves nothing says so. A look that failed its verdict still gives a
// picture (it helps to see why), but never one that can pass for a look: it is saved under
// `<name>.FAILED.jpg`, with a red bar on top carrying the reasons, and nothing stays at the name
// that was asked for (`clearShots` runs before the look, so an older good picture cannot stand in).
// A `shot` of the free camera at a view no look has proven is marked the same way, `UNPROVEN`.
// markLib.test.mjs covers the names, the text and a real marked picture.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import { escDrawtext } from '../compareLib.mjs'
import { jpegSize } from './captureLib.mjs'

/** What each mark's bar says first. */
export const MARKS = { FAILED: 'FAILED LOOK, NOT EVIDENCE', UNPROVEN: 'UNPROVEN VIEW, NOT EVIDENCE' }

// ffmpeg's drawtext needs a font file on Windows (theater.mjs FONT).
const FONT = 'C\\\\:/Windows/Fonts/arial.ttf'

/** `<dir>/<name>.jpg` as `<dir>/<name>.<mark>.jpg`; a name with no picture extension gets `.jpg`. */
export function markedPath(file, mark) {
  const ext = path.extname(file)
  const known = /^\.(jpe?g|png)$/i.test(ext)
  return `${known ? file.slice(0, -ext.length) : file}.${mark}.jpg`
}

/** Removes the picture at `file` and its marked ones: called before a look, so no older picture reads as its answer. */
export function clearShots(file) {
  for (const f of [file, ...Object.keys(MARKS).map((m) => markedPath(file, m))]) fs.rmSync(f, { force: true })
}

/** `text` in lines of at most `width` characters, broken at spaces; a longer word is broken. */
export function wrapText(text, width) {
  const out = []
  let line = ''
  for (let word of String(text).split(/\s+/).filter(Boolean)) {
    while (word.length > width) {
      if (line) { out.push(line); line = '' }
      out.push(word.slice(0, width))
      word = word.slice(width)
    }
    if (line && line.length + 1 + word.length > width) { out.push(line); line = word } else line = line ? `${line} ${word}` : word
  }
  if (line) out.push(line)
  return out
}

/**
 * ffmpeg args that put a red bar with `lines` above picture `input`, into `out`. An odd width or
 * height loses its last pixel first: ffmpeg cannot pad a picture of an odd size.
 */
export function barArgs(input, out, lines, size) {
  const step = Math.round(size * 1.35)
  const bar = step * lines.length + size
  const text = lines.map((l, i) => `drawtext=fontfile=${FONT}:expansion=none:text='${escDrawtext(l)}':x=${size}:y=${Math.round(size / 2) + i * step}:fontsize=${size}:fontcolor=white`)
  return ['-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-filter_complex', [`[0:v]crop=trunc(iw/2)*2:trunc(ih/2)*2:0:0,pad=iw:ih+${bar}:0:${bar}:color=0xB00020`, ...text].join(','), '-frames:v', '1', '-q:v', '3', out]
}

/**
 * writeMarked saves picture bytes `data` (a JPEG) as the marked copy of `file`, with the bar: the
 * mark's words, then `why`. Returns { file, bar }; `bar` false when ffmpeg could not draw it (the
 * marked name still says it).
 */
export function writeMarked(data, file, mark, why) {
  const out = path.resolve(markedPath(file, mark))
  fs.mkdirSync(path.dirname(out), { recursive: true })
  const raw = `${out}.raw.jpg`
  fs.writeFileSync(raw, data)
  const width = jpegSize(data).width ?? 1280
  const size = Math.max(14, Math.round(width / 60))
  const lines = [MARKS[mark], ...wrapText(why, Math.floor((width - 2 * size) / (size * 0.55)))]
  const r = spawnSync('ffmpeg', barArgs(raw, out, lines, size), { windowsHide: true, encoding: 'utf8' })
  const bar = r.status === 0 && fs.existsSync(out)
  if (bar) fs.rmSync(raw, { force: true })
  else fs.renameSync(raw, out)
  return { file: out, bar }
}

/** The last line a marked picture's move prints: where it is (`marked`: `writeMarked`'s answer, null with none). */
export function notEvidenceLine(asked, marked, what = 'this look failed') {
  if (!marked) return `NOT EVIDENCE: ${what}; no picture was saved at ${asked}`
  return `NOT EVIDENCE: ${what}; its picture is ${marked.file}${marked.bar ? '' : ' (ffmpeg could not draw the bar on it)'}, and nothing is at ${asked}`
}
