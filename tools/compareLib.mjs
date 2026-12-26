// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// compareLib.mjs — the pure parts of `theater.mjs compare`: parsing and validating docs/references.json,
// resolving a key or ad hoc reference into a plan, and building the ffmpeg command lines. No CDP, no
// process exit, no I/O beyond what the caller passes in, so this can be unit tested with `node --test`.
import path from 'node:path'

/** The app's own default field of view (web fovLogic.ts GAME_FOV_DEFAULT): what `compare` uses when a reference names none. */
export const APP_FOV = 108

/** A reference index's non-metadata keys, in file order. */
export function listKeys(index) {
  return Object.keys(index).filter((k) => !k.startsWith('$'))
}

/**
 * Parses and validates a references.json file's text. Throws a descriptive Error on any schema
 * problem instead of letting a bad entry reach ffmpeg or the CDP calls with a silently wrong value.
 */
export function loadReferenceIndex(text) {
  let raw
  try {
    raw = JSON.parse(text)
  } catch (e) {
    throw new Error(`not valid JSON: ${e.message}`)
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('the index must be a JSON object of key -> reference list')
  const index = {}
  for (const key of listKeys(raw)) {
    const list = raw[key]
    if (!Array.isArray(list) || !list.length) throw new Error(`"${key}": must be a non-empty array of references`)
    index[key] = list.map((ref, i) => validateReference(ref, `${key}[${i}]`))
  }
  return index
}

function validateReference(ref, where) {
  if (!ref || typeof ref !== 'object') throw new Error(`${where}: must be an object`)
  const hasVideo = ref.video != null
  const hasImage = ref.image != null
  if (hasVideo === hasImage) throw new Error(`${where}: must have exactly one of "video" or "image"`)
  if (hasVideo) {
    if (typeof ref.video !== 'string' || !ref.video) throw new Error(`${where}: "video" must be a non-empty string`)
    if (typeof ref.t !== 'number' || !Number.isFinite(ref.t) || ref.t < 0) throw new Error(`${where}: "t" must be a non-negative number of seconds (video entries need one)`)
  }
  if (hasImage && typeof ref.image !== 'string') throw new Error(`${where}: "image" must be a string`)
  if (ref.crop != null) {
    if (!Array.isArray(ref.crop) || ref.crop.length !== 4 || !ref.crop.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0)) {
      throw new Error(`${where}: "crop" must be [x, y, w, h] of non-negative numbers`)
    }
  }
  if (ref.ours != null) {
    const o = ref.ours
    if (typeof o !== 'object') throw new Error(`${where}.ours: must be an object`)
    if (typeof o.match !== 'string' || !o.match) throw new Error(`${where}.ours: "match" must be a non-empty string`)
    if (typeof o.t !== 'number' || !Number.isFinite(o.t) || o.t < 0) throw new Error(`${where}.ours: "t" must be a non-negative number of doc seconds`)
    if (o.follow != null && typeof o.follow !== 'string') throw new Error(`${where}.ours: "follow" must be a string`)
    if (o.view != null && typeof o.view !== 'string') throw new Error(`${where}.ours: "view" must be a string`)
    if (o.fov != null && !(Number.isInteger(o.fov) && o.fov >= 65 && o.fov <= 120)) throw new Error(`${where}.ours: "fov" must be a whole 65 to 120 (the game's setting the capture was made at)`)
    if (o.camera != null) {
      const c = o.camera
      const isVec3 = (v) => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n))
      if (typeof c !== 'object' || !isVec3(c.position) || !isVec3(c.target)) throw new Error(`${where}.ours.camera: must have "position" and "target", each [x, y, z]`)
    }
  }
  if (ref.unsure != null && typeof ref.unsure !== 'boolean') throw new Error(`${where}: "unsure" must be a boolean`)
  return ref
}

/** The reference a key resolves to (its first entry); throws naming the available keys otherwise. */
export function resolveReference(index, key) {
  const list = index[key]
  if (!list) throw new Error(`no reference key "${key}" (list keys: node tools/theater.mjs compare --list)`)
  return list[0]
}

/** A key turned into a safe directory name for the default outDir. */
export function sanitizeKey(key) {
  return key.replace(/[^a-z0-9.-]+/gi, '_')
}

/**
 * Resolves a `compare` invocation into { ref, outDir, key } without touching CDP, ffmpeg, or the
 * filesystem. `rest` is the command's remaining positional args (after `flag()` has already pulled
 * --video/--t/--match/--at/--follow/--view out of argv, as theater.mjs's own flag() does for every
 * other command).
 */
