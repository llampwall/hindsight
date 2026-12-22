// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * footage-compare.mjs — measures Hindsight's map look against real game footage.
 *
 * Given a video recorded in Halo Infinite (first person, the signed-in account), it finds the
 * match the video was recorded in, aligns the video to the film, renders I08's first-person view
 * of the same moments, and writes side-by-side PNGs (game | I08) with a metrics table and a short
 * report naming the biggest deltas. Rerun it after each fix: the alignment is kept
 * (alignment.json) and the report compares against the previous run's metrics.
 *
 *   node scripts/footage-compare.mjs --video <file.mp4> [--fov 108] [--samples 8] [--out <dir>]
 *     [--match <id>] [--player <gamertag>] [--exe <hindsight*.exe>] [--data <dir>]
 *     [--server <http://127.0.0.1:port>] [--realign] [--fit-fov] [--no-mask] [--timeout-s 1800]
 *     [--look default|all] [--video-range auto|full|limited] (the video's YUV range; auto detects
 *     it) [--allow-with-app] (render even while the app is open) [--probe] [--sweep] (diagnosis)
 *     [--clock-flip-s <s>] (the video second the game clock first reads 11:59: aligns from the
 *     kickoff instead of searching the whole film) [--per-second <n>] (samples per video second,
 *     instead of --samples) [--times <s,s,...>] (exactly these video seconds) [--in-app] (render in
 *     the open app over its DevTools port)
 *
 * Pipeline:
 *  1. Match: `--match`, else the account's match (GET /api/remote/matches, else the stored list)
 *     whose name matches the video's file name, nearest the video's creation time. Fetched and
 *     its map built at High if needed (the server's own routes).
 *  2. Render: the replay page in headless Chromium at 1920x1080, first person on the player, the
 *     game's FOV setting (`replay-3d-fov`, horizontal degrees at 16:9) from `--fov`, the DOM HUD
 *     hidden and the 3D view's minimap, labels and outlines off (`__it3dPerfToggles`). A frame is
 *     reached exactly: a timeline click near it, then frame steps (`,` and `.`).
 *  3. Alignment: video time + offset = film time. A render every 15 film frames over the
 *     player's life is compared with a game frame every video second (`alikeness`: the masked
 *     frame's gray layout, rank-normalized, and its edges); each offset on a 0.5 s grid scores
 *     the pairs it puts together, and only offsets pairing most of the video count. Then 0.1 s
 *     steps on six frames. The likeness also confirms the pose. The kick-off (game clock 12:00)
 *     and the two readings of the mp4's creation_time are reported against the offset found.
 *  4. Metrics per frame and per map, game and I08 (on the same pixels: `--no-mask` off, the HUD
 *     corners and the weapon are masked out of both): mean linear RGB; luminance mean and
 *     percentiles 5/50/95; saturation and hue of the sunlit (top 20% luminance) and shadow
 *     (bottom 20%) pixels; the same per band (top, middle, bottom thirds: sky, walls, floor).
 *
 * Server: `--server` (an already running Hindsight server), else the exe serving `--data`
 * (default the app's %LOCALAPPDATA%\infinite-theater-3d\data). When the app itself is open on
 * that folder, the tool stops unless --allow-with-app: a second 3D viewer next to the app can
 * exhaust memory.
 *
 * Browser: Playwright's own Chromium on ONE persistent profile under %TEMP%, never a fresh
 * profile per run (the global rule on launching Chrome from scripts). Needs ffmpeg on PATH.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright-core'
import { heavyGate } from '../../tools/theater/heavyLib.mjs'
import { lookKeys } from './footage-compare-look.mjs'
import { gameScale, videoRange } from './footage-compare-range.mjs'

const webDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const W = 1920
const H = 1080

// ---------------------------------------------------------------------------------------------
// Arguments

/** The video's own report folder (`compare/<video name>` beside it): its alignment lives there. */
function defaultOutOf(video) {
  return join(dirname(resolve(video)), 'compare', basename(video, extname(video)))
}

function parseArgs(argv) {
  const out = { fov: 108, samples: 8, timeoutS: 1800, realign: false, fitFov: false, mask: true, look: 'default', videoRange: 'auto' }
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]
    const v = argv[i + 1]
    if (k === '--video') { out.video = v; i++ }
    else if (k === '--fov') { out.fov = Number(v); i++ }
    else if (k === '--samples') { out.samples = Number(v); i++ }
    else if (k === '--look') { out.look = v; i++ }
    else if (k === '--video-range') { out.videoRange = v; i++ }
    else if (k === '--out') { out.out = v; i++ }
    else if (k === '--match') { out.match = v; i++ }
    else if (k === '--player') { out.player = v; i++ }
    else if (k === '--exe') { out.exe = v; i++ }
    else if (k === '--data') { out.data = v; i++ }
    else if (k === '--server') { out.server = v.replace(/\/$/, ''); i++ }
    else if (k === '--timeout-s') { out.timeoutS = Number(v); i++ }
    else if (k === '--realign') out.realign = true
    else if (k === '--fit-fov') out.fitFov = true
    else if (k === '--no-mask') out.mask = false
    else if (k === '--probe') out.probe = true
    else if (k === '--sweep') out.sweep = true
    else if (k === '--allow-with-app') out.allowWithApp = true
    else if (k === '--in-app') out.inApp = true
    else if (k === '--clock-flip-s') { out.clockFlipS = Number(v); i++ }
    else if (k === '--per-second') { out.perSecond = Number(v); i++ }
    else if (k === '--times') { out.times = String(v).split(',').map(Number); i++ }
    else throw new Error(`unknown argument ${k}`)
  }
  if (out.clockFlipS !== undefined && !Number.isFinite(out.clockFlipS)) throw new Error('--clock-flip-s takes seconds')
  if (out.perSecond !== undefined && !(out.perSecond > 0 && out.perSecond <= 10)) throw new Error('--per-second takes 0 to 10 frames per video second')
  if (out.times !== undefined && !(out.times.length > 0 && out.times.every((t) => Number.isFinite(t) && t >= 0))) throw new Error('--times takes video seconds, comma separated (--times 79,81.5,84)')
  if (!out.video || !existsSync(out.video)) throw new Error('--video <file.mp4> is required and must exist')
  if (!Number.isInteger(out.fov) || out.fov < 70 || out.fov > 120) throw new Error('--fov must be a whole 70 to 120 (the game setting)')
  if (!['default', 'all'].includes(out.look)) throw new Error('--look must be default or all')
  if (!['auto', 'full', 'limited'].includes(out.videoRange)) throw new Error('--video-range must be auto, full, or limited')
  out.data ??= join(process.env.LOCALAPPDATA ?? '', 'infinite-theater-3d', 'data')
  const name = basename(out.video, extname(out.video))
  out.name = name
  out.out ??= defaultOutOf(out.video)
  if (out.look === 'all' && basename(resolve(out.out)).toLowerCase() !== 'all') out.out = join(out.out, 'all')
  return out
}

const log = (msg) => console.log(`[footage-compare] ${msg}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
/** Every page wait (navigation, evaluate, selector): a first open after a BuildFormat change takes minutes. */
const PAGE_TIMEOUT_MS = 300_000

// ---------------------------------------------------------------------------------------------
// Server

function freePort() {
  return new Promise((res, rej) => {
    const s = createServer()
    s.once('error', rej)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => res(port))
    })
  })
}

async function health(base) {
  try {
    const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(2000) })
    return r.ok ? await r.json() : null
  } catch {
    return null
  }
}

/** The pid listening on 127.0.0.1:port (netstat), or null. */
function portOwner(port) {
  const r = spawnSync('netstat', ['-ano', '-p', 'tcp'], { windowsHide: true, encoding: 'utf8' })
  for (const line of (r.stdout ?? '').split(/\r?\n/)) {
    const m = line.trim().split(/\s+/)
    if (m.length >= 5 && m[1] === `127.0.0.1:${port}` && m[3] === 'LISTENING') return Number(m[4])
  }
  return null
}

function killPid(pid) {
  if (pid) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
}

/** The packaged exe: the private broadcast build in the repo's dist when there, else the public one. */
function defaultExe() {
  let dir = webDir
  for (let i = 0; i < 5; i++) {
    // Hindsight names first; the installation-08 names are older builds still in dist.
    for (const n of ['hindsight.exe', 'installation-08.exe']) {
      const p = join(dir, 'dist', n)
      if (existsSync(p)) return p
    }
    dir = dirname(dir)
  }
  return null
}

/**
 * Whether Jordan's Hindsight app is open: its DevTools port (IT3D_DEVTOOLS_PORT, 9333 by
 * default) answers, or a server holds the data folder. A second 3D viewer next to the app
 * exhausts memory, whichever server the tool would use.
 */
async function appOpen(args) {
  const port = Number(process.env.IT3D_DEVTOOLS_PORT) || 9333
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) })
    if (r.ok) return `its DevTools port ${port} answers`
  } catch {
    // Not open on that port.
  }
  const addrFile = join(args.data, 'server.addr')
  const addr = existsSync(addrFile) ? readFileSync(addrFile, 'utf8').trim() : ''
  if (addr && `http://${addr}` !== args.server && (await health(`http://${addr}`))) return `a server holds ${args.data} (${addr})`
  return null
}

/** The open app's DevTools endpoint (`--in-app`). */
function appCdp() {
  return `http://127.0.0.1:${Number(process.env.IT3D_DEVTOOLS_PORT) || 9333}`
}

/**
 * Puts the app's page back at its window's own size, over a raw DevTools socket. Playwright's
 * `setViewportSize` on the app's WebView2 survives the disconnect, and a `clearDeviceMetricsOverride`
 * from another Playwright session did not lift it (2026-11-29: the app sat at 640x360 after a run
 * was stopped); a zero-size override and then the clear, sent this way, do.
 */
async function clearEmulation() {
  try {
    const list = await (await fetch(`${appCdp()}/json/list`, { signal: AbortSignal.timeout(3000) })).json()
    const target = list.find((t) => t.type === 'page')
    if (!target?.webSocketDebuggerUrl) return
    const ws = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }) })
    let id = 0
    const send = (method, params = {}) => new Promise((res) => {
      const my = ++id
      const on = (e) => { if (JSON.parse(e.data).id === my) { ws.removeEventListener('message', on); res() } }
      ws.addEventListener('message', on)
      ws.send(JSON.stringify({ id: my, method, params }))
      setTimeout(res, 3000)
    })
    await send('Emulation.setDeviceMetricsOverride', { width: 0, height: 0, deviceScaleFactor: 0, mobile: false })
    await send('Emulation.clearDeviceMetricsOverride')
    await send('Runtime.evaluate', { expression: 'window.dispatchEvent(new Event("resize"))' })
    ws.close()
  } catch {
    // No app on the port: nothing to clear.
  }
}

