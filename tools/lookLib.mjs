// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// lookLib.mjs: `theater.mjs look`'s pure parts: the subject syntax and the verdict's lines.

/**
 * parseLookSubject: `shot/12` or any ledger id (`detonation/frag/3`) -> { ledgerId },
 * `player:<gamertag|xuid>` -> { player }, `plate:<p>` -> { plate }, `weapon:<p>` -> { weapon },
 * `path:<p>@<t1>-<t2>` (or `trail:`, times in seconds or mm:ss) -> { path, from, to },
 * `shooter:shot/<n>` -> { shooterOf }, `point:x,y,z` -> { point }, `points:x,y,z;x,y,z` -> { points },
 * `object:<kind>[#n]` -> { object, index }, `place:<callout>` -> { place } (a map callout, resolved
 * by the tool from the served callouts), `capture:<n|role[#n]>` -> { capture: { index } | { role, index } }
 * (an objective zone or marker), `ui:<name|selector>` -> { ui },
 * `hud:<element>` -> { hud } (crops, never framed by the 3D look), `a+b` -> { all: [a, b] }.
 * Throws on anything else.
 */
/**
 * lookIsPageCrop: whether `look <argv>` is a `ui:` subject, a crop of a page element that needs no
 * match and no 3D hook (the same path as `shot <out.jpg> --crop`, on any route). Every other subject,
 * `hud:` and `--places`/`--objects` included, needs the open match's look hook. argv is the move's
 * words after theater.mjs took its shared flags off (`--lens <v>` and `--shooter` stay in it).
 */
export function lookIsPageCrop(argv) {
  const words = []
  for (let i = 0; i < (argv?.length ?? 0); i++) {
    const w = String(argv[i])
    if (w === '--lens') { i++; continue }
    if (w === '--shooter') continue
    if (w === '--places' || w === '--objects') return false
    words.push(w)
  }
  try { return parseLookSubject(words.join(' ')).ui !== undefined } catch { return false }
}