export function planCompare({ rest, videoOpt, tOpt, matchOpt, atOpt, followOpt, viewOpt, index, cwd = process.cwd(), now = () => Date.now() }) {
  if (videoOpt != null) {
    if (!matchOpt || atOpt == null) throw new Error('compare --video <path> --t <s> --match <id> --at <s> [--follow X] [--view V] [outDir]')
    if (tOpt == null) throw new Error('--video requires --t <seconds>')
    const ref = validateReference(
      { video: videoOpt, t: Number(tOpt), note: 'ad hoc', ours: { match: matchOpt, t: Number(atOpt), follow: followOpt ?? undefined, view: viewOpt ?? undefined } },
      'ad hoc reference',
    )
    const outDir = rest[0] ? path.resolve(cwd, rest[0]) : path.resolve(cwd, 'out', 'compare', `adhoc-${now()}`)
    return { ref, outDir, key: null }
  }
  const key = rest[0]
  if (!key) throw new Error('compare <key> [outDir] | compare --video <path> --t <s> --match <id> --at <s> [--follow X] [--view V] [outDir] | compare --list')
  if (!index) throw new Error('no reference index loaded')
  const keyed = resolveReference(index, key)
  const outDir = rest[1] ? path.resolve(cwd, rest[1]) : path.resolve(cwd, 'out', 'compare', sanitizeKey(key))
  // --match, --at, --follow and --view replace the key's own moment: the key then only supplies the
  // game image or video frame (and the fov the capture was made at).
  const over = { match: matchOpt ?? undefined, t: atOpt == null ? undefined : secondsOf(atOpt), follow: followOpt ?? undefined, view: viewOpt ?? undefined }
  const overridden = Object.keys(over).filter((k) => over[k] !== undefined)
  if (!overridden.length) return { ref: keyed, outDir, key, overridden }
  if (over.t !== undefined && !Number.isFinite(over.t)) throw new Error(`--at ${atOpt}: not seconds or mm:ss`)
  const base = keyed.ours ?? {}
  const ours = { ...base, ...Object.fromEntries(overridden.map((k) => [k, over[k]])) }
  // A camera stored for the key's own moment means nothing at another match or time.
  if (over.match !== undefined || over.t !== undefined) delete ours.camera
  if (ours.match == null || ours.t == null) throw new Error(`"${key}" has no ours moment to fill in: pass both --match <id> and --at <s>`)
  const ref = { ...keyed, ours }
  // The key's "unsure" mark is about its own moment, not the one asked for.
  if (over.match !== undefined || over.t !== undefined) delete ref.unsure
  return { ref, outDir, key, overridden }
}

/** Doc seconds from "12.5" or "m:ss(.s)" (NaN otherwise). */
export function secondsOf(v) {
  const s = String(v).trim()
  const m = /^(\d+):(\d+(?:\.\d+)?)$/.exec(s)
  if (m) return Number(m[1]) * 60 + Number(m[2])
  return s === '' ? NaN : Number(s)
}

/** The one line compare prints about the moment it opens: match, time, follow, and what overrode the key. */
export function momentLine({ ref, key, overridden = [] }) {
  const o = ref.ours
  const src = !key ? 'ad hoc' : overridden.length ? `overrides ${overridden.map((k) => (k === 't' ? 'at' : k)).join(', ')}; game frame from "${key}"` : `from "${key}"`
  return `moment: match ${o.match} at ${Number(o.t).toFixed(2)} s, follow ${o.follow ?? 'none'}, view ${o.view ?? 'as is'} (${src})`
}

/**
 * The references root: the folder a reference's relative `video` or `image` path is under. The
 * tracked index holds no machine's own folders, so the root is machine state, kept in ONE file
 * beside the tool's other shared state (the slot, the marks, the gaps log): <data>/logs/
 * references-root.json, `{ "root": "<absolute folder>" }`, where <data> is the data root as
 * gaps.mjs resolves it (--data, IT3D_DATA_DIR, the checkout's data, LOCALAPPDATA), so every
 * worktree of a checkout reads the same file. $env:IT3D_REFERENCES_ROOT overrides the file.
 */
export const REFERENCES_ROOT_ENV = 'IT3D_REFERENCES_ROOT'
export const referencesRootFile = (data) => path.join(data, 'logs', 'references-root.json')

/** A path that names its own place (a drive, a UNC share or a rooted path): passed through untouched. */
export function isAbsoluteMedia(p) {
  return /^[a-z]:[\\/]/i.test(p) || /^[\\/]/.test(p) || path.isAbsolute(p)
}

/**
 * The references root: { root, how } ('env' or the file's path), or { missing } with the refusal
 * that names the file to create and what goes in it. <readFile> returns the file's text or throws
 * (ENOENT when absent).
 */
