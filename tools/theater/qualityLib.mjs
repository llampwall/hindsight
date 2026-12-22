// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// qualityLib.mjs — the map quality a tool opens a match at (pure; open-match.mjs and theater.mjs
// use it). The page takes it from its address, `#/matches/<id>?quality=standard|high`
// (useTextureQuality.ts), for that open only: the setting saved in the app is never written.
//
// Standard is the default: High takes 1.5 to 2 GB more video memory. A move whose picture is shown
// to someone (clip, compare, autoexport) asks for High. `saved` leaves it to the app's setting.
// THEATER_QUALITY=<quality> is the default of every move a run starts (the drill sets it).

export const QUALITIES = ['standard', 'high', 'saved']

/**
 * What an open asks for: { want, how } or { error }. `how`:
 *   asked    --quality: a match open at another quality is opened again; one that cannot is a failure
 *   prefer   a move's own choice: opened again too, but a build that cannot choose is only noted
 *   default  a match that is already open stays as it is, and its quality is noted
 */
export function qualityAsk({ quality = null, prefer = null, env = process.env } = {}) {
  const fallback = env.THEATER_QUALITY || null
  const [want, how] = quality !== null ? [quality, 'asked'] : fallback ? [fallback, 'default'] : prefer !== null ? [prefer, 'prefer'] : ['standard', 'default']
  return QUALITIES.includes(want) ? { want, how } : { error: `quality "${want}" is not one of ${QUALITIES.join(', ')}` }
}

/** The page address of a match at a quality. */
export const matchHash = (id, want) => `#/matches/${id}${want === 'saved' ? '' : `?quality=${want}`}`

/** Whether the match, already open in `state`, has to be opened again to be at the quality asked for. */
export function mustReopen(state, id, { want, how }) {
  return how !== 'default' && want !== 'saved' && state?.route === 'match' && state.matchId === id && !!state.quality && state.quality !== want
}

/** The page's own answer against what was asked: { fail, code }, { note } or {}. */
export function qualityProof(state, { want, how }) {
  const got = state?.quality
  if (want === 'saved' || got === want) return {}
  if (!got) {
    const text = 'this build cannot choose a map quality for one open (it uses the setting saved in the app)'
    return how === 'asked' ? { fail: `${text}: package a current build`, code: 6 } : { note: text }
  }
  return how === 'default' ? { note: `the match is open at ${got}; --quality ${want} opens it again` } : { fail: `the map is at ${got}, not ${want}`, code: 7 }
}
