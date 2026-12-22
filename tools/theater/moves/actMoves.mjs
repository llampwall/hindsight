// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// moves/actMoves.mjs — ACT moves with their own run: `click` (a real left click on any control,
// found by selector, aria-label or text) and `drawer open|close` (the settings drawer through its
// own button). Both use real CDP input events at the control's center, refuse a control that is
// hidden, off screen or covered, and return only when the page reads the result back. `drawer`
// then prints the freeze records written since the click (`freezes --since mark`: the dispatch
// marks every driving move as it starts). moves/act.mjs lists them.
import { spawnSync } from 'node:child_process'
import { createCdp } from '../cdp.mjs'
import { DRAWER_BUTTON, DRAWER_CLOSE, DRAWER_OPEN_JS, findControlJs, unclickable } from '../clickLib.mjs'

const POLL_MS = 100
const LAND_MS = 10000
// The freeze watch writes a record once the long frame has ended; wait this long after the
// drawer reads open before listing them.
const FREEZE_SETTLE_MS = 2000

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

function freezesSinceMark(ctx) {
  const r = spawnSync(process.execPath, [ctx.toolPath, 'freezes', '--since', 'mark', '--current-settings'], { encoding: 'utf8', windowsHide: true, timeout: 30000 })
  return `${r.stdout ?? ''}${r.stderr ?? ''}`.trim()
}

export default [
  {
    name: 'click',
    drives: true,
    args: '<selector | label words> [--expect <js that reads true after the click>]',
    does: "a real left click (CDP mouse press and release) at a control's center, found by CSS selector, else by its aria-label or text",
    verdict: 'exit 2 no such control (or several match the words), 7 hidden, off screen or covered at its center (names what covers it); with --expect, exit 7 unless the expression reads true within 10 s',
    detail: ['  node tools/theater.mjs click "<selector | label words>" [--expect "<js>"]   a real click on any control; refuses a hidden, off-screen or covered one'],
    drill: { needs: 'match', run: async (ctx) => {
      const open = await ctx.tool(['click', DRAWER_BUTTON, '--expect', DRAWER_OPEN_JS], { timeoutMs: 20000 })
      const close = await ctx.tool(['click', DRAWER_CLOSE, '--expect', `!(${DRAWER_OPEN_JS})`], { timeoutMs: 20000 })
      const bad = await ctx.tool(['click', 'no such control here'], { timeoutMs: 20000 })
      const ok = open.code === 0 && close.code === 0 && bad.code === 2
      return { ok, detail: ok ? 'settings opened and closed by real clicks; an unknown control exits 2' : `open ${open.code}: ${open.last} / close ${close.code}: ${close.last} / unknown ${bad.code}: ${bad.last}` }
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
