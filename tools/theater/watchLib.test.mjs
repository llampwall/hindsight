// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { activeAlerts, aliveIn, readable, readLog } from './watchLib.mjs'
import { registerScript, vbsText } from './moves/watchMove.mjs'

test('the log is read over midnight, an event always shows, the load every 15 s', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-'))
  const files = ['watch-2026-01-01.log', 'watch-2026-01-02.log', 'alert.json', 'alive.json'].map((n) => path.join(dir, n))
  try {
    fs.writeFileSync(files[0], '23:40:00  CPU 1% | old\n23:59:50  CPU 2% | a\n23:59:53  CPU 3% | b\n23:59:55  ALERT CPU 99%\n')
    fs.writeFileSync(files[1], '00:00:02  LOCK free\n00:00:08  CPU 4% | c\n')
    const now = new Date(2026, 0, 2, 0, 0, 10).getTime()
    const lines = readLog(dir, 5, now)
    assert.equal(lines.length, 5)
    assert.deepEqual(readable(lines).map((l) => l.text), ['CPU 2% | a', 'ALERT CPU 99%', 'LOCK free', 'CPU 4% | c'])
    fs.writeFileSync(files[2], JSON.stringify({ at: new Date(now).toISOString(), active: ['CPU 99%'] }))
    fs.writeFileSync(files[3], JSON.stringify({ at: new Date(now).toISOString(), pid: 5 }))
    assert.deepEqual(activeAlerts(dir, now + 5000), ['CPU 99%'])
    assert.equal(aliveIn(dir, now + 5000).pid, 5)
    // What a watcher that no longer runs wrote is not about now.
    assert.deepEqual(activeAlerts(dir, now + 60000), [])
    assert.equal(aliveIn(dir, now + 60000), null)
  } finally { for (const f of files) fs.rmSync(f, { force: true }); fs.rmdirSync(dir) }
})

test('nothing it registers can open a window: wscript runs a hidden launcher', () => {
  assert.match(vbsText('C:\\w\\pcwatch.exe'), /Run """C:\\w\\pcwatch\.exe""", 0, False/)
  assert.match(registerScript('C:\\w\\x.vbs'), /wscript\.exe" -Argument '\/\/B \/\/Nologo "C:\\w\\x\.vbs"'/)
})