async function startServer(args) {
  if (args.inApp) {
    // Render inside the open app's own page over its DevTools port: no second viewer.
    const browser = await chromium.connectOverCDP(appCdp())
    const base = new URL(browser.contexts()[0].pages()[0].url()).origin
    await browser.close()
    return { base, stop: () => {}, how: `the open app (${base}, over ${appCdp()})` }
  }
  const open = await appOpen(args)
  if (open && !args.allowWithApp) throw new Error(`Hindsight is open (${open}): close it first, or pass --allow-with-app to render beside it (a second 3D viewer next to the app can exhaust memory)`)
  if (open) log(`Hindsight is open (${open}); rendering beside it (--allow-with-app)`)
  if (args.server) {
    if (!(await health(args.server))) throw new Error(`no Hindsight server answers at ${args.server}`)
    return { base: args.server, stop: () => {}, how: `server ${args.server}` }
  }
  const addrFile = join(args.data, 'server.addr')
  const addr = existsSync(addrFile) ? readFileSync(addrFile, 'utf8').trim() : ''
  if (addr && (await health(`http://${addr}`))) {
    throw new Error(`Hindsight is open on ${args.data} (${addr}): close it first, or pass --server (a second 3D viewer next to the app exhausts memory)`)
  }
  const exe = args.exe ?? defaultExe()
  if (!exe || !existsSync(exe)) throw new Error('no exe: pass --exe <hindsight*.exe>')
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  const child = spawn(exe, ['serve', '--addr', `127.0.0.1:${port}`, '--data', args.data], { windowsHide: true, stdio: 'ignore' })
  for (let i = 0; i < 120; i++) {
    const h = await health(base)
    if (h) {
      return {
        base,
        how: `${basename(exe)} (version ${h.version}) on ${args.data}`,
        // The exe may hand serving to another process: stop whoever holds the port.
        stop: () => { killPid(portOwner(port)); killPid(child.pid) },
      }
    }
    await sleep(500)
  }
  killPid(child.pid)
  throw new Error(`${exe} did not start serving ${args.data}`)
}

async function getJSON(url, timeoutMs = 60_000) {
  // Node's fetch drops a request whose headers take over 300 s ("fetch failed"), whatever the
  // signal says: the first replay after a weapon library schema bump waits on that rebuild for
  // about 5 minutes. Ask again until the caller's own deadline.
  const until = Date.now() + timeoutMs
  for (;;) {
    let r
    try {
      r = await fetch(url, { signal: AbortSignal.timeout(Math.max(1000, until - Date.now())) })
    } catch (err) {
      if (err?.name !== 'TypeError' || Date.now() >= until - 1000) throw err
      log(`${url}: no answer yet (${err.cause?.code ?? err.message}), asking again`)
      await sleep(3000)
      continue
    }
    if (!r.ok) throw Object.assign(new Error(`${url}: HTTP ${r.status}`), { status: r.status })
    return r.json()
  }
}

async function postJSON(url) {
  const r = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(60_000) })
  return r.json().catch(() => ({}))
}

// ---------------------------------------------------------------------------------------------
// Video

function probeVideo(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:format_tags=creation_time:stream=width,height,r_frame_rate', '-of', 'json', file], { encoding: 'utf8', windowsHide: true })
  if (r.status !== 0) throw new Error(`ffprobe failed on ${file}: ${r.stderr}`)
  const j = JSON.parse(r.stdout)
  const v = (j.streams ?? []).find((s) => s.width)
  const [n, d] = (v?.r_frame_rate ?? '60/1').split('/').map(Number)
  return {
    durationMs: Number(j.format.duration) * 1000,
    creation: j.format.tags?.creation_time ? Date.parse(j.format.tags.creation_time) : null,
    width: v?.width ?? W,
    height: v?.height ?? H,
    fps: n / (d || 1),
  }
}

/** The video's stream color_range tag (pc / tv), or null when it carries no range tag. */
function videoTag(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=color_range', '-of', 'default=noprint_wrappers=1', file], { encoding: 'utf8', windowsHide: true })
  if (r.status !== 0) return null
  const line = (r.stdout ?? '').split(/\r?\n/).map((l) => l.trim()).find((l) => l.startsWith('color_range='))
  return line ? line.slice('color_range='.length) : null
}

/**
 * The video's YUV range, decided once per run (see footage-compare-range.mjs). A tagged
 * color_range (pc/tv) wins straight away; without one, this samples luma over the first 60 s (1
 * fps, the raw Y plane only via `extractplanes=y` — which never range-expands, unlike a plain
 * `format=gray` — then downscaled) and measures the fraction of sampled pixels below 16 and above
 * 235. Tiny
 * fractions on both sides are just codec overshoot (limited range); a real share outside that
 * window is full range.
 */
