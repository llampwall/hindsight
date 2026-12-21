// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// moves/act.mjs — the theater tool's ACT: real input on the page (pointer, keys) and page scripting.
// One registry entry per move (tools/theater/registry.mjs has the shape). `legacy: true` entries
// still run from theater.mjs's own dispatch; `detail` is their usage text as the old hand usage
// comment at the top of theater.mjs had it, word for word. `verdict: null` means the move does not
// prove its result yet (help and the drill print `no proof yet`); `drill: null` is a NO CASE.
import ACT_MOVES from './actMoves.mjs'

export default [
  ...ACT_MOVES,
  {
    name: "key",
    drives: true,
    args: "<key> [--hold <seconds>] [--out <file.jpg>]",
    does: "presses and releases a key on the page (real input events)",
    verdict: null,
    detail: [
      "  node tools/theater.mjs key <key> [--out <file.jpg>] press and release a key on the page (Tab, Escape, B, V, a",
      "                                                      letter); --out shoots the page while it is held (Tab: the",
      "                                                      scoreboard); --hold <seconds> holds it down that long first",
    ],
    drill: null,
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
