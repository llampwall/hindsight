// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// open-match.mjs <matchId> [--quality standard|high|saved] [--my-settings] [--port 9333] [--timeout 900] [--stall 180] [--wait 30]
//
// Opens a stored match in the running app over CDP and returns the moment it is ready, fails, or
// stops moving. The page publishes where it is as `window.__it3dState` (web/src/lib/appState.ts);
// this reads it every second, never the page's text. It acts instead of waiting: a page on any
// other route is sent to the match at once, and a map's texture-quality choice is answered with
// the quality asked for (tools/theater/qualityLib.mjs: Standard unless told otherwise, for this
// open only; the setting saved in the app is not written). Every stage change prints one line, and a heartbeat prints every 15 s.
//
// Before the match opens, the app is put on the measuring settings (1080p, fov 104, nothing else
// stored; tools/theater/defaultsLib.mjs), the player's own saved first. --my-settings opens on the
// player's own instead.
//
// An id may be given by its start (tools/theater/idLib.mjs); one that names no match, or several, is
// an error at once.
//
// Exit codes: 0 ready; 2 the page reported an error; 3 stalled (no state change for --stall s);
// 4 timed out (--timeout s); 5 no app on the CDP port; 6 the build does not publish __it3dState, or
// cannot take the --quality given; 7 the page opened at another quality;
// 10 another heavy job runs, or this PC is over its limits.
// A load is a heavy job: it takes the PC's lock first (tools/theater/heavyLib.mjs; exit 10).
import './theater/exitSafe.mjs'
import { heavyGate } from './theater/heavyLib.mjs'
import { wsUrlAt } from './theater/rigLib.mjs'
import { pageOf } from './theater/cdp.mjs'
import { MATCH_LIST, resolveId } from './theater/idLib.mjs'
import { openLine, openSettings, SETTINGS_JS, settleSettings } from './theater/defaultsLib.mjs'
import { matchHash, mustReopen, qualityAsk, qualityProof } from './theater/qualityLib.mjs'

const args = process.argv.slice(2)
let matchId = args.find((a) => !a.startsWith('--'))
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? Number(args[i + 1]) : def
}
const word = (name) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] ?? '' : null
}
// The settings the match opens on: the measuring ones, applied here, unless told otherwise (defaultsLib.mjs).
const mode = openSettings(args.includes('--my-settings') ? 'player' : null)
const ask = qualityAsk({ quality: word('quality'), prefer: word('prefer') })
if (ask.error) {
  console.log(`FAIL ${ask.error}`)
  process.exit(1)
}
const port = opt('port', 9333)
const timeoutS = opt('timeout', 900)
const stallS = opt('stall', 180)
if (!matchId || !/^[0-9a-f-]+$/i.test(matchId)) {
  console.error('usage: node tools/open-match.mjs <matchId> [--quality standard|high|saved] [--my-settings] [--port 9333] [--timeout 900] [--stall 180]')
  process.exit(1)
}

// On a rig target (theater.mjs --rig) the load runs on the rig: this PC's lock is not taken for it.
if (!process.env.THEATER_RIG) await heavyGate({ name: 'open', args: [matchId], port, dir: import.meta.dirname })