function detectVideoRange(file) {
  const tag = videoTag(file)
  if (tag === 'pc' || tag === 'tv') return videoRange({ tag })
  const r = spawnSync('ffmpeg', ['-v', 'error', '-t', '60', '-i', file, '-vf', 'fps=1,extractplanes=y,scale=320:-2', '-f', 'rawvideo', '-pix_fmt', 'gray', '-an', 'pipe:1'], { encoding: 'buffer', windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
  const pixels = r.stdout ?? Buffer.alloc(0)
  let below = 0
  let above = 0
  for (let i = 0; i < pixels.length; i++) {
    const y = pixels[i]
    if (y < 16) below++
    else if (y > 235) above++
  }
  const total = pixels.length
  const belowFrac = total ? below / total : NaN
  const aboveFrac = total ? above / total : NaN
  return videoRange({ tag, belowFrac, aboveFrac })
}

/** The range decision in a line, for the run log and the report header. */
function rangeDescription(range) {
  if (range.source === 'tag') return `tag: color_range=${range.tag}`
  if (range.source === 'stats') return `detected from luma distribution: ${(range.belowFrac * 100).toFixed(3)}% below 16, ${(range.aboveFrac * 100).toFixed(3)}% above 235${range.warning ? ' — AMBIGUOUS, between the limited and full thresholds; pass --video-range to override' : ''}`
  return 'from --video-range'
}

/**
 * ffmpeg on an input (file path or PNG buffer) to raw pixels at w x h (rgb24 or gray). `inRange`
 * is the YUV range of a raw-VIDEO decode (full/limited); it stays off for PNG inputs, which are
 * already full-range RGB and need no range mapping.
 */
function rawPixels(input, w, h, fmt, seekS = null, inRange = null) {
  const inArgs = Buffer.isBuffer(input) ? ['-f', 'image2pipe', '-i', 'pipe:0'] : [...(seekS === null ? [] : ['-ss', seekS.toFixed(3)]), '-i', input]
  const vf = inRange === null ? `scale=${w}:${h}:flags=area` : gameScale(w, h, inRange)
  const r = spawnSync('ffmpeg', ['-v', 'error', ...inArgs, '-frames:v', '1', '-vf', vf, '-f', 'rawvideo', '-pix_fmt', fmt, 'pipe:1'], {
    input: Buffer.isBuffer(input) ? input : undefined,
    maxBuffer: w * h * 4 + 1024,
    windowsHide: true,
  })
  if (r.status !== 0 || !r.stdout || r.stdout.length < w * h * (fmt === 'gray' ? 1 : 3)) throw new Error(`ffmpeg decode failed: ${r.stderr?.toString() ?? ''}`)
  return r.stdout
}

/** ffmpeg without blocking the event loop: its stdout, or a rejection with its stderr. */
function ffmpegAsync(args, input = null, maxBytes = 64 * 1024 * 1024) {
  return new Promise((res, rej) => {
    const child = spawn('ffmpeg', ['-v', 'error', ...args], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    const out = []
    const err = []
    let size = 0
    child.stdout.on('data', (d) => { size += d.length; if (size <= maxBytes) out.push(d) })
    child.stderr.on('data', (d) => err.push(d))
    child.on('error', rej)
    child.on('close', (code) => (code === 0 ? res(Buffer.concat(out)) : rej(new Error(`ffmpeg ${args.join(' ')}: ${Buffer.concat(err).toString()}`))))
    child.stdin.on('error', () => {})
    if (input) child.stdin.end(input)
    else child.stdin.end()
  })
}

/** `rawPixels` off the event loop: a PNG buffer or file to raw w x h pixels. */
async function rawPixelsAsync(input, w, h, fmt) {
  const inArgs = Buffer.isBuffer(input) ? ['-f', 'image2pipe', '-i', 'pipe:0'] : ['-i', input]
  const out = await ffmpegAsync([...inArgs, '-frames:v', '1', '-vf', `scale=${w}:${h}:flags=area`, '-f', 'rawvideo', '-pix_fmt', fmt, 'pipe:1'], Buffer.isBuffer(input) ? input : null)
  if (out.length < w * h * (fmt === 'gray' ? 1 : 3)) throw new Error('ffmpeg decode came back short')
  return out
}

function extractPng(video, seekS, out, inRange = null) {
  const vf = inRange === null ? `scale=${W}:${H}` : gameScale(W, H, inRange, '')
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-ss', seekS.toFixed(3), '-i', video, '-frames:v', '1', '-vf', vf, out], { windowsHide: true })
  if (r.status !== 0) throw new Error(`ffmpeg could not extract ${seekS} s: ${r.stderr}`)
}

function sideBySide(a, b, out) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', a, '-i', b, '-filter_complex', 'hstack=inputs=2', out], { windowsHide: true })
  if (r.status !== 0) throw new Error(`ffmpeg hstack failed: ${r.stderr}`)
}

// ---------------------------------------------------------------------------------------------
// Masks, edges and metrics

/**
 * The HUD mask, in frame fractions: the game's motion tracker (bottom left), weapon and ammo
 * (bottom right, also the first-person weapon in both images), and shield bar (top center) are
 * left out of both images, so the deltas measure the world.
 */
const MASK_RECTS = [
  [0, 0.72, 0.24, 1],
  [0.6, 0.55, 1, 1],
  [0.3, 0, 0.7, 0.1],
]
function masked(xf, yf) {
  return MASK_RECTS.some(([x0, y0, x1, y1]) => xf >= x0 && xf < x1 && yf >= y0 && yf < y1)
}

const MW = 960
const MH = 540
const SRGB_LUT = new Float32Array(256).map((_, i) => {
  const c = i / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
})

/** HSV saturation and hue (degrees) of an sRGB pixel. */
function satHue(r, g, b) {
  const mx = Math.max(r, g, b)
  const mn = Math.min(r, g, b)
  const d = mx - mn
  const s = mx > 0 ? d / mx : 0
  let h = 0
  if (d > 0) {
    if (mx === r) h = ((g - b) / d) % 6
    else if (mx === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h *= 60
    if (h < 0) h += 360
  }
  return [s, h]
}

/** Accumulates a pixel group: linear RGB, luminance, saturation, saturation-weighted hue. */
function group() {
  return { n: 0, r: 0, g: 0, b: 0, y: 0, s: 0, hx: 0, hy: 0 }
}
function addTo(gr, R, G, B, r8, g8, b8, Y) {
  const [s, h] = satHue(r8, g8, b8)
  gr.n++
  gr.r += R
  gr.g += G
  gr.b += B
  gr.y += Y
  gr.s += s
  gr.hx += s * Math.cos((h * Math.PI) / 180)
  gr.hy += s * Math.sin((h * Math.PI) / 180)
}
function finish(gr) {
  if (!gr.n) return null
  const hue = (Math.atan2(gr.hy, gr.hx) * 180) / Math.PI
  return {
    pixels: gr.n,
    linearRGB: [gr.r / gr.n, gr.g / gr.n, gr.b / gr.n].map((v) => +v.toFixed(5)),
    luminance: +(gr.y / gr.n).toFixed(5),
    saturation: +(gr.s / gr.n).toFixed(4),
    hue: +((hue + 360) % 360).toFixed(1),
  }
}

/** The metrics of one MW x MH rgb24 image. */
function metricsOf(rgb, useMask) {
  const all = group()
  const bands = [group(), group(), group()]
  const lums = []
  const px = []
  for (let y = 0; y < MH; y++) {
    for (let x = 0; x < MW; x++) {
      if (useMask && masked(x / MW, y / MH)) continue
      const i = (y * MW + x) * 3
      const r8 = rgb[i]
      const g8 = rgb[i + 1]
      const b8 = rgb[i + 2]
      const R = SRGB_LUT[r8]
      const G = SRGB_LUT[g8]
      const B = SRGB_LUT[b8]
      const Y = 0.2126 * R + 0.7152 * G + 0.0722 * B
      addTo(all, R, G, B, r8, g8, b8, Y)
      addTo(bands[Math.min(2, Math.floor((y * 3) / MH))], R, G, B, r8, g8, b8, Y)
      lums.push(Y)
      px.push(i)
    }
  }
  const sorted = Float32Array.from(lums).sort()
  const pct = (p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]
  const lo = pct(20)
  const hi = pct(80)
  const sun = group()
  const shade = group()
  for (let k = 0; k < px.length; k++) {
    const i = px[k]
    const Y = lums[k]
    if (Y < hi && Y > lo) continue
    const R = SRGB_LUT[rgb[i]]
    const G = SRGB_LUT[rgb[i + 1]]
    const B = SRGB_LUT[rgb[i + 2]]
    addTo(Y >= hi ? sun : shade, R, G, B, rgb[i], rgb[i + 1], rgb[i + 2], Y)
  }
  const f = finish(all)
  return {
    linearRGB: f.linearRGB,
    luminance: { mean: f.luminance, p5: +pct(5).toFixed(5), p50: +pct(50).toFixed(5), p95: +pct(95).toFixed(5) },
    saturation: f.saturation,
    hue: f.hue,
    sunlit: finish(sun),
    shadow: finish(shade),
    bands: { top: finish(bands[0]), middle: finish(bands[1]), bottom: finish(bands[2]) },
  }
}

// ---------------------------------------------------------------------------------------------
// Match, film and map

function nameKey(s) {
  return (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

async function pickMatch(base, args, video) {
  if (args.match) return { id: args.match, startMs: null, map: '' }
  let rows = []
  try {
    rows = (await getJSON(`${base}/api/remote/matches?count=25`, 120_000)).map((m) => ({ id: m.id, map: m.map, startMs: Date.parse(m.time) }))
  } catch {
    rows = (await getJSON(`${base}/api/matches`)).map((m) => ({ id: m.matchId, map: m.mapName ?? m.map ?? '', startMs: Date.parse(m.startTime ?? '') }))
  }
  const key = nameKey(args.name)
  const near = (m) => (video.creation && Number.isFinite(m.startMs) ? Math.abs(video.creation - m.startMs) : Infinity)
  const named = rows.filter((m) => key && (nameKey(m.map).startsWith(key) || key.startsWith(nameKey(m.map).slice(0, 6))))
  const pool = (named.length ? named : rows).filter((m) => near(m) < 60 * 60 * 1000)
  pool.sort((a, b) => near(a) - near(b))
  if (!pool.length) {
    const seen = rows.map((m) => `${m.map} ${Number.isFinite(m.startMs) ? new Date(m.startMs).toISOString() : '?'} ${m.id}`).join('; ')
    throw new Error(`no match of the account within an hour of the video's creation time${key ? ` on a map named like '${args.name}'` : ''}: pass --match (the ${rows.length} matches listed: ${seen})`)
  }
  return pool[0]
}

async function ensureFilm(base, id, timeoutS) {
  try {
    return await getJSON(`${base}/api/matches/${id}/replay`, timeoutS * 1000)
  } catch (err) {
    if (err.status !== 404) throw err
  }
  log(`fetching match ${id}`)
  await postJSON(`${base}/api/matches/${id}/fetch`)
  const until = Date.now() + timeoutS * 1000
  while (Date.now() < until) {
    const st = await getJSON(`${base}/api/matches/${id}/fetch/state`).catch(() => ({}))
    if (st.state === 'ready') break
    if (st.state === 'error' || st.state === 'failed') throw new Error(`fetch of ${id} failed: ${JSON.stringify(st)}`)
    await sleep(3000)
  }
  return getJSON(`${base}/api/matches/${id}/replay`, timeoutS * 1000)
}

/** Builds the map and its variant layer at High when they are not ready. */
async function ensureMap(base, id, timeoutS) {
  const until = Date.now() + timeoutS * 1000
  for (const part of ['mesh', 'variant']) {
    let asked = false
    for (;;) {
      const st = await getJSON(`${base}/api/matches/${id}/${part}/state?quality=high`).catch(() => ({}))
      if (st.state === 'ready' || st.state === 'none' || st.state === 'not_applicable') break
      if (st.state === 'error' || st.state === 'failed') throw new Error(`${part} build of ${id} failed: ${JSON.stringify(st)}`)
      if ((st.state === 'absent' || st.state === 'outdated') && !asked) {
        log(`building the ${part} at High`)
        await postJSON(`${base}/api/matches/${id}/${part}/build?quality=high`)
        asked = true
      }
      if (Date.now() > until) throw new Error(`${part} of ${id} not built after ${timeoutS} s`)
      await sleep(5000)
    }
  }
}

/** The film frames the player is alive in: the union of their tracks' spans. */
function aliveSpans(doc, xuid) {
  return (doc.tracks ?? [])
    .filter((t) => t.xuid === xuid && (t.points?.length ?? 0) > 10)
    .map((t) => [t.startFrame ?? 0, t.endFrame ?? doc.frameCount - 1])
}

// ---------------------------------------------------------------------------------------------
// The I08 renderer

function bundledChromium() {
  const root = join(process.env.LOCALAPPDATA ?? '', 'ms-playwright')
  if (!existsSync(root)) return null
  const dirs = readdirSync(root).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
  for (const d of dirs) {
    const exe = join(root, d, 'chrome-win64', 'chrome.exe')
    if (existsSync(exe)) return exe
  }
  return null
}

class Renderer {
  async open(base, matchId, player, fov, timeoutS, inApp = false, look = 'default') {
    if (inApp) {
      // The open app's page: its URL and the settings the run changes are put back on close.
      this.browser = await chromium.connectOverCDP(appCdp())
      this.context = this.browser.contexts()[0]
      this.page = this.context.pages()[0]
      this.restore = {
        url: this.page.url(),
      }
      // What close() puts back, on disk until it has: a run stopped before its cleanup leaves the
      // app's settings and page here, and the next run starts from them (`load`).
      this.restoreFile = join(tmpdir(), 'it3d-footage-compare-restore.json')
      if (existsSync(this.restoreFile)) {
        const left = JSON.parse(readFileSync(this.restoreFile, 'utf8'))
        if (left.url) this.restore.url = left.url
        log(`a stopped run's settings are restored at the end (${this.restoreFile})`)
      }
      // No viewport override in the app: the view draws its 16:9 1080p box at the window's own
      // scale, the way the footage was recorded, and the shot is that box (`shot`).
      this.inApp = true
    } else {
      const profile = join(tmpdir(), 'it3d-footage-compare-chrome-profile')
      mkdirSync(profile, { recursive: true })
      this.context = await chromium.launchPersistentContext(profile, {
        headless: true,
        executablePath: bundledChromium() ?? undefined,
        viewport: { width: W, height: H },
        deviceScaleFactor: 1,
        args: ['--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'],
      })
      this.page = this.context.pages()[0] ?? (await this.context.newPage())
    }
    this.look = look
    this.pendingTextures = new Set()
    this.lastTextureActivity = Date.now()
    this.page.on('request', (request) => {
      if (/\.ktx2(?:[?#]|$)|\/textures(?:[/?#]|$)/i.test(request.url())) {
        this.pendingTextures.add(request)
        this.lastTextureActivity = Date.now()
      }
    })
    const finished = (request) => {
      if (this.pendingTextures.delete(request)) this.lastTextureActivity = Date.now()
    }
    this.page.on('requestfinished', finished)
    this.page.on('requestfailed', finished)
    this.pageErrors = []
    this.page.on('pageerror', (e) => this.pageErrors.push(String(e)))
    this.base = base
    this.matchId = matchId
    this.player = player
    this.timeoutS = timeoutS
    // A map's first open after a BuildFormat change rebuilds it, and the page stays busy for
    // minutes: Playwright's 30 s defaults failed every map of a 4-map audit (2026-11-29).
    this.page.setDefaultTimeout(PAGE_TIMEOUT_MS)
    this.page.setDefaultNavigationTimeout(PAGE_TIMEOUT_MS)
    await this.context.addInitScript(() => {
      // The 3D view's knobs, kept by installPerfToggles: no minimap, labels or outline.
      window.__it3dPerfToggles = { minimap: false, labels: false, outline: false }
    })
    await this.load(fov)
  }

  async load(fov) {
    const page = this.page
    if (this.inApp && (await this.reuseOpen(fov))) return this.afterLoad()
    await page.goto(`${this.base}/#/`)
    // In the app: 16:9 at 1080p, as the footage was recorded; the Resolution setting counts
    // DEVICE pixels, so the shot is the canvas box at device scale (`shot`), never a 1920x1080 CSS
    // viewport (at the app's 1.5 display scale that left the 1280x720 CSS box in a corner of the
    // shot, 2026-11-29, and the alignment failed on it). Headless (scale 1): Native, filling the
    // 1920x1080 viewport.
    const { fixed, look } = this.settingsFor(fov)
    const settings = { ...fixed, ...look }
    // A run that was stopped before its cleanup left its file: the app's own settings come from it.
    await this.keepStorage(Object.keys(settings))
    await page.evaluate((values) => {
      for (const [key, value] of Object.entries(values)) value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value)
    }, settings)
    const url = `${this.base}/#/matches/${encodeURIComponent(this.matchId)}${this.player ? `?player=${encodeURIComponent(this.player)}` : ''}`
    await page.goto(url)
    await page.reload()
    const until = Date.now() + this.timeoutS * 1000
    let signal = ''
    while (Date.now() < until) {
      // A page busy building (or navigating) can drop an evaluate: poll again, until the deadline.
      signal = (await page.evaluate(() => document.documentElement.dataset.it3dSceneLoad ?? '').catch(() => '')) || ''
      if (signal === 'ready' || signal.startsWith('error')) break
      await sleep(1000)
    }
    if (signal !== 'ready') throw new Error(`the replay did not load (${signal || 'scene never mounted'}); page errors: ${this.pageErrors.join(' | ')}`)
    return this.afterLoad()
  }

  /** The settings a run needs: the display's (fixed while the page lives) and the look's (applied live). */
  settingsFor(fov) {
    const display = this.inApp ? { 'replay-3d-resolution': '1080p', 'replay-3d-aspect-169': 'true' } : { 'replay-3d-resolution': 'native', 'replay-3d-aspect-169': 'false' }
    return { fixed: { 'replay-texture-quality': 'high', 'replay-3d-fov': String(fov), ...display }, look: lookKeys(this.look) }
  }

  /** Keeps the app's own settings (and a stopped run's) for close(), once. */
  async keepStorage(keys) {
    if (this.storage) return
    const left = this.restoreFile && existsSync(this.restoreFile) ? JSON.parse(readFileSync(this.restoreFile, 'utf8')) : null
    const current = await this.page.evaluate((k) => Object.fromEntries(k.map((key) => [key, localStorage.getItem(key)])), keys)
    this.storage = { ...current, ...(left?.storage ?? {}) }
    if (this.restoreFile) writeFileSync(this.restoreFile, JSON.stringify({ storage: this.storage, url: left?.url ?? this.restore?.url ?? null }))
  }

  /**
   * reuseOpen: the app already shows this match, loaded, with the display settings the run
   * needs: the look keys are set live through the page's preference bus (`__it3dPrefs`, as the
   * drawer sets them) and the match is not reopened, which saves its whole load (2 to 3 minutes).
   * False (and nothing changed) when the page is elsewhere, still loading, or an older build.
   */
  async reuseOpen(fov) {
    const { fixed, look } = this.settingsFor(fov)
    const ok = await this.page.evaluate(([matchId, want]) => {
      if (!window.__it3dPrefs || document.documentElement.dataset.it3dSceneLoad !== 'ready') return false
      if (!location.hash.startsWith(`#/matches/${encodeURIComponent(matchId)}`)) return false
      return Object.entries(want).every(([key, value]) => localStorage.getItem(key) === value)
    }, [this.matchId, fixed])
    if (!ok) return false
    await this.keepStorage([...Object.keys(fixed), ...Object.keys(look)])
    await this.page.evaluate((values) => {
      for (const [key, value] of Object.entries(values)) value === null ? window.__it3dPrefs.reset(key) : window.__it3dPrefs.set(key, value)
    }, look)
    log('the match is already open: look applied live, no reload')
    // A look switch may compile programs (the grade's passes): a beat for them.
    await sleep(3000)
    return true
  }

  /** What follows a load (or a reuse): the textures settled, playback paused, the first-person view, the shot's box. */
  async afterLoad() {
    const page = this.page
    const start = Date.now()
    let settled = false
    while (Date.now() - start < 60_000) {
      if (!this.pendingTextures.size && Date.now() - Math.max(start, this.lastTextureActivity) >= 3000) { settled = true; break }
      await sleep(Math.min(250, 60_000 - (Date.now() - start)))
    }
    this.textureWait = { seconds: +((Date.now() - start) / 1000).toFixed(1), status: settled ? 'settled' : 'capped' }
    log(`texture wait: ${this.textureWait.seconds} s (${this.textureWait.status})`)
    this.viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio }))
    await page.waitForSelector('[aria-label="Match time"]', { timeout: PAGE_TIMEOUT_MS })
    await sleep(2000)
    const pause = await page.$('button[aria-label="Pause"]')
    if (pause) await pause.click()
    await page.keyboard.press('1')
    if (this.inApp) {
      // The app's own layout: the shot is the canvas's box with the HUD drawn over it, as in the
      // footage (the HUD regions are masked out of the metrics either way, `MASK_RECTS`).
      await sleep(1500)
      this.clip = await page.evaluate(() => {
        const canvas = [...document.querySelectorAll('canvas')].sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0]
        const r = canvas.getBoundingClientRect()
        return { x: r.left, y: r.top, width: r.width, height: r.height, dpr: devicePixelRatio }
      })
      const px = [Math.round(this.clip.width * this.clip.dpr), Math.round(this.clip.height * this.clip.dpr)]
      log(`view box ${px[0]}x${px[1]} device px (${this.clip.width.toFixed(0)}x${this.clip.height.toFixed(0)} CSS at ${this.clip.dpr})`)
      if (Math.abs(px[0] - W) > 2 || Math.abs(px[1] - H) > 2) throw new Error(`the app's view box is ${px[0]}x${px[1]}, not ${W}x${H}: the window is too small for 1080p`)
      this.frameMax = Number(await page.$eval('[aria-label="Match time"]', (s) => s.getAttribute('aria-valuemax')))
      return
    }
    // Full-frame canvas: the 3D view's box covers the viewport, everything in it but the canvas
    // hidden (HUD, tags, panels); the timeline stays in the document for seeking.
    await page.evaluate(([w, h]) => {
      const canvases = [...document.querySelectorAll('canvas')]
      const canvas = canvases.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0]
      let root = canvas.parentElement
      while (root.parentElement && root.parentElement.clientWidth === root.clientWidth && root.parentElement.clientHeight === root.clientHeight) root = root.parentElement
      root.setAttribute('data-fc-root', '')
      canvas.setAttribute('data-fc-canvas', '')
      const style = document.createElement('style')
      style.textContent = `[data-fc-root]{position:fixed!important;left:0!important;top:0!important;width:100vw!important;height:100vh!important;z-index:2147483646!important;background:#000}
        [data-fc-root] *{visibility:hidden!important} [data-fc-root] [data-fc-canvas]{visibility:visible!important}
        body{cursor:none!important}`
      document.head.appendChild(style)
      // Ancestors of the canvas stay visible so it can show.
      for (let e = canvas.parentElement; e && e !== root; e = e.parentElement) e.style.setProperty('visibility', 'visible', 'important')
      window.dispatchEvent(new Event('resize'))
    }, [W, H])
    await sleep(1500)
    this.frameMax = Number(await page.$eval('[aria-label="Match time"]', (s) => s.getAttribute('aria-valuemax')))
  }

  /** Pauses playback when it plays (the Play/Pause button's label says which). */
  async pause() {
    if (await this.page.$('button[aria-label="Pause"]')) {
      await this.page.keyboard.press('k')
      await sleep(80)
    }
  }

  async frameNow() {
    return Number(await this.page.$eval('[aria-label="Match time"]', (s) => s.getAttribute('aria-valuenow')))
  }

  /** Puts the replay on film frame `f`, exactly. */
  async seek(f) {
    const page = this.page
    f = Math.max(0, Math.min(this.frameMax, Math.round(f)))
    // The page's own player (`window.__it3dPlayer`, MatchViewScreen): one call lands on the frame.
    // Its seek takes seconds at the player's frame rate, read once from where seconds land.
    const nextFrame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())))
    if (this.playerFps === undefined) {
      const ok = await page.evaluate(() => { const p = window.__it3dPlayer; if (!p) return false; p.play(false); p.seek(10); return true })
      await nextFrame()
      const landed = ok ? await this.frameNow() : 0
      this.playerFps = landed > 0 ? landed / 10 : null
      log(this.playerFps ? `seeking through the page's player (${this.playerFps.toFixed(2)} frames a second)` : 'no page player: seeking by the timeline and frame steps')
    }
    if (this.playerFps) {
      await page.evaluate((s) => window.__it3dPlayer?.seek(s), f / this.playerFps)
      await nextFrame()
    }
    let now = await this.frameNow()
    // A click near the frame, corrected by where the previous click landed (the bar's ends need
    // not be frames 0 and max), then frame steps.
    for (let tries = 0; tries < 4 && Math.abs(now - f) > 20; tries++) {
      const frac = Math.max(0, Math.min(1, (f + (this.clickBias ?? 0)) / this.frameMax))
      await page.$eval('[aria-label="Match time"]', (s, x) => {
        const r = s.getBoundingClientRect()
        const o = { bubbles: true, clientX: r.left + r.width * x, clientY: r.top + r.height / 2, pointerId: 1, button: 0, buttons: 1, isPrimary: true, pointerType: 'mouse' }
        s.dispatchEvent(new PointerEvent('pointerdown', o))
        s.dispatchEvent(new PointerEvent('pointerup', { ...o, buttons: 0 }))
      }, frac)
      await sleep(80)
      const landed = await this.frameNow()
      this.clickBias = (this.clickBias ?? 0) + (f - landed) * 0.9
      now = landed
    }
    await this.pause()
    for (let k = 0; k < 60 && now !== f; k++) {
      await page.keyboard.press(now < f ? '.' : ',')
      now = await this.frameNow()
    }
    if (now !== f) throw new Error(`could not reach film frame ${f} (at ${now})`)
    // Two animation frames and a beat for the frame to draw (pose, first-person rig).
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    await sleep(180)
  }

  /** Resizes the view (the search renders small; the samples at 1920x1080), same 16:9 frame. */
  async setSize(w, h) {
    // In the app the view keeps its 1080p box; small search frames are scaled down after the shot.
    if (this.inApp) return
    this.size = { w, h }
    await this.page.setViewportSize({ width: w, height: h })
    await this.page.evaluate(() => window.dispatchEvent(new Event('resize')))
    await sleep(800)
  }

  async shot(path) {
    if (this.inApp) {
      const { x, y, width, height } = this.clip
      return this.page.screenshot({ clip: { x, y, width, height }, scale: 'device', path, type: 'png' })
    }
    const { w, h } = this.size ?? { w: W, h: H }
    return this.page.screenshot({ clip: { x: 0, y: 0, width: w, height: h }, path, type: 'png' })
  }

  async close() {
    if (this.page && this.storage) {
      // Through the page's preference bus when it has one, so the open view takes them back live.
      await this.page.evaluate((storage) => {
        const prefs = window.__it3dPrefs
        for (const [key, value] of Object.entries(storage)) {
          if (prefs) value === null ? prefs.reset(key) : prefs.set(key, value)
          else value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value)
        }
      }, this.storage).catch(() => {})
    }
    if (this.browser && this.restore) {
      // In the app: its settings, window size, knobs and page back as they were; only disconnect.
      // The page is navigated only when the run left it elsewhere than it found it.
      const { url } = this.restore
      await this.page.evaluate(() => { delete window.__it3dPerfToggles }).catch(() => {})
      await clearEmulation()
      if (url && this.page.url() !== url) {
        await this.page.goto(url).catch(() => {})
        // The run's init script (`addInitScript`: knobs off) and its settings can land again on the
        // page it goes back to: on 2026-11-29 a run left Jordan's app without player outlines,
        // labels or minimap, and with two look keys stored. Put the knobs on and the app's own
        // settings back once more, on the page the app is left on.
        await this.page.evaluate((storage) => {
          window.__it3dPerfToggles = { ...(window.__it3dPerfToggles ?? {}), minimap: true, labels: true, outline: true }
          const prefs = window.__it3dPrefs
          for (const [key, value] of Object.entries(storage ?? {})) {
            if (prefs) value === null ? prefs.reset(key) : prefs.set(key, value)
            else value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value)
          }
        }, this.storage ?? null).catch(() => {})
      }
      await this.browser.close().catch(() => {})
      // Playwright's viewport outlives its connection on the app's WebView2: cleared once more after.
      await clearEmulation()
      if (this.restoreFile && existsSync(this.restoreFile)) unlinkSync(this.restoreFile)
      return
    }
    await this.context?.close().catch(() => {})
  }
}

