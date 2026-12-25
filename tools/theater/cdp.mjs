// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// cdp.mjs — the theater tool's CDP plumbing, shared by tools/theater.mjs and every move file in
// tools/theater/moves. Plain Node 22 (built-in fetch and WebSocket), no Playwright.
//
// It was module-scope code in theater.mjs: `connect`, `send`, `evaluate`, `heldShot`, `done` and
// the wake rule (`wakes`, READ_ONLY) closed over that file's own argv parse (`cmd`, `rest`,
// `--wake`) and its socket, so no sibling file could reuse them. `createCdp` builds the same
// functions over the caller's own command and arguments, so the wake rule reads the caller's
// words, never theater.mjs globals. Nothing changed in what they do: the same exit codes and
// the same lines.
//
//   fail(code, line)          prints `FAIL <line>` and exits with <code>
//   keyEventOf(name)          the CDP key event fields for Tab, Escape, Enter, Space, an arrow, [ ] , . or a letter or digit
//   createCdp({ port, page, cmd, rest, wakeFlag })   one page connection:
//     connect()               the app's page on <port> (exit 5 when nothing answers or no page)
//     outputPage()            the picture window's page (`isPictureWindow`), null when none is open
//     send(method, params, timeoutMs)   one CDP call; `{ timeout: true }` when it does not answer
//     post(method, params)    one CDP call nobody waits for (a screencast frame's ack)
//     evaluate(expr, timeoutMs)   the expression's value, waking a resting view first when the
//                             command changes the picture (exit 3 no answer, 2 a page error)
//     heldShot(file)          the whole page after two drawn frames, while a key is held
//     done(line)              prints <line> (JSON for a non-string), closes the socket, exit 0
//     close()                 closes the socket
//     listeners               CDP event name -> handler
//     wakes(expr)             the wake rule itself (for a caller that checks it)
import fs from 'node:fs'
import path from 'node:path'
import { HEAVY_EXIT, loadProblem, loadsPage, loadsQuietPage } from './heavyLib.mjs'
import { wsUrlAt } from './rigLib.mjs'
import { buildLacksLayer, lacksLayerLine, LAYERS_SOURCE, mismatches, parseWith, registryLayerNames, resolveWith } from './layersLib.mjs'

export const fail = (code, line) => {
  console.log(`FAIL ${line}`)
  process.exit(code)
}

// Commands that only read the page never wake the view: a poll of `state` every few seconds kept a
// paused or ended film drawing at full GPU (cache-master, 2026-12-04: Jordan's fans at the film's
// end during a soak whose recovery loop polled `state` every 3 s).
export const READ_ONLY = new Set(['state', 'links', 'loads', 'freezes', 'events', 'diag', 'console', 'nodes', 'pick', 'retained', 'layers'])
// `eval` wakes when its expression assigns (a toggle, a uniform) or with `--wake` (a call that
// changes the picture without an assignment); a plain read does not.
export const writes = (js) => /(^|[^=!<>])=(?![=>])|\+\+|--/.test(js)

/** The wake rule for one command line: does an evaluate for <cmd> <rest> wake a resting view? */
export function wakeRule(cmd, rest, wakeFlag) {
  return (expression) => {
    if (READ_ONLY.has(cmd)) return false
    if (cmd === 'eval') return wakeFlag || writes(expression)
    // `aid` reads when it lists (no arguments); setting a flag or turning them all off wakes.
    if (cmd === 'aid') return rest.length > 0
    return true
  }
}

/** CDP key event fields for a key name: Tab, Escape, Enter, Space, an arrow (ArrowLeft or left), [ ] , . or one letter or digit. */
export function keyEventOf(name) {
  const named = { tab: ['Tab', 'Tab', 9], escape: ['Escape', 'Escape', 27], esc: ['Escape', 'Escape', 27], enter: ['Enter', 'Enter', 13], space: [' ', 'Space', 32],
    '[': ['[', 'BracketLeft', 219], ']': [']', 'BracketRight', 221], ',': [',', 'Comma', 188], '.': ['.', 'Period', 190],
    arrowleft: ['ArrowLeft', 'ArrowLeft', 37], arrowup: ['ArrowUp', 'ArrowUp', 38], arrowright: ['ArrowRight', 'ArrowRight', 39], arrowdown: ['ArrowDown', 'ArrowDown', 40] }
  const low = name.toLowerCase()
  const n = named[low] ?? named[`arrow${low}`]
  if (n) return { key: n[0], code: n[1], windowsVirtualKeyCode: n[2], nativeVirtualKeyCode: n[2] }
  if (/^[a-z0-9]$/i.test(name)) {
    const up = name.toUpperCase()
    return { key: name.toLowerCase(), code: /\d/.test(up) ? `Digit${up}` : `Key${up}`, windowsVirtualKeyCode: up.charCodeAt(0), nativeVirtualKeyCode: up.charCodeAt(0) }
  }
  fail(1, `key ${name}: use Tab, Escape, Enter, Space, an arrow (ArrowLeft), [ ] , . or one letter or digit`)
}

