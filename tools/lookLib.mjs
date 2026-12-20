// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// lookLib.mjs: `theater.mjs look`'s pure parts: the subject syntax and the verdict's lines.

/**
 * parseLookSubject: `shot/12` or any ledger id (`detonation/frag/3`) -> { ledgerId },
 * `player:<gamertag|xuid>` -> { player }, `point:x,y,z` -> { point }, `points:x,y,z;x,y,z` -> { points },
 * `object:<kind>[#n]` -> { object, index }. Throws on anything else.
 */
export function parseLookSubject(text) {
  const s = String(text ?? '').trim()
  if (!s) throw new Error('look needs a subject: shot/<n>, <ledger id>, player:<gamertag>, point:x,y,z, points:x,y,z;x,y,z, object:<kind>[#n]')
  const vec = (v) => {
    const n = v.split(',').map(Number)
    if (n.length !== 3 || n.some((x) => !Number.isFinite(x))) throw new Error(`not x,y,z: ${v}`)
    return n
  }
  if (s.startsWith('player:')) return { player: s.slice(7) }
  if (s.startsWith('point:')) return { point: vec(s.slice(6)) }
  if (s.startsWith('points:')) return { points: s.slice(7).split(';').filter(Boolean).map(vec) }
  if (s.startsWith('object:')) {
    const m = /^object:([A-Za-z]\w*)(?:#(\d+))?$/.exec(s)
    if (!m) throw new Error(`not object:<kind>[#n]: ${s}`)
    return { object: m[1], ...(m[2] !== undefined ? { index: Number(m[2]) } : {}) }
  }
  if (/^[a-z_]+\/\S+$/i.test(s)) return { ledgerId: s }
  throw new Error(`unknown look subject: ${s}`)
}

/** verdictLines: the verdict in a few lines (`theater.mjs look`). */
export function verdictLines(v) {
  const f = (p) => p.map((n) => Number(n).toFixed(2)).join(', ')
  const b = v.screen.bbox
  const lines = [
    `${v.ok ? 'OK' : 'NOT OK'} at ${Number(v.at).toFixed(2)} s: camera [${f(v.camera.position)}] -> [${f(v.camera.target)}] (${v.tried} pose(s) tried)`,
    `subject: ${v.subject.points.length} point(s), extent ${Number(v.subject.extent).toFixed(2)} u; on screen ${(v.screen.fraction * 100).toFixed(0)}% of the smaller side, bbox ${Math.round(b.x)},${Math.round(b.y)} ${Math.round(b.w)}x${Math.round(b.h)} px, ${v.screen.inFrustum ? 'in frame' : 'NOT all in frame'}`,
    `sight: ${v.sight.clear ? 'clear' : `blocked ${Number(v.sight.blockedBy).toFixed(2)} u from the camera`}${v.sight.of != null ? ` (${v.sight.open} of ${v.sight.of} sight point(s) clear)` : ''}`,
  ]
  if (v.part) lines.push(`framed part: ${v.part}`)
  for (const r of v.reasons) lines.push(`  reason: ${r}`)
  return lines
}