// ---------------------------------------------------------------------------------------------
// Alignment

/**
 * The alignment features of a 320x180 gray frame, the weapon and HUD masked out: the frame's
 * gray levels rank-normalized at 32x18 (the layout of bright and dark, whatever the exposure) and
 * its edges at 80x45. Measured on the Solitude footage (whose game clock gives the answer), both
 * peak at the true offset once the score covers most of the video; the 240x135 edge map alone,
 * on three probes, picked a partial overlap 20 s off.
 */
const AW = 320
const AH = 180
const ALIGN_MASK = [[0, 0.72, 0.24, 1], [0.38, 0.33, 1, 1], [0.3, 0, 0.7, 0.1], [0.75, 0, 1, 0.12]]

function downAvg(g, w, h) {
  const o = new Float32Array(w * h)
  const sx = AW / w
  const sy = AH / h
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0
      let n = 0
      for (let yy = Math.floor(y * sy); yy < Math.floor((y + 1) * sy); yy++) for (let xx = Math.floor(x * sx); xx < Math.floor((x + 1) * sx); xx++) { s += g[yy * AW + xx]; n++ }
      o[y * w + x] = s / n
    }
  }
  return o
}
function boxBlur(a, w, h) {
  const t = new Float32Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0
      let n = 0
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const yy = y + dy; const xx = x + dx; if (yy >= 0 && yy < h && xx >= 0 && xx < w) { s += a[yy * w + xx]; n++ } }
      t[y * w + x] = s / n
    }
  }
  return t
}
function sobelOf(a, w, h) {
  const e = new Float32Array(w * h)
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = (yy, xx) => a[yy * w + xx]
      const gx = p(y - 1, x + 1) + 2 * p(y, x + 1) + p(y + 1, x + 1) - p(y - 1, x - 1) - 2 * p(y, x - 1) - p(y + 1, x - 1)
      const gy = p(y + 1, x - 1) + 2 * p(y + 1, x) + p(y + 1, x + 1) - p(y - 1, x - 1) - 2 * p(y - 1, x) - p(y - 1, x + 1)
      e[y * w + x] = Math.hypot(gx, gy)
    }
  }
  return e
}
function maskOut(a, w, h) {
  const o = a.slice()
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (ALIGN_MASK.some(([x0, y0, x1, y1]) => x / w >= x0 && x / w < x1 && y / h >= y0 && y / h < y1)) o[y * w + x] = NaN
  return o
}
function rankNorm(a) {
  const idx = [...a.keys()].filter((i) => !Number.isNaN(a[i])).sort((i, j) => a[i] - a[j])
  const o = new Float32Array(a.length).fill(NaN)
  idx.forEach((i, k) => { o[i] = k / idx.length })
  return o
}
/** NCC over the pixels both maps keep (NaN = masked). */
function nccMasked(a, b) {
  let ma = 0
  let mb = 0
  let n = 0
  for (let i = 0; i < a.length; i++) if (!Number.isNaN(a[i]) && !Number.isNaN(b[i])) { ma += a[i]; mb += b[i]; n++ }
  if (!n) return 0
  ma /= n
  mb /= n
  let sab = 0
  let saa = 0
  let sbb = 0
  for (let i = 0; i < a.length; i++) {
    if (Number.isNaN(a[i]) || Number.isNaN(b[i])) continue
    const da = a[i] - ma
    const db = b[i] - mb
    sab += da * db
    saa += da * da
    sbb += db * db
  }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : 0
}
function alignFeatures(gray) {
  return {
    rank: rankNorm(maskOut(boxBlur(downAvg(gray, 32, 18), 32, 18), 32, 18)),
    edge: maskOut(boxBlur(sobelOf(downAvg(gray, 80, 45), 80, 45), 80, 45), 80, 45),
  }
}
/** How alike two frames' layouts are, -1..1: the mean of the two features' correlations. */
function alikeness(a, b) {
  return (nccMasked(a.rank, b.rank) + nccMasked(a.edge, b.edge)) / 2
}

