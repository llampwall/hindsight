// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'

test('a process that fetches and exits at once keeps its own exit code', async () => {
  const server = http.createServer((_, res) => res.end('{"a":1}'))
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    const url = `http://127.0.0.1:${server.address().port}/`
    const js = `await import(${JSON.stringify(new URL('./exitSafe.mjs', import.meta.url).href)}); for (let i = 0; i < 6; i++) await (await fetch(${JSON.stringify(url)})).json(); process.exit(3)`
    const code = await new Promise((r) => spawn(process.execPath, ['--input-type=module', '-e', js], { stdio: 'ignore', windowsHide: true }).on('exit', r))
    assert.equal(code, 3)
  } finally {
    server.close()
    server.closeAllConnections()
  }
})

test('the tools import it before anything else', () => {
  for (const f of ['../theater.mjs', '../open-match.mjs']) {
    const first = /^import .*$/m.exec(fs.readFileSync(new URL(f, import.meta.url), 'utf8'))[0]
    assert.match(first, /exitSafe\.mjs'/, f)
  }
})
