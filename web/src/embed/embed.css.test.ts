// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * The library build's stylesheet (`embed.css`) takes no global reset and keeps the app's tokens:
 * its token and theme blocks are the app's own (`index.css`), only the selector of the tokens
 * differs (`:where(:root)`, no specificity, so a host's own token wins).
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const dir = path.dirname(fileURLToPath(import.meta.url))
const read = (file: string): string => fs.readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n')
const embed = read('embed.css')
const app = read('../index.css')

/** The block that opens with `head` (up to its closing brace at the start of a line). */
function block(css: string, head: string): string {
  const from = css.indexOf(head)
  expect(from, head).toBeGreaterThanOrEqual(0)
  return css.slice(from, css.indexOf('\n}\n', from) + 3)
}

describe('embed.css', () => {
  it('carries the same tokens as the app, on a selector with no specificity', () => {
    expect(block(embed, ':where(:root) {').replace(':where(:root) {', ':root {')).toBe(block(app, ':root {'))
    expect(embed).not.toMatch(/^:root\b/m)
  })

  it('carries the same theme mapping as the app', () => {
    expect(block(embed, '@theme {')).toBe(block(app, '@theme {'))
  })

  it('imports no reset: only the theme and the utilities of Tailwind', () => {
    const imports = [...embed.matchAll(/@import\s+'([^']+)'/g)].map((m) => m[1])
    expect(imports).toEqual(['tailwindcss/theme.css', 'tailwindcss/utilities.css'])
    expect(embed).not.toMatch(/^\s*(html|body|\*|#root)\b[^{]*\{/m)
  })

  it('reads the classes of the view and the HUD only', () => {
    expect(embed).toContain('source(none)')
    const sources = [...embed.matchAll(/@source\s+'([^']+)'/g)].map((m) => m[1])
    expect(sources).toEqual(['../features/match-replay/ui', '../components/ui'])
    for (const s of sources) expect(fs.existsSync(path.join(dir, s)), s).toBe(true)
  })
})
