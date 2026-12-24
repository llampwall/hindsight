// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// moves/actMoves.mjs — ACT moves with their own run: `click` (a real left click on any control,
// found by selector, aria-label or text) and `drawer open|close` (the settings drawer through its
// own button). Both use real CDP input events at the control's center, refuse a control that is
// hidden, off screen or covered, and return only when the page reads the result back. `drawer`
// then prints the freeze records written since the click (`freezes --since mark`: the dispatch
// marks every driving move as it starts). moves/act.mjs lists them.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { jpegSize } from '../captureLib.mjs'
import { createCdp } from '../cdp.mjs'
import { DRAWER_BUTTON, DRAWER_CLOSE, DRAWER_OPEN_JS, findControlJs, POPOUT_BUTTON, POPOUT_JS, POPOUT_SIZE_JS, unclickable } from '../clickLib.mjs'

const POLL_MS = 100
const LAND_MS = 10000
// The freeze watch writes a record once the long frame has ended; wait this long after the
// drawer reads open before listing them.
const FREEZE_SETTLE_MS = 2000
// The picture window's picture (pictureWindow.ts PICTURE_W, PICTURE_H), how long its size may take to
// settle, and the size under which a JPEG of it can only be one flat color.
const PICTURE_W = 1920
const PICTURE_H = 1080
const SIZE_MS = 3000
const BLANK_BYTES = 40000
// Three buttons laid over the page for click's drill: one says exactly the words, the others only hold them.
const DRILL_WORDS = 'drill lane'
const DRILL_BUTTONS = `(() => { const box = document.createElement('div'); box.id = 'theater-drill-click'; box.style.cssText = 'position:fixed;left:40%;top:40%;z-index:2147483647;display:flex;gap:8px'; for (const [text, label] of [['a', 'expand a to drill lane rows'], ['Drill lane', 'drill lane timeline'], ['b', 'expand b to drill lane rows']]) { const b = document.createElement('button'); b.textContent = text; b.setAttribute('aria-label', label); b.onclick = () => { box.dataset.hit = label }; box.append(b) } document.body.append(box); return true })()`

async function connected(ctx, name, argv) {
  const cdp = createCdp({ port: ctx.port, page: ctx.page, cmd: name, rest: argv })
  await cdp.connect()
  return cdp
}

/** A real left click (press and release) at the control's center; the found control, or the reason it cannot be clicked. */
async function realClick(cdp, target) {
  const found = await cdp.evaluate(findControlJs(target))
  const why = unclickable(found)
  if (why) return { why }
  const at = { x: found.x, y: found.y }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at, button: 'none', buttons: 0 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at, button: 'left', buttons: 1, clickCount: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at, button: 'left', buttons: 0, clickCount: 1 })
  return { found }
}

async function until(cdp, expr, want) {
  const t0 = Date.now()
  for (;;) {
    const v = await cdp.evaluate(expr)
    if (v === want) return { ok: true, ms: Date.now() - t0 }
    if (Date.now() - t0 >= LAND_MS) return { ok: false, ms: Date.now() - t0, last: v }
    await new Promise((r) => setTimeout(r, POLL_MS))
  }
}

/** The picture window's size in device px once it holds the drawn picture, polled up to LAND_MS; null when it never does. */
async function popoutSize(cdp) {
  const t0 = Date.now()
  let size = null
  while (Date.now() - t0 < LAND_MS) {
    const win = await cdp.outputPage()
    const m = win ? await win.evaluate(POPOUT_SIZE_JS, 3000) : null
    win?.close()
    size = m?.result?.result?.value ?? size
    // The app gives the window its final size a moment after it opens (pictureWindow.ts, up to 1.2 s).
    if (size && ((size.w === PICTURE_W && size.h === PICTURE_H) || Date.now() - t0 >= SIZE_MS)) return size
    await new Promise((r) => setTimeout(r, POLL_MS))
  }
  return size
}

