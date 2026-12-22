// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// stateLib.mjs — the pure parts of `theater.mjs state` (moves/state.mjs): the one line, the JSON
// record behind it, and the wedge rule. stateLib.test.mjs covers them.
//
// `state` used to print window.__it3dState verbatim: no film time (gap 6: the real source is
// `__it3dPlayer.now()`, there is no `.time`), no build (the lead's G line), no point of view, and
// a page that had unmounted (after the autoexport crash, gap 12) printed its last state as if
// nothing were wrong. The record joins everything the page and the app say about themselves:
//
//   route, match id and map, film seconds and frame, playing and speed, the point of view
//   (followed player and camera: 1st, 3rd, free, orbit), 2D or 3D, the changed layers
//   (`__it3dLayers.list()` when the build has it), Diagnostics, the build (commit, exe hash) and
//   the app's host PID, and the scene exposure with the light ribbons' compensation at it.
//
// A page is WEDGED when #root has nothing in it (React unmounted), or when the hash's route (the
// one App.tsx's parseHash would read) disagrees with __it3dState's route or id.

import { extensionsOf } from './extend.mjs'

/**
 * The page routes a module added (the `page.routes` extension point, extend.mjs): each
 * { name, hash, idKey?, match? }. `hash` matches the hash's path (its first group, when it has
 * one, is the route's id); `idKey` names the __it3dState field that holds that id; `match: true`
 * says the route shows a match player (its page hooks are the match's own).
 */
export const pageRoutes = (routes = extensionsOf('page.routes')) => routes

