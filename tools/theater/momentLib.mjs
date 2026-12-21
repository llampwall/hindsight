// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// momentLib.mjs — the pure part of `moment`: a provably hip or provably scoped first-person moment
// of one player, chosen from the match ledger only (no page, no seek).
//
// Why: a reticle comparison once took a "hip" frame that sat inside another scope-in span of the
// same player, so two scoped frames were compared. Agents picked such moments with ad-hoc scripts;
// this is the one rule, over the ledger's own spans (cmd/infinite-theater-3d/serve_ledger*.go):
//   kind=spawn  one per life, ms .. facts.endMs
//   kind=zoom   one per scoped span, ms .. facts.endMs, facts.level (max), facts.levels
//               ([{ level, ms }] each step), facts.weaponFrom ('held' or a shot rule), type = weapon
//   kind=stance spans typed crouch, slide, sprint, clamber, jumpDerived, ms .. facts.endMs
//   kind=hand   spans of one weapon in hand, ms .. facts.endMs, facts.inferred, type = weapon
//
// The candidates are the film's frames inside the player's lives (frame x frameIntervalMs), so the
// chosen time IS a frame's time and snapping to the frame grid cannot move it across a boundary;
// every margin below is measured from that frame's time. Each rule removes candidates in order and
// is counted, so "no moment" names the rule that removed the last one and what each removed.
//
// hip:    alive, at least 1 s before the life's end; at least 1 s from every zoom span of the
//         player; at least 0.3 s from every sprint, slide and clamber span; with --weapon, inside a
//         held (not inferred) hand span of that weapon, at least 0.5 s from its ends.
// scoped: inside a zoom span, at the span's maximum level by facts.levels, at least 0.3 s after the
//         step that reached it (so after the span start) and before the next step or the span end;
//         the span's weaponFrom is 'held'; with --weapon its type is that weapon; at least 0.3 s
//         from every sprint, slide and clamber span.

export const HIP_ZOOM_MARGIN_MS = 1000
export const LIFE_END_MARGIN_MS = 1000
export const STANCE_MARGIN_MS = 300
export const HAND_MARGIN_MS = 500
export const SCOPED_MARGIN_MS = 300
/** The stance spans that move the first-person view (a crouch or a jump does not lower the weapon). */
export const MOVING_STANCES = ['sprint', 'slide', 'clamber']

export const MOMENT_USAGE = 'moment <matchId> <player> hip|scoped [--weapon <key or name>] [--near <s>]'

/** argv -> { matchId, player, mode, weapon, nearS } or { error }. */
export function parseMomentArgs(argv) {
  const pos = []
  let weapon = null
  let nearS = null
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--weapon') {
      weapon = argv[++i]
      if (!weapon) return { error: `--weapon needs a weapon key or name; ${MOMENT_USAGE}` }
    } else if (a === '--near') {
      nearS = Number(argv[++i])
      if (!Number.isFinite(nearS) || nearS < 0) return { error: `--near needs doc seconds (a number); ${MOMENT_USAGE}` }
    } else if (a.startsWith('--')) {
      return { error: `unknown option ${a}; ${MOMENT_USAGE}` }
    } else pos.push(a)
  }
  if (pos.length !== 3) return { error: MOMENT_USAGE }
  const [matchId, player, mode] = pos
  if (mode !== 'hip' && mode !== 'scoped') return { error: `the mode is hip or scoped, not "${mode}"; ${MOMENT_USAGE}` }
  return { matchId, player, mode, weapon, nearS }
}

const fold = (s) => String(s ?? '').toLowerCase().replace(/^hinf_/, '').replace(/[^a-z0-9]/g, '')

/**
 * The weapon key <w> names among <keys> (the player's hand and zoom types): { key }, or
 * { error, code } (3: the player never holds a weapon of that name; 1: it names several keys).
 */
export function resolveWeapon(keys, w) {
  const list = [...new Set(keys.filter(Boolean))].sort()
  const lw = String(w).toLowerCase()
  const exact = list.find((k) => k.toLowerCase() === lw || fold(k) === fold(w))
  if (exact) return { key: exact }
  const part = list.filter((k) => fold(k).includes(fold(w)))
  if (part.length === 1) return { key: part[0] }
  if (part.length > 1) return { code: 1, error: `"${w}" names ${part.length} weapons this player holds: ${part.join(', ')}; type the key` }
  return { code: 3, error: `the player never holds "${w}" by the ledger (holds: ${list.join(', ') || 'nothing named'})` }
}