/** The pop-out's drill: out, a picture of that window proven, Space there flips play, and back. */
async function popoutDrill(ctx) {
  const say = (r) => `exit ${r.code}: ${r.last}`
  const read = async (js) => { const r = await ctx.tool(['eval', js], { timeoutMs: 15000 }); return r.code === 0 ? r.last : say(r) }
  const PLAYING = 'String(window.__it3dPlayer.now().playing)'
  const file = path.join(os.tmpdir(), 'theater-drill-popout.jpg')
  try { fs.unlinkSync(file) } catch {}
  const wasOut = (await read(`String(${POPOUT_JS})`)) === 'true'
  const problems = []
  let size = null
  const on = await ctx.tool(['popout', 'on'], { timeoutMs: 40000 })
  if (on.code !== 0) problems.push(`popout on ${say(on)}`)
  else {
    const shot = await ctx.tool(['shot', file, '--ui', '--page', 'output'], { timeoutMs: 30000 })
    try { size = shot.code === 0 ? jpegSize(fs.readFileSync(file)) : null } catch {}
    if (!size) problems.push(`shot of that window ${say(shot)}`)
    else if (size.width !== PICTURE_W || size.height !== PICTURE_H) problems.push(`its picture is ${size.width}x${size.height}, not ${PICTURE_W}x${PICTURE_H}`)
    else if (fs.statSync(file).size < BLANK_BYTES) problems.push(`its picture is blank (${fs.statSync(file).size} bytes)`)
    const before = await read(PLAYING)
    const press = async (want) => {
      const k = await ctx.tool(['key', 'Space', '--page', 'output'], { timeoutMs: 15000 })
      if (k.code !== 0) return say(k)
      let now = null
      for (let i = 0; i < 5; i++) if ((now = await read(PLAYING)) === want) return null
      return `playing reads ${now}, not ${want}`
    }
    const flipped = before === 'true' ? 'false' : 'true'
    const there = await press(flipped)
    if (there) problems.push(`Space in that window: ${there}`)
    else { const back = await press(before); if (back) problems.push(`Space again: ${back}`) }
  }
  if (!wasOut) { const off = await ctx.tool(['popout', 'off'], { timeoutMs: 40000 }); if (off.code !== 0) problems.push(`popout off ${say(off)}`) }
  return { ok: problems.length === 0, detail: problems.join(' / ') || `the picture went out at ${size.width}x${size.height}, was shot there, Space there flipped play and back${wasOut ? ' (it was out already, and stays)' : ', and it came back'}` }
}

function freezesSinceMark(ctx) {
  const r = spawnSync(process.execPath, [ctx.toolPath, 'freezes', '--since', 'mark', '--current-settings'], { encoding: 'utf8', windowsHide: true, timeout: 30000 })
  return `${r.stdout ?? ''}${r.stderr ?? ''}`.trim()
}