/** The route App.tsx's parseHash reads from a hash: { name, id } (id: the match id, or an added route's id). */
export function routeOfHash(hash, routes = pageRoutes()) {
  const h = String(hash ?? '')
  const p = h.replace(/^#/, '').split('?')[0] || '/'
  if (/^\/lab\/webgpu\/?$/.test(p)) return { name: 'lab', id: null }
  const m = /^\/matches\/([^/]+)\/?$/.exec(p)
  if (m) return { name: 'match', id: decodeURIComponent(m[1]) }
  if (/^\/matches\/?$/.test(p)) return { name: 'list', id: null }
  for (const r of routes) {
    const x = r.hash.exec(p)
    if (x) return { name: r.name, id: x[1] === undefined ? null : decodeURIComponent(x[1]) }
  }
  return { name: 'home', id: null }
}

/** The id the page's state names for its route: the match id on `match`, an added route's own `idKey` field, else null. */
export function routeIdOf(s, routes = pageRoutes()) {
  if (!s) return null
  if (s.route === 'match') return s.matchId ?? null
  const r = routes.find((x) => x.name === s.route && x.idKey)
  return r ? s[r.idKey] ?? null : null
}

/** Whether a route shows a match player: `match`, or an added route marked `match: true`. */
export function isMatchRoute(route, routes = pageRoutes()) {
  return route === 'match' || routes.some((r) => r.name === route && r.match)
}

/**
 * Why the page is wedged, or null. `page` is the page read (STATE_READ_JS): { hash, root,
 * state } with `root` #root's child element count (-1: no #root at all).
 */
export function wedgeOf(page) {
  if (!page) return 'the page answered nothing'
  if (page.root === -1) return 'the page has no #root element'
  if (page.root === 0) return '#root is empty: the app unmounted (a crash left the page blank)'
  const s = page.state
  if (!s) return null
  const want = routeOfHash(page.hash)
  if (want.name !== s.route) return `the hash ${page.hash || '(none)'} is route ${want.name}, but __it3dState says ${s.route}`
  const id = routeIdOf(s)
  if (want.id && id && want.id !== id) return `the hash names ${want.id}, but __it3dState says ${id}`
  return null
}

/** The page-side read `state` evaluates once: plain JSON, nothing wakes or moves. */
export const STATE_READ_JS = `(() => {
  const r = document.getElementById('root')
  let layers = null
  try { const L = window.__it3dLayers; layers = L && typeof L.list === 'function' ? L.list() : null } catch (e) { layers = { error: String(e && e.message || e) } }
  let pov = null
  try { pov = window.__it3dPov ? window.__it3dPov() : null } catch (e) { pov = null }
  let now = null
  try { now = window.__it3dPlayer && window.__it3dPlayer.now ? window.__it3dPlayer.now() : null } catch (e) { now = null }
  return JSON.parse(JSON.stringify({ hash: location.hash, root: r ? r.childElementCount : -1, state: window.__it3dState ?? null, now, pov, layers }))
})()`

/**
 * The changed layers from `__it3dLayers.list()`: null when the build has no registry, else the
 * names of the layers not at their default. A row counts as changed when it says so (`changed`),
 * or when its value differs from its default (`on`/`value` against `default`/`def`).
 */
export function changedLayers(list) {
  if (!Array.isArray(list)) return null
  const out = []
  for (const l of list) {
    if (!l || typeof l !== 'object') continue
    const name = l.name ?? l.id ?? l.key
    const value = 'on' in l ? l.on : l.value
    const def = 'default' in l ? l.default : l.def
    const changed = typeof l.changed === 'boolean' ? l.changed : def !== undefined && value !== undefined && value !== def
    if (changed && name) out.push(String(name))
  }
  return out
}

/** The build phrase: "commit <c> exe <hash>" (with the source when it is not the live server). */
export function buildPhrase(b) {
  if (!b) return 'build -'
  return `build ${b.version ?? '-'} commit ${b.commit || '-'} exe ${b.exe || '-'}${b.from && b.from !== 'server' ? ` (${b.from})` : ''}`
}

/**
 * The state record: everything one `state` says, as `--json` prints it. `page` the page read,
 * `build` { version, commit, exe, from } or null, `diag` true | false | 'always' | null (unknown),
 * `pid` the app's host PID or null.
 */
export function stateRecord({ page, build = null, diag = null, pid = null }) {
  const s = page?.state ?? null
  const n = page?.now ?? null
  const pov = page?.pov ?? null
  const layers = page?.layers
  return {
    route: s?.route ?? null,
    matchId: s?.matchId ?? null,
    // Each added route's own id field (its idKey), null when the page is elsewhere.
    ...Object.fromEntries(pageRoutes().filter((x) => x.idKey).map((x) => [x.idKey, s?.[x.idKey] ?? null])),
    stage: s?.match?.stage ?? null,
    ...(s?.quality ? { quality: s.quality } : {}),
    map: pov?.map ?? null,
    film: n ? { seconds: Math.round(n.seconds * 1000) / 1000, frame: Math.round(n.frame), playing: !!n.playing, speed: n.speed } : null,
    pov: pov ? { camera: pov.camera, followed: pov.followed ?? null, name: pov.name ?? null } : null,
    view: pov?.view ?? null,
    // The scene exposure at the last render and the ribbons' compensation at it (povRead.ts): null
    // on a build older than the read or with no 3D view. The ribbon compensation only when the page has light ribbons.
    exposure: pov?.exposure && typeof pov.exposure.exposure === 'number' ? { exposure: pov.exposure.exposure, ...(typeof pov.exposure.ribbon === 'number' ? { ribbon: pov.exposure.ribbon } : {}) } : null,
    layers: layers && !Array.isArray(layers) && layers.error ? { error: layers.error } : changedLayers(layers),
    diagnostics: diag,
    build,
    pid,
    wedged: wedgeOf(page),
  }
}

/** The one line for a state record. */
export function stateLine(r) {
  // An added route names its own id ("reel x"), ahead of the match id it may also carry.
  const added = pageRoutes().find((x) => x.idKey && x.name === r.route && r[x.idKey])
  const where = [r.route ?? 'no state', added ? `${added.name} ${r[added.idKey]}` : r.matchId ? `match ${r.matchId}` : null, r.stage && r.stage !== 'ready' ? r.stage : null, r.map, r.quality ? `at ${r.quality}` : null].filter(Boolean).join(' ')
  const film = r.film ? `at ${r.film.seconds.toFixed(2)} s frame ${r.film.frame} ${r.film.playing ? `playing x${r.film.speed}` : `paused (speed x${r.film.speed})`}` : 'no film'
  const pov = r.pov ? `pov ${r.pov.name ? `${r.pov.name} ` : ''}${r.pov.camera}` : 'pov n/a'
  const view = `view ${r.view ?? 'n/a'}`
  const exposure = r.exposure ? `exposure ${r.exposure.exposure.toFixed(3)}${typeof r.exposure.ribbon === 'number' ? ` (ribbon x${r.exposure.ribbon.toFixed(2)})` : ''}` : 'exposure n/a'
  const layers = r.layers === null ? 'layers: n/a' : r.layers.error ? `layers: error ${r.layers.error}` : r.layers.length ? `layers: changed ${r.layers.join(',')}` : 'layers: default'
  const diag = `diagnostics ${r.diagnostics === true ? 'on' : r.diagnostics === false ? 'off' : r.diagnostics === 'always' ? 'always (no switch)' : '-'}`
  return [where, film, pov, view, exposure, layers, diag, buildPhrase(r.build), `pid ${r.pid ?? '-'}`].join(' | ')
}
