// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// profileLib — pure computation over a V8 CPU profile (the Profiler.stop shape CDP returns:
// nodes with id/callFrame/children, samples, timeDeltas in microseconds), shared by
// `theater.mjs profile`.
//
// selfRows(prof): rows [key, ms] of each function's SELF time, sorted descending. The key is
//   `name file:line` (same format the profile tables print); nodes sharing a callFrame key sum.
// totalRows(prof, opts): rows [key, ms] of each function's TOTAL (inclusive) time, sorted
//   descending: a function's total is the time of samples whose stack contains it, counted once
//   per sample even when it recurses within one stack. Keys for (root), (program), (idle) and
//   (garbage collector) are never returned. opts.under (a substring) counts only samples whose
//   stack contains a function whose key includes that substring (e.g. 'render': what is under
//   the renderer).

const SKIP_KEYS = new Set(['(root)', '(program)', '(idle)', '(garbage collector)'])

const keyOf = (frame) =>
  `${frame.functionName || '(anonymous)'} ${frame.url ? `${frame.url.split('/').pop()}:${frame.lineNumber + 1}` : ''}`.trim()

// Map of node id -> time in ms accumulated from the samples taken on that node.
function sampleTimes(prof) {
  const dt = new Map()
  for (let i = 0; i < prof.samples.length; i++) {
    dt.set(prof.samples[i], (dt.get(prof.samples[i]) ?? 0) + (prof.timeDeltas[i] ?? 0) / 1000)
  }
  return dt
}

export function selfRows(prof) {
  const dt = sampleTimes(prof)
  const self = new Map()
  for (const n of prof.nodes) {
    const key = keyOf(n.callFrame)
    self.set(key, (self.get(key) ?? 0) + (dt.get(n.id) ?? 0))
  }
  return [...self.entries()].sort((a, b) => b[1] - a[1])
}

export function totalRows(prof, { under = null } = {}) {
  const dt = sampleTimes(prof)
  const byId = new Map(prof.nodes.map((n) => [n.id, n]))
  const parent = new Map()
  for (const n of prof.nodes) for (const c of n.children ?? []) parent.set(c, n.id)
  const total = new Map()
  for (const [id, ms] of dt) {
    // Walk leaf -> root collecting the stack's keys. A Set, so a function that recurses within
    // one stack is counted once for that sample.
    const stack = new Set()
    const seen = new Set()
    let cur = id
    let matches = !under
    while (cur != null && !seen.has(cur)) {
      seen.add(cur)
      const n = byId.get(cur)
      if (!n) break
      const key = keyOf(n.callFrame)
      stack.add(key)
      if (under && !matches && key.includes(under)) matches = true
      cur = parent.get(cur)
    }
    if (!matches) continue
    for (const key of stack) {
      if (SKIP_KEYS.has(key)) continue
      total.set(key, (total.get(key) ?? 0) + ms)
    }
  }
  return [...total.entries()].sort((a, b) => b[1] - a[1])
}