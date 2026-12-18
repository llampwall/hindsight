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