const endOf = (e) => (typeof e?.facts?.endMs === 'number' ? e.facts.endMs : e.ms)
const span = (e) => ({ e, a: e.ms, b: endOf(e) })
/** Distance from t to [a, b]: 0 inside. */
const gap = (t, s) => (t < s.a ? s.a - t : t > s.b ? t - s.b : 0)

/** A zoom span's max-level stretches: [{ a, b, level }] from facts.levels (whole span when absent). */
export function maxLevelStretches(e) {
  const max = e.facts?.level
  const end = endOf(e)
  const steps = (Array.isArray(e.facts?.levels) && e.facts.levels.length ? e.facts.levels : [{ level: max, ms: e.ms }])
    .filter((s) => typeof s?.ms === 'number').sort((x, y) => x.ms - y.ms)
  const out = []
  steps.forEach((s, i) => {
    if (s.level !== max) return
    const b = i + 1 < steps.length ? steps[i + 1].ms : end
    if (b > s.ms) out.push({ a: s.ms, b, level: max })
  })
  return out
}

/** The ledger events of one player sorted into what the rules read. */
export function spansOf(events) {
  const of = (kind) => events.filter((e) => e.kind === kind).map(span).sort((x, y) => x.a - y.a)
  return {
    lives: of('spawn'),
    zooms: of('zoom'),
    stances: of('stance').filter((s) => MOVING_STANCES.includes(s.e.type)),
    hands: of('hand'),
  }
}

const sec = (ms) => (ms / 1000).toFixed(2)

/**
 * Chooses the moment. <events>: the player's spawn, zoom, stance and hand events; <weaponKey> the
 * resolved key or null; <nearS> doc seconds or null; <frameIntervalMs> the ledger clock's.
 * Returns { ok: true, ms, frame, why, life, zoom?, stretch?, hand?, stances, counts } or
 * { ok: false, reason, counts, lastRule } (counts: [{ rule, removed, left }] in rule order).
 */
export function pickMoment({ mode, events, weaponKey = null, nearS = null, frameIntervalMs }) {
  const step = frameIntervalMs > 0 ? frameIntervalMs : 1000 / 60
  const s = spansOf(events)
  // The candidates: every frame inside a life, with its life.
  let cands = []
  for (const life of s.lives) {
    for (let f = Math.ceil(life.a / step); f * step <= life.b; f++) cands.push({ frame: f, ms: f * step, life })
  }
  const counts = []
  let lastRule = null
  const rule = (name, keep) => {
    const before = cands.length
    cands = cands.filter(keep)
    counts.push({ rule: name, removed: before - cands.length, left: cands.length })
    if (before > 0 && cands.length === 0) lastRule = name
  }
  const nearStance = (c) => s.stances.find((st) => gap(c.ms, st) < STANCE_MARGIN_MS)
  if (mode === 'hip') {
    rule(`life: at least ${LIFE_END_MARGIN_MS / 1000} s before its end`, (c) => c.ms <= c.life.b - LIFE_END_MARGIN_MS)
    rule(`zoom: at least ${HIP_ZOOM_MARGIN_MS / 1000} s from every zoom span`, (c) => s.zooms.every((z) => gap(c.ms, z) >= HIP_ZOOM_MARGIN_MS))
    rule(`stance: at least ${STANCE_MARGIN_MS / 1000} s from sprint, slide, clamber`, (c) => !nearStance(c))
    if (weaponKey) {
      rule(`hand: ${weaponKey} held (not inferred), at least ${HAND_MARGIN_MS / 1000} s inside the span`, (c) => {
        const h = s.hands.find((x) => x.a <= c.ms && c.ms < x.b)
        c.hand = h
        return !!h && h.e.type === weaponKey && h.e.facts?.inferred !== true && c.ms - h.a >= HAND_MARGIN_MS && h.b - c.ms >= HAND_MARGIN_MS
      })
    }
  } else {
    rule('zoom: inside a zoom span', (c) => { c.zoom = s.zooms.find((z) => z.a <= c.ms && c.ms <= z.b); return !!c.zoom })
    rule(`level: at the span's max level, at least ${SCOPED_MARGIN_MS / 1000} s inside the stretch at it`, (c) => {
      c.stretch = maxLevelStretches(c.zoom.e).find((st) => c.ms - st.a >= SCOPED_MARGIN_MS && st.b - c.ms >= SCOPED_MARGIN_MS)
      return !!c.stretch
    })
    rule('held: the span\'s weapon is the one in hand (weaponFrom held)', (c) => c.zoom.e.facts?.weaponFrom === 'held')
    if (weaponKey) rule(`weapon: the span's type is ${weaponKey}`, (c) => c.zoom.e.type === weaponKey)
    rule(`stance: at least ${STANCE_MARGIN_MS / 1000} s from sprint, slide, clamber`, (c) => !nearStance(c))
  }
  if (!cands.length) {
    const why = !s.lives.length ? 'the ledger lists no life of this player'
      : `no ${mode} moment: ${lastRule ?? counts.at(-1)?.rule ?? '?'} removed the last candidate`
    return { ok: false, reason: why, counts, lastRule }
  }
  const near = nearS == null ? null : nearS * 1000
  const best = near == null ? cands[0] : cands.reduce((p, c) => (Math.abs(c.ms - near) < Math.abs(p.ms - near) ? c : p))
  const hand = best.hand ?? s.hands.find((x) => x.a <= best.ms && best.ms < x.b) ?? null
  const lifeZooms = s.zooms.filter((z) => z.b >= best.life.a && z.a <= best.life.b)
  const lifeStances = s.stances.filter((st) => st.b >= best.life.a && st.a <= best.life.b)
  const closest = (list) => list.reduce((p, x) => (p == null || gap(best.ms, x) < gap(best.ms, p) ? x : p), null)
  let why
  if (mode === 'hip') {
    const z = closest(s.zooms)
    const st = closest(s.stances)
    why = [
      `alive ${sec(best.life.a)}-${sec(best.life.b)} s`,
      z ? `${sec(gap(best.ms, z))} s from the nearest zoom span (${sec(z.a)}-${sec(z.b)} s)` : 'the player never scopes',
      st ? `${sec(gap(best.ms, st))} s from the nearest ${st.e.type} (${sec(st.a)}-${sec(st.b)} s)` : 'no sprint, slide or clamber',
      hand ? `${hand.e.type} in hand ${sec(hand.a)}-${sec(hand.b)} s${hand.e.facts?.inferred ? ' (inferred)' : ''}` : 'hand not named',
    ].join(', ')
  } else {
    const st = closest(s.stances)
    why = [
      `inside zoom ${sec(best.zoom.a)}-${sec(best.zoom.b)} s at level ${best.stretch.level} (max, held ${sec(best.stretch.a)}-${sec(best.stretch.b)} s)`,
      `${best.zoom.e.type || 'untyped'} held`,
      st ? `${sec(gap(best.ms, st))} s from the nearest ${st.e.type}` : 'no sprint, slide or clamber',
    ].join(', ')
  }
  return { ok: true, ms: best.ms, frame: best.frame, why, life: best.life, zoom: best.zoom ?? null, stretch: best.stretch ?? null, hand, zooms: lifeZooms, stances: lifeStances, counts, candidates: cands.length }
}

