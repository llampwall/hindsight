// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// @vitest-environment node
/**
 * The package's declaration (`scene3d.d.ts`, `vite.dts.ts`): the library build bundles every type the entry
 * exports into ONE file that stands alone, and fails when it cannot. The first group tests the check on small
 * declarations; the last one generates the real declaration of `embed/index.ts` and checks it the way the build does.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { generateDtsBundle } from 'dts-bundle-generator'
import { describe, expect, it } from 'vitest'

import { checkDeclaration, exportedNames } from '../../vite.dts'

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const entry = path.join(webDir, 'src/embed/index.ts')

const GOOD = 'export interface SceneHost { id: string }\nexport declare function mountScene(el: HTMLElement, host: SceneHost): void;\nexport {};\n'

describe('exportedNames', () => {
  it('reads the names an entry exports, values and types, with their renames', () => {
    const source = "export { a } from './a'\nexport type { B, C as D, type E } from '@/b'\nexport * from './c'\nconst x = { f: 1 }\n"
    expect(exportedNames(source)).toEqual(['a', 'B', 'D', 'E'])
  })

  it('finds the names of the real entry', () => {
    expect(exportedNames(fs.readFileSync(entry, 'utf8'))).toEqual(expect.arrayContaining(['mountScene', 'SceneHost', 'SceneHandle', 'PageAction3dInputs', 'ReplayInks']))
  })
})

describe('checkDeclaration', () => {
  it('accepts a declaration that stands alone and declares what the entry exports', () => {
    expect(checkDeclaration(GOOD, ['SceneHost', 'mountScene'])).toEqual([])
  })

  it('refuses an empty declaration', () => {
    expect(checkDeclaration('  \n', ['mountScene'])).toEqual(['the declaration is empty'])
  })

  it('refuses a path of the fork, an import of a package, an import() type and a reference directive', () => {
    for (const bad of [
      "import type { X } from '@/lib/replay/replayReadyTypes'\n" + GOOD,
      "import type { Y } from './sceneDocument'\n" + GOOD,
      "import type { Z } from 'three'\n" + GOOD,
      "export type { W } from '../lib/w'\n" + GOOD,
      GOOD + "export type V = import('@/lib/v').V\n",
      '/// <reference path="./other.d.ts" />\n' + GOOD,
    ]) {
      const problems = checkDeclaration(bad, ['SceneHost', 'mountScene'], false)
      expect(problems, bad).toHaveLength(1)
      expect(problems[0]).toMatch(/must stand alone/)
    }
  })

  it('does not read a quoted word of a comment as an import', () => {
    expect(checkDeclaration("/** copied from '@/lib/x' once */\n" + GOOD, ['mountScene'], false)).toEqual([])
  })

  it('refuses a declaration that misses a name the entry exports', () => {
    expect(checkDeclaration(GOOD, ['SceneHost', 'SceneHandle'], false)).toEqual(["'SceneHandle' is exported by the entry and not declared"])
  })

  it('refuses a declaration that does not compile on its own', () => {
    const problems = checkDeclaration('export interface SceneHost { id: Missing }\n', ['SceneHost'])
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/does not compile on its own: .*Missing/)
  })
})

describe('the declaration of the library entry', () => {
  it('is produced, stands alone and names the types a host needs', { timeout: 180_000 }, () => {
    const [bundled] = generateDtsBundle([{ filePath: entry, output: { noBanner: true } }], {
      preferredConfigPath: path.join(webDir, 'tsconfig.embed.json'),
    })
    const names = exportedNames(fs.readFileSync(entry, 'utf8'))
    expect(checkDeclaration(bundled, names)).toEqual([])
    // The contract's own types, and the ones a host once had to describe by hand.
    for (const name of ['SceneHost', 'SceneHandle', 'PageAction3dInputs', 'Action3dShow', 'ReplayInks', 'CameraMode3d', 'SceneView3d', 'Replay3DExportSource', 'Export3dSetup', 'Export3dOverlays', 'Export3dHudInputs', 'TopDownImageRequest', 'WorldBounds', 'HeightRange', 'ServedReplayDocument']) {
      expect(names, name).toContain(name)
    }
    // The inks carry the field the scene reads on its first image.
    expect(bundled).toMatch(/body:\s*\{\s*overshield:\s*string/)
    // The export's overlays: the scene composes its own radar and HUD into an exported frame, each off unless asked.
    expect(bundled).toMatch(/overlays\?:\s*Export3dOverlays/)
    expect(bundled).toMatch(/minimap\?:\s*boolean/)
    expect(bundled).toMatch(/hud\?:\s*boolean\s*\|\s*Export3dHudInputs/)
    expect(bundled).toMatch(/interface Export3dHudInputs\s*\{[^}]*locale\?:\s*string/)
    // The map alone from above: on the scene handle and on the export source, with the request that frames it.
    expect(bundled).toMatch(/renderTopDownImage\(req:\s*TopDownImageRequest\):\s*Promise<Blob>/)
    expect(bundled).toMatch(/renderTopDownImage\?\(req:\s*TopDownImageRequest\):\s*Promise<Blob>/)
    expect(bundled).toMatch(/interface TopDownImageRequest\s*\{[^}]*worldBounds:\s*WorldBounds/)
    expect(bundled).not.toMatch(/@\//)
  })
})
