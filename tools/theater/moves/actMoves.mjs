// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// moves/actMoves.mjs — ACT moves with their own run: `click` (a real left click on any control,
// found by selector, aria-label or text), `type` (real key presses into a text field), `choose` (an
// option of a native dropdown, by real arrow keys) and
// `drawer open|close` (the settings drawer through its own button). All use real CDP input events at the control's center, refuse a control that is
// hidden, off screen or covered, and return only when the page reads the result back. `drawer`
// then prints the freeze records written since the click (`freezes --since mark`: the dispatch
// marks every driving move as it starts). moves/act.mjs lists them.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { jpegSize } from '../captureLib.mjs'
import { createCdp, keyEventOf } from '../cdp.mjs'
import { charKeyEvents, choosePressed, chooseOption, DRAWER_BUTTON, DRAWER_CLOSE, DRAWER_OPEN_JS, FEED_BUTTON, FEED_SEARCH, findControlJs, findFieldJs, findPressedJs, findSelectJs, POPOUT_BUTTON, POPOUT_JS, POPOUT_SIZE_JS, unclickable } from '../clickLib.mjs'

const POLL_MS = 100
const LAND_MS = 10000
// After a control is scrolled into view, what the page moves for the scroll has settled.
const SCROLLED_MS = 150
// How long a typed field may take to read its text back (a page that redraws on each key).
const TYPED_MS = 2000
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

// A box laid over the page whose button lies far below its fold, for click's drill.
const DRILL_FOLD = `(() => { const box = document.createElement('div'); box.id = 'theater-drill-fold'; box.style.cssText = 'position:fixed;left:40%;top:40%;width:200px;height:120px;overflow:auto;z-index:2147483647'; const gap = document.createElement('div'); gap.style.height = '5000px'; const b = document.createElement('button'); b.textContent = 'Drill below the fold'; b.onclick = () => { box.dataset.hit = 'yes' }; box.append(gap, b); document.body.append(box); return true })()`
// A dropdown laid over the page for choose's drill, with an option on the way that cannot be chosen; it writes down what it hears.
const DRILL_SELECT = `(() => { const box = document.createElement('div'); box.id = 'theater-drill-choose'; box.style.cssText = 'position:fixed;left:40%;top:40%;z-index:2147483647'; const s = document.createElement('select'); s.setAttribute('aria-label', 'Drill choice'); for (const t of ['Drill one', 'Drill two', 'Drill three', 'Drill four']) { const o = document.createElement('option'); o.textContent = t; o.disabled = t === 'Drill two'; s.append(o) } s.onchange = () => { box.dataset.heard = s.selectedOptions[0].text }; box.append(s); document.body.append(box); return true })()`

async function connected(ctx, name, argv) {
  const cdp = createCdp({ port: ctx.port, page: ctx.page, cmd: name, rest: argv })
  await cdp.connect()
  return cdp
}

