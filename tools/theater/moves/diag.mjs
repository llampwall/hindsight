// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// moves/diag.mjs — the theater tool's DIAG: profiling, memory, load and freeze hunting, and the tool's own moves.
// One registry entry per move (tools/theater/registry.mjs has the shape). `legacy: true` entries
// still run from theater.mjs's own dispatch; `detail` is their usage text as the old hand usage
// comment at the top of theater.mjs had it, word for word. `verdict: null` means the move does not
// prove its result yet (help and the drill print `no proof yet`); `drill: null` is a NO CASE.
import { TOOL_MOVES } from '../toolMoves.mjs'
import CHECK_MOVES from './checkMove.mjs'

export default [
  {
    name: "diag",
    args: "[on | off | default]",
    does: "reads or sets the Diagnostics switch that load reports and freeze records need",
    verdict: "prints the switch as the server answers it (after a change, the changed state); exit 2 when the build has no switch, 5 no server",
    detail: [
      "  node tools/theater.mjs diag [on | off | default]    the Diagnostics switch that loads and freezes need (off ships)",
    ],
    drill: { needs: 'app', run: async (ctx) => {
      const r = await ctx.tool(['diag'])
      const ok = r.code === 0 && /^diagnostics (ON|OFF)/m.test(r.out)
      return { ok, detail: ok ? r.out.match(/^diagnostics (ON|OFF)/m)[0] : `exit ${r.code}: ${r.last}` }
    } },
    legacy: true,
  },
  {
    name: "profile",
    args: "[seconds] [out.cpuprofile] [--under <substring>]",
    does: "the main thread's sampled JS over some seconds: frame rate, top self time, top total time",
    verdict: null,
    detail: [
      "  node tools/theater.mjs profile [seconds] [out.cpuprofile] [--under <substring>]   frame rate,",
      "                                                      the top JS self time, then the top total (inclusive)",
      "                                                      time: a function's total is the time of samples",
      "                                                      whose stack contains it, counted once per sample",
      "                                                      even when it recurses. --under counts only samples",
      "                                                      whose stack contains a function whose key includes",
      "                                                      <substring> (e.g. --under render: what is under the",
      "                                                      renderer) (read-only)",
    ],
    drill: null,
    legacy: true,
  },
  {
    name: "trace",
    args: "[seconds] [out.json]",
    does: "one timeline trace: frame rate and the main thread's script, style, layout, paint and composite time",
    verdict: null,
    detail: [
      "  node tools/theater.mjs trace [seconds] [out.json]   frame rate and the main thread's script, style, layout,",
      "                                                      paint and composite time (one timeline trace, read-only)",
      "                                                      --deep adds Skia's program builds and shader sources and the",
      "                                                      compositor's layers (which element owns a cc layer id)",
    ],
    drill: null,
    legacy: true,
  },
  {
    name: "heap",
    args: "[seconds] [out.heapprofile] | live [--diff <file>] | who \"<test of x>\" | free | snapshot <out>",
    does: "JS allocation by function, or the live heap by kind, who holds what, a snapshot, or a release of pinned objects",
    verdict: null,
    detail: [
      "  node tools/theater.mjs heap [seconds] [out.heapprofile]   the JS allocation over <seconds> by the function",
      "                                                      that allocated it (sampled, read-only): name a garbage flood",
      "  node tools/theater.mjs heap live [--diff <file>]    after a forced GC: heap and backing-store size, ArrayBuffer",
      "                                                      bytes, three.js objects by kind (geometries in and outside",
      "                                                      the shown scene, detached trees by name, render targets);",
      "                                                      --diff records a baseline, then prints the growth",
      "  node tools/theater.mjs heap who \"<test of x>\"      every live object the test accepts (who holds what)",
      "  node tools/theater.mjs heap free                    lets go of anything earlier heap runs pinned, collects the page and its draw thread, prints the memory each still holds",
      "  node tools/theater.mjs heap snapshot <out>          a full heap snapshot after a GC (closure scopes included)",
    "  node tools/theater.mjs heap holders <out> [n]       the same snapshot read: the buffers of 64 KB and up summed by the path that keeps them, largest first",
    "      --draw on heap live, who, snapshot, holders, retained and retainers reads the match's draw thread instead of the page",
    ],
    drill: null,
    legacy: true,
  },
  {
    name: "memdump",
    args: "[depth] [process filter]",
    does: "one memory-infra dump: per process, its footprint and its allocators' sizes (read-only)",
    verdict: null,
    detail: [],
    drill: null,
    legacy: true,
  },
  {
    name: "logpoint",
    args: "<urlRegex> <line> <col> \"<expr>\" [seconds]",
    does: "a breakpoint that never pauses, counting what an expression says at one place of the page's code",
    verdict: null,
    detail: [
      "  node tools/theater.mjs logpoint <urlRegex> <line> <col> \"<expr>\" [seconds]   read-only: a breakpoint that never",
      "                                                      pauses at <line>:<col> (1-based, as profiles print them) of the",
      "                                                      script; each hit counts String(<expr>) (null/false: skipped),",
      "                                                      evaluated in that frame, minified locals included; the counts",
      "                                                      print after <seconds> (default 5, max 30). The hit runs slower",
      "                                                      while it is set: a few seconds only",
      "                                                      (build-time switches); the only reload, on request",
    ],
    drill: null,
    legacy: true,
  },
  {
    name: "retainers",
    args: "<constructor name> [--max 4]",
    does: "one heap snapshot, then each object of a class's shortest strong path from the GC roots",
    verdict: null,
    detail: [],
    drill: null,
    legacy: true,
  },
  {
    name: "retained",
    args: "",
    does: "what the page holds after a forced GC by kind (ArrayBuffers, AudioBuffers, three.js objects), without a snapshot",
    verdict: null,
    detail: [],
    drill: null,
    legacy: true,
  },
  {
    name: "readycheck",
    drives: true,
    args: "<matchId> [--watch 60] [--profile <out.cpuprofile>] [--trace <out.json>] [--trace-from warmup] [--script firstplay [--warm-ok] [--trace <out.json>]]",
    does: "reopens a match fresh, plays it and lists every late link and frame stall (on demand, not per change); --script firstplay plays the cold first-play step table and gates every step",
    verdict: "exit 7 when the shown view stalled or a late link or late pool happened; --script firstplay: exit 8 NO PROOF unless the load report says first open on this build (--warm-ok runs warm and says so), exit 7 when any step had a freeze of 250 ms or more (each named by class and owner, UNCLASSED included), an object made after load or a failed act, or the end check found late links or pools; one PASS / FAIL / NO CASE line per step, NO CASE rows counted",
    detail: [
      "  node tools/theater.mjs readycheck <matchId> [--watch 60] [--profile <out.cpuprofile>] [--trace <out.json>] [--trace-from warmup]",
      "                                                      on demand, not per change: reopens the match fresh, plays",
      "                                                      <watch> s and lists every late link and frame stall (exit 7",
      "                                                      when the shown view stalled); --profile samples the main",
      "                                                      thread from the countdown, --trace records the browser",
      "                                                      (GPU process included) from the countdown and names the",
      "                                                      GPU process's longest work (stalls with the main thread idle)",
      "  node tools/theater.mjs readycheck <matchId> --script firstplay [--warm-ok] [--trace <out.json>]",
      "                                                      the cold first-play gate (tools/theater/firstplayLib.mjs",
      "                                                      STEPS): reopens fresh, reads the load report's label (not",
      "                                                      \"first open on this build\": NO PROOF, exit 8; --warm-ok runs",
      "                                                      anyway and says so), then per step marks, acts, plays its",
      "                                                      span from the ledger (the roster's first player is the",
      "                                                      follow), settles 2 s and reads the freezes since its mark",
      "                                                      and window.__it3dFreezeClasses; a step whose event the film",
      "                                                      lacks is NO CASE. Exit 7 on any freeze >= 250 ms (late link,",
      "                                                      late pool, first draw >= 100 ms, unwarmed:, first canvas",
      "                                                      paint, image decoded, audio decoded, GPU readback, else",
      "                                                      UNCLASSED), an",
      "                                                      object made after load, or LATE LINKS / LATE POOLS at the end;",
      "                                                      --trace writes the browser's trace around each freeze as",
      "                                                      <out>-<step>-<freeze id>.json and names the GPU process's",
      "                                                      longest work (its times then carry the trace's cost)",
    ],
    // The drill's match is open already, so its reopen is warm: the gate must refuse it as NO
    // PROOF (exit 8) from the load report's label, never PASS it.
    drill: { needs: 'match', run: async (ctx) => {
      const id = ctx.matchId ?? ctx.match
      if (!id) return { ok: false, detail: 'the drill named no match' }
      const r = await ctx.tool(['readycheck', id, '--script', 'firstplay'], { timeoutMs: 600000 })
      const ok = r.code === 8 && /^NO PROOF not a first open on this build/m.test(r.out)
      return { ok, detail: ok ? 'a warm reopen ends NO PROOF (exit 8) from the load label' : `exit ${r.code}: ${r.last}` }
    } },
    legacy: true,
  },
  {
    name: "lab",
    drives: true,
    args: "<matchId> [--renderer webgl|webgpu|both] [--seconds 10] [--textures on|off]",
    does: "the WebGPU measurement lab: draws the match's map per renderer and prints its numbers, then puts the page back",
    verdict: null,
    detail: [
      "  node tools/theater.mjs lab <matchId> [--renderer webgl|webgpu|both] [--seconds 10] [--textures on|off]",
      "                                                      the WebGPU measurement lab (web/src/lab/webgpuLab.ts):",
      "                                                      loads the match's map as the viewer does, draws it with one",
      "                                                      simple material per texture on a fixed orbit and prints",
      "                                                      window.__it3dLab per renderer (draw calls, compile, first",
      "                                                      frame, render call CPU ms, frame ms, GPU ms), then puts the",
      "                                                      page back where it was. Leaves an open match (it reloads after)",
    ],
    drill: null,
    legacy: true,
  },
  {
    name: "warmpass",
    drives: true,
    args: "[--offsets 0.05,0.5]",
    does: "the open match's dry run: draws one moment of each kind of event so first program loads happen before anyone watches",
    verdict: null,
    detail: [
      "  node tools/theater.mjs warmpass [--offsets 0.05,0.5]  the open match's dry run: draw one moment of each kind of event, so",
      "                                                      first program loads (D3D, page paint) happen before anyone watches",
    ],
    drill: null,
    legacy: true,
  },
  ...TOOL_MOVES,
  ...CHECK_MOVES,
]
