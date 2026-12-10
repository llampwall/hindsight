// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * vite.dts.ts — THE TYPES OF THE LIBRARY BUILD (`npm run build:embed`).
 *
 * The package a host installs is one ES module; without a declaration the host has to describe its surface by
 * hand, and a hand-written description drifts (a host once typed the inks with its own type and the scene read
 * a field that type lacked). This plugin emits `scene3d.d.ts` beside `scene3d.js`: ONE file holding everything
 * the entry exports and everything those types reference, with no import at all, so a host that installs the
 * package needs neither the fork's sources nor its path aliases.
 *
 * THE BUILD FAILS when the declaration is not self-contained (`checkDeclaration`): an import of any kind, a
 * reference directive, an `import()` type, a name the entry exports that the file does not declare, or a file
 * that does not compile on its own. A type from an npm package would be such an import: the host may not have
 * that package, so the type is rewritten or the package becomes a declared dependency, on purpose.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { generateDtsBundle } from 'dts-bundle-generator'
import ts from 'typescript'
import type { Plugin } from 'vite'

const webDir = path.dirname(fileURLToPath(import.meta.url))

/** The file the plugin emits, beside the module. */
export const DECLARATION_FILE = 'scene3d.d.ts'

/** The names `entry` exports (`export { a, b } from`, `export type { c } from`), read from its source. */
export function exportedNames(entrySource: string): string[] {
  const names: string[] = []
  for (const m of entrySource.matchAll(/^export\s+(?:type\s+)?\{([^}]+)\}/gm)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()?.replace(/^type\s+/, '')
      if (name) names.push(name)
    }
  }
  return names
}

/**
 * foreignReferences: every import, export-from, `import()` type, `require` and reference directive of the
 * declaration, read from its syntax tree (a quoted word in a comment is not one).
 */
function foreignReferences(text: string): string[] {
  const file = ts.createSourceFile(DECLARATION_FILE, text, ts.ScriptTarget.ES2023, true)
  const found: string[] = [
    ...file.referencedFiles.map((r) => `reference path '${r.fileName}'`),
    ...file.typeReferenceDirectives.map((r) => `reference types '${r.fileName}'`),
    ...file.libReferenceDirectives.map((r) => `reference lib '${r.fileName}'`),
  ]
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      found.push(`${ts.isImportDeclaration(node) ? 'import' : 'export from'} ${node.moduleSpecifier.getText(file)}`)
    } else if (ts.isImportTypeNode(node)) {
      found.push(`import() type ${node.argument.getText(file)}`)
    } else if (ts.isExternalModuleReference(node)) {
      found.push(`require ${node.expression.getText(file)}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return found
}

/** The compile errors of the declaration alone: no other file, no `types` package, the DOM and ES libs only. */
function compileProblems(text: string): string[] {
  const virtual = path.join(webDir, '__scene3d.d.ts')
  const options: ts.CompilerOptions = {
    noEmit: true,
    skipLibCheck: false,
    types: [],
    lib: ['lib.es2023.d.ts', 'lib.dom.d.ts'],
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noResolve: true,
  }
  const host = ts.createCompilerHost(options)
  const read = host.getSourceFile.bind(host)
  host.getSourceFile = (name, languageVersion, ...rest) =>
    path.resolve(name) === virtual ? ts.createSourceFile(name, text, languageVersion) : read(name, languageVersion, ...rest)
  host.fileExists = ((exists) => (name: string) => path.resolve(name) === virtual || exists(name))(host.fileExists.bind(host))
  const program = ts.createProgram([virtual], options, host)
  return ts
    .getPreEmitDiagnostics(program)
    .map((d) => `does not compile on its own: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`)
}

/**
 * checkDeclaration lists what is wrong with a bundled declaration (empty = fit to ship): it is empty or too
 * small, carries an import or a reference, misses a name the entry exports (`expected`), or does not compile
 * alone. `compile` false skips the last check (the unit tests of the cheap ones).
 */
export function checkDeclaration(text: string, expected: readonly string[], compile = true): string[] {
  const problems: string[] = []
  if (text.trim().length === 0) return ['the declaration is empty']
  for (const ref of foreignReferences(text)) problems.push(`${ref}: a declaration must stand alone`)
  for (const name of expected) {
    const declared = new RegExp(`^export\\s+(?:declare\\s+)?(?:function|const|class|interface|type|enum)\\s+${name}\\b`, 'm')
    if (!declared.test(text)) problems.push(`'${name}' is exported by the entry and not declared`)
  }
  if (problems.length === 0 && compile) problems.push(...compileProblems(text))
  return problems
}

const HEADER = '// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.\n// Generated by `npm run build:embed` from src/embed/index.ts. Do not edit.\n'

/** embedDeclaration emits `scene3d.d.ts`, the bundled declaration of `entry`, and fails the build if it cannot stand alone. */
export function embedDeclaration(entry: string, tsconfig: string): Plugin {
  return {
    name: 'it3d-embed-declaration',
    apply: 'build',
    generateBundle() {
      const [bundled] = generateDtsBundle([{ filePath: entry, output: { noBanner: true } }], { preferredConfigPath: tsconfig })
      const text = HEADER + bundled
      const problems = checkDeclaration(text, exportedNames(fs.readFileSync(entry, 'utf8')))
      if (problems.length > 0) this.error(`${DECLARATION_FILE} cannot ship:\n  ${problems.slice(0, 10).join('\n  ')}`)
      this.emitFile({ type: 'asset', fileName: DECLARATION_FILE, source: text })
    },
  }
}
