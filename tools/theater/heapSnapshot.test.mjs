// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import v8 from 'node:v8'
import { holders, readSnapshot } from './heapSnapshot.mjs'

test('the buffers a list keeps are one row, by its path, and a small read block changes nothing', () => {
  const file = path.join(os.tmpdir(), `heap-holders-${process.pid}.heapsnapshot`)
  globalThis.keptByTheTest = { list: Array.from({ length: 5 }, () => new Uint8Array(300_000)) }
  try {
    v8.writeHeapSnapshot(file)
    const snap = readSnapshot(file)
    // The list may be reached from the stack first, so the row is found by its size.
    const row = holders(snap, 200_000).find((r) => r.count === 5)
    assert.equal(row.bytes, 1_500_000)
    assert.match(row.path, /\[n\]:Uint.Array \.buffer:ArrayBuffer/)
    const small = readSnapshot(file, 1021)
    assert.equal(small.strings.length, snap.strings.length)
    assert.deepEqual(small.strings.slice(-50), snap.strings.slice(-50))
    assert.equal(Buffer.compare(Buffer.from(small.edges.buffer), Buffer.from(snap.edges.buffer)), 0)
  } finally {
    delete globalThis.keptByTheTest
    fs.rmSync(file, { force: true })
  }
})

test('a WeakMap keeps a value by its key, not by its table', () => {
  // 0 roots -> 1 the table and 2 a holder; the table names the buffer 5, and so does its key 4, under 3.
  const strings = ['', '(GC roots)', 'table', 'holder', 'mid', 'Key', 'system / JSArrayBufferData', 'a', 'b', 'c', '9 / part of key (Key @41) -> value (Uint8Array @51) pair in WeakMap (table @11)']
  const names = [1, 2, 3, 4, 5, 6], edgeCounts = [2, 1, 1, 1, 1, 0]
  const meta = {
    node_fields: ['type', 'name', 'id', 'self_size', 'edge_count'], node_types: [['object', 'native']],
    edge_fields: ['type', 'name_or_index', 'to_node'], edge_types: [['property', 'internal', 'weak', 'shortcut', 'element', 'hidden']],
  }
  const nodes = Uint32Array.from(names.flatMap((name, i) => [0, name, i * 10 + 1, i === 5 ? 100_000 : 0, edgeCounts[i]]))
  const edges = Uint32Array.from([[0, 7, 1], [0, 8, 2], [1, 10, 5], [0, 9, 3], [0, 9, 4], [1, 10, 5]].flatMap(([k, n, to]) => [k, n, to * 5]))
  const [row] = holders({ meta, nodes, edges, strings })
  assert.equal(row.bytes, 100_000)
  assert.match(row.path, /holder.*mid.*Key.*\(by its key\)/)
})
