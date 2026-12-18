// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// priorityLib.test.mjs — node --test tools/priorityLib.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import {
  PRIORITY_NAMES,
  validatePriority,
  priorityConstant,
  priorityClassName,
  parsePidPpidRows,
  descendantPids,
  priorityReportLine,
  isHostProcessName,
  parsePidPpidNameRows,
  findHostPid,
  isBusy,
} from './priorityLib.mjs'

test('validatePriority accepts the four names case-insensitively', () => {
  assert.equal(validatePriority('below'), 'below')
  assert.equal(validatePriority('ABOVE'), 'above')
  assert.deepEqual(PRIORITY_NAMES, ['idle', 'below', 'normal', 'above'])
})

test('validatePriority rejects anything else', () => {
  assert.throws(() => validatePriority('low'), /--priority must be one of/)
  assert.throws(() => validatePriority(undefined), /--priority must be one of/)
})

test('priorityConstant maps to the real os.constants.priority values', () => {
  assert.equal(priorityConstant('idle'), os.constants.priority.PRIORITY_LOW)
  assert.equal(priorityConstant('below'), os.constants.priority.PRIORITY_BELOW_NORMAL)
  assert.equal(priorityConstant('normal'), os.constants.priority.PRIORITY_NORMAL)
  assert.equal(priorityConstant('above'), os.constants.priority.PRIORITY_ABOVE_NORMAL)
})

test('priorityClassName prints the Windows class name', () => {
  assert.equal(priorityClassName('below'), 'BELOW_NORMAL')
  assert.equal(priorityClassName('idle'), 'IDLE')
})

test('parsePidPpidRows parses "pid,ppid" lines and skips junk', () => {
  const rows = parsePidPpidRows('100,1\n101,100\n\nnot a row\n102,100\n')
  assert.deepEqual(rows, [{ pid: 100, ppid: 1 }, { pid: 101, ppid: 100 }, { pid: 102, ppid: 100 }])
})

test('descendantPids walks a tree down from the root (hindsight.exe + msedgewebview2.exe children)', () => {
  const rows = [
    { pid: 5000, ppid: 1 },      // hindsight.exe (root)
    { pid: 5010, ppid: 5000 },   // msedgewebview2.exe browser process
    { pid: 5011, ppid: 5010 },   // msedgewebview2.exe renderer
    { pid: 5012, ppid: 5010 },   // msedgewebview2.exe GPU process
    { pid: 9999, ppid: 1 },      // unrelated process, same parent (init) as the root: must not be pulled in
  ]
  const set = descendantPids(rows, 5000)
  assert.deepEqual([...set].sort((a, b) => a - b), [5000, 5010, 5011, 5012])
})

test('descendantPids on a root with no children returns just the root', () => {
  assert.deepEqual([...descendantPids([], 42)], [42])
})

test('descendantPids is cycle-safe against a malformed snapshot', () => {
  // A stale/partial listing could claim 10 is a child of 11 and 11 a child of 10.
  const rows = [{ pid: 10, ppid: 11 }, { pid: 11, ppid: 10 }]
  const set = descendantPids(rows, 10)
  assert.deepEqual([...set].sort((a, b) => a - b), [10, 11])
})

test('priorityReportLine formats the one-line summary', () => {
  const line = priorityReportLine('below', new Set([1234, 1, 2, 3, 4, 5, 6]), 1234)
  assert.equal(line, 'PRIORITY below: 7 processes (pid 1234 and 6 children) set to BELOW_NORMAL')
})

test('priorityReportLine singularizes for a lone process', () => {
  const line = priorityReportLine('idle', new Set([77]), 77)
  assert.equal(line, 'PRIORITY idle: 1 process (pid 77 and 0 children) set to IDLE')
})

test('isHostProcessName matches hindsight and installation-08, with or without .exe, broadcast included', () => {
  assert.ok(isHostProcessName('hindsight.exe'))
  assert.ok(isHostProcessName('Hindsight'))
  assert.ok(isHostProcessName('hindsight-broadcast.exe'))
  assert.ok(isHostProcessName('installation-08.exe'))
  assert.ok(isHostProcessName('installation-08-broadcast.exe'))
  assert.ok(!isHostProcessName('msedgewebview2.exe'))
  assert.ok(!isHostProcessName('hindsight-launcher.exe'))
})

test('parsePidPpidNameRows parses "pid,ppid,name" lines and skips junk', () => {
  const rows = parsePidPpidNameRows('100,1,hindsight.exe\n101,100,msedgewebview2.exe\n\nnot a row\n')
  assert.deepEqual(rows, [{ pid: 100, ppid: 1, name: 'hindsight.exe' }, { pid: 101, ppid: 100, name: 'msedgewebview2.exe' }])
})

test('findHostPid walks up from a WebView2 grandchild (the CDP owner) to the host', () => {
  const rows = [
    { pid: 5000, ppid: 1, name: 'hindsight.exe' },
    { pid: 5010, ppid: 5000, name: 'msedgewebview2.exe' },
    { pid: 5011, ppid: 5010, name: 'msedgewebview2.exe' }, // CDP owner: a renderer, grandchild of the host
  ]
  assert.equal(findHostPid(rows, 5011), 5000)
})

test('findHostPid: two apps running at once, each walk stays inside its own tree', () => {
  const rows = [
    { pid: 5000, ppid: 1, name: 'hindsight.exe' },
    { pid: 5010, ppid: 5000, name: 'msedgewebview2.exe' },
    { pid: 6000, ppid: 1, name: 'installation-08.exe' },
    { pid: 6010, ppid: 6000, name: 'msedgewebview2.exe' },
  ]
  assert.equal(findHostPid(rows, 5010), 5000)
  assert.equal(findHostPid(rows, 6010), 6000)
})

test('findHostPid: a WebView2 tree belonging to another program finds no host', () => {
  const rows = [
    { pid: 7000, ppid: 1, name: 'someotherapp.exe' },
    { pid: 7010, ppid: 7000, name: 'msedgewebview2.exe' },
  ]
  assert.equal(findHostPid(rows, 7010), null)
})

test('findHostPid: no host anywhere in a stale/empty table returns null, never throws', () => {
  assert.equal(findHostPid([], 12345), null)
  assert.equal(findHostPid([{ pid: 1, ppid: 0, name: 'System' }], 1), null)
})

test('isBusy: a match not yet ready is busy, ready is not, CDP not answering is busy', () => {
  assert.equal(isBusy({ route: 'match', match: { stage: 'warmup' } }), true)
  assert.equal(isBusy({ route: 'match', match: { stage: 'ready' } }), false)
  assert.equal(isBusy({ route: 'matchList' }), false)
  assert.equal(isBusy(null), true)
  assert.equal(isBusy(undefined), true)
})
