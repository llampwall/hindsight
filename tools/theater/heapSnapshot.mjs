// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// heapSnapshot.mjs: reads a V8 heap snapshot of any size and says what holds the big buffers
// (`theater.mjs heap holders`). JSON.parse stops at half a GB of text, and a match's draw thread
// writes more, so the number tables are read as bytes into typed arrays.
import fs from 'node:fs'

const QUOTE = 34, BACKSLASH = 92, COMMA = 44, CLOSE = 93, MINUS = 45, ZERO = 48, NINE = 57

/** readSnapshot: `{ meta, nodes, edges, strings }` of a .heapsnapshot file, the tables as Uint32Array. */
export function readSnapshot(file, chunkBytes = 1 << 24) {
  const fd = fs.openSync(file, 'r')
  const buf = Buffer.allocUnsafe(chunkBytes)
  let have = 0, at = 0
  const fill = () => { have = fs.readSync(fd, buf, 0, chunkBytes, null); at = 0; return have > 0 }
  const next = () => (at < have || fill() ? buf[at++] : -1)
  /** Reads up to and past `text`; what stood before it is returned when `keep`. */
  const until = (text, keep = false) => {
    const want = Buffer.from(text)
    const kept = []
    let hit = 0
    for (let c = next(); c >= 0; c = next()) {
      if (keep) kept.push(c)
      hit = c === want[hit] ? hit + 1 : c === want[0] ? 1 : 0
      if (hit === want.length) return keep ? Buffer.from(kept.slice(0, -want.length)).toString('utf8') : ''
    }
    throw new Error(`not a heap snapshot: no ${text}`)
  }
  const numbers = (count) => {
    const out = new Uint32Array(count)
    let n = 0, v = 0, digits = false
    for (let c = next(); c >= 0; c = next()) {
      if (c >= ZERO && c <= NINE) { v = v * 10 + c - ZERO; digits = true } else if (c === MINUS) continue
      else {
        if (digits) out[n++] = v
        v = 0; digits = false
        if (c === CLOSE) break
      }
    }
    if (n !== count) throw new Error(`cut short: ${n} of ${count} numbers`)
    return out
  }
  try {
    until('"snapshot":')
    const head = JSON.parse(until('"nodes":[', true).replace(/,\s*$/, ''))
    const { meta } = head
    const nodes = numbers(head.node_count * meta.node_fields.length)
    until('"edges":[')
    const edges = numbers(head.edge_count * meta.edge_fields.length)
    until('"strings":[')
    const strings = []
    let open = false, part = []
    for (let c = next(); c >= 0; c = next()) {
      if (!open) { if (c === QUOTE) { open = true; part = [c] } else if (c === CLOSE) break; continue }
      part.push(c)
      if (c === BACKSLASH) part.push(next())
      else if (c === QUOTE) { open = false; strings.push(JSON.parse(Buffer.from(part).toString('utf8'))) }
    }
    return { meta, nodes, edges, strings }
  } finally {
    fs.closeSync(fd)
  }
}

/** The key's node id in the name of a WeakMap pair's edge, 0 for any other edge. */
const pairKey = (name) => (name.includes('part of key') ? Number(/part of key \(.*? @(\d+)\)/.exec(name)?.[1] ?? 0) : 0)

/** The snapshot as a graph: each node's strong edges, and its parent on the shortest strong path from the roots. */
export function strongTree({ meta, nodes, edges, strings }) {
  const N = meta.node_fields.length, E = meta.edge_fields.length
  const nf = (f) => meta.node_fields.indexOf(f), ef = (f) => meta.edge_fields.indexOf(f)
  const count = nodes.length / N, types = meta.node_types[nf('type')], kinds = meta.edge_types[ef('type')]
  const first = new Uint32Array(count + 1)
  for (let i = 0, e = 0; i < count; i++) { e += nodes[i * N + nf('edge_count')]; first[i + 1] = e }
  const weak = kinds.indexOf('weak'), shortcut = kinds.indexOf('shortcut')
  const parent = new Int32Array(count).fill(-1), via = new Int32Array(count).fill(-1), queue = new Uint32Array(count)
  const kindAt = ef('type'), toAt = ef('to_node'), nameAt = ef('name_or_index'), idAt = nf('id')
  let head = 0, tail = 1
  parent[0] = 0
  while (head < tail) {
    const i = queue[head++]
    for (let e = first[i]; e < first[i + 1]; e++) {
      const kind = edges[e * E + kindAt]
      if (kind === weak || kind === shortcut) continue
      // A WeakMap's value hangs from its key as well as from its table: only the key keeps it.
      const key = kinds[kind] === 'internal' && pairKey(strings[edges[e * E + nameAt]])
      if (key && key !== nodes[i * N + idAt]) continue
      const j = edges[e * E + toAt] / N
      if (parent[j] >= 0) continue
      parent[j] = i; via[j] = e; queue[tail++] = j
    }
  }
  return {
    count,
    size: (i) => nodes[i * N + nf('self_size')],
    name: (i) => strings[nodes[i * N + nf('name')]],
    type: (i) => types[nodes[i * N + nf('type')]],
    reached: (i) => parent[i] >= 0,
    parent: (i) => parent[i],
    /** The edge into `i` on its path, elements and hidden links as [n]. */
    edge: (i) => { const k = kinds[edges[via[i] * E + kindAt]], n = edges[via[i] * E + nameAt]; return k === 'element' || k === 'hidden' ? '[n]' : `.${strings[n].replace(/@?\d+/g, 'n').replace(/^n \/ part of key.*/, '(by its key)').slice(0, 60)}` },
  }
}

/**
 * holders: the buffers of `minBytes` and up summed by the path that keeps them, largest first. A path
 * is its links with indexes dropped and repeats folded, so one leaking list is one row.
 */
export function holders(snapshot, minBytes = 65536) {
  const t = strongTree(snapshot)
  const rows = new Map()
  for (let i = 0; i < t.count; i++) {
    if (t.size(i) < minBytes || !/ArrayBufferData|backing_store|ArrayBuffer/.test(t.name(i))) continue
    const steps = []
    if (!t.reached(i)) steps.push('(held only weakly)')
    else for (let j = i; j > 0; j = t.parent(j)) steps.unshift(`${t.edge(j)}:${t.name(j).replace(/\d+/g, 'n').slice(0, 40)}`)
    // The way from the roots to the thread's own scope is the same for every row.
    steps.splice(0, steps.findIndex((s) => s.startsWith('.global_object')) + 1)
    const path = steps.filter((s, k) => s !== steps[k - 1] && !(k > 1 && s === steps[k - 2] && steps[k - 1] === steps[k - 3])).join(' ')
    const row = rows.get(path) ?? { path, count: 0, bytes: 0 }
    row.count++; row.bytes += t.size(i)
    rows.set(path, row)
  }
  return [...rows.values()].sort((a, b) => b.bytes - a.bytes)
}
