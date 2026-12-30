// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * scope-lens-check.mjs — is the picture on the S7 Sniper's hip scope screen the right way up?
 *
 *   node web/scripts/scope-lens-check.mjs [--weapon <file.glb>]
 *
 * Draws the real lens material (`scopeLens3d`) once on the GPU, over a player's body and a near object
 * placed above the view's axis, and reads back where the lens shows each. Exit 0: both land where
 * the camera sees them; 1: they do not (upside down, mirrored, missing); 2: it could not run.
 * `--weapon` takes the lens mesh out of an exported weapon model instead of the check's own quad.
 *
 * Browser: Playwright's own Chromium, headless, WebGL on the GPU or not at all, on ONE persistent
 * profile under %TEMP%. It is stopped by PID with its whole process tree when the check ends or
 * after 60 s, whichever is first.
 */
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { constants, setPriority, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { build } from 'vite'

const here = dirname(fileURLToPath(import.meta.url))
const LENS_MATERIAL = 'mat_d070ed05'
/** How far a marker's center on the lens may be from its place in the view, in lens widths and heights. */
const TOLERANCE = 0.04

/** The lens mesh of an exported weapon model (positions, first uv set, triangles). */
function lensOf(file) {
  const b = readFileSync(file)
  const jsonLength = b.readUInt32LE(12)
  const doc = JSON.parse(b.subarray(20, 20 + jsonLength).toString())
  const bin = b.subarray(20 + jsonLength + 8)
  const material = doc.materials.findIndex((m) => m.name === LENS_MATERIAL)
  const prim = doc.meshes.flatMap((m) => m.primitives).find((p) => p.material === material)
  if (material < 0 || !prim) throw new Error(`${file} has no ${LENS_MATERIAL} mesh`)
  const read = (i) => {
    const a = doc.accessors[i], v = doc.bufferViews[a.bufferView]
    const n = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type]
    const [get, size] = { 5121: ['readUInt8', 1], 5123: ['readUInt16LE', 2], 5125: ['readUInt32LE', 4], 5126: ['readFloatLE', 4] }[a.componentType] ?? []
    if (!get || a.normalized || v.extensions) throw new Error(`${file}: accessor ${i} is packed`)
    const stride = v.byteStride ?? n * size, start = (v.byteOffset ?? 0) + (a.byteOffset ?? 0), out = []
    for (let k = 0; k < a.count; k++) for (let c = 0; c < n; c++) out.push(bin[get](start + k * stride + c * size))
    return out
  }
  return { position: read(prim.attributes.POSITION), uv: read(prim.attributes.TEXCOORD_0), index: read(prim.indices) }
}

function bundledChromium() {
  const root = join(process.env.LOCALAPPDATA ?? '', 'ms-playwright')
  if (!existsSync(root)) throw new Error('no Playwright Chromium installed')
  const dirs = readdirSync(root).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
  const exe = dirs.map((d) => join(root, d, 'chrome-win64', 'chrome.exe')).find((f) => existsSync(f))
  if (!exe) throw new Error('no Playwright Chromium installed')
  return exe
}

async function pageScript() {
  const out = await build({
    configFile: false, root: join(here, '..'), logLevel: 'error',
    resolve: { alias: { '@': join(here, '..', 'src') } },
    build: { write: false, minify: false, lib: { entry: join(here, 'scope-lens', 'page.ts'), formats: ['iife'], name: 'ScopeLensPage' } },
  })
  return (Array.isArray(out) ? out[0] : out).output[0].code
}

async function draw(lens) {
  const code = await pageScript()
  const profile = join(tmpdir(), 'it3d-scope-lens-check-chrome-profile')
  mkdirSync(profile, { recursive: true })
  const portFile = join(profile, 'DevToolsActivePort')
  rmSync(portFile, { force: true })
  const child = spawn(bundledChromium(), [
    '--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--no-first-run',
    '--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist', '--disable-software-rasterizer', 'about:blank',
  ], { windowsHide: true, stdio: 'ignore' })
  const stop = () => { try { execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' }) } catch { /* already gone */ } }
  const limit = setTimeout(stop, 60_000)
  try {
    setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL)
    while (!existsSync(portFile) || !readFileSync(portFile, 'utf8').includes('\n')) {
      if (child.exitCode !== null) throw new Error(`Chromium ended (${child.exitCode})`)
      await new Promise((r) => setTimeout(r, 100))
    }
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${readFileSync(portFile, 'utf8').split('\n')[0]}`)
    const page = browser.contexts()[0].pages()[0] ?? await browser.contexts()[0].newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(String(e)))
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text()) })
    await page.addScriptTag({ content: code })
    const result = await page.evaluate((l) => window.scopeLensCheck(l), lens)
    if (errors.length) console.log(errors.join('\n'))
    return result
  } finally {
    clearTimeout(limit)
    stop()
  }
}

const at = (p) => (p ? `${p[0].toFixed(3)} across, ${p[1].toFixed(3)} up` : 'not drawn')

try {
  const k = process.argv.indexOf('--weapon')
  const result = await draw(k > 0 ? lensOf(process.argv[k + 1]) : null)
  console.log(`gpu: ${result.gpu}`)
  if (/swiftshader|basic render/i.test(result.gpu)) throw new Error('drawn on the CPU, not the GPU')
  let good = true
  for (const [name, m] of [['player body', result.body], ['near object', result.depth]]) {
    const ok = m.lens !== null && Math.abs(m.lens[0] - m.view[0]) < TOLERANCE && Math.abs(m.lens[1] - m.view[1]) < TOLERANCE
    good &&= ok
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: in the view ${at(m.view)}; on the lens ${at(m.lens)} (${m.pixels} px)`)
  }
  process.exitCode = good ? 0 : 1
} catch (e) {
  console.error(String(e?.stack ?? e))
  process.exitCode = 2
}
