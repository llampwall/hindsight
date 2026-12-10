// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * Guard: a server address (`/api/...`, `/static/...`) is never written bare in the web code. It is
 * made by `serverUrl` (lib/api/client.ts), so a host page that serves the data under a prefix
 * (`setServerBase`) moves every request at once. A literal is accepted only as the argument of
 * `serverUrl(...)` or of an `api.<method>(...)` call (the client makes the address itself), or in
 * EXCEPTIONS below, each with its reason. Test files are not scanned.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const CLIENT = 'lib/api/client.ts'

/** Files (relative to src) allowed to hold a bare address, with why. */
const EXCEPTIONS: Record<string, string> = {}

/** A path relative to src, with forward slashes. */
function rel(file: string): string {
  return path.relative(SRC, file).split(path.sep).join('/')
}

const ADDRESS = /^\/(api|static)(\/|$)/

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...sourceFiles(full))
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(full)
  }
  return out
}

/** The call that takes `node` as an argument (through a template expression), or null. */
function callTaking(node: ts.Node): ts.CallExpression | null {
  let n: ts.Node = node
  if (ts.isTemplateHead(n)) n = n.parent
  const parent = n.parent
  return parent && ts.isCallExpression(parent) && parent.arguments.includes(n as ts.Expression) ? parent : null
}

function isAddressMaker(call: ts.CallExpression): boolean {
  const callee = call.expression
  if (ts.isIdentifier(callee)) return callee.text === 'serverUrl'
  return ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'api'
}

function bareAddresses(file: string): string[] {
  const text = fs.readFileSync(file, 'utf8')
  if (!text.includes('/api') && !text.includes('/static')) return []
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const found: string[] = []
  const visit = (node: ts.Node): void => {
    let literal: string | null = null
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node)) literal = node.text
    if (literal !== null && ADDRESS.test(literal)) {
      const call = callTaking(node)
      if (!call || !isAddressMaker(call)) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart())
        found.push(`${rel(file)}:${line + 1}  ${literal}`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

describe('server addresses go through serverUrl', () => {
  const files = sourceFiles(SRC).filter((f) => rel(f) !== CLIENT)

  it('scans the sources', () => {
    expect(files.length).toBeGreaterThan(100)
  })

  it('finds a bare address, and accepts a made one (the scanner itself)', () => {
    const dir = fs.mkdtempSync(path.join(SRC, '..', 'guard-probe-'))
    try {
      const bad = path.join(dir, 'bad.ts')
      fs.writeFileSync(bad, "const a = '/api/x'\nconst b = `/static/${a}/y`\nconst c = fetch('/api/z')\n")
      const good = path.join(dir, 'good.ts')
      fs.writeFileSync(good, "const a = serverUrl('/api/x')\nconst b = serverUrl(`/static/${a}/y`)\nconst c = api.get('/api/z')\nconst d = '/apix'\n")
      expect(bareAddresses(bad)).toHaveLength(3)
      expect(bareAddresses(good)).toEqual([])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('has no bare address outside the exceptions', () => {
    const bare = files
      .filter((f) => !(rel(f) in EXCEPTIONS))
      .flatMap(bareAddresses)
    expect(bare).toEqual([])
  }, 60_000)

  it('lists only exceptions that still hold a bare address', () => {
    for (const rel of Object.keys(EXCEPTIONS)) {
      expect(bareAddresses(path.join(SRC, rel)).length, rel).toBeGreaterThan(0)
    }
  })
})