export function readReferencesRoot({ env = process.env, data, readFile }) {
  const file = referencesRootFile(data)
  const fix = `create ${file} holding {"root": "<the absolute folder the reference videos sit under>"} (or set $env:${REFERENCES_ROOT_ENV})`
  if (env[REFERENCES_ROOT_ENV]) {
    const root = env[REFERENCES_ROOT_ENV]
    return isAbsoluteMedia(root) ? { root, how: `$env:${REFERENCES_ROOT_ENV}` } : { missing: `$env:${REFERENCES_ROOT_ENV} is "${root}", not an absolute folder` }
  }
  let text
  try {
    text = readFile(file)
  } catch (e) {
    return { missing: e?.code === 'ENOENT' ? `no references root: ${fix}` : `${file} is not readable (${e?.message ?? e}): ${fix}` }
  }
  let root
  try {
    root = JSON.parse(text)?.root
  } catch (e) {
    return { missing: `${file} is not valid JSON (${e.message}): it must hold {"root": "<the absolute folder the reference videos sit under>"}` }
  }
  if (typeof root !== 'string' || !isAbsoluteMedia(root)) return { missing: `${file} names no absolute "root": it must hold {"root": "<the absolute folder the reference videos sit under>"}` }
  return { root, how: file }
}

/**
 * A keyed reference with its `video` / `image` made absolute: a relative one is joined to the
 * references root, an absolute one passes through. <rootOf> is called only when a relative path
 * needs the root, and answers readReferencesRoot's { root } or { missing }. Throws the refusal
 * (naming the key, the path and the file to create) when the root is needed and missing.
 */
export function resolveReferenceMedia(ref, rootOf, key = null) {
  const out = { ...ref }
  let got = null
  for (const field of ['video', 'image']) {
    const p = ref[field]
    if (typeof p !== 'string' || isAbsoluteMedia(p)) continue
    got ??= rootOf()
    if (got.missing) throw new Error(`${key ? `"${key}"` : 'this reference'} names its ${field} relative to the references root (${p}); ${got.missing}`)
    out[field] = path.join(got.root, p)
  }
  return out
}

/** ffmpeg args that pull one frame at `t` seconds from `video` into `outPath` (-ss before -i: fast seek). */
export function buildFrameExtractArgs(video, t, outPath) {
  return ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(t), '-i', video, '-frames:v', '1', outPath]
}

/** ffmpeg args that crop `image` to [x, y, w, h] into `outPath`. */
export function buildCropArgs(image, crop, outPath) {
  const [x, y, w, h] = crop
  return ['-hide_banner', '-loglevel', 'error', '-y', '-i', image, '-vf', `crop=${w}:${h}:${x}:${y}`, outPath]
}

/** ffmpeg args that just re-encode/copy `image` into `outPath` unchanged (no crop requested). */
export function buildCopyArgs(image, outPath) {
  return ['-hide_banner', '-loglevel', 'error', '-y', '-i', image, outPath]
}

/**
 * Escapes text for an ffmpeg drawtext `text=` value inside a `[label]drawtext=...[label]` link in a
 * `-filter_complex` graph (every drawtext in this file is one of those, to feed `hstack`). Measured
 * against this repo's ffmpeg (tools/_manualtest2.mjs, kept only as a note here): even wrapped in
 * single quotes, a literal `:` still needs a single backslash in this position, or ffmpeg falls back
 * to fontconfig and crashes (the same failure theater.mjs's FONT comment warns about for `fontfile=`)
 * — unlike `-vf`, where the same quoted colon needs no escaping at all. A literal backslash is
 * doubled, and a literal single quote is swapped for a look-alike character since it would otherwise
 * close the quoted value.
 */
export function escDrawtext(s) {
  return String(s)
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, '’')
}

/**
 * ffmpeg args for one side-by-side image: `left` (the game) and `right` (ours), scaled to the same
 * height, each labeled, hstacked into `outPath`. `fontFile` is theater.mjs's own FONT constant
 * (drawtext needs a file on Windows or it falls back to fontconfig and crashes).
 */
export function buildSideBySideArgs(left, right, outPath, leftLabel, rightLabel, fontFile, height = 720) {
  const label = (idx, text, tag) =>
    `[${idx}:v]scale=-2:${height},drawtext=fontfile=${fontFile}:text='${escDrawtext(text)}':x=10:y=10:fontsize=22:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=6[${tag}]`
  const filter = `${label(0, leftLabel, 'l')};${label(1, rightLabel, 'r')};[l][r]hstack=2[v]`
  return ['-hide_banner', '-loglevel', 'error', '-y', '-i', left, '-i', right, '-filter_complex', filter, '-map', '[v]', outPath]
}