/** The printed lines: the spans ruled on, the rule counts, then the one moment line. */
export function momentLines({ mode, playerName, pick }) {
  const out = []
  if (pick.ok) {
    out.push(`life ${sec(pick.life.a)}-${sec(pick.life.b)} s [${pick.life.e.id}]`)
    for (const z of pick.zooms) out.push(`  zoom ${sec(z.a)}-${sec(z.b)} s level ${z.e.facts?.level ?? '?'} ${z.e.type || 'untyped'} (${z.e.facts?.weaponFrom ?? 'no weapon'}) [${z.e.id}]`)
    for (const st of pick.stances) out.push(`  ${st.e.type} ${sec(st.a)}-${sec(st.b)} s [${st.e.id}]`)
    if (pick.hand) out.push(`  hand ${pick.hand.e.type} ${sec(pick.hand.a)}-${sec(pick.hand.b)} s${pick.hand.e.facts?.inferred ? ' inferred' : ' held'} [${pick.hand.e.id}]`)
  }
  for (const c of pick.counts) out.push(`rule ${c.rule}: removed ${c.removed}, ${c.left} left`)
  if (pick.ok) out.push(`moment ${mode} ${playerName} at ${sec(pick.ms)} s (frame ${pick.frame}): ${pick.why}`)
  else out.push(`no moment ${mode} ${playerName}: ${pick.reason}`)
  return out
}

/** The drill's own check of a chosen time against the ledger: null when it holds, else the reason. */
export function checkMoment(mode, events, ms) {
  const s = spansOf(events)
  if (mode === 'hip') {
    const z = s.zooms.find((x) => gap(ms, x) < HIP_ZOOM_MARGIN_MS)
    return z ? `hip ${sec(ms)} s is ${sec(gap(ms, z))} s from zoom ${sec(z.a)}-${sec(z.b)} s` : null
  }
  const z = s.zooms.find((x) => x.a <= ms && ms <= x.b && maxLevelStretches(x.e).some((st) => st.a <= ms && ms <= st.b))
  return z ? null : `scoped ${sec(ms)} s is inside no zoom span at its max level`
}