export default [
  {
    name: 'click',
    drives: true,
    args: '<selector | label words> [--expect <js that reads true after the click>]',
    does: "a real left click (CDP mouse press and release) at a control's center, found by CSS selector, else by its aria-label or visible text (exactly the words first, else the one that holds them)",
    verdict: 'exit 2 no such control (or several match the words), 7 hidden, off screen or covered at its center (names what covers it); with --expect, exit 7 unless the expression reads true within 10 s',
    detail: ['  node tools/theater.mjs click "<selector | label words>" [--expect "<js>"]   a real click on any control; refuses a hidden, off-screen or covered one'],
    drill: { needs: 'match', run: async (ctx) => {
      const open = await ctx.tool(['click', DRAWER_BUTTON, '--expect', DRAWER_OPEN_JS], { timeoutMs: 20000 })
      const close = await ctx.tool(['click', DRAWER_CLOSE, '--expect', `!(${DRAWER_OPEN_JS})`], { timeoutMs: 20000 })
      const bad = await ctx.tool(['click', 'no such control here'], { timeoutMs: 20000 })
      await ctx.tool(['eval', DRILL_BUTTONS], { timeoutMs: 20000 })
      const exact = await ctx.tool(['click', DRILL_WORDS, '--expect', "document.getElementById('theater-drill-click')?.dataset.hit === 'drill lane timeline'"], { timeoutMs: 20000 })
      await ctx.tool(['eval', "document.getElementById('theater-drill-click')?.remove()"], { timeoutMs: 20000 })
      const ok = open.code === 0 && close.code === 0 && bad.code === 2 && exact.code === 0
      return { ok, detail: ok ? 'settings opened and closed by real clicks; the control that says exactly the words was clicked among three that hold them; an unknown control exits 2' : `exact words ${exact.code}: ${exact.last} / open ${open.code}: ${open.last} / close ${close.code}: ${close.last} / unknown ${bad.code}: ${bad.last}` }
    } },
    run: async (ctx, argv) => {
      const ei = argv.indexOf('--expect')
      const expect = ei >= 0 ? argv[ei + 1] : null
      const target = (ei >= 0 ? [...argv.slice(0, ei), ...argv.slice(ei + 2)] : argv).join(' ').trim()
      if (!target || (ei >= 0 && !expect)) { console.log('FAIL click "<selector | label words>" [--expect "<js>"]'); return 1 }
      const cdp = await connected(ctx, 'click', argv)
      try {
        const c = await realClick(cdp, target)
        if (c.why) { console.log(`FAIL ${c.why}`); return /no control|more than one/.test(c.why) ? 2 : 7 }
        console.log(`clicked "${c.found.label}" at ${Math.round(c.found.x)},${Math.round(c.found.y)}`)
        if (!expect) return 0
        const r = await until(cdp, `Boolean(${expect})`, true)
        console.log(r.ok ? `READ BACK true after ${r.ms} ms` : `FAIL the page did not read ${expect} true within ${r.ms} ms`)
        return r.ok ? 0 : 7
      } finally {
        cdp.close()
      }
    },
  },
  {
    name: 'popout',
    drives: true,
    args: 'on|off',
    does: 'puts the picture in its own window (on) or brings it back (off) by a real click on Pop out picture; on, --page output drives that window (shot, eval, key)',
    verdict: 'on: exit 7 unless the picture is drawn in that window within 10 s, and prints its size; off: exit 7 unless the picture is back and the window gone; exit 2 when the page has no such button (a clip, a review, an older build); already so: says it, exit 0',
    detail: [
      '  node tools/theater.mjs popout on|off     the picture in its own window, or back in the page. While it is out:',
      '                                                      shot <out.jpg> --page output, eval "<js>" --page output,',
      '                                                      key Space --page output',
    ],
    drill: { needs: 'match', run: popoutDrill },
    run: async (ctx, argv) => {
      const want = argv[0]
      if ((want !== 'on' && want !== 'off') || argv.length > 1) { console.log('FAIL popout on|off'); return 1 }
      const cdp = await connected({ ...ctx, page: 'main' }, 'popout', argv)
      try {
        const already = (await cdp.evaluate(POPOUT_JS)) === (want === 'on')
        if (!already) {
          const c = await realClick(cdp, POPOUT_BUTTON)
          if (c.why) { console.log(`FAIL ${c.why}`); return /no control|more than one/.test(c.why) ? 2 : 7 }
          const r = await until(cdp, POPOUT_JS, want === 'on')
          if (!r.ok) { console.log(`FAIL the picture did not ${want === 'on' ? 'leave the page' : 'come back'} within ${r.ms} ms`); return 7 }
        }
        if (want === 'on') {
          const size = await popoutSize(cdp)
          if (!size) { console.log('FAIL the picture left the page, but no window on this port holds it'); return 7 }
          console.log(`POPOUT on${already ? ' already' : ''}: the picture's window is ${size.w}x${size.h} (drive it with --page output)`)
          return 0
        }
        for (const t0 = Date.now(); ; await new Promise((r) => setTimeout(r, POLL_MS))) {
          const win = await cdp.outputPage()
          if (!win) break
          win.close()
          if (Date.now() - t0 >= LAND_MS) { console.log('FAIL the picture is back, but its window is still open'); return 7 }
        }
        console.log(`POPOUT off${already ? ' already' : ''}: the picture is in the page`)
        return 0
      } finally {
        cdp.close()
      }
    },
  },
  {
    name: 'drawer',
    drives: true,
    args: 'open|close',
    does: 'opens or closes the settings drawer by a real click on its own button, returns when the page reads it so, then prints the freeze records written since the click',
    verdict: 'reads the drawer region back (exit 7 if it does not land in 10 s, or the button is hidden or covered); prints `freezes --since mark` (a page-paint row with its unwarmed names is the freeze verdict); already in that state: says so, exit 0',
    detail: ['  node tools/theater.mjs drawer open|close   the settings drawer by real input, read back, then the freezes since the click'],
    drill: { needs: 'match', run: async (ctx) => {
      const a = await ctx.tool(['drawer', 'open'], { timeoutMs: 30000 })
      const b = await ctx.tool(['drawer', 'close'], { timeoutMs: 30000 })
      const ok = a.code === 0 && b.code === 0
      return { ok, detail: ok ? 'opened and closed, each read back' : `open ${a.code}: ${a.last} / close ${b.code}: ${b.last}` }
    } },
    run: async (ctx, argv) => {
      const want = argv[0]
      if (want !== 'open' && want !== 'close') { console.log('FAIL drawer open|close'); return 1 }
      const cdp = await connected(ctx, 'drawer', argv)
      try {
        const isOpen = await cdp.evaluate(DRAWER_OPEN_JS)
        if (isOpen === (want === 'open')) { console.log(`the settings drawer is already ${want === 'open' ? 'open' : 'closed'}`); return 0 }
        const c = await realClick(cdp, want === 'open' ? DRAWER_BUTTON : DRAWER_CLOSE)
        if (c.why) { console.log(`FAIL ${c.why}`); return 7 }
        const r = await until(cdp, DRAWER_OPEN_JS, want === 'open')
        if (!r.ok) { console.log(`FAIL the drawer did not read ${want} within ${r.ms} ms`); return 7 }
        console.log(`DRAWER ${want} after ${r.ms} ms (real click on "${c.found.label}")`)
        await new Promise((res) => setTimeout(res, FREEZE_SETTLE_MS))
        console.log(freezesSinceMark(ctx) || 'no freeze record since the click')
        return 0
      } finally {
        cdp.close()
      }
    },
  },
]
