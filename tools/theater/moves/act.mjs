// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// moves/act.mjs — the theater tool's ACT: real input on the page (pointer, keys) and page scripting.
// One registry entry per move (tools/theater/registry.mjs has the shape). `legacy: true` entries
// still run from theater.mjs's own dispatch; `detail` is their usage text as the old hand usage
// comment at the top of theater.mjs had it, word for word. `verdict: null` means the move does not
// prove its result yet (help and the drill print `no proof yet`); `drill: null` is a NO CASE.
import ACT_MOVES from './actMoves.mjs'

// key's drill keeps the keys from the page, so nothing on it moves, and writes down what came.
const DRILL_KEYS = ['[', ']', ',', '.', 'ArrowLeft', 'ArrowRight', 'up', 'down']
const DRILL_CODES = 'BracketLeft BracketRight Comma Period ArrowLeft ArrowRight ArrowUp ArrowDown'
const HOLD_KEYS = `(() => { const got = []; const on = (e) => { e.preventDefault(); e.stopPropagation(); if (e.type === 'keydown') got.push(e.code) }; for (const t of ['keydown', 'keyup']) addEventListener(t, on, true); window.__theaterDrillKeys = { got, off: () => { for (const t of ['keydown', 'keyup']) removeEventListener(t, on, true); delete window.__theaterDrillKeys } }; return true })()`
const HELD_KEYS = `(() => { const k = window.__theaterDrillKeys; k?.off(); return k?.got.join(' ') ?? 'nothing' })()`

async function keyDrill(ctx) {
  const bad = []
  let got
  await ctx.tool(['eval', HOLD_KEYS], { timeoutMs: 20000 })
  try {
    for (const k of DRILL_KEYS) { const r = await ctx.tool(['key', k], { timeoutMs: 20000 }); if (r.code !== 0) bad.push(`${k} exit ${r.code}: ${r.last}`) }
    const odd = await ctx.tool(['key', 'nosuchkey'], { timeoutMs: 20000 })
    if (odd.code !== 1) bad.push(`an unknown key exit ${odd.code}: ${odd.last}`)
  } finally {
    got = (await ctx.tool(['eval', HELD_KEYS], { timeoutMs: 20000 })).last
  }
  if (got !== DRILL_CODES) bad.push(`the page got ${got}`)
  return { ok: !bad.length, detail: bad.join(' / ') || 'the brackets, the comma, the period and the arrows each reached the page (kept from its shortcuts); an unknown key exits 1' }
}

export default [
  ...ACT_MOVES,
  {
    name: "key",
    drives: true,
    args: "<key> [--hold <seconds>] [--out <file.jpg>]",
    does: "presses and releases a key on the page (real input events)",
    verdict: "exit 7 unless the page's window got the key down and up; exit 1 a key it does not know; what the page does with the key is not checked",
    detail: [
      "  node tools/theater.mjs key <key> [--out <file.jpg>] press and release a key on the page (Tab, Escape, Enter,",
      "                                                      Space, ArrowLeft, PageDown, PageUp, Home, End, [ ] , . or a letter or digit); --out shoots the page while it is held (Tab: the",
      "                                                      scoreboard); --hold <seconds> holds it down that long first",
    ],
    drill: { needs: "match", run: keyDrill },
    legacy: true,
  },
  {
    name: "eval",
    args: "\"<js>\"",
    does: "evaluates JavaScript on the page and prints its value (wakes the view only when it assigns, or with --wake)",
    verdict: null,
    detail: [
      "  node tools/theater.mjs eval \"<js>\"",
    ],
    drill: null,
    legacy: true,
  },
  {
    name: "reload-with",
    drives: true,
    args: "\"<js>\"",
    does: "reloads the page with a script run before its first script (build-time switches)",
    verdict: null,
    detail: [
      "  node tools/theater.mjs reload-with \"<js>\"           reload the page with <js> run before its first script",
    ],
    drill: null,
    legacy: true,
  },
]
