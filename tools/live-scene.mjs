// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// live-scene.mjs: run a script against the 3D scene of Jordan's running Hindsight app (onyx
// build, CDP on 127.0.0.1:9333, a match open) to read or change it live, without a rebuild.
//
//   node tools/live-scene.mjs <file.js>
//
// <file.js> is a function body run in the page with `S` (the THREE.Scene) in scope; it returns a
// JSON-able value (or a Promise of one). The scene is found through the census hook
// (window.__it3dSceneCensus): a getter on Object.prototype catches the Scene the walk reads `isMesh`
// on, then is removed. The handle is kept on window.__it3dScene for later runs.
//
// Shared shader uniforms (for example lighting.ts LEVEL_FOG_UNIFORMS) are not on any object: catch
// them by wrapping one material's onBeforeCompile and setting material.needsUpdate (see
// docs/handoff/2026-11-24-onyx-handoff.md). A live change lasts until the app reloads the match.
// Uses web's playwright-core (npm install in web/). Read-only unless the script writes.
//
//   node tools/live-scene.mjs <entry.ts> "<expression>"
//
// A .ts entry from web/src (a look tool such as ui/liveHudPreview.ts) is bundled first with the
// app's own bundler (rolldown, the `@` alias) into one script; the page runs it and returns the
// value of <expression> (for example "window.__it3dStartHudPreview({ bloom: false })").
import { createRequire } from 'module'
import { readFileSync } from 'fs'
import path from 'path'
import { fileURLToPath, pathToFileURL } from 'url'

const require = createRequire(new URL('../web/package.json', import.meta.url))
const { chromium } = require('playwright-core')
async function bundleEntry(entry, call) {
  const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'web')
  const { rolldown } = await import(pathToFileURL(createRequire(path.join(web, 'package.json')).resolve('rolldown')).href)
  // Vite fills `import.meta.env` in the app's build; a module that reads it at load (the API base,
  // DEV) would throw in a live bundle without it, so it is the production build's: no base, not DEV.
  const env = JSON.stringify({ DEV: false, PROD: true, MODE: 'production', BASE_URL: '/', VITE_API_BASE_URL: '' })
  const bundle = await rolldown({ input: path.resolve(entry), resolve: { alias: { '@': path.join(web, 'src') } }, transform: { define: { 'import.meta.env': env } }, platform: 'browser', logLevel: 'silent' })
  const { output } = await bundle.generate({ format: 'iife', name: '__it3dLiveBundle' })
  return `${output[0].code}\nreturn (${call ?? 'undefined'})`
}
const body = process.argv[2].endsWith('.ts') ? await bundleEntry(process.argv[2], process.argv[3]) : readFileSync(process.argv[2], 'utf8')
const browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
// The app's own page, not another tab it opened (a video export opens edge://downloads first).
const pages = browser.contexts().flatMap((c) => c.pages())
const page = pages.find((p) => /^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(p.url())) ?? pages[0]
const out = await page.evaluate((body) => {
  const w = window
  if (!w.__it3dScene) {
    let scene = null
    Object.defineProperty(Object.prototype, 'isMesh', { configurable: true, get() { if (!scene && this && this.isScene) scene = this; return undefined } })
    try { w.__it3dSceneCensus?.(0) } finally { delete Object.prototype.isMesh }
    w.__it3dScene = scene
  }
  const S = w.__it3dScene
  if (!S) return 'no scene (is a match open in the 3D view?)'
  try { return new Function('S', body)(S) } catch (e) { return 'err ' + e.stack }
}, body)
console.log(typeof out === 'string' ? out : JSON.stringify(out, null, 1))
await browser.close().catch(() => {})