/**
 * `around`: an offset already known to about a second (the kickoff read off the footage's game
 * clock, `--clock-flip-s`): the coarse search over the whole film is skipped and the fine one
 * runs within 2.5 s of it. The coarse search is for footage whose start is unknown; on the
 * 2026-11-29 tours it cost 250 renders per map.
 */
async function align(args, r, video, doc, spans, matchStartMs, kickoffFilmMs, around = null) {
  const fi = doc.frameIntervalMs || 33
  const dur = video.durationMs
  const filmMs = doc.durationMs ?? doc.frameCount * fi
  const videoFeat = new Map()
  const vfeat = (tv) => {
    if (!videoFeat.has(tv)) videoFeat.set(tv, alignFeatures(rawPixels(args.video, AW, AH, 'gray', tv / 1000, args.range.range)))
    return videoFeat.get(tv)
  }
  const filmFeat = new Map()
  const ffeat = async (frame) => {
    if (!filmFeat.has(frame)) {
      await r.seek(frame)
      filmFeat.set(frame, alignFeatures(rawPixels(await r.shot(), AW, AH, 'gray')))
    }
    return filmFeat.get(frame)
  }
  // A game frame every video second. At function scope: coarseSearch (declared after the try)
  // reads it too, and a `const` inside the try was out of its reach (ReferenceError on every run
  // without --clock-flip-s, Lattice and Origin 2026-12-05).
  const tvs = []
  for (let tv = 0; tv <= dur - 500; tv += 1000) tvs.push(tv)
  await r.setSize(640, 360)
  try {
    const { best, runnerUp, coarse, reach } = around !== null
      ? { best: { offsetMs: around, score: NaN, pairs: 0 }, runnerUp: null, coarse: [], reach: 2500 }
      : { ...(await coarseSearch()), reach: 700 }
    // Fine: 0.1 s steps within `reach` of it, on six game frames spread over the overlap, each
    // against the exact film frame.
    const overlap = tvs.filter((tv) => spans.some(([a, b]) => (tv + best.offsetMs) / fi >= a + 15 && (tv + best.offsetMs) / fi <= b - 15))
    const probes = [0.1, 0.27, 0.44, 0.61, 0.78, 0.95].map((p) => overlap[Math.min(overlap.length - 1, Math.floor(p * overlap.length))] + 500)
    let fine = { offsetMs: best.offsetMs, score: -2 }
    for (let o = best.offsetMs - reach; o <= best.offsetMs + reach; o += 100) {
      let s = 0
      for (const tv of probes) s += alikeness(vfeat(tv), await ffeat(Math.round((tv + o) / fi)))
      if (s / probes.length > fine.score) fine = { offsetMs: o, score: s / probes.length }
    }
    log(`fine: offset ${(fine.offsetMs / 1000).toFixed(2)} s, likeness ${fine.score.toFixed(3)}${around !== null ? ` (from the kickoff: ${(around / 1000).toFixed(2)} s)` : ''}`)
    const hyps = {}
    if (video.creation && Number.isFinite(matchStartMs)) {
      const origin = doc.originMs ?? 0
      hyps.creationIsEnd = video.creation - dur - matchStartMs - origin
      hyps.creationIsStart = video.creation - matchStartMs - origin
    }
    return {
      offsetMs: fine.offsetMs,
      score: +fine.score.toFixed(4),
      ...(around !== null ? { method: 'kickoff', kickoffOffsetMs: around } : {}),
      coarseScore: Number.isFinite(best.score) ? +best.score.toFixed(4) : null,
      coarsePairs: best.pairs,
      runnerUp: runnerUp ? { offsetMs: runnerUp.offsetMs, score: +runnerUp.score.toFixed(4) } : null,
      kickoffFilmMs,
      creationHypothesesMs: hyps,
      coarse: coarse.map((c) => [c.offsetMs, +c.score.toFixed(4), c.pairs]),
    }
  } finally {
    await r.setSize(W, H)
  }

  async function coarseSearch() {
    // Coarse: a render every 15 film frames over the player's life, a game frame every video
    // second; every offset on a 0.5 s grid scores the mean likeness of the pairs it puts within
    // 8 film frames of each other. Only offsets that pair most of the video count.
    const sweep = []
    for (const [a, b] of spans) for (let f = a + 15; f <= b - 15; f += 15) sweep.push(f)
    for (const f of sweep) await ffeat(f)
    const sim = new Map()
    const pairSim = (tv, f) => {
      const k = `${tv}:${f}`
      if (!sim.has(k)) sim.set(k, alikeness(vfeat(tv), filmFeat.get(f)))
      return sim.get(k)
    }
    const coarse = []
    for (let o = -Math.floor(dur / 500) * 500; o <= filmMs; o += 500) {
      let s = 0
      let n = 0
      for (const tv of tvs) {
        const target = (tv + o) / fi
        let near = sweep[0]
        for (const f of sweep) if (Math.abs(f - target) < Math.abs(near - target)) near = f
        if (Math.abs(near - target) > 8) continue
        s += pairSim(tv, near)
        n++
      }
      if (n) coarse.push({ offsetMs: o, score: s / n, pairs: n })
    }
    const maxPairs = Math.max(...coarse.map((c) => c.pairs))
    const eligible = coarse.filter((c) => c.pairs >= 0.6 * maxPairs).sort((a, b) => b.score - a.score)
    const best = eligible[0]
    const runnerUp = eligible.find((c) => Math.abs(c.offsetMs - best.offsetMs) > 2000) ?? null
    log(`coarse: offset ${(best.offsetMs / 1000).toFixed(1)} s, likeness ${best.score.toFixed(3)} over ${best.pairs} pairs (runner-up ${runnerUp ? `${(runnerUp.offsetMs / 1000).toFixed(1)} s at ${runnerUp.score.toFixed(3)}` : 'none'}; ${sweep.length} renders)`)
    return { best, runnerUp, coarse }
  }
}