// A just-launched app opens its port a few seconds in: wait up to --wait s for it.
const waitS = opt('wait', 30)
let pages
for (const t0 = Date.now(); ; ) {
  try {
    pages = await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(3000) })).json()
    break
  } catch {
    if (Date.now() - t0 > waitS * 1000) {
      console.log(`FAIL no app answers CDP on port ${port} after ${waitS} s (is it running with IT3D_DEVTOOLS_PORT=${port}?)`)
      process.exit(5)
    }
    await new Promise((r) => setTimeout(r, 1000))
  }
}
// The app's own page, not another tab it opened (a video export opens edge://downloads first).
// The main window, never the picture window (cdp.mjs `isPictureWindow`).
const page = pageOf(pages)
if (!page) {
  console.log(`FAIL port ${port} has no page`)
  process.exit(5)
}
if (/^https?:/.test(page.url)) {
  // --server: the app's server as this PC reaches it (a rig's comes through a tunnel; the page's own origin is the rig's).
  const r = await resolveId(word('server') || new URL(page.url).origin, matchId, [MATCH_LIST])
  if (r.error) {
    console.log(`FAIL ${r.error}`)
    process.exit(2)
  }
  if (r.note) console.log(r.note)
  matchId = r.id
}
const ws = new WebSocket(wsUrlAt(page.webSocketDebuggerUrl, port))
await new Promise((r, j) => {
  ws.addEventListener('open', r)
  ws.addEventListener('error', j)
})
let id = 0
// A read the page cannot answer within 5 s (its main thread busy loading) resolves to BUSY, so
// the loop keeps reporting instead of going quiet.
const BUSY = Symbol('busy')
const evaluate = (expression) =>
  new Promise((resolve) => {
    const my = ++id
    const timer = setTimeout(() => {
      ws.removeEventListener('message', on)
      resolve(BUSY)
    }, 5000)
    const on = (e) => {
      const m = JSON.parse(e.data)
      if (m.id !== my) return
      clearTimeout(timer)
      ws.removeEventListener('message', on)
      resolve(m.result?.result?.value)
    }
    ws.addEventListener('message', on)
    ws.send(JSON.stringify({ id: my, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }))
  })
const done = (code, line) => {
  console.log(line)
  ws.close()
  process.exit(code)
}

const t0 = Date.now()
const secs = () => ((Date.now() - t0) / 1000).toFixed(0)
const describe = (s) => {
  if (!s) return 'no state'
  if (s.setup === 'running') return 'setup running'
  if (s.route !== 'match') return `route ${s.route}`
  const m = s.match
  if (!m) return 'match route, no stage yet'
  if (m.stage === 'map-build') return `map-build ${m.build}${m.progress != null ? ` ${Math.round(m.progress * 100)}%` : ''}`
  if (m.stage === 'scene') return `scene ${m.phase} ${Math.round(m.fraction * 100)}%`
  if (m.stage === 'error') return `error: ${m.message}`
  return m.stage
}