/** A real left click (press and release) at the control's center, scrolled into view first when it is out of it; the found control, or the reason it cannot be clicked. */
async function realClick(cdp, target, findJs = findControlJs) {
  let found = await cdp.evaluate(findJs(target, { scroll: true }))
  if (found?.scrolled) {
    await new Promise((r) => setTimeout(r, SCROLLED_MS))
    found = { ...(await cdp.evaluate(findJs(target))), scrolled: true }
  }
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
    does: "a real left click (CDP mouse press and release) at a control's center, found by CSS selector, else by its aria-label or visible text (exactly the words, or a row's first line, first; else the one that holds them) among buttons, links, summaries and elements with a control role (option, tab, menuitem, menuitemradio, menuitemcheckbox, radio, button, link, switch: a Home menu row is one, its first line its name); one out of view is scrolled into it first, and it says so",
    verdict: 'exit 2 no such control (or several match the words), 7 hidden, or still off screen or covered at its center after the scroll (names what covers it); with --expect, exit 7 unless the expression reads true within 10 s',
    detail: [
      '  node tools/theater.mjs click "<selector | label words>" [--expect "<js>"]   a real click on any control, scrolled into view first; refuses a hidden or covered one',
      '                                                      (words find buttons, links and role=option/tab/menuitem/radio/switch rows)',
    ],
    drill: { needs: 'match', run: async (ctx) => {
      const open = await ctx.tool(['click', DRAWER_BUTTON, '--expect', DRAWER_OPEN_JS], { timeoutMs: 20000 })
      const close = await ctx.tool(['click', DRAWER_CLOSE, '--expect', `!(${DRAWER_OPEN_JS})`], { timeoutMs: 20000 })
      const bad = await ctx.tool(['click', 'no such control here'], { timeoutMs: 20000 })
      await ctx.tool(['eval', DRILL_BUTTONS], { timeoutMs: 20000 })
      const exact = await ctx.tool(['click', DRILL_WORDS, '--expect', "document.getElementById('theater-drill-click')?.dataset.hit === 'drill lane timeline'"], { timeoutMs: 20000 })
      await ctx.tool(['eval', "document.getElementById('theater-drill-click')?.remove()"], { timeoutMs: 20000 })
      await ctx.tool(['eval', DRILL_FOLD], { timeoutMs: 20000 })
      const fold = await ctx.tool(['click', 'Drill below the fold', '--expect', "document.getElementById('theater-drill-fold')?.dataset.hit === 'yes'"], { timeoutMs: 20000 })
      await ctx.tool(['eval', "document.getElementById('theater-drill-fold')?.remove()"], { timeoutMs: 20000 })
      const ok = open.code === 0 && close.code === 0 && bad.code === 2 && exact.code === 0 && fold.code === 0 && /scrolled into view/.test(fold.out)
      return { ok, detail: ok ? 'settings opened and closed by real clicks; the control that says exactly the words was clicked among three that hold them; one below the fold was scrolled into view and clicked; an unknown control exits 2' : `below the fold ${fold.code}: ${fold.last} / exact words ${exact.code}: ${exact.last} / open ${open.code}: ${open.last} / close ${close.code}: ${close.last} / unknown ${bad.code}: ${bad.last}` }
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
        if (c.found.scrolled) console.log(`scrolled into view: "${c.found.label}"`)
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
    name: 'type',
    drives: true,
    args: '<selector | label words> <text>',
    does: 'types into a text field with real key presses (a click focuses it; what it held is replaced); "" empties it',
    verdict: "reads the field's value back: exit 7 unless it is the text within 2 s, or when the field is hidden, covered, read-only or does not take the focus; exit 2 no such text field, or several match",
    detail: [
      '  node tools/theater.mjs type "<selector | label words>" "<text>"   type into a text field, found by CSS selector or',
      '                                                      by its aria-label, placeholder or label; every character is',
      "                                                      a real key press, so the page's shortcuts are tested too;",
      '                                                      the text replaces what the field held ("" empties it)',
    ],
    drill: { needs: 'match', run: async (ctx) => {
      const there = `!!document.querySelector(${JSON.stringify(FEED_SEARCH)})`
      const toggle = (expect) => ctx.tool(['click', FEED_BUTTON, '--expect', expect], { timeoutMs: 20000 })
      const bad = await ctx.tool(['type', 'no such field here', 'x'], { timeoutMs: 20000 })
      // The first click opens a closed panel; it closes one that was open, and the second opens it again.
      const wasClosed = (await toggle(there)).code === 0
      if (!wasClosed && (await toggle(there)).code !== 0) {
        return bad.code === 2 ? { skip: true, detail: 'this page has no kill feed search to type into' } : { ok: false, detail: `unknown field ${bad.code}: ${bad.last}` }
      }
      const typed = await ctx.tool(['type', FEED_SEARCH, 'Br 75'], { timeoutMs: 20000 })
      const again = await ctx.tool(['type', 'Search kills', 'x'], { timeoutMs: 20000 })
      const emptied = await ctx.tool(['type', FEED_SEARCH, ''], { timeoutMs: 20000 })
      const closed = wasClosed ? await toggle(`!(${there})`) : { code: 0, last: '' }
      const ok = bad.code === 2 && [typed, again, emptied, closed].every((r) => r.code === 0)
      return { ok, detail: ok ? 'the kill search took a text, a second one in its place, then none, each read back; an unknown field exits 2' : `unknown ${bad.code}: ${bad.last} / typed ${typed.code}: ${typed.last} / again ${again.code}: ${again.last} / emptied ${emptied.code}: ${emptied.last} / closed ${closed.code}: ${closed.last}` }
    } },
    run: async (ctx, argv) => {
      const [target, ...words] = argv
      const text = words.join(' ')
      if (!target || words.length === 0) { console.log('FAIL type "<selector | label words>" "<text>" ("" empties the field)'); return 1 }
      if (/\p{Cc}/u.test(text)) { console.log('FAIL the text holds a line break or another control character: one line of text only'); return 1 }
      const cdp = await connected(ctx, 'type', argv)
      try {
        const c = await realClick(cdp, target, findFieldJs)
        if (c.why) { console.log(`FAIL ${c.why}`); return /no text field|more than one|not a text field/.test(c.why) ? 2 : 7 }
        if (c.found.readOnly) { console.log(`FAIL "${c.found.label}" is disabled or read-only`); return 7 }
        const at = await cdp.evaluate(findFieldJs(target, { select: true }))
        if (!at?.focused) { console.log(`FAIL "${c.found.label}" did not take the focus${at?.error ? `: ${at.error}` : ''}`); return 7 }
        if (at.value) {
          const del = { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46, nativeVirtualKeyCode: 46 }
          await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...del })
          await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...del })
        }
        for (const ch of text) for (const e of charKeyEvents(ch)) await cdp.send('Input.dispatchKeyEvent', e)
        const t0 = Date.now()
        let now
        for (;;) {
          now = await cdp.evaluate(findFieldJs(target))
          if (now?.value === text || Date.now() - t0 >= TYPED_MS) break
          await new Promise((r) => setTimeout(r, POLL_MS))
        }
        const ok = now?.value === text
        console.log(ok ? `READ BACK "${c.found.label}" holds ${JSON.stringify(text)}` : `FAIL "${c.found.label}" ${now?.error ? `is gone: ${now.error}` : `holds ${JSON.stringify(now?.value)}`}, not ${JSON.stringify(text)}`)
        return ok ? 0 : 7
      } finally {
        cdp.close()
      }
    },
  },
  {
    name: 'choose',
    drives: true,
    args: '<selector | label words> <option words> | <pressed button words>',
    does: 'chooses a dropdown option or a pressed-button option: an option of a native dropdown (a <select>) with real arrow keys, its list closed, the page hearing each option on the way as from the keyboard; or, when no dropdown matches, one button of a pressed group (aria-pressed, role=radio aria-checked, role=tab aria-selected; two or more under one group, a lone toggle is not one) with the click move\'s real click',
    verdict: 'reads the dropdown back: exit 7 unless it shows the option and keeps it, or when it is hidden, disabled, a list box, or the option is disabled; a pressed button: exit 7 unless the page reads it pressed (aria-pressed, aria-checked or aria-selected true) within 5 s, printing what was pressed before and after, or when it is disabled, hidden or covered; exit 2 no such dropdown, option or pressed button (names the dropdowns and the pressed groups there are), or several match; already chosen or pressed: says so, exit 0',
    detail: [
      '  node tools/theater.mjs choose "<selector | label words>" "<option>"   an option of a native dropdown, found by',
      '                                                      CSS selector or by its aria-label or label; the option by',
      '                                                      its text (exactly the words first, else the one that',
      '                                                      holds them)',
      '  node tools/theater.mjs choose "<pressed button words>"   one button of a pressed group (two or more toggles),',
      '                                                      by a real click, read back pressed; with two word lists',
      '                                                      and no dropdown of the first name, the first names the group, and naming no group is exit 2',
    ],
    drill: { needs: 'match', run: async (ctx) => {
      const heard = async (t) => { const r = await ctx.tool(['eval', "document.getElementById('theater-drill-choose')?.dataset.heard ?? 'nothing'"], { timeoutMs: 20000 }); return { code: r.last === t ? 0 : 7, last: `it heard ${r.last}` } }
      const choose = (...words) => ctx.tool(['choose', ...words], { timeoutMs: 30000 })
      await ctx.tool(['eval', DRILL_SELECT], { timeoutMs: 20000 })
      const steps = []
      try {
        steps.push(['the last option', await choose('Drill choice', 'Drill four'), 0], ['the page after it', await heard('Drill four'), 0])
        steps.push(['back to the first', await choose('drill choice', 'one'), 0], ['the page after that', await heard('Drill one'), 0])
        steps.push(['a disabled option', await choose('Drill choice', 'Drill two'), 7], ['an unknown option', await choose('Drill choice', 'Drill nine'), 2], ['an unknown dropdown or pressed button', await choose('no such dropdown here', 'x'), 2])
      } finally {
        await ctx.tool(['eval', "document.getElementById('theater-drill-choose')?.remove()"], { timeoutMs: 20000 })
      }
      const wrong = steps.filter(([, r, code]) => r.code !== code)
      return { ok: !wrong.length, detail: wrong.map(([what, r]) => `${what}: exit ${r.code}, ${r.last}`).join(' / ') || 'the last option and back, past a disabled one, each read back and heard by the page; a disabled option exits 7, an unknown one 2' }
    } },
    run: async (ctx, argv) => {
      const [target, ...words] = argv
      const option = words.join(' ').trim()
      if (!target?.trim()) { console.log('FAIL choose "<selector | label words>" "<option>", or choose "<pressed button words>"'); return 1 }
      const cdp = await connected(ctx, 'choose', argv)
      try {
        // A pressed-button group (two toggles side by side): one word list names the button; with two, the
        // first names its group and is a dropdown's name first.
        const dropdown = option ? await cdp.evaluate(findSelectJs(target)) : null
        if (!option || /^no dropdown matches/.test(dropdown?.error ?? '')) {
          const [button, group] = option ? [option, target] : [target, null]
          const r = await choosePressed({
            read: () => cdp.evaluate(findPressedJs(button, { group })),
            click: () => realClick(cdp, button, (t, o) => findPressedJs(t, { ...o, group })),
          })
          console.log(r.line)
          return r.code
        }
        const r = await chooseOption({
          words: words.join(' '),
          read: (opts) => cdp.evaluate(findSelectJs(target, opts)),
          press: async (key) => { for (const type of ['rawKeyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', { type, ...keyEventOf(key) }) },
        })
        console.log(r.line)
        return r.code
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
    verdict: 'on: exit 7 unless the picture is drawn in that window within 10 s, and prints its size; off: exit 7 unless the picture is back and the window gone; exit 2 when the page has no such button (an older build); already so: says it, exit 0',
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