async function fitFov(args, r, video, doc, offsetMs) {
  const fi = doc.frameIntervalMs || 33
  const tvs = []
  for (let tv = 500; tv < video.durationMs; tv += 4000) tvs.push(tv)
  const out = []
  for (const fov of [100, 105, 110, 115, 120]) {
    await r.load(fov)
    await r.setSize(640, 360)
    let s = 0
    let n = 0
    for (const tv of tvs) {
      const f = (tv + offsetMs) / fi
      if (!r.alive(f)) continue
      await r.seek(f)
      s += alikeness(alignFeatures(rawPixels(args.video, AW, AH, 'gray', tv / 1000, args.range.range)), alignFeatures(rawPixels(await r.shot(), AW, AH, 'gray')))
      n++
    }
    out.push({ fov, score: +(s / n).toFixed(4), frames: n })
    log(`fov ${fov}: likeness ${(s / n).toFixed(3)} over ${n} frames`)
  }
  await r.load(args.fov)
  await r.setSize(W, H)
  return out
}

// ---------------------------------------------------------------------------------------------
// Report

const stops = (a, b) => Math.log2(Math.max(b, 1e-5) / Math.max(a, 1e-5))
const hueDelta = (a, b) => ((((b - a) % 360) + 540) % 360) - 180

function mean(list, pick) {
  const v = list.map(pick).filter((x) => Number.isFinite(x))
  return v.length ? v.reduce((s, x) => s + x, 0) / v.length : NaN
}

/** Averages per-frame metrics (luminance-like values averaged linearly, hue circularly). */
function aggregate(frames) {
  const pick = (path) => (f) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), f)
  const circ = (path) => {
    let x = 0
    let y = 0
    for (const f of frames) {
      const h = pick(path)(f)
      if (!Number.isFinite(h)) continue
      x += Math.cos((h * Math.PI) / 180)
      y += Math.sin((h * Math.PI) / 180)
    }
    return +((((Math.atan2(y, x) * 180) / Math.PI) + 360) % 360).toFixed(1)
  }
  const grp = (p) => ({
    luminance: +mean(frames, pick(`${p}.luminance`)).toFixed(5),
    linearRGB: [0, 1, 2].map((i) => +mean(frames, (f) => pick(`${p}.linearRGB`)(f)?.[i]).toFixed(5)),
    saturation: +mean(frames, pick(`${p}.saturation`)).toFixed(4),
    hue: circ(`${p}.hue`),
  })
  return {
    linearRGB: [0, 1, 2].map((i) => +mean(frames, (f) => f.linearRGB[i]).toFixed(5)),
    luminance: Object.fromEntries(['mean', 'p5', 'p50', 'p95'].map((k) => [k, +mean(frames, (f) => f.luminance[k]).toFixed(5)])),
    saturation: +mean(frames, (f) => f.saturation).toFixed(4),
    hue: circ('hue'),
    sunlit: grp('sunlit'),
    shadow: grp('shadow'),
    bands: { top: grp('bands.top'), middle: grp('bands.middle'), bottom: grp('bands.bottom') },
  }
}

