// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// stepTrace.mjs — `readycheck <matchId> --script firstplay --trace <out.json>`: one browser trace a
// step (the GPU process included), kept only around that step's freezes. A freeze record says where
// the page waited; the trace says what the GPU process was doing then. A trace of the whole script
// would be far too big, so each step has its own, and a step with no freeze writes nothing.
//
// The trace's clock is not the page's. `end` leaves a performance mark whose name holds the page's
// epoch time, and clockOffset reads both clocks from it.
import path from 'node:path'

export const CLOCK_MARK = 'it3d-trace-clock:'
export const CLOCK_JS = `performance.mark(${JSON.stringify(CLOCK_MARK)} + (performance.timeOrigin + performance.now())), true`
/** Kept before and after a freeze (ms): the commands that kept the GPU process busy may be queued before it. */
export const LEAD_MS = 1500
export const TAIL_MS = 500
// The newest events win when the buffer fills, so a long step still ends with its own last freeze.
const BUFFER_KB = 800 * 1024

/** Epoch ms minus trace ms, from the last clock mark; null when the trace holds none. */
export function clockOffset(events) {
  let offset = null
  for (const e of events) {
    if (typeof e.name !== 'string' || !e.name.startsWith(CLOCK_MARK) || !(e.ts > 0)) continue
    const epoch = Number(e.name.slice(CLOCK_MARK.length))
    if (Number.isFinite(epoch)) offset = epoch - e.ts / 1000
  }
  return offset
}

/** The events that overlap [fromMs, toMs] (epoch), with every process and thread name. */
export function sliceEvents(events, fromMs, toMs, offset) {
  const from = (fromMs - offset) * 1000
  const to = (toMs - offset) * 1000
  return events.filter((e) => e.ph === 'M' || (e.ts <= to && e.ts + (e.dur ?? 0) >= from))
}

/** `<out>-<step>-<freeze id>.json`, beside <out>. */
export function traceFile(out, step, id) {
  const p = path.parse(out)
  return path.join(p.dir, `${p.name}-${step}-${id}${p.ext || '.json'}`)
}

/**
 * A tracer for the gate. <send>, <listeners>: theater.mjs's CDP; <categories>; <write>(file, events)
 * and <print>(events): its trace writer and GPU summary. Nothing here throws: a trace that cannot be
 * taken is one NO TRACE line, and the gate goes on.
 */
export function stepTracer({ send, listeners, categories, out, write, print, log = console.log }) {
  let events = null
  let complete = null
  return {
    async begin(step) {
      events = null
      try {
        const got = []
        listeners.set('Tracing.dataCollected', (p) => { for (const e of p.value) got.push(e) })
        complete = new Promise((r) => listeners.set('Tracing.tracingComplete', r))
        const r = await send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { recordMode: 'recordContinuously', traceBufferSizeInKb: BUFFER_KB, includedCategories: [...categories, 'devtools.timeline', 'blink.user_timing'] } })
        if (r.error) throw new Error(`Tracing.start: ${r.error.message}`)
        events = got
      } catch (e) { log(`  NO TRACE of ${step}: ${e.message}`) }
    },
    /** Stops the step's trace; false when there is none. */
    async end(step) {
      if (!events) return false
      try {
        await send('Runtime.evaluate', { expression: CLOCK_JS, returnByValue: true }, 15000)
        const r = await send('Tracing.end')
        if (r.error) throw new Error(`Tracing.end: ${r.error.message}`)
        const done = await Promise.race([complete.then(() => true), new Promise((res) => setTimeout(() => res(false), 120000).unref())])
        if (!done) throw new Error('the browser did not finish the trace in 120 s')
        return true
      } catch (e) {
        events = null
        log(`  NO TRACE of ${step}: ${e.message}`)
        return false
      }
    },
    /** Writes and summarizes the window around each of <freezes> ({ id, started, ms }). */
    save(step, freezes) {
      if (!events) return
      const offset = clockOffset(events)
      if (freezes.length && offset === null) log(`  NO TRACE of ${step}: the trace holds no clock mark (${events.length} events)`)
      else for (const f of freezes) {
        try {
          const at = Date.parse(f.started)
          const cut = sliceEvents(events, at - LEAD_MS, at + f.ms + TAIL_MS, offset)
          const file = traceFile(out, step, f.id)
          write(file, cut)
          log(`  trace of freeze ${f.id}: ${file} (${cut.length} events; the freeze starts at +${(LEAD_MS / 1000).toFixed(1)} s)`)
          print(cut)
        } catch (e) { log(`  NO TRACE of freeze ${f.id}: ${e.message}`) }
      }
      events = null
    },
  }
}