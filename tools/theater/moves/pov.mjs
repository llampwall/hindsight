// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// moves/pov.mjs — the theater tool's POV: whose eyes, which camera, where in the film.
// One registry entry per move (tools/theater/registry.mjs has the shape). `legacy: true` entries
// still run from theater.mjs's own dispatch; `detail` is their usage text as the old hand usage
// comment at the top of theater.mjs had it, word for word. `verdict: null` means the move does not
// prove its result yet (help and the drill print `no proof yet`); `drill: null` is a NO CASE.
import POV_MOVES from './povMoves.mjs'

export default [
  ...POV_MOVES,
  {
    name: "seek",
    drives: true,
    args: "<docSeconds>",
    does: "seeks the film to exact doc seconds",
    verdict: null,
    detail: [
      "  node tools/theater.mjs seek <docSeconds>           exact; doc seconds = a ledger event's ms / 1000",
      "                                                      on a scene drawn on its own thread the line also names the frame it",
      "                                                      drew; a paused seek it has not drawn within 30 s exits 7 naming both",
    ],
    drill: null,
    legacy: true,
  },
  {
    name: "play",
    drives: true,
    args: "",
    does: "plays the film",
    verdict: null,
    detail: [
      "  node tools/theater.mjs play | pause | speed <x>",
    ],
    drill: null,
    legacy: true,
  },
  {
    name: "pause",
    drives: true,
    args: "",
    does: "pauses the film",
    verdict: null,
    detail: [],
    drill: null,
    legacy: true,
  },
  {
    name: "speed",
    drives: true,
    args: "<x>",
    does: "sets the film's playback speed",
    verdict: null,
    detail: [],
    drill: null,
    legacy: true,
  },
]