/** The deltas (I08 relative to the game) worth naming, largest first, each in a readable unit. */
function deltas(game, i08) {
  const out = []
  const lum = (label, a, b) => out.push({ label, game: a, i08: b, delta: `${stops(a, b) >= 0 ? '+' : ''}${stops(a, b).toFixed(2)} stops`, weight: Math.abs(stops(a, b)) / 0.5 })
  const sat = (label, a, b) => out.push({ label, game: a, i08: b, delta: `${b - a >= 0 ? '+' : ''}${(b - a).toFixed(3)}`, weight: Math.abs(b - a) / 0.08 })
  const hue = (label, a, b, s) => out.push({ label, game: a, i08: b, delta: `${hueDelta(a, b) >= 0 ? '+' : ''}${hueDelta(a, b).toFixed(0)} deg`, weight: (Math.abs(hueDelta(a, b)) / 25) * Math.min(1, s / 0.15) })
  const tint = (label, a, b) => {
    const ra = Math.log2(a[2] / a[0])
    const rb = Math.log2(b[2] / b[0])
    out.push({ label, game: a, i08: b, delta: `blue/red ${rb - ra >= 0 ? '+' : ''}${(rb - ra).toFixed(2)} stops (I08 ${rb - ra >= 0 ? 'cooler' : 'warmer'})`, weight: Math.abs(rb - ra) / 0.3 })
  }
  lum('frame luminance (mean)', game.luminance.mean, i08.luminance.mean)
  lum('frame luminance p5 (shadows)', game.luminance.p5, i08.luminance.p5)
  lum('frame luminance p50', game.luminance.p50, i08.luminance.p50)
  lum('frame luminance p95 (highlights)', game.luminance.p95, i08.luminance.p95)
  sat('frame saturation', game.saturation, i08.saturation)
  tint('frame tint', game.linearRGB, i08.linearRGB)
  for (const k of ['sunlit', 'shadow']) {
    lum(`${k} luminance`, game[k].luminance, i08[k].luminance)
    sat(`${k} saturation`, game[k].saturation, i08[k].saturation)
    hue(`${k} hue`, game[k].hue, i08[k].hue, Math.max(game[k].saturation, i08[k].saturation))
    tint(`${k} tint`, game[k].linearRGB, i08[k].linearRGB)
  }
  for (const k of ['top', 'middle', 'bottom']) {
    const g = game.bands[k]
    const i = i08.bands[k]
    lum(`${k} band luminance`, g.luminance, i.luminance)
    sat(`${k} band saturation`, g.saturation, i.saturation)
    hue(`${k} band hue`, g.hue, i.hue, Math.max(g.saturation, i.saturation))
    tint(`${k} band tint`, g.linearRGB, i.linearRGB)
  }
  return out.sort((a, b) => b.weight - a.weight)
}

const fmt = (v) => (Array.isArray(v) ? `(${v.map((x) => x.toFixed(3)).join(', ')})` : typeof v === 'number' ? (Math.abs(v) < 1 ? v.toFixed(4) : v.toFixed(1)) : String(v))

function writeReport(args, ctx) {
  const { match, alignment, fovFit, frames, agg, prev } = ctx
  const ds = deltas(agg.game, agg.i08)
  const prevDs = prev ? new Map(deltas(prev.game, prev.i08).map((d) => [d.label, d])) : null
  const L = []
  L.push(`# ${args.name}: game footage vs Hindsight`)
  L.push('')
  L.push(`- Video: \`${resolve(args.video)}\``)
  L.push(`- Video range: ${args.range.range} (${rangeDescription(args.range)})`)
  L.push(`- Match: ${match.id} (${match.map || 'map ?'}), player ${ctx.player}`)
  L.push(`- Renderer: ${ctx.how}; FOV ${args.fov}; HUD mask ${args.mask ? 'on' : 'off'}`)
  L.push(`- Look: ${args.look} (keys ${Object.entries(lookKeys(args.look)).map(([k, v]) => `${k}=${v ?? 'default'}`).join(', ')})`)
  L.push('- Texture quality: high')
  L.push(`- Viewport: ${ctx.viewport.width}x${ctx.viewport.height} @ ${ctx.viewport.dpr}`)
  L.push(`- Texture wait: ${ctx.textureWait.seconds} s (${ctx.textureWait.status})`)
  const how = alignment.method === 'kickoff'
    ? `likeness ${alignment.score}; refined from the kickoff read off the footage, ${alignment.kickoffOffsetMs} ms`
    : `likeness ${alignment.score}; coarse ${alignment.coarseScore} over ${alignment.coarsePairs} video seconds; runner-up ${alignment.runnerUp ? `${alignment.runnerUp.offsetMs} ms at ${alignment.runnerUp.score}` : 'none'}`
  L.push(`- Alignment: film ms = video ms + ${alignment.offsetMs} (${how})${Number.isFinite(alignment.kickoffFilmMs) ? `; kick-off (game clock 12:00) at film ${alignment.kickoffFilmMs} ms = video ${((alignment.kickoffFilmMs - alignment.offsetMs) / 1000).toFixed(2)} s` : ''}`)
  const h = alignment.creationHypothesesMs
  if (h && Number.isFinite(h.creationIsEnd)) {
    const e = Math.abs(h.creationIsEnd - alignment.offsetMs)
    const s = Math.abs(h.creationIsStart - alignment.offsetMs)
    const verdict = Math.min(e, s) <= 3000 ? `${e < s ? 'END' : 'START'} fits` : 'neither fits within 3 s (the match start time and the mp4 clock disagree; the kick-off is the better anchor)'
    L.push(`- creation_time reading: as the recording's end it predicts ${Math.round(h.creationIsEnd)} ms (off by ${(e / 1000).toFixed(1)} s); as its start ${Math.round(h.creationIsStart)} ms (off by ${(s / 1000).toFixed(1)} s): ${verdict}`)
  }
  if (fovFit) L.push(`- FOV fit (likeness, higher is better): ${fovFit.map((f) => `${f.fov}: ${f.score}`).join(', ')}`)
  L.push(`- Frames: ${frames.length} (side-by-side in \`frames/\`, game left, I08 right); metrics in \`metrics.json\``)
  L.push('')
  L.push('## Biggest deltas (I08 relative to the game, map average)')
  L.push('')
  L.push(`| what | game | I08 | delta | last run${ctx.prevLook ? ` (${ctx.prevLook})` : ''} |`)
  L.push('|---|---|---|---|---|')
  for (const d of ds.slice(0, 12)) {
    const p = prevDs?.get(d.label)
    L.push(`| ${d.label} | ${fmt(d.game)} | ${fmt(d.i08)} | ${d.delta} | ${p ? p.delta : ''} |`)
  }
  L.push('')
  L.push('Units: luminance is linear Rec.709 relative luminance (delta in stops, log2 of I08/game); saturation is HSV saturation of the sRGB pixels; hue is the saturation-weighted circular mean, degrees; tint is log2 of blue/red in linear light. Sunlit and shadow are the top and bottom 20% luminance pixels of each frame; bands are the frame\'s thirds (top: sky, middle: walls, bottom: floor).')
  L.push('')
  L.push('## Per frame')
  L.push('')
  L.push('| # | video s | film frame | likeness | lum game | lum I08 | stops | sat game | sat I08 | sun hue game | sun hue I08 |')
  L.push('|---|---|---|---|---|---|---|---|---|---|---|')
  for (const f of frames) {
    L.push(`| ${f.index} | ${(f.videoMs / 1000).toFixed(2)} | ${f.filmFrame} | ${f.edge.toFixed(3)} | ${f.game.luminance.mean.toFixed(4)} | ${f.i08.luminance.mean.toFixed(4)} | ${stops(f.game.luminance.mean, f.i08.luminance.mean).toFixed(2)} | ${f.game.saturation.toFixed(3)} | ${f.i08.saturation.toFixed(3)} | ${f.game.sunlit?.hue ?? ''} | ${f.i08.sunlit?.hue ?? ''} |`)
  }
  L.push('')
  writeFileSync(join(args.out, 'report.md'), L.join('\n'))
}

// ---------------------------------------------------------------------------------------------

