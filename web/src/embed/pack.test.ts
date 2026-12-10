// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// @vitest-environment node
/**
 * The package a host installs (`npm run pack:embed`, `scripts/pack-embed.ts`): its `package.json` points at the
 * module, the stylesheet, the transcoder files AND the one declaration, and the packing refuses a build output
 * that lacks the declaration or whose declaration reaches into the fork.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { PACKAGE_FILES, checkBuildOutput, packageManifest, versionOf } from '../../scripts/pack-embed.ts'

const COMMIT = '0123456789abcdef0123456789abcdef01234567'

describe('packageManifest', () => {
  const manifest = packageManifest(COMMIT)

  it('names the build by its commit', () => {
    expect(versionOf(COMMIT)).toBe('0.0.0-integration.01234567')
    expect(manifest.version).toBe('0.0.0-integration.01234567')
    expect(manifest.sourceCommit).toBe(COMMIT)
    expect(manifest.name).toBe('@jgtm/infinite-theater-3d-scene')
  })

  it('declares its types at the package root and for the module entry, listed before the code', () => {
    expect(manifest.types).toBe('scene3d.d.ts')
    expect(Object.keys(manifest.exports['.'])).toEqual(['types', 'default'])
    expect(manifest.exports['.']).toEqual({ types: './scene3d.d.ts', default: './scene3d.js' })
  })

  it('keeps the stylesheet and the transcoder files reachable, and ships the declaration', () => {
    expect(manifest.exports['./scene3d.css']).toBe('./scene3d.css')
    expect(manifest.exports['./assets/*']).toBe('./assets/*')
    expect(manifest.files).toEqual(expect.arrayContaining(['scene3d.js', 'scene3d.css', 'scene3d.d.ts', 'assets/basis_transcoder.js', 'assets/basis_transcoder.wasm']))
  })

  it('refuses a commit that is not a full hash', () => {
    expect(() => packageManifest('d242116b')).toThrow(/full commit/)
  })

  it('lists every file of the build output the package ships', () => {
    expect(PACKAGE_FILES).toEqual(['scene3d.js', 'scene3d.css', 'scene3d.d.ts', 'assets/basis_transcoder.js', 'assets/basis_transcoder.wasm'])
  })
})

describe('checkBuildOutput', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
  })

  /** A build output folder with the given files (path -> text). */
  function output(files: Record<string, string>): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'it3d-pack-test-'))
    dirs.push(dir)
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
      fs.writeFileSync(path.join(dir, name), text)
    }
    return dir
  }

  const WHOLE = {
    'scene3d.js': 'export {}',
    'scene3d.css': '',
    'assets/basis_transcoder.js': '',
    'assets/basis_transcoder.wasm': '',
    'scene3d.d.ts': 'export interface SceneHost { id: string }\nexport declare function mountScene(el: HTMLElement, host: SceneHost): void;\nexport {};\n',
  }

  it('accepts a whole output', () => {
    expect(checkBuildOutput(output(WHOLE), ['SceneHost', 'mountScene'])).toEqual([])
  })

  it('refuses an output that lacks the declaration', () => {
    const { 'scene3d.d.ts': _gone, ...rest } = WHOLE
    expect(checkBuildOutput(output(rest), ['mountScene'])).toEqual(['scene3d.d.ts is missing: run `npm run build:embed` first'])
  })

  it('refuses a declaration that reaches into the fork', () => {
    const bad = { ...WHOLE, 'scene3d.d.ts': "import type { X } from '@/lib/x'\n" + WHOLE['scene3d.d.ts'] }
    const problems = checkBuildOutput(output(bad), ['SceneHost', 'mountScene'])
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/must stand alone/)
  })
})