export function parseLookSubject(text) {
  const s = String(text ?? '').trim()
  if (!s) throw new Error('look needs a subject: shot/<n>, <ledger id>, player:<gamertag>, plate:<gamertag>, weapon:<gamertag>, path:<gamertag>@<t1>-<t2>, shooter:shot/<n>, point:x,y,z, points:x,y,z;x,y,z, object:<kind>[#n], place:<callout>, capture:<n|role[#n]>, ui:<name|selector>, hud:<element>, or a+b')
  // A crop subject first: a CSS selector may hold a `+` (the adjacent sibling), never a two-shot.
  if (s.startsWith('ui:')) return { ui: need(s.slice(3), s) }
  if (s.startsWith('hud:')) return { hud: need(s.slice(4), s) }
  const vec = (v) => {
    const n = v.split(',').map(Number)
    if (n.length !== 3 || n.some((x) => !Number.isFinite(x))) throw new Error(`not x,y,z: ${v}`)
    return n
  }
  // A two-shot: any subjects joined by `+` (each one parsed on its own).
  if (s.includes('+')) {
    const parts = s.split('+').map((x) => x.trim())
    if (parts.length < 2 || parts.some((x) => !x)) throw new Error(`not a+b: ${s}`)
    const all = parts.map((x) => parseLookSubject(x))
    if (all.some((x) => x.all)) throw new Error(`a two-shot cannot nest: ${s}`)
    if (all.some((x) => x.ui !== undefined || x.hud !== undefined)) throw new Error(`a crop (ui:, hud:) is not part of a two-shot: ${s}`)
    return { all }
  }
  if (s.startsWith('player:')) return { player: s.slice(7) }
  if (s.startsWith('plate:')) return { plate: need(s.slice(6), s) }
  if (s.startsWith('weapon:')) return { weapon: need(s.slice(7), s) }
  if (s.startsWith('shooter:')) {
    const id = s.slice(8)
    if (!/^shot\/\d+$/.test(id)) throw new Error(`not shooter:shot/<n>: ${s}`)
    return { shooterOf: id }
  }
  if (s.startsWith('path:') || s.startsWith('trail:')) {
    const body = s.slice(s.indexOf(':') + 1)
    const m = /^(.+)@([^@-]+)-([^@-]+)$/.exec(body)
    if (!m) throw new Error(`not path:<player>@<t1>-<t2>: ${s}`)
    const from = parseSeconds(m[2])
    const to = parseSeconds(m[3])
    if (from === null || to === null) throw new Error(`path times are seconds or mm:ss: ${s}`)
    if (!(to > from)) throw new Error(`path end ${m[3]} is not after its start ${m[2]}: ${s}`)
    return { path: need(m[1], s), from, to }
  }
  if (s.startsWith('point:')) return { point: vec(s.slice(6)) }
  if (s.startsWith('points:')) return { points: s.slice(7).split(';').filter(Boolean).map(vec) }
  if (s.startsWith('object:')) {
    const m = /^object:([A-Za-z]\w*)(?:#(\d+))?$/.exec(s)
    if (!m) throw new Error(`not object:<kind>[#n]: ${s}`)
    return { object: m[1], ...(m[2] !== undefined ? { index: Number(m[2]) } : {}) }
  }
  if (s.startsWith('place:')) return { place: need(s.slice(6), s).trim() }
  if (s.startsWith('capture:')) {
    const body = s.slice(8).trim()
    if (/^\d+$/.test(body)) return { capture: { index: Number(body) } }
    const m = /^([A-Za-z]\w*)(?:#(\d+))?$/.exec(body)
    if (!m) throw new Error(`not capture:<n|role[#n]>: ${s}`)
    return { capture: { role: m[1], index: m[2] !== undefined ? Number(m[2]) : 0 } }
  }
  if (/^[a-z_]+\/\S+$/i.test(s)) return { ledgerId: s }
  throw new Error(`unknown look subject: ${s}`)
}

function need(name, whole) {
  if (!name.trim()) throw new Error(`nothing named: ${whole}`)
  return name
}

/**
 * The share of the way from an area's middle out to its edge that a look frames (INFERRED framing
 * constant, not game data): an area's outline runs along its walls, and a sight to a point inside
 * a wall is never clear, so the look frames the area's inner three quarters.
 */
export const LOOK_AREA_SHARE = 0.75
/** How far above an area's floor its look points sit (u, INFERRED, about 10 cm): off the floor, so a sight is not grazing it. */
export const LOOK_AREA_LIFT = 0.03
/** A body's height (u), `cameraLook3d.LOOK_BODY_HEIGHT`'s value: an area's middle is framed up to it. */
export const LOOK_AREA_BODY = 0.69

/** foldName: a callout name folded for matching (case, spaces and punctuation ignored). */
export const foldName = (t) => String(t ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

/**
 * findCallout: the served callout (`/api/matches/<id>/callouts`'s zones: { en, fr, polygon,
 * zBottom, zTop }) named `name`, by its English or French name, folded (`foldName`); a name that
 * folds to several zones takes `#n` (`Pit#1`). Throws naming the places when none or several match.
 */
export function findCallout(zones, name) {
  const m = /^(.*?)(?:#(\d+))?$/.exec(String(name).trim())
  const want = foldName(m[1])
  const hits = (zones ?? []).filter((z) => foldName(z.en) === want || (z.fr && foldName(z.fr) === want))
  if (hits.length === 0) throw new Error(`no callout ${name} on this map; have: ${placeNames(zones).join(', ') || 'none'}`)
  if (m[2] !== undefined) {
    const z = hits[Number(m[2])]
    if (!z) throw new Error(`callout ${m[1]} #${m[2]} not found (${hits.length} share the name)`)
    return z
  }
  if (hits.length > 1) throw new Error(`${hits.length} callouts are named ${m[1]}: take one with ${m[1]}#0..${hits.length - 1}`)
  return hits[0]
}

/**
 * objectLines: `look --objects`, one line per object the page offers (`__it3dPlayer.lookObjects`):
 * the subject to type (`object:<kind>#<n>`), its place (GAME u), its facing when the map names one
 * and what a pad holds; then the count. `{ lines, code }`: exit 7 when the page offers none.
 */
export function objectLines(rows, matchId) {
  const f = (n) => Number(n).toFixed(2)
  const lines = (rows ?? []).map((r) => `object:${r.kind}#${r.index}  at (${r.pos.map(f).join(', ')})${typeof r.heading === 'number' ? `  facing ${r.heading.toFixed(0)} deg` : ''}${r.holds ? `  holds ${r.holds}` : ''}`)
  lines.push(rows?.length ? `${rows.length} objects on ${matchId}'s map (look object:<kind>#<n>)` : `${matchId}'s match offers no objects to look at`)
  return { lines, code: rows?.length ? 0 : 7 }
}

/** placeNames: the callouts' English names in served order, a repeated one numbered `#n` as `findCallout` takes it. */
export function placeNames(zones) {
  const seen = new Map()
  const all = (zones ?? []).map((z) => foldName(z.en))
  return (zones ?? []).map((z, i) => {
    const f = all[i]
    const n = seen.get(f) ?? 0
    seen.set(f, n + 1)
    return all.filter((x) => x === f).length > 1 ? `${z.en}#${n}` : z.en
  })
}

/**
 * calloutLookPoints: a callout's area as look points (GAME coordinates, z up): its ground outline
 * pulled LOOK_AREA_SHARE of the way out from its middle (the vertex mean), LOOK_AREA_LIFT above
 * the area's floor (`zBottom`, the slice's foot), and its middle from the floor up to a body's
 * height (or the slice's top, when lower). `aim`: the middle, a body's half height up.
 */
export function calloutLookPoints(zone) {
  const poly = zone?.polygon ?? []
  if (poly.length === 0) throw new Error(`callout ${zone?.en ?? '?'} has no outline`)
  const cx = poly.reduce((s, p) => s + p[0], 0) / poly.length
  const cy = poly.reduce((s, p) => s + p[1], 0) / poly.length
  const floor = Number(zone.zBottom)
  const top = Math.min(floor + LOOK_AREA_BODY, Number.isFinite(zone.zTop) ? zone.zTop : floor + LOOK_AREA_BODY)
  const z = floor + LOOK_AREA_LIFT
  const points = poly.map((p) => [cx + (p[0] - cx) * LOOK_AREA_SHARE, cy + (p[1] - cy) * LOOK_AREA_SHARE, z])
  points.push([cx, cy, z], [cx, cy, Math.max(z, top)])
  return { points, aim: [cx, cy, z + (Math.max(z, top) - z) / 2] }
}

/** parseSeconds: `12.5` (seconds) or `mm:ss[.s]` -> seconds; null when it is neither. */
export function parseSeconds(text) {
  const t = String(text ?? '').trim()
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t)
  const m = /^(\d+):([0-5]?\d(?:\.\d+)?)$/.exec(t)
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}

/**
 * parseLookAt: `--at`'s value: seconds or mm:ss -> { seconds }, a ledger id (`kill/12`, `shot/156`)
 * -> { ledgerId } (its own time is the time, `eventOwnMs`: a shot's `ms + facts.offsetMs`).
 * Throws on anything else.
 */
export function parseLookAt(text) {
  const t = String(text ?? '').trim()
  const s = parseSeconds(t)
  if (s !== null) return { seconds: s }
  if (/^[a-z_]+\/\S+$/i.test(t)) return { ledgerId: t }
  throw new Error(`--at takes seconds, mm:ss or a ledger id (kill/12, shot/156): ${t}`)
}

/** The frame height a `--lens <n>mm` is read against (mm): a full-frame 36 x 24 mm sensor. */
export const LENS_FRAME_MM = 24

/**
 * parseLens: `--lens`'s value as the vertical field (deg): `35mm` (a focal length on LENS_FRAME_MM,
 * 2 atan(12 / f)), `60deg` or a bare `60` (degrees). Throws outside 1 to 170 degrees.
 */
export function parseLens(text) {
  const t = String(text ?? '').trim().toLowerCase()
  let deg
  const mm = /^(\d+(?:\.\d+)?)mm$/.exec(t)
  const d = /^(\d+(?:\.\d+)?)(?:deg)?$/.exec(t)
  if (mm) deg = (2 * Math.atan(LENS_FRAME_MM / 2 / Number(mm[1])) * 180) / Math.PI
  else if (d) deg = Number(d[1])
  else throw new Error(`--lens takes <n>mm or <n>deg: ${text}`)
  if (!(deg >= 1 && deg <= 170)) throw new Error(`--lens ${text} is ${deg.toFixed(1)} deg, outside 1 to 170`)
  return deg
}

/**
 * parseLensLadder: `--lens`'s value as a lens ladder, `35mm,45mm,60mm` (each item `parseLens`'s:
 * mm on LENS_FRAME_MM's height, or degrees), in the order given: the vertical fields (deg) the
 * page's look tries every pose at (`searchPose` lenses). One item is a one-lens ladder (`--lens`
 * as before). Throws on an empty item or a repeated lens.
 */
export function parseLensLadder(text) {
  const items = String(text ?? '').split(',').map((s) => s.trim())
  if (items.some((s) => s === '')) throw new Error(`--lens takes <n>mm or <n>deg, comma separated: ${text}`)
  const ladder = items.map(parseLens)
  if (new Set(ladder.map((d) => d.toFixed(3))).size !== ladder.length) throw new Error(`--lens ${text} names a lens twice`)
  return ladder
}

/**
 * ledgerIdsOf: the ledger ids a parsed subject needs resolved by the tool (a ledger subject, a
 * shooter's shot), nested two-shots included.
 */
export function ledgerIdsOf(subject) {
  if (subject.all) return subject.all.flatMap(ledgerIdsOf)
  if (subject.ledgerId) return [subject.ledgerId]
  if (subject.shooterOf) return [subject.shooterOf]
  return []
}

/**
 * eventOwnMs: a ledger event's own time (doc ms). The ledger's `ms` is the start of the film step
 * the event falls in (steps are 33 ms); a shot carries its place inside that step as
 * `facts.offsetMs` (0 to 32, serve_ledger.go), so a shot's own time is `ms + facts.offsetMs`, the
 * time the page fires it at. A shot without a numeric offsetMs, and every other kind, is `ms`.
 * A shot is `kind: 'shot'` or an id `shot/<n>`.
 */
export function eventOwnMs(event) {
  const isShot = event?.kind === 'shot' || /^shot\//.test(String(event?.id ?? ''))
  const offset = event?.facts?.offsetMs
  return isShot && typeof offset === 'number' && Number.isFinite(offset) ? event.ms + offset : event.ms
}

/**
 * eventLandingFrame: the film frame a look at a ledger event shows. A seek snaps to a whole film
 * frame (floor), and a layer draws an event only once the shown frame is at or past its time (the
 * shots layer: `time <= frame`, shots3d.ts). An event's time is its own (`eventOwnMs`: a shot 19 ms
 * into its frame has offsetMs 19), so a look at `ms` shows the frame before the event is drawn.
 * The landing frame is the first whole frame at or past the event's own time; `seconds` is that
 * frame's start plus half a millisecond, so the page's floor-snapping seek keeps that frame.
 * With no frame interval (`clock.frameIntervalMs` of the ledger), the event's own `frame` and
 * own time are used, and `note` says so.
 */
export function eventLandingFrame(event, frameIntervalMs) {
  const eventMs = eventOwnMs(event)
  const interval = Number(frameIntervalMs)
  if (!(interval > 0)) {
    return { frame: event.frame ?? null, seconds: eventMs / 1000, eventMs, note: 'no frame interval in the ledger: the event\'s own frame and own time' }
  }
  // A time on an exact frame boundary (to a microsecond) stays on its own frame.
  const frame = Math.ceil((eventMs - 1e-3) / interval)
  return { frame, seconds: (frame * interval + 0.5) / 1000, eventMs }
}

/** landingLine: the line `look` prints for the time it seeks a ledger event to. */
export function landingLine(event, landing) {
  const offset = eventOwnMs(event) - event.ms
  const head = `at: frame ${landing.frame ?? '?'} (${landing.seconds.toFixed(4)} s), the event at ${(landing.eventMs / 1000).toFixed(3)} s (${event.ms} + ${offset} ms)`
  return landing.note ? `${head}; ${landing.note}` : head
}

/**
 * resolveLookSubject: a parsed subject with its ledger ids replaced from `events` (the ledger's,
 * by id): a ledger id -> { event }, `shooterOf` -> { player: the shot's actor }. The look's time
 * (`at`, s) is the first such event's landing frame (`eventLandingFrame`): a shooter's shot always,
 * a bare event only with a frame interval (without one the page's own offset decides, as before).
 * `landing` and `landingEvent` name it for the printed line. Throws naming a missing id or a shot
 * with no actor.
 */
export function resolveLookSubject(subject, events, frameIntervalMs) {
  const byId = new Map(events.map((e) => [e.id, e]))
  let at = null
  let landing = null
  let landingEvent = null
  const land = (e) => {
    if (at !== null) return
    landing = eventLandingFrame(e, frameIntervalMs)
    landingEvent = e
    at = landing.seconds
  }
  const one = (s) => {
    if (s.all) return { all: s.all.map(one) }
    if (s.ledgerId) {
      const e = byId.get(s.ledgerId)
      if (!e) throw new Error(`no ledger event ${s.ledgerId}`)
      if (Number(frameIntervalMs) > 0) land(e)
      return { event: e }
    }
    if (s.shooterOf) {
      const e = byId.get(s.shooterOf)
      if (!e) throw new Error(`no ledger event ${s.shooterOf}`)
      // The ledger's actor is { gamertag, xuid, ... }; the page names a player by either.
      const who = e.actor?.gamertag || e.actor?.xuid
      if (!who) throw new Error(`${s.shooterOf} names no shooter (no actor)`)
      land(e)
      return { player: who }
    }
    return s
  }
  return { subject: one(subject), at, landing, landingEvent }
}

/**
 * The guarantees a look proves, each with the reason text that breaks it (`cameraLook3d`'s
 * probeReasons and fitReasons, `lookSubjects3d`'s follow-up): a reason matching none is listed as
 * `other`.
 */
export const LOOK_GUARANTEES = [
  ['sight clear both ways', /sight|passes through another player/],
  ['not inside a surface', /inside or against geometry|near geometry covers/],
  ['floor below', /no floor/],
  ['in frame', /off screen|outside the safe frame/],
  ['size in band', /subject fills|from the plate/],
  ['drawn as asked', /not the asked lens|no subject points|view was asked/],
]

/** The steepest camera (degrees above its aim) a look from the side, behind or in front may end on. */
export const LOOK_LEVEL_MAX_DEG = 45
/** The middle of the frame that several subjects must all fall in (shares of the view). */
export const LOOK_SEVERAL_SAFE = { x0: 0.15, y0: 0.15, x1: 0.85, y1: 0.85 }
/** The distances tried again, as shares of the first answer's, when that one was too steep. */
export const LOOK_LEVEL_DISTS = [0.75, 1.35, 1.75]

/**
 * levelRetryOpts: the page's look options for one steep-view retry at `dist`. Marked `distRetry`:
 * the distance is the tool's, not a typed --dist, so the page keeps it as the middle of its ladder
 * with the size band judged, and never reports it as an asked distance kept or overridden.
 */
export const levelRetryOpts = (opts, dist) => ({ ...opts, dist, distRetry: true })

/** Whether a look's subject is several (a two-shot, or two points or more). */
export const isSeveral = (subject) => (subject.all?.length ?? 0) > 1 || (subject.points?.length ?? 0) > 1

/** How far above its aim a verdict's camera sits, in degrees (90 looks straight down). */
export function cameraPitch(v) {
  const { position: p, target: t } = v.camera
  return (Math.atan2(p[2] - t[2], Math.hypot(p[0] - t[0], p[1] - t[1])) * 180) / Math.PI
}

/** Why a verdict's camera is not the side asked for (`from` a named level side), else null. */
export function steepReason(v, from) {
  if (!['side', 'behind', 'front'].includes(from)) return null
  const deg = cameraPitch(v)
  return deg > LOOK_LEVEL_MAX_DEG ? `a ${from} view was asked, and the only clear one found looks down at ${Math.round(deg)} degrees` : null
}

/** guaranteeLine: one line naming each guarantee held or broken on the drawn frame (`look`'s verdict). */
// What a build that does not list its look's subject kinds (`__it3dPlayer.lookSubjects`, absent
// before the objective subjects) resolves.
export const LOOK_KINDS_BEFORE_LIST = ['event', 'player', 'plate', 'weapon', 'path', 'point', 'points', 'object', 'all']
const LOOK_KIND_KEYS = new Set([...LOOK_KINDS_BEFORE_LIST, 'capture'])

/**
 * The subject kinds the page's look must resolve for this subject (keys of the page subject, one
 * level into a two-shot) that `canLook` (the page's list, or null for
 * an older build) lacks. Empty when the build can look at it.
 */
export function subjectKindsLacking(subject, canLook) {
  const have = new Set(canLook ?? LOOK_KINDS_BEFORE_LIST)
  const need = new Set()
  const walk = (s) => {
    if (!s || typeof s !== 'object') return
    if (Array.isArray(s.all)) { need.add('all'); s.all.forEach(walk); return }
    for (const k of Object.keys(s)) if (LOOK_KIND_KEYS.has(k)) need.add(k)
  }
  walk(subject)
  return [...need].filter((k) => !have.has(k))
}

export function guaranteeLine(v) {
  const reasons = v.reasons ?? []
  const parts = LOOK_GUARANTEES.map(([name, re]) => `${name} ${reasons.some((r) => re.test(r)) ? 'BROKEN' : 'held'}`)
  const other = reasons.filter((r) => !LOOK_GUARANTEES.some(([, re]) => re.test(r)))
  return `guarantees (judged after the frame was drawn): ${parts.join(', ')}${other.length ? `; other: ${other.length}` : ''}`
}

/** verdictLines: the verdict in a few lines (`theater.mjs look`). */
export function verdictLines(v) {
  const f = (p) => p.map((n) => Number(n).toFixed(2)).join(', ')
  const b = v.screen.bbox
  const lines = [
    `${v.ok ? 'OK' : 'NOT OK'} at ${Number(v.at).toFixed(2)} s: camera [${f(v.camera.position)}] -> [${f(v.camera.target)}] (${v.tried} pose(s) tried)`,
    `subject: ${v.subject.points.length} point(s), extent ${Number(v.subject.extent).toFixed(2)} u; on screen ${(v.screen.fraction * 100).toFixed(0)}% of the view along its tighter axis, bbox ${Math.round(b.x)},${Math.round(b.y)} ${Math.round(b.w)}x${Math.round(b.h)} px, ${v.screen.inFrustum ? 'in frame' : 'NOT all in frame'}`,
    `sight: ${v.sight.clear ? 'clear' : `blocked ${Number(v.sight.blockedBy).toFixed(2)} u from the camera`}${v.sight.of != null ? ` (${v.sight.open} of ${v.sight.of} sight point(s) clear)` : ''}`,
  ]
  if (v.part) lines.push(`framed part: ${v.part}`)
  if (typeof v.cutAbove === 'number') lines.push(`cut: map above z = ${v.cutAbove.toFixed(2)} hidden, for this look and its picture only (no clear pose from above with it)`)
  // A dead player's look (--dead-ok): his drawn body (corpseAt) or, without one, his death spot.
  if (v.note) lines.push(`framed: ${v.note}`)
  // A subject with no facing: what the look used instead of an asked --dist or --from, and why (one line).
  if (v.overridden) lines.push(`overridden: ${v.overridden}`)
  if (v.unsized) lines.push('size: not judged (the asked --dist was kept; the subject is the size it is there)')
  for (const r of v.reasons) lines.push(`  reason: ${r}`)
  return lines
}