/** Whether anything answers CDP on <port> (no connection made): the drill's `needs: app` check. */
export async function appAnswers(port) {
  try {
    const pages = await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(2000) })).json()
    return Array.isArray(pages) && pages.some((p) => p.type === 'page')
  } catch {
    return false
  }
}

/**
 * One expression's value on the app page at <port>, without a long-lived connection and without
 * exiting: undefined when nothing answers in <timeoutMs> (`who` reads every app this way).
 */
export async function peekPage(port, expression, timeoutMs = 3000) {
  let pages
  try { pages = await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(timeoutMs) })).json() } catch { return undefined }
  const p = Array.isArray(pages) ? pages.find((x) => x.type === 'page' && /^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(x.url)) : null
  if (!p) return undefined
  return new Promise((resolve) => {
    let sock
    const end = (v) => { clearTimeout(t); try { sock?.close() } catch {} resolve(v) }
    const t = setTimeout(() => end(undefined), timeoutMs)
    try { sock = new WebSocket(wsUrlAt(p.webSocketDebuggerUrl, port)) } catch { end(undefined); return }
    sock.addEventListener('open', () => sock.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } })))
    sock.addEventListener('message', (e) => { try { end(JSON.parse(e.data).result?.result?.value ?? null) } catch { end(undefined) } })
    sock.addEventListener('error', () => end(undefined))
  })
}

/** The picture in its own window (web/src/screens/pictureWindow.ts): an about:blank popup of the app's page, by its title; "output" on older builds. */
export const isPictureWindow = (p) => p.type === 'page' && /^(Installation 08|Hindsight) (output|picture)$/.test(p.title ?? '')

/** The page a command drives among the port's: the app's own, or (<want> 'output') the picture window. */
export function pageOf(pages, want = 'main') {
  if (want === 'output') return pages.find(isPictureWindow)
  return pages.find((p) => p.type === 'page' && /^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(p.url)) ?? pages.find((p) => p.type === 'page' && !isPictureWindow(p))
}

/** The window that holds the app's own hooks: the picture window has none, the page that opened it does. */
export const APP_JS = '(window.opener?.__it3dState ? window.opener : window)'

/** How long a picture may take to be drawn before it is shot as it is. */
export const PICTURE_WAIT_MS = 10000
/**
 * PICTURE_JS: what a picture waits for before it is taken. A resting paused view draws again, and a
 * scene on its own thread (`window.__it3dDraw`) has drawn everything asked of it so far: the page does
 * not stop for a slow first draw there, so after a seek it still shows the picture before it. Then two
 * frames of the page, for the HUD that follows the picture.
 */
export const PICTURE_JS = `(async () => {
  const app = ${APP_JS}
  app.__it3dWake?.()
  const drawn = app.__it3dDraw?.settle?.(2)
  if (drawn) await Promise.race([drawn, new Promise((r) => setTimeout(r, ${PICTURE_WAIT_MS}))])
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
})()`

/**
 * One page connection built from the caller's own command line. `rest` is read when a call is
 * made (the same array the caller holds), so a verb that consumes its words sees the same wake
 * rule theater.mjs always had.
 */