// The page's clock at this open: the in-draw link count below is this open's alone (the page keeps
// every open's records, and a count by match id alone grew with each reopen of one match).
const since = await evaluate('performance.now()')
let linksSince = typeof since === 'number' ? since : 0
let last = ''
let lastBeat = Date.now()
let lastNav = 0
let lastAt = 0
let lastMove = Date.now()
let reopened = false
let settled = false
let unanswered = 0
let target = matchHash(matchId, ask.want)
for (;;) {
  const read = await evaluate('window.__it3dState ?? null')
  if (read === BUSY) {
    console.log(`${secs()} s  page busy (no answer in 5 s), last seen: ${last}`)
    // A busy page's browser still lists its pages; a dead window's does not (the second PC, 2026-12-24:
    // 15 minutes of "page busy" with the window gone 4 s in).
    const listed = ws.readyState === WebSocket.OPEN && (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false))
    unanswered = listed ? 0 : unanswered + 1
    if (unanswered >= 3) done(5, `FAIL the app's window is gone (its browser stopped answering at "${last}", ${secs()} s in): close the app with --force and open it again`)
    if (Date.now() - t0 > timeoutS * 1000) done(4, `TIMEOUT at "${last}" after ${timeoutS} s`)
    continue
  }
  unanswered = 0
  const s = read
  if (s === null && Date.now() - t0 > 10000) done(6, 'FAIL this build does not publish window.__it3dState (older than tools/open-match.mjs); package a current build')
  if (s && s.at !== lastAt) {
    lastAt = s.at
    lastMove = Date.now()
  }
  const now = describe(s)
  if (now !== last) {
    console.log(`${secs()} s  ${now}`)
    last = now
    lastBeat = Date.now()
  } else if (Date.now() - lastBeat > 15000) {
    console.log(`${secs()} s  still ${now}`)
    lastBeat = Date.now()
  }
  if (s && !settled && s.setup !== 'running') {
    settled = true
    // The match may already be on its way, at an address with more in it than its id: kept over the page load.
    const hash = s.route === 'match' && s.matchId === matchId ? await evaluate('location.hash') : null
    const set = await settleSettings(evaluate, mode)
    if (set.fail) done(set.code, `FAIL ${set.fail}`)
    console.log(`${secs()} s  ${set.line}${set.changed ? ', applied now' : ''}`)
    if (set.reloaded) {
      if (typeof hash === 'string' && hash.startsWith(`#/matches/${matchId}`)) target = hash
      linksSince = 0
      lastMove = Date.now()
      continue
    }
  }
  if (s) {
    if (!reopened && mustReopen(s, matchId, ask)) {
      console.log(`${secs()} s  the match is open at ${s.quality}: opening it again at ${ask.want}`)
      await evaluate(`location.hash = '#/'`)
      target = matchHash(matchId, ask.want)
      reopened = true
      await new Promise((r) => setTimeout(r, 1000))
      continue
    }
    const onMatch = s.route === 'match' && s.matchId === matchId
    // A build that cannot take the quality asked for is known at the first stage, not after a load.
    if (onMatch && s.match && !s.quality && ask.how === 'asked') {
      const p = qualityProof(s, ask)
      if (p.fail) done(p.code, `FAIL ${p.fail}`)
    }
    if (!onMatch && s.setup !== 'running' && Date.now() - lastNav > 3000) {
      await evaluate(`location.hash = ${JSON.stringify(target)}`)
      console.log(`${secs()} s  sent the page from ${s.route} to the match`)
      lastNav = Date.now()
    }
    if (onMatch && s.match?.stage === 'quality-choice') {
      const picked = await evaluate(`(() => { const b = document.querySelector('[data-testid="build-quality-${s.quality ?? ''}"]') ?? document.querySelector('.bc-quality-option.on') ?? document.querySelector('[data-testid^="build-quality-"]'); b?.click(); return b?.dataset.testid ?? null })()`)
      console.log(`${secs()} s  answered the quality choice: ${picked}`)
    }
    if (onMatch && s.match?.stage === 'ready') {
      // Programs the load's own draws linked (lateLinks3d.ts): load time spent on the main thread
      // that a compile ahead would have taken off it.
      const l = await evaluate(`(() => { const l = window.__it3dLateLinks; if (!l) return null; const a = l.list.filter((x) => x.matchId === ${JSON.stringify(matchId)} && x.at >= ${linksSince}); return [a.filter((x) => !x.shown).length, Math.round(a.filter((x) => !x.shown).reduce((t, x) => t + x.ms, 0)), a.filter((x) => x.shown).length] })()`)
      if (Array.isArray(l) && (l[0] || l[2])) console.log(`${secs()} s  linked inside draws: ${l[0]} while loading (${l[1]} ms), ${l[2]} while shown; list: node tools/theater.mjs links --all`)
      // The map intro flythrough (useMapIntro) would fight a tool's camera: skip it, and stop one
      // whose cameras are still being fetched from starting.
      await evaluate('(() => { window.__it3dIntro?.skip(); return true })()')
      const p = qualityProof(s, ask)
      if (p.fail) done(p.code, `FAIL ${p.fail}`)
      if (p.note) console.log(`NOTE ${p.note}`)
      const set = await evaluate(SETTINGS_JS)
      console.log(set === BUSY ? 'SETTINGS unknown: the page did not answer' : openLine(set, mode))
      done(0, `READY ${matchId} after ${secs()} s${s.quality ? ` at ${s.quality}` : ''}`)
    }
    if (onMatch && s.match?.stage === 'error') done(2, `FAIL ${s.match.message} (after ${secs()} s)`)
  }
  // Setup reports its phase only on change; it is bounded by the timeout, not the stall rule.
  if (s?.setup !== 'running' && Date.now() - lastMove > stallS * 1000) done(3, `STALLED at "${now}" for ${stallS} s`)
  if (Date.now() - t0 > timeoutS * 1000) done(4, `TIMEOUT at "${now}" after ${timeoutS} s`)
  await new Promise((r) => setTimeout(r, 1000))
}