async function main() {
  const args = parseArgs(process.argv.slice(2))
  // It loads a match, in the open app or its own browser: the PC's heavy-job lock first (exit 10), before anything changes.
  await heavyGate({ name: 'footage-compare', args: [args.name], port: args.inApp ? Number(new URL(appCdp()).port) : null, dir: import.meta.dirname })
  mkdirSync(join(args.out, 'frames'), { recursive: true })
  const video = probeVideo(args.video)
  log(`video ${args.name}: ${(video.durationMs / 1000).toFixed(2)} s, ${video.width}x${video.height} @ ${video.fps.toFixed(2)}, created ${video.creation ? new Date(video.creation).toISOString() : '?'}`)
  args.range = args.videoRange === 'auto' ? detectVideoRange(args.video) : { range: args.videoRange, source: 'flag' }
  log(`video range: ${args.range.range} (${rangeDescription(args.range)})`)
  if (args.range.warning) log(`WARNING: video range detection was ambiguous (${(args.range.belowFrac * 100).toFixed(3)}% below 16, ${(args.range.aboveFrac * 100).toFixed(3)}% above 235) — defaulted to limited; pass --video-range full|limited if that is wrong`)
  const server = await startServer(args)
  log(`server: ${server.how}`)
  const r = new Renderer()
  try {
    const match = await pickMatch(server.base, args, video)
    log(`match ${match.id} (${match.map}), started ${Number.isFinite(match.startMs) ? new Date(match.startMs).toISOString() : '?'}`)
    const doc = await ensureFilm(server.base, match.id, args.timeoutS)
    await ensureMap(server.base, match.id, args.timeoutS)
    const roster = doc.roster ?? []
    let player = args.player ?? null
    if (!player) {
      const auth = await getJSON(`${server.base}/api/auth/state`).catch(() => ({}))
      player = auth.gamertag ?? roster[0]?.name
    }
    const entry = roster.find((p) => nameKey(p.name) === nameKey(player)) ?? roster[0]
    if (!entry) throw new Error('the film has no roster')
    player = entry.name
    const spans = aliveSpans(doc, entry.xuid)
    log(`player ${player} (${entry.xuid}), alive in film frames ${spans.map(([a, b]) => `${a}-${b}`).join(', ')}`)

    await r.open(server.base, match.id, player, args.fov, args.timeoutS, !!args.inApp, args.look)
    r.alive = (f) => spans.some(([a, b]) => f >= a + 15 && f <= b - 15)
    if (args.probe) {
      // Seeking and framing check: where each step lands, and what the frame looks like.
      const state = async () => r.page.evaluate(() => ({
        now: document.querySelector('[aria-label="Match time"]')?.getAttribute('aria-valuenow'),
        max: document.querySelector('[aria-label="Match time"]')?.getAttribute('aria-valuemax'),
        playing: !!document.querySelector('button[aria-label="Pause"]'),
        focus: document.activeElement?.tagName,
      }))
      log(`probe: after open ${JSON.stringify(await state())}`)
      for (const f of [500, 1200, 2000]) {
        try { await r.seek(f) } catch (e) { log(`probe: seek ${f}: ${e.message}`) }
        log(`probe: seek ${f} -> ${JSON.stringify(await state())}`)
        await r.shot(join(args.out, `probe-${f}.png`))
      }
      return 0
    }
    if (args.sweep) {
      // Every 15th film frame over the player's life, and every video second, as 320x180 gray.
      const dir = join(args.out, 'sweep')
      mkdirSync(dir, { recursive: true })
      for (const [a, b] of spans) {
        for (let f = a + 15; f <= b - 15; f += 15) {
          await r.seek(f)
          writeFileSync(join(dir, `film-${f}.gray`), rawPixels(await r.shot(), 320, 180, 'gray'))
        }
      }
      for (let tv = 0; tv <= video.durationMs - 500; tv += 1000) writeFileSync(join(dir, `video-${tv}.gray`), rawPixels(args.video, 320, 180, 'gray', tv / 1000, args.range.range))
      log(`sweep written to ${dir}`)
      return 0
    }
    const alignFile = join(args.out, 'alignment.json')
    // The video's alignment is the video's, wherever a run writes: a run into another folder (a
    // quick --samples pass, --look all) takes the one kept beside the video's default report,
    // instead of searching again (hundreds of renders, 2026-11-29).
    const sharedAlign = join(defaultOutOf(args.video), 'alignment.json')
    const kept = [alignFile, sharedAlign].find((f) => existsSync(f))
    let alignment = !args.realign && kept ? JSON.parse(readFileSync(kept, 'utf8')) : null
    if (alignment && alignment.matchId !== match.id) alignment = null
    // A kickoff given now that the kept alignment did not use: searched again from it.
    if (alignment && args.clockFlipS !== undefined && alignment.method !== 'kickoff') alignment = null
    if (!alignment) {
      log('aligning the video to the film')
      // The kick-off on the film's axis (the header's t0_ms on the match axis, less the film's
      // origin): reported next to the offset, a footage clock reading of 12:00 sits there.
      const ctx = await getJSON(`${server.base}/api/matches/${match.id}/context`, 120_000).catch(() => null)
      const t0 = Number(JSON.stringify(ctx ?? {}).match(/"t0_ms":\s*(\d+)/)?.[1])
      const kickoffFilmMs = Number.isFinite(t0) ? t0 - (doc.originMs ?? 0) : null
      let around = null
      if (args.clockFlipS !== undefined) {
        if (kickoffFilmMs === null) throw new Error('--clock-flip-s: the match context has no kickoff (t0_ms) to pair it with')
        // The clock first reads 11:59 at the kickoff or one second after it (floor or ceiling
        // display, not known): the search starts halfway and its 2.5 s reach covers both, and the
        // film's kickoff sitting up to 2 s off the footage clock's (Streets, 2026-11-29: the offset
        // found was 1.2 s past the kickoff's, and I08's own HUD clock read 2 s ahead of the game's).
        around = Math.round(kickoffFilmMs - (args.clockFlipS - 0.5) * 1000)
      }
      alignment = { matchId: match.id, ...(await align(args, r, video, doc, spans, match.startMs, kickoffFilmMs, around)) }
      writeFileSync(alignFile, JSON.stringify(alignment, null, 1))
    } else log(`alignment kept from ${alignFile}: offset ${alignment.offsetMs} ms (--realign to search again)`)
    const fovFit = args.fitFov ? await fitFov(args, r, video, doc, alignment.offsetMs) : alignment.fovFit ?? null
    if (args.fitFov) {
      alignment.fovFit = fovFit
      writeFileSync(alignFile, JSON.stringify(alignment, null, 1))
    }

    // Samples: evenly over the part of the video where the player is alive in the film.
    const fi = doc.frameIntervalMs || 33
    const usable = []
    for (let tv = 0; tv <= video.durationMs; tv += 100) {
      const f = (tv + alignment.offsetMs) / fi
      if (spans.some(([a, b]) => f >= a + 15 && f <= b - 15)) usable.push(tv)
    }
    if (!usable.length) throw new Error('the aligned video never overlaps the player alive in the film')
    // `--per-second`: that many samples per second of the usable video (the 0.1 s grid's span).
    const samples = args.perSecond ? Math.max(1, Math.round((usable.length / 10) * args.perSecond)) : args.samples
    // `--times`: exactly these video seconds (on the 0.1 s grid), each one the player is alive for.
    const picks = args.times
      ? args.times.map((s) => Math.round(s * 10) * 100).filter((tv) => {
        if (usable.includes(tv)) return true
        log(`--times ${tv / 1000} s skipped: the player is not alive in the film there`)
        return false
      })
      : Array.from({ length: samples }, (_, k) => usable[Math.floor(((k + 0.5) / samples) * usable.length)])
    if (!picks.length) throw new Error('no --times second is usable')
    const digits = Math.max(2, String(picks.length).length)
    const frames = []
    // The ffmpeg work of a sample (the game frame, the side-by-side, the metrics) runs while the
    // next ones render: the page is the one serial resource. At most `inFlight` at once.
    const inFlight = 3
    const pending = new Set()
    const post = async (k, film, videoMs, shot) => {
      const stem = join(args.out, 'frames', `${String(k + 1).padStart(digits, '0')}`)
      writeFileSync(`${stem}-i08.png`, shot)
      await ffmpegAsync(['-y', '-ss', (videoMs / 1000).toFixed(3), '-i', args.video, '-frames:v', '1', '-vf', gameScale(W, H, args.range.range, ''), `${stem}-game.png`])
      const [side, gGray, iGray, gRgb, iRgb] = await Promise.all([
        ffmpegAsync(['-y', '-i', `${stem}-game.png`, '-i', `${stem}-i08.png`, '-filter_complex', `[1:v]scale=${W}:${H}[b];[0:v][b]hstack=inputs=2`, `${stem}-side.png`]),
        rawPixelsAsync(`${stem}-game.png`, AW, AH, 'gray'),
        rawPixelsAsync(shot, AW, AH, 'gray'),
        rawPixelsAsync(`${stem}-game.png`, MW, MH, 'rgb24'),
        rawPixelsAsync(shot, MW, MH, 'rgb24'),
      ])
      void side
      const edge = alikeness(alignFeatures(gGray), alignFeatures(iGray))
      frames.push({ index: k + 1, videoMs, filmFrame: film, edge, game: metricsOf(gRgb, args.mask), i08: metricsOf(iRgb, args.mask) })
      log(`frame ${k + 1}/${picks.length}: video ${(videoMs / 1000).toFixed(2)} s, film frame ${film}, likeness ${edge.toFixed(3)}`)
    }
    const started = Date.now()
    for (const [k, tv] of picks.entries()) {
      const film = Math.round((tv + alignment.offsetMs) / fi)
      // The video frame shown at the film frame's time (the film is 30 Hz, the video 60).
      const videoMs = film * fi - alignment.offsetMs
      await r.seek(film)
      const shot = await r.shot()
      const task = post(k, film, videoMs, shot).finally(() => pending.delete(task))
      pending.add(task)
      if (pending.size >= inFlight) await Promise.race(pending)
    }
    await Promise.all(pending)
    frames.sort((a, b) => a.index - b.index)
    log(`${frames.length} samples in ${((Date.now() - started) / 1000).toFixed(0)} s`)
    const agg = { game: aggregate(frames.map((f) => f.game)), i08: aggregate(frames.map((f) => f.i08)) }
    r.viewport = await r.page.evaluate(() => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio }))
    const metricsFile = join(args.out, 'metrics.json')
    let prev = null
    let prevLook = null
    const otherLook = args.look === 'all' ? 'default' : 'all'
    const sibling = args.look === 'all' ? join(dirname(resolve(args.out)), 'metrics.json') : join(args.out, 'all', 'metrics.json')
    for (const [file, look] of [[sibling, otherLook], [metricsFile, args.look]]) {
      if (!existsSync(file)) continue
      const last = JSON.parse(readFileSync(file, 'utf8'))
      if ((last.look ?? 'default') === look && last.alignment?.offsetMs === alignment.offsetMs && last.fov === args.fov) {
        prev = last.map
        prevLook = look
        break
      }
    }
    if (existsSync(metricsFile)) renameSync(metricsFile, join(args.out, 'metrics.prev.json'))
    writeFileSync(metricsFile, JSON.stringify({ video: resolve(args.video), match, player, fov: args.fov, mask: args.mask ? MASK_RECTS : null, alignment: { offsetMs: alignment.offsetMs, score: alignment.score }, renderer: server.how, look: args.look, lookKeys: lookKeys(args.look), textureQuality: 'high', viewport: r.viewport, textureWait: r.textureWait, map: agg, frames }, null, 1))
    writeReport(args, { match, alignment, fovFit, frames, agg, prev, prevLook, player, how: server.how, viewport: r.viewport, textureWait: r.textureWait })
    log(`report: ${join(args.out, 'report.md')}`)
    return 0
  } finally {
    await r.close()
    server.stop()
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    log(`FAIL: ${err?.stack ?? err}`)
    process.exit(1)
  },
)