export function createCdp({ port = 9333, page = 'main', cmd = '', rest = [], wakeFlag = false } = {}) {
  let ws = null
  let nextId = 0
  const pending = new Map()
  const listeners = new Map()
  const wakes = wakeRule(cmd, rest, wakeFlag)
  let focus

  async function connect() {
    let pages
    try {
      pages = await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(3000) })).json()
    } catch {
      fail(5, process.env.THEATER_RIG ? `no app answers CDP through the tunnel to rig ${process.env.THEATER_RIG} (local port ${port}); is its app running? node tools/theater.mjs who --rig ${process.env.THEATER_RIG}` : `no app answers CDP on port ${port} (start it with IT3D_DEVTOOLS_PORT=${port}, or its own --devtools-port ${port})`)
    }
    // The app's own page, not another tab it opened (a video export opens edge://downloads first).
    // The main window by default; `--page output` the picture window.
    const found = pageOf(pages, page)
    if (!found) fail(5, page === 'output' ? `the picture is not in its own window on port ${port} (popout on puts it there)` : `port ${port} has no page`)
    ws = new WebSocket(wsUrlAt(found.webSocketDebuggerUrl, port))
    await new Promise((r, j) => {
      ws.addEventListener('open', r)
      ws.addEventListener('error', j)
    })
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data)
      if (m.id != null && pending.has(m.id)) {
        pending.get(m.id)(m)
        pending.delete(m.id)
      } else if (m.method && listeners.has(m.method)) listeners.get(m.method)(m.params)
    })
  }
  // outputPage connects to the picture window's page (an about:blank popup holding the main page's
  // picture), null when none is open. Its `evaluate` awaits the expression there;
  // `{ timeout: true }` when it does not answer in time.
  async function outputPage() {
    let pages = []
    try { pages = await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(3000) })).json() } catch { return null }
    const p = pageOf(pages, 'output')
    if (!p) return null
    const sock = new WebSocket(wsUrlAt(p.webSocketDebuggerUrl, port))
    try {
      await new Promise((r, j) => { sock.addEventListener('open', r); sock.addEventListener('error', j) })
    } catch { return null }
    let id = 0
    const waiting = new Map()
    sock.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id != null && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id) } })
    return {
      close: () => sock.close(),
      evaluate: (expression, timeoutMs) => new Promise((resolve) => {
        const n = ++id
        const t = setTimeout(() => { waiting.delete(n); resolve({ timeout: true }) }, timeoutMs)
        waiting.set(n, (m) => { clearTimeout(t); resolve(m) })
        sock.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
      }),
    }
  }
  /** `sessionId`: a worker of the page (`drawThreadSession`); without one the page, or the thread in `focusOn`. */
  function send(method, params = {}, timeoutMs = 10000, sessionId = focus) {
    // The last guard: a move that loads a page holds the lock before it gets here.
    if (method === 'Page.reload' || method === 'Page.navigate' || (method === 'Runtime.evaluate' && loadsPage(params.expression ?? ''))) {
      const why = loadProblem(import.meta.dirname, undefined, { quiet: method === 'Runtime.evaluate' && loadsQuietPage(params.expression ?? '') })
      if (why) fail(HEAVY_EXIT, why)
    }
    // A tool's click looks like the player's own to the page, which keeps a setting they change by hand
    // (replayPreferences.ts): told first that this one is not theirs.
    if (method.startsWith('Input.dispatch')) post('Runtime.evaluate', { expression: `(() => { const app = ${APP_JS}; app.__it3dToolInput = app.performance.now() })()` })
    return new Promise((resolve) => {
      const id = ++nextId
      const t = setTimeout(() => {
        pending.delete(id)
        resolve({ timeout: true })
      }, timeoutMs)
      pending.set(id, (m) => {
        clearTimeout(t)
        resolve(m)
      })
      ws.send(JSON.stringify({ id, method, params, sessionId }))
    })
  }
  /** drawThreadSession: the session of the page's draw thread (`drawWorker`), null when it has none. */
  async function drawThreadSession() {
    const found = []
    listeners.set('Target.attachedToTarget', (p) => { if (/drawWorker/.test(p.targetInfo.url)) found.push(p.sessionId) })
    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true })
    for (let i = 0; i < 20 && found.length === 0; i++) await new Promise((r) => setTimeout(r, 50))
    listeners.delete('Target.attachedToTarget')
    return found[0] ?? null
  }
  /** focusOn: every later call that names no session goes to this one (`--draw` on the heap verbs). */
  const focusOn = (sessionId) => { focus = sessionId }
  /** A CDP call nobody waits for (its answer is dropped): a screencast frame's ack. */
  function post(method, params = {}) {
    ws.send(JSON.stringify({ id: ++nextId, method, params }))
  }
  /** `sessionId`: a worker of the page (`drawThreadSession`), the page itself without one. */
  async function evaluate(expression, timeoutMs = 10000, sessionId = focus) {
    // What a tool changes (a seek, a toggle, a uniform) must reach the picture: a resting paused
    // view (Replay3DView's IdleDraw) draws again. Reads leave it resting (`wakes`).
    if (wakes(expression)) await send('Runtime.evaluate', { expression: `${APP_JS}.__it3dWake?.()` }, 3000)
    const m = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, timeoutMs, sessionId)
    if (m.timeout) fail(3, `the page did not answer in ${timeoutMs / 1000} s (busy loading?)`)
    if (m.result?.exceptionDetails) fail(2, `page error: ${m.result.exceptionDetails.exception?.description ?? m.result.exceptionDetails.text}`)
    return m.result?.result?.value
  }
  /** Shoot the whole page after two drawn frames (a resting view woken first), while a key is held. */
  async function heldShot(file) {
    await send('Runtime.evaluate', { expression: PICTURE_JS, awaitPromise: true }, PICTURE_WAIT_MS + 3000)
    const m = await send('Page.captureScreenshot', { format: 'jpeg', quality: 90 })
    if (!m.result?.data) fail(3, 'no screenshot (page busy?)')
    fs.writeFileSync(file, Buffer.from(m.result.data, 'base64'))
    console.log(`shot ${file}`)
  }
  const close = () => ws?.close()
  const done = (line) => {
    if (line !== undefined) console.log(typeof line === 'string' ? line : JSON.stringify(line, null, 1))
    close()
    process.exit(0)
  }
  return { connect, outputPage, drawThreadSession, focusOn, send, post, evaluate, heldShot, done, close, listeners, wakes, get connected() { return ws !== null } }
}

