// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// notes.mjs — the one-line notes the theater tool prints after a command that looks at a shown
// match (LATE LINKS, SLOW FIRST DRAWS, LATE POOLS, GPU GENERATOR / PROGRAM LINK FAILED, SOUND),
// moved out of theater.mjs so a registry move (moves/state.mjs) prints them the same way.
// `lateNote(send)` and `soundNote(send)` take the caller's CDP `send` (cdp.mjs).
import { ON_THREAD_JS, sceneJs } from './hooksLib.mjs'

// ---- late links (web/src/features/match-replay/scene3d/lateLinks3d.ts) ----
// Every shader program a draw linked instead of a compile froze the page for its link. The
// commands that look at a shown match end with one line when any happened, so the check an agent
// runs anyway flags a change that adds one; `links` lists them, `readycheck` hunts them.
// Objects made after the warm-up while the match was shown (`linkThenShow`, lateLinks3d.ts
// `LateObject`) link off the main thread but can still freeze at their first draw (ANGLE builds the
// draw's D3D executable there). An effect pool among them is a miss (pools are made at load,
// `prepareEffects`), and counts as a failure like a late link.
// First draws (firstDraws3d.ts, with Diagnostics on): each draw in a state the session had not drawn
// before, timed once the match showed; a slow one is ANGLE building a D3D executable for that state.
// The expressions below run where the scene draws: the page, or the match's draw thread (`sceneJs`),
// which holds the match and its stage too (`stateWire.ts`). `now` is that side's clock, as `at` is.
export const LINKS_EXPR = `(() => { const l = window.__it3dLateLinks; if (!l) return null; const m = window.__it3dState?.matchId ?? null; const f = window.__it3dFirstDraws; return { matchId: m, stage: window.__it3dState?.match?.stage ?? null, now: performance.now(), s: l.summary(), list: l.list.filter((x) => !m || x.matchId === m), objects: (l.objects ?? []).filter((x) => !m || x.matchId === m), firstDraws: f ? { on: f.on, warmed: f.warmed, late: f.late, list: f.list.filter((x) => !m || x.matchId === m) } : null } })()`
export const SLOW_FIRST_DRAW_MS = 100
export function firstDrawLine(d) {
  return `${String(d.ms).padStart(8)} ms  film ${d.filmS ?? '-'} s  ${d.material}  at ${d.path}  into ${d.target}  ${d.mode}  layout ${d.layout || '(none)'}  (new ${d.newIn})`
}
// GPU generator pools whose pass or draw program did not link (genGpuPool3d.ts checkLink,
// window.__it3dGenGpu.linkFailures): the pool draws nothing. A bug to fix, never a CPU fallback.
export const GEN_LINK_EXPR = `(() => { const g = window.__it3dGenGpu; if (!g || !g.linkFailures) return null; const m = window.__it3dState?.matchId ?? null; return g.linkFailures.filter((x) => !m || !x.matchId || x.matchId === m) })()`
/** The GPU GENERATOR LINK FAILED line for these records (null: none). */
export function genLinkLine(list) {
  if (!list?.length) return null
  const pools = new Set(list.map((x) => x.pool))
  const first = list[0]
  const line = (first.log || '(no info log)').split(/\r?\n/).find((s) => s.trim()) ?? '(no info log)'
  return `GPU GENERATOR LINK FAILED ${pools.size} pools (${first.pool}: ${first.program}: ${line.trim()})`
}
// Every program the renderer holds whose link failed (any material, not only the generator pools):
// three's shader check is off in shipped builds, so a program that does not compile draws nothing,
// silently (Batch W: both it3d-game-glass2 programs on Aquarius). Only programs the driver says are
// finished (isReady) are read, so this never waits on a compile. Bounded: names and one log line.
export const PROGRAM_LINK_EXPR = `(() => { const r = window.__it3dView?.renderer; if (!r || !r.info?.programs) return null; const gl = r.getContext(); const bad = []; for (const p of r.info.programs) { if (p.isReady && !p.isReady()) continue; if (gl.getProgramParameter(p.program, gl.LINK_STATUS)) continue; const log = (gl.getShaderInfoLog(p.fragmentShader) || gl.getShaderInfoLog(p.vertexShader) || gl.getProgramInfoLog(p.program) || '').split(/\\r?\\n/).find((s) => s.trim()) || '(no info log)'; bad.push({ name: p.name || '', key: String(p.cacheKey || '').slice(0, 60), log: log.trim().slice(0, 160) }) } return { total: r.info.programs.length, bad } })()`
/** The PROGRAM LINK FAILED line (null: every finished program linked). */
export function programLinkLine(v) {
  if (!v?.bad?.length) return null
  const first = v.bad[0]
  return `PROGRAM LINK FAILED ${v.bad.length} of ${v.total} programs draw nothing (${first.name || first.key}: ${first.log})`
}
/** What is said when the draw thread does not answer, or does not know that its match shows: silence would read as clean. */
export const NOT_CHECKED_LINE = 'NOT CHECKED: late links, first draws, late pools and failed programs (the draw thread gave no answer in time, or this build is older than its record of the match\'s stage)'
/** Whether `v`, LINKS_EXPR's answer, tells play from loading. */
export const linksKnown = (v, onThread) => !!v && (!onThread || !!v.stage)
/** One line when programs linked inside draws, or effect pools were made, while the match was shown, or when that cannot be read; nothing otherwise. */
export async function lateNote(send) {
  const t = await send('Runtime.evaluate', { expression: ON_THREAD_JS, returnByValue: true }, 3000)
  const onThread = t.result?.result?.value === true
  const read = async (expr) => (await send('Runtime.evaluate', { expression: sceneJs(expr, onThread), returnByValue: true, awaitPromise: true }, 3000)).result?.result?.value
  const v = await read(LINKS_EXPR)
  if (onThread && !linksKnown(v, onThread)) return console.log(NOT_CHECKED_LINE)
  const genLine = genLinkLine(await read(GEN_LINK_EXPR))
  if (genLine) console.log(genLine)
  const progLine = programLinkLine(await read(PROGRAM_LINK_EXPR))
  if (progLine) console.log(progLine)
  if (!v) return
  const shown = v.list.filter((l) => l.shown)
  if (shown.length) {
    const worst = shown.reduce((a, b) => (b.ms > a.ms ? b : a))
    console.log(`LATE LINKS ${shown.length} programs linked inside draws while the match was shown (${Math.round(shown.reduce((t, l) => t + l.ms, 0))} ms of freeze; worst ${worst.ms} ms ${worst.material}); list: node tools/theater.mjs links`)
  }
  const slow = (v.firstDraws?.list ?? []).filter((d) => d.ms >= SLOW_FIRST_DRAW_MS)
  if (slow.length) {
    const worst = slow.reduce((a, b) => (b.ms > a.ms ? b : a))
    console.log(`SLOW FIRST DRAWS ${slow.length} draws in a state the warm-up never drew froze the view (${Math.round(slow.reduce((t, d) => t + d.ms, 0))} ms; worst ${worst.ms} ms ${worst.material} into ${worst.target}); list: node tools/theater.mjs links`)
  }
  const pools = (v.objects ?? []).filter((o) => o.pool)
  if (pools.length) console.log(`LATE POOLS ${pools.length} effect pools made while the match was shown (each can freeze its first draw; first: ${pools[0].path}); list: node tools/theater.mjs links`)
}
export const SOUND_EXPR = `(() => { const s = window.__it3dSound; if (!s) return null; return { own: { compressor: s.own.compressor, bypassed: s.own.bypassed, reductionDb: s.own.reductionDb, maxReductionDb: s.own.maxReductionDb }, world: { compressor: s.world.compressor, bypassed: s.world.bypassed, reductionDb: s.world.reductionDb, maxReductionDb: s.world.maxReductionDb }, mode: s.settings ? (s.settings.dynamicRange === 1 ? 'compressed' : 'dynamic') : null } })()`
/** One line on the game's master compressors (own and world buses), or nothing without the hook. */
export async function soundNote(send) {
  const s = await send('Runtime.evaluate', { expression: SOUND_EXPR, returnByValue: true }, 3000)
  const v = s.result?.result?.value
  if (!v) return
  console.log(`SOUND compressor own=${v.own.compressor} world=${v.world.compressor} mode=${v.mode ?? '-'} reduction own=${v.own.reductionDb.toFixed(1)} world=${v.world.reductionDb.toFixed(1)} max own=${v.own.maxReductionDb.toFixed(1)} world=${v.world.maxReductionDb.toFixed(1)}`)
}