/**
 * `--with name=on|off[,...]` around one capture (the registry entry declares `with: true`;
 * theater.mjs's dispatch calls this for it): snapshots every layer of the page's registry
 * (`window.__it3dLayers.snapshot()`), sets the named ones and reads each back (exit 7 when one does
 * not hold, after putting the snapshot back), awaits <run> (the capture: its exit code), and in a
 * finally restores the snapshot over a fresh connection (the capture may have navigated) and checks
 * every layer reads as before (a capture that ended 0 becomes 7 when the restore does not hold).
 */
export async function withLayers({ port = 9333, page = 'main', spec, run, repoRoot = null }) {
  const parsed = parseWith(spec)
  if (parsed.error) fail(1, parsed.error)
  const open = async () => {
    const c = createCdp({ port, page, cmd: 'layer', rest: ['with'] })
    await c.connect()
    if (!(await c.evaluate('typeof window.__it3dLayers === "object"'))) fail(6, '--with: this page has no window.__it3dLayers (no 3D view open, or a build older than the layer registry)')
    return c
  }
  const c = await open()
  const rows = await c.evaluate('window.__it3dLayers.list()')
  const r = resolveWith(parsed.pairs, rows)
  if (r.error) {
    // A name the registry's source knows but this page does not list: an older build, exit 6.
    let known = []
    try { known = registryLayerNames(fs.readFileSync(path.join(repoRoot ?? process.cwd(), LAYERS_SOURCE), 'utf8')) } catch {}
    const lacks = parsed.pairs.map((p) => buildLacksLayer(p.words, rows, known)).find(Boolean)
    c.close()
    if (lacks) fail(6, `--with: ${lacksLayerLine(lacks, '--with')}`)
    fail(1, r.error)
  }
  const before = Object.fromEntries(rows.map((x) => [x.name, x.on]))
  const snap = await c.evaluate('window.__it3dLayers.snapshot()')
  const putBack = async (conn) => {
    const after = await conn.evaluate(`window.__it3dLayers.restore(${JSON.stringify(snap)})`)
    return mismatches(before, after)
  }
  for (const { name, on } of r.sets) {
    const got = await c.evaluate(`window.__it3dLayers.set(${JSON.stringify(name)}, ${on})`)
    if (got !== on) {
      await putBack(c)
      c.close()
      fail(7, `--with: ${name} reads back ${got ? 'on' : 'off'} after set ${on ? 'on' : 'off'} (the snapshot is put back)`)
    }
  }
  console.log(`with: ${r.sets.map((s) => `${s.name} ${s.on ? 'on' : 'off'}`).join(', ')} (read back)`)
  c.close()
  let code = 1
  try {
    code = await run()
  } finally {
    const c2 = await open()
    const bad = await putBack(c2)
    c2.close()
    if (bad.length) {
      console.log(`FAIL --with: the restore did not hold: ${bad.join('; ')}`)
      code = code === 0 ? 7 : code
    } else console.log(`with: restored ${rows.length} layers (each reads as before)`)
  }
  return code
}
