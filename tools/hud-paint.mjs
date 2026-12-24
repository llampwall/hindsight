// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * hud-paint.mjs — the HUD painter offline: one command paints a first-person HUD screen (a weapon's
 * hip reticle, its scope screen, the weapon corner) at a given state to PNG files, with no app, no
 * browser and no GPU. It runs the page's REAL painter modules from web/src (loaded through Vite's
 * own TypeScript transform, never a copy) on a real 2D canvas in node (@napi-rs/canvas, Skia, the
 * engine Chromium's canvas uses), so a builder sees what `paintReticleScreen` and the corner painter
 * draw in seconds. docs/hud-paint.md has the why, the build-machine command line and what this
 * does not prove (it is the painter's output, not the app's frame).
 *
 *   node tools/hud-paint.mjs --help
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const webDir = join(repo, 'web')
const DEFAULT_HUD_SET = join(webDir, 'test-output', 'hud-set')
const DEFAULT_OUT_DIR = join(webDir, 'test-output', 'hud-paint')
const SAMPLE_LAYOUT = join(webDir, 'src', 'features', 'match-replay', 'model', 'weaponCornerLayout.sample.json')
const ICON_TAGS = join(repo, 'internal', 'refdata', 'data', 'weapon_icons_tags.json')
/** The look crop of the corner at 1080p (the crop the app looks and the game references use). */
const CORNER_LOOK_CROP = [1400, 840, 520, 240]

// The painter's light layer is a float16 canvas (`reticleScreens.layerOf`); reading it back needs
// Float16Array, which node 22 has only behind a V8 flag. Rerun under it when missing.
if (typeof Float16Array === 'undefined' && !process.execArgv.includes('--js-float16array')) {
  const r = spawnSync(process.execPath, ['--js-float16array', ...process.execArgv, fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit', windowsHide: true })
  process.exit(r.status ?? 2)
}

// ---- the state each screen takes: one table, read by the parser and printed by --help ------------

/** The hip reticle and scope inputs (`aimHud.gameReticleAt`, `aimHud.gameScopeAt`, `reticleScreens.ReticleMoment`). */
const RETICLE_STATE = [
  ['bloom', 'number 0..1', 0, "barrel error fraction (gameReticleAt `error` -> reticleCones bloom cone, ReticleMoment.bloom)"],
  ['fov', 'degrees', null, 'game field setting (fovLogic verticalFovOf -> gameReticleAt `vfovRad`); default GAME_FOV_DEFAULT'],
  ['tint', '#rrggbb', null, 'on-target ink (aimHud.inkArgb -> ReticleMoment.tint); default white'],
  ['hit', 'other|friendly|headshot', null, 'hit tick kind (ReticleMoment.hit.kind)'],
  ['hitAge', 'ms', 0, 'hit tick age (ReticleMoment.hit.ageMs)'],
  ['kill', 'ms', null, 'kill marker age (ReticleMoment.kill.ageMs)'],
  ['sprint', '0|1', null, 'sprinting (ReticleMoment.sprint.on)'],
  ['sprintAge', 'ms', 10000, 'time in that sprint state (ReticleMoment.sprint.ageMs)'],
  ['alt', '0|1', null, 'alternate mode (ReticleMoment.alt.on)'],
  ['altAge', 'ms', 10000, 'time in that mode (ReticleMoment.alt.ageMs)'],
  ['canShoot', '0|1', null, 'the weapon can fire (ReticleMoment.canShoot.on: 0 while reloading or venting)'],
  ['canShootAge', 'ms', 10000, 'time in that state (ReticleMoment.canShoot.ageMs)'],
  ['drawn', 'ms', null, 'time since the weapon came into hand (ReticleMoment.drawn.ageMs: the intro animation)'],
  ['outline', 'thickness/100', null, 'Reticle Outline thickness (ReticleMoment.outline.thickness)'],
  ['outlineOpacity', 'opacity/100', 1, 'Reticle Outline opacity (ReticleMoment.outline.opacity)'],
  ['level', '0|1|2', 0, 'scope level: >0 also paints the sight screen (Zoom3d.shownLevel -> gameScopeAt)'],
  ['amount', 'number 0..1', 1, 'zoom-in transition (Zoom3d.amount, ReticleMoment.sight.amount)'],
  ['mag', 'rounds', null, 'rounds in the magazine for the scope counter (gameScopeAt `mag`); default full'],
  ['opacity', '0..200', 200, 'HUD Opacity setting (hudOpacity: hudOpacityAlpha gain, hudOpacityContext)'],
]

/** The weapon corner inputs (`weaponCornerState.CornerHudReading` and `CornerStateInputs`). */
const CORNER_STATE = [
  ['held', 'weapon key|sprite #|none', null, 'weapon in hand (CornerHudReading.weaponId -> CornerStateInputs.spriteOf)'],
  ['stowed', 'weapon key|sprite #|none', null, 'stowed weapon (CornerHudReading.away)'],
  ['heldSlot', '0|1|2', null, 'film emplacement of the weapon in hand (CornerHudReading.heldSlot; 2 = objective)'],
  ['stowedSlot', '0|1', null, 'film emplacement of the stowed weapon (CornerHudReading.away.weaponSlot)'],
  ['mag', 'rounds', null, 'magazine count (CornerHudReading.ammo.mag)'],
  ['res', 'rounds|none', null, 'reserve count (CornerHudReading.ammo.res)'],
  ['pct', 'percent', null, 'battery percent instead of rounds (CornerHudReading.ammo.pct)'],
  ['grenade', 'Frag|Plasma|Spike|Dynamo', 'Frag', 'grenade type (CornerHudReading.grenade.name)'],
  ['grenades', 'count', 0, 'grenade count (CornerHudReading.grenade.count; 0 = empty slot)'],
  ['equipment', 'atlas frame|none', null, 'equipment glyph frame on c6b7ad41 (CornerStateInputs.equipmentSprite; none = empty slot)'],
  ['uses', 'count', null, 'equipment uses (CornerHudReading.equipment.uses)'],
  ['nameTag', 'text', null, 'name tag text (CornerHudReading.nameTag)'],
  ['opacity', '0..200', 200, 'HUD Opacity setting (CornerStateInputs.hudOpacity; hudOpacityAlpha is the slot gain)'],
]

/** The two look moments the corner was judged at (docs/hud-paint.md). */
const CORNER_PRESETS = {
  A: { held: 'hinf_vk78_commando', stowed: 'hinf_ma40_ar', mag: '20', res: '40', grenade: 'Frag', grenades: '1', equipment: '4', uses: '3' },
  B: { held: 'hinf_br75', stowed: 'hinf_ma40_ar', mag: '33', res: '108', grenade: 'Frag', grenades: '2', equipment: 'none' },
}

const HELP = `node tools/hud-paint.mjs — paint a first-person HUD screen offline to PNG (docs/hud-paint.md)

What to paint (one of):
  --screen <weapon key>      the weapon's hip reticle (hinf_br75, hinf_shock_rifle, ...) at rest;
                             with --state level=1 its scope screen too
  --corner                   the weapon corner (CUI screen ecab1ddc)
  --list                     list the weapon keys of the HUD set and exit

State:
  --state k=v,...            reticle and scope inputs:
${RETICLE_STATE.map(([k, t, d, w]) => `      ${(k + '=' + t).padEnd(34)} ${w}${d !== null ? ` [${d}]` : ''}`).join('\n')}
  --corner-state <A|B>[,k=v,...]   corner inputs on a preset (default A):
${CORNER_STATE.map(([k, t, d, w]) => `      ${(k + '=' + t).padEnd(34)} ${w}${d !== null ? ` [${d}]` : ''}`).join('\n')}
      A = ${JSON.stringify(CORNER_PRESETS.A)}
      B = ${JSON.stringify(CORNER_PRESETS.B)}

Size and look:
  --at <1080p|1440p|4k|N>    the view height the app would paint at [1080p]
  --scale <px per unit>      pixels per HUD canvas unit (overrides --at; the canvas is 3840 x 2160)
  --warped                   corner only: bent through the game's HUD warp (the app's exact CPU warp)
                             onto the view, cropped to the look crop 520x240 at (1400,840) of 1920x1080
  --crop x,y,w,h             crop of the view (reticle default: 160x160 around the center)
  --bg <#rrggbb|checker|file.jpg>  backdrop for the composite [#202020]
  --zoom <n>                 nearest-neighbour enlargement of every written PNG [1]
  --out <file.png>           the composite [web/test-output/hud-paint/<screen>.png]
  --layers                   also write <out>-cover.png (the covering layer), <out>-light.png (the
                             additive light, sRGB-encoded premultiplied as the 3D pass takes it)
  --widgets                  print every primitive drawn, in draw order

Compare:
  --compare <game crop.jpg>  write <out>-compare.png: the game crop left, ours right (over the crop when
                             --bg is that file, else over the --bg colour)
  --offset x,y               shift ours over the backdrop by whole pixels
  --region name=x,y,w,h      (repeatable) print the mean sRGB of game and ours in that box

Data:
  --hud-set <dir>            a HUD set folder (reticle-screens.json, its PNGs, the HUD fonts)
                             [web/test-output/hud-set, else the committed corner sample record only:
                             image quads then draw as labelled outline boxes, marked NO ATLAS]

Write a HUD set and paint on a build machine that has the game files (commit first), fetch the PNGs
back and read them (<run-on-build-machine> is whatever runs a committed branch there, npm ci in web/,
and fetches files back; docs/hud-paint.md):
  <run-on-build-machine> <branch> --fetch web/test-output/hud-paint/corner-A-warped.png ^
    cmd /d /c "go test -tags gamefiles ./internal/weaponicons -run TestHudSetForPaint -count=1 && ^
    node tools/hud-paint.mjs --corner --corner-state A --warped --layers --widgets --out web/test-output/hud-paint/corner-A-warped.png"
The HUD set stays in web/test-output/hud-set: later paints on that machine skip the go test.
`

// ---- arguments ------------------------------------------------------------------------------------

function parseArgs(argv) {
  const o = { regions: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const val = () => { const v = argv[++i]; if (v === undefined) fail(`${a} needs a value`); return v }
    switch (a) {
      case '--help': case '-h': o.help = true; break
      case '--screen': o.screen = val(); break
      case '--corner': o.corner = true; break
      case '--list': o.list = true; break
      case '--state': o.state = val(); break
      case '--corner-state': o.cornerState = val(); break
      case '--at': o.at = val(); break
      case '--scale': o.scale = Number(val()); break
      case '--warped': o.warped = true; break
      case '--crop': o.crop = nums(val(), 4, a); break
      case '--bg': o.bg = val(); break
      case '--zoom': o.zoom = Math.max(1, Math.round(Number(val()))); break
      case '--out': o.out = val(); break
      case '--layers': o.layers = true; break
      case '--widgets': o.widgets = true; break
      case '--compare': o.compare = val(); break
      case '--offset': o.offset = nums(val(), 2, a); break
      case '--region': { const v = val(); const eq = v.indexOf('='); if (eq < 1) fail(`--region wants name=x,y,w,h: ${v}`); o.regions.push({ name: v.slice(0, eq), box: nums(v.slice(eq + 1), 4, a) }); break }
      case '--hud-set': o.hudSet = val(); break
      default: fail(`unknown argument ${a} (--help lists them)`)
    }
  }
  return o
}

function nums(s, n, what) {
  const v = s.split(',').map(Number)
  if (v.length !== n || v.some((x) => !Number.isFinite(x))) fail(`${what} wants ${n} numbers: ${s}`)
  return v
}

function fail(msg) {
  console.error(`hud-paint: ${msg}`)
  process.exit(2)
}

function kv(s) {
  const out = {}
  for (const part of (s ?? '').split(',').map((p) => p.trim()).filter(Boolean)) {
    const eq = part.indexOf('=')
    if (eq < 1) fail(`state wants k=v: ${part}`)
    out[part.slice(0, eq)] = part.slice(eq + 1)
  }
  return out
}

function checkKeys(given, table, what) {
  const known = new Set(table.map(([k]) => k))
  for (const k of Object.keys(given)) if (!known.has(k)) fail(`${what}: unknown key ${k} (known: ${[...known].join(', ')})`)
}

function viewHeight(at) {
  if (!at) return 1080
  const m = /^(\d+)p?$/i.exec(at)
  if (m) return Number(m[1])
  if (/^4k$/i.test(at)) return 2160
  fail(`--at wants 1080p, 1440p, 4k or a height: ${at}`)
}

// ---- main -----------------------------------------------------------------------------------------

const args = parseArgs(process.argv.slice(2))
if (args.help || (!args.screen && !args.corner && !args.list)) {
  process.stdout.write(HELP)
  process.exit(args.help ? 0 : 2)
}

const req = createRequire(join(webDir, 'package.json'))
let canvasLib
try { canvasLib = req('@napi-rs/canvas') } catch { fail('web/node_modules has no @napi-rs/canvas: run npm ci in web/') }
const { createCanvas, loadImage, GlobalFonts, DOMMatrix, ImageData } = canvasLib

// The page globals the painter modules reach for: canvases from document.createElement, DOMMatrix, ImageData.
globalThis.DOMMatrix ??= DOMMatrix
globalThis.ImageData ??= ImageData
globalThis.document ??= { createElement: (tag) => { if (tag !== 'canvas') throw new Error(`hud-paint: document.createElement(${tag}) is not offered`); return createCanvas(1, 1) } }

const vite = await import(pathToFileURL(req.resolve('vite')).href)
const server = await vite.createServer({
  configFile: false,
  root: webDir,
  logLevel: 'error',
  appType: 'custom',
  resolve: { alias: { '@': join(webDir, 'src') } },
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
})
const mod = (p) => server.ssrLoadModule(`/src/features/match-replay/${p}`)

let code = 0
try {
  code = await run()
} finally {
  await server.close()
}
process.exit(code)

async function run() {
  const rs = await mod('model/reticleScreens.ts')
  const aim = await mod('model/aimHud.ts')
  const hudWarp = await mod('model/hudWarp.ts')
  const opacity = await mod('model/hudOpacity.ts')
  const fonts = await mod('ui/hudFonts.ts')
  const fov = await mod('model/fovLogic.ts')

  // ---- the data: a HUD set, else the committed corner sample (records only, no art) ----
  const setDir = args.hudSet ? resolve(args.hudSet) : existsSync(join(DEFAULT_HUD_SET, 'reticle-screens.json')) ? DEFAULT_HUD_SET : null
  let served
  const images = new Map()
  let noAtlas = false
  if (setDir) {
    const file = join(setDir, 'reticle-screens.json')
    if (!existsSync(file)) fail(`${file} does not exist (write one: go test -tags gamefiles ./internal/weaponicons -run TestHudSetForPaint -count=1)`)
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    served = rs.parseReticleScreens(raw)
    if (!served) fail(`${file} is not a reticle screens file`)
    if ((raw.version ?? 0) !== rs.RETICLE_SCREENS_VERSION) console.warn(`hud-paint: the HUD set is format ${raw.version ?? 0}, this checkout draws ${rs.RETICLE_SCREENS_VERSION}: rebuild it`)
    rs.setReticleScreens(served)
    const bitmaps = Object.entries(served.bitmaps ?? {}).filter(([, f]) => /^[\w.-]+\.png$/.test(f))
    await Promise.all(bitmaps.map(async ([id, f]) => {
      const p = join(setDir, f)
      if (existsSync(p)) images.set(id, await loadImage(readFileSync(p)))
    }))
    let nf = 0
    for (const face of fonts.HUD_FONT_FACES) {
      const p = join(setDir, face.file)
      if (existsSync(p) && GlobalFonts.registerFromPath(p, face.family)) nf++
    }
    console.log(`HUD set ${setDir}: format ${raw.version ?? 0}, ${Object.keys(served.weapons).length} weapons, ${images.size} of ${bitmaps.length} bitmaps, ${nf} fonts${served.layout ? ', corner record' : ''}${served.warps ? ', warps' : ''}`)
  } else {
    if (args.screen || args.list) fail('a reticle needs a HUD set (--hud-set <dir>, or write web/test-output/hud-set with TestHudSetForPaint); without one only --corner paints, from the sample record')
    const sample = JSON.parse(readFileSync(SAMPLE_LAYOUT, 'utf8'))
    const empty = { nodes: [], binds: [], exprs: [], anims: [], states: [] }
    served = { template: empty, weapons: {}, layout: sample.layout }
    rs.setReticleScreens(served)
    noAtlas = true
    console.log(`no HUD set: the committed sample record ${basename(SAMPLE_LAYOUT)} (no art: image quads are outline boxes, NO ATLAS)`)
  }
  const art = (key) => images.get(key) ?? null

  if (args.list) {
    for (const [key, w] of Object.entries(served.weapons).sort()) console.log(`${key.padEnd(28)} weap ${w.weap} screen ${w.screen}${w.scope ? ` scope ${w.scope}` : ''}${w.magazine ? ` magazine ${w.magazine}` : ''}`)
    return 0
  }

  const H = viewHeight(args.at)
  const W = Math.round((H * 16) / 9)
  const kView = args.scale > 0 ? args.scale : H / rs.CANVAS_H
  const bgColor = args.bg && /^#[0-9a-f]{6}$/i.test(args.bg) ? args.bg : '#202020'
  mkdirSync(DEFAULT_OUT_DIR, { recursive: true })

  /** A painted screen: its cover and light canvases (same size), the composite mode, and the widget list. */
  let painted
  if (args.corner) painted = await paintCorner({ rs, hudWarp, opacity, W, H, kView, art, noAtlas, served })
  else painted = paintReticle({ rs, aim, opacity, fov, W, H, kView, art, served })
  if (!painted) return 2

  const out = resolve(args.out ?? join(DEFAULT_OUT_DIR, `${painted.name}.png`))
  mkdirSync(dirname(out), { recursive: true })
  const stem = out.slice(0, out.length - extname(out).length)
  const { cover, light, linearCover, gain } = painted
  const w = cover.width, h = cover.height

  const bg = await backdrop(args.bg, w, h, bgColor)
  const comp = composite(bg, cover, light, linearCover, gain, args.offset ?? [0, 0])
  if (painted.annotate) painted.annotate(comp.getContext('2d'))
  const written = [writePng(out, comp)]
  if (args.layers) {
    written.push(writePng(`${stem}-cover.png`, cover))
    written.push(writePng(`${stem}-light.png`, light))
  }
  if (args.widgets) {
    console.log(`widgets, in draw order (${painted.widgets.length}; box in px of ${basename(out)} at zoom 1; rgba is the prim's color before the CUI decode):`)
    for (const line of painted.widgets) console.log(line)
    for (const line of painted.notes ?? []) console.log(line)
  }
  if (args.compare) {
    const game = await loadImage(readFileSync(resolve(args.compare)))
    const over = args.bg && resolve(args.bg) === resolve(args.compare) ? comp : composite(await backdrop(bgColor, w, h, bgColor), cover, light, linearCover, gain, args.offset ?? [0, 0])
    const gw = game.width, gh = game.height
    const side = createCanvas(gw + w + 8, Math.max(gh, h))
    const g = side.getContext('2d')
    g.fillStyle = '#000'; g.fillRect(0, 0, side.width, side.height)
    g.drawImage(game, 0, 0)
    g.drawImage(over, gw + 8, 0)
    written.push(writePng(`${stem}-compare.png`, side))
    const gameC = createCanvas(gw, gh); gameC.getContext('2d').drawImage(game, 0, 0)
    for (const r of args.regions) console.log(`region ${r.name} [${r.box.join(',')}]: game ${meanRgb(gameC, r.box)}  ours ${meanRgb(over, r.box)}`)
  } else if (args.regions.length) {
    for (const r of args.regions) console.log(`region ${r.name} [${r.box.join(',')}]: ours ${meanRgb(comp, r.box)}`)
  }
  for (const f of written) console.log(`wrote ${f}`)
  return 0
}

// ---- the reticle and scope ------------------------------------------------------------------------

function paintReticle({ rs, aim, opacity, fov, W, H, kView, art, served }) {
  const key = args.screen
  const st = kv(args.state)
  checkKeys(st, RETICLE_STATE, '--state')
  const num = (k) => (st[k] === undefined ? RETICLE_STATE.find(([n]) => n === k)[2] : Number(st[k]))
  if (!served.weapons[key]) { console.error(`hud-paint: no weapon ${key} in the HUD set (--list lists them)`); return null }
  const setting = num('opacity')
  opacity.setHudOpacitySetting(setting)
  const gain = opacity.hudOpacityAlpha(setting)
  const vfov = st.fov !== undefined ? (fov.verticalFovOf(Number(st.fov)) * Math.PI) / 180 : rs.DEFAULT_VFOV_RAD
  const hit = st.hit ? { kind: st.hit, ageMs: num('hitAge') } : null
  const kill = st.kill !== undefined ? { ageMs: Number(st.kill) } : null
  const tint = st.tint ? aim.inkArgb(st.tint) : undefined
  const outline = st.outline !== undefined ? { thickness: Number(st.outline), opacity: num('outlineOpacity') } : undefined
  const sprint = st.sprint !== undefined ? { on: st.sprint === '1', ageMs: num('sprintAge') } : undefined
  const alt = st.alt !== undefined ? { on: st.alt === '1', ageMs: num('altAge') } : undefined
  const level = num('level')
  const screen = rs.reticleScreenOf(key)
  const amount = num('amount')
  const mags = screen?.weapon.mags ?? []
  const m = mags[level - 1] ?? 1
  const zoom = { level, shownLevel: level, amount, mag: level > 0 ? 1 + (m - 1) * amount : 1, levelMag: m }
  const coneZoom = level > 0 ? aim.coneZoomAt(screen?.weapon, zoom) : aim.HIP_CONE_ZOOM
  const canShoot = st.canShoot !== undefined ? { on: st.canShoot === '1', ageMs: num('canShootAge') } : undefined
  const drawn = st.drawn !== undefined ? { ageMs: Number(st.drawn) } : undefined
  const reticle = aim.gameReticleAt(key, hit, kill, tint, outline, sprint, num('bloom'), alt, vfov, coneZoom, { canShoot, drawn })
  const scopeMag = st.mag !== undefined ? Number(st.mag) : screen?.weapon.magazine ?? null
  const scope = level > 0 ? aim.gameScopeAt(key, zoom, scopeMag) : null
  if (level > 0 && !scope) console.warn(`hud-paint: ${key} has no sight screen for level ${level}`)
  const crop = args.crop ?? (scope ? [0, 0, W, H] : [Math.round(W / 2 - 80), Math.round(H / 2 - 80), 160, 160])
  const [x0, y0, cw, ch] = crop
  const cx = W / 2 - x0, cy = H / 2 - y0
  const cover = createCanvas(cw, ch), light = createCanvas(cw, ch)
  const widgets = []
  // The app: the reticle on its page canvas (laid by the page at the HUD group's opacity, sRGB), its
  // light to the 3D pass at that gain; the scope in draw order, laid and lit by the 3D pass at 1.
  if (reticle) {
    rs.paintReticleScreen(cover.getContext('2d'), reticle.prims, cx, cy, kView, art, light.getContext('2d'))
    listPrims(widgets, 'reticle', reticle.prims, (x, y) => [cx + x * kView, cy + y * kView], art)
  }
  let linearCover = false, g = gain
  if (scope) {
    // Painted onto the same pair: the scope's own canvases sit over the reticle's in the app.
    rs.paintReticleScreen(cover.getContext('2d'), scope, cx, cy, kView, art, light.getContext('2d'), true)
    listPrims(widgets, 'scope', scope, (x, y) => [cx + x * kView, cy + y * kView], art)
    linearCover = true
    g = 1
  }
  const notes = [`unsupported element types: ${screen?.unsupported?.join(', ') || 'none'}`, `scale ${kView} px per canvas unit, view ${W}x${H}, crop ${crop.join(',')}, gain ${g}`]
  return { name: `${key}${level > 0 ? `-scope${level}` : ''}`, cover, light, linearCover, gain: g, widgets, notes }
}

// ---- the weapon corner ----------------------------------------------------------------------------

async function paintCorner({ rs, hudWarp, opacity, W, H, kView, art, noAtlas, served }) {
  const cs = await mod('model/weaponCornerState.ts')
  const paint = await mod('ui/weaponCornerPaint.ts')
  const layout = rs.servedCornerLayout()
  if (!layout) { console.error('hud-paint: the data has no weapon corner record (layout ecab1ddc)'); return null }
  const parts = (args.cornerState ?? 'A').split(',')
  const preset = /^[AB]$/i.test(parts[0]) ? parts.shift().toUpperCase() : 'A'
  const given = kv(parts.join(','))
  checkKeys(given, CORNER_STATE, '--corner-state')
  const s = { opacity: '200', ...CORNER_PRESETS[preset], ...given }
  const none = (v) => v === undefined || v === '' || v === 'none'
  const icons = existsSync(ICON_TAGS) ? JSON.parse(readFileSync(ICON_TAGS, 'utf8')) : {}
  const spriteOfKey = (v) => {
    if (/^\d+$/.test(v)) return Number(v)
    const weap = served.weapons[v]?.weap
    const id = weap ? `0x${String(weap).replace(/^0x/i, '').padStart(8, '0').toLowerCase()}` : null
    const icon = id ? icons[id] : null
    const m = icon ? /-(\d+)$/.exec(icon) : null
    if (!m) console.warn(`hud-paint: no sprite for ${v}${weap ? ` (weap ${weap})` : ' (not in the HUD set: give a sprite number)'}`)
    return m ? Number(m[1]) : null
  }
  const sprites = { held: none(s.held) ? null : spriteOfKey(s.held), stowed: none(s.stowed) ? null : spriteOfKey(s.stowed) }
  const reading = {
    weaponId: none(s.held) ? undefined : 'held',
    ammo: s.pct !== undefined ? { pct: Number(s.pct) } : s.mag !== undefined ? { mag: Number(s.mag), ...(none(s.res) ? {} : { res: Number(s.res) }) } : undefined,
    grenade: { rank: 0, name: s.grenade, count: Number(s.grenades ?? 0), markers: [] },
    equipment: none(s.equipment) ? null : { rank: Number(s.equipment), uses: s.uses !== undefined ? Number(s.uses) : null },
    away: none(s.stowed) ? null : { id: 'stowed', ...(s.stowedSlot !== undefined ? { weaponSlot: Number(s.stowedSlot) } : {}) },
    ...(s.heldSlot !== undefined ? { heldSlot: Number(s.heldSlot) } : {}),
    nameTag: s.nameTag ? { text: s.nameTag, opacity: 1 } : null,
  }
  const setting = Number(s.opacity)
  opacity.setHudOpacitySetting(setting)
  const inputs = { spriteOf: (id) => sprites[id] ?? null, magazineSize: null, hudOpacity: setting, equipmentSprite: (rank) => rank }
  const state = cs.weaponCornerState(reading, inputs)
  const gain = opacity.hudOpacityAlpha(setting)
  const region = paint.cornerFlatRegion(layout)
  const cArt = { images: art }
  const widgets = [], notes = []
  const order = []
  for (const layer of ['static', 'live']) {
    const p = cs.cornerPrims(layout, state, layer)
    order.push({ layer, ...p })
    for (const sk of p.skipped) notes.push(`skipped ${layer} ${sk.id} ${sk.name} (${sk.type}): ${sk.reason}`)
  }
  notes.push(`state ${preset} ${JSON.stringify(s)} -> held sprite ${sprites.held}, stowed sprite ${sprites.stowed}, slot ${state.slot}; HUD Opacity ${setting} (gain ${gain})`)
  let cover, light, map, crop
  if (args.warped) {
    const warp = served.warps ? hudWarp.servedHudWarp(layout.warp, W, H) : null
    if (!warp) { console.error(`hud-paint: --warped needs the HUD set's warp ${layout.warp} (no warps in this data)`); return null }
    crop = args.crop ?? CORNER_LOOK_CROP.map((v) => Math.round((v * H) / 1080))
    const [x0, y0, cw, ch] = crop
    cover = createCanvas(cw, ch); light = createCanvas(cw, ch)
    const coverG = cover.getContext('2d'), lightG = light.getContext('2d')
    // As WeaponCorner3d paints each layer: flat at cornerRasterK, bent through the exact CPU warp
    // onto a canvas placed at the crop (origin), its light the same way; covers laid in order, lights summed.
    for (const layer of ['static', 'live']) {
      const c = createCanvas(cw, ch), l = createCanvas(cw, ch)
      paint.paintWeaponCorner(c.getContext('2d'), layout, state, cArt, warp, W, H, 1, { exact: true, layers: [layer], origin: { x: x0, y: y0 }, alpha: 1, light: l.getContext('2d'), canvas: () => createCanvas(1, 1) })
      coverG.drawImage(c, 0, 0)
      lightG.globalCompositeOperation = 'lighter'
      lightG.drawImage(l, 0, 0)
    }
    map = (x, y) => { const [vx, vy] = hudWarp.warpCanvasToView(warp, x, y, W, H); return [vx - x0, vy - y0] }
    notes.push(`warp ${layout.warp} at ${W}x${H}, flat raster ${paint.cornerRasterK(H, 1)} px per unit, crop ${crop.join(',')}`)
  } else {
    const k = kView
    const cw = Math.max(1, Math.round(region.w * k)), ch = Math.max(1, Math.round(region.h * k))
    cover = createCanvas(cw, ch); light = createCanvas(cw, ch)
    const coverG = cover.getContext('2d'), lightG = light.getContext('2d')
    for (const layer of ['static', 'live']) {
      const c = createCanvas(cw, ch), l = createCanvas(cw, ch)
      paint.paintCornerFlat(c.getContext('2d'), layout, state, cArt, cw / region.w, layer, l.getContext('2d'))
      coverG.drawImage(c, 0, 0)
      lightG.globalCompositeOperation = 'lighter'
      lightG.drawImage(l, 0, 0)
    }
    const kk = cw / region.w
    map = (x, y) => [(x - region.x) * kk, (y - region.y) * kk]
    notes.push(`flat, region ${region.x},${region.y} ${region.w}x${region.h} canvas units at ${kk} px per unit (no warp: use --warped to overlay a game crop)`)
  }
  for (const { layer, prims, drawn } of order) {
    let di = 0
    listPrims(widgets, layer, prims, map, art, (p) => {
      if (p.kind !== 'image') return ''
      const d = drawn[di++]
      const wd = d ? layout.widgets[d.id] : null
      return d ? ` ${d.id}${wd?.name ? ` "${wd.name}"` : ''}` : ''
    })
  }
  const annotate = noAtlas ? (g) => {
    // Image quads without art: their boxes, labelled, so the layout still reads.
    g.save()
    g.strokeStyle = '#ff40ff'; g.fillStyle = '#ff40ff'; g.lineWidth = 1; g.font = '10px monospace'
    for (const { prims } of order) for (const p of prims) {
      if (p.kind !== 'image') continue
      const b = primBox(p, art, map)
      if (!b) continue
      g.strokeRect(b[0] + 0.5, b[1] + 0.5, b[2] - b[0], b[3] - b[1])
      g.fillText(p.bitmap, b[0] + 2, b[1] + 10)
    }
    g.font = 'bold 14px monospace'; g.fillText('NO ATLAS (sample record, no HUD set)', 4, cover.height - 6)
    g.restore()
  } : null
  return { name: `corner-${preset}${args.warped ? '-warped' : ''}`, cover, light, linearCover: true, gain, widgets, notes, annotate }
}

// ---- widgets --------------------------------------------------------------------------------------

/** primBox: a primitive's box [x0, y0, x1, y1] in output px through `map` (canvas units -> px). */
function primBox(p, art, map) {
  const pts = []
  if (p.kind === 'fill' || p.kind === 'stroke') {
    if (p.kind === 'stroke' && p.ring) {
      const { m: [a, b, c, d, e, f], x, y, outer } = p.ring
      for (const [u, v] of [[x - outer, y - outer], [x + outer, y - outer], [x - outer, y + outer], [x + outer, y + outer]]) pts.push([a * u + c * v + e, b * u + d * v + f])
    } else for (let i = 0; i < p.pts.length; i += 2) pts.push([p.pts[i], p.pts[i + 1]])
  } else {
    const img = p.kind === 'image' ? art(p.bitmap) : null
    const w = p.w > 0 ? p.w : img?.width ?? 0, h = p.h > 0 ? p.h : img?.height ?? 0
    const ox = p.w > 0 ? 0 : -w / 2, oy = p.h > 0 ? 0 : -h / 2
    const [a, b, c, d, e, f] = p.m
    for (const [u, v] of [[ox, oy], [ox + w, oy], [ox, oy + h], [ox + w, oy + h]]) pts.push([a * u + c * v + e, b * u + d * v + f])
  }
  if (!pts.length) return null
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const [x, y] of pts) { const [px, py] = map(x, y); x0 = Math.min(x0, px); y0 = Math.min(y0, py); x1 = Math.max(x1, px); y1 = Math.max(y1, py) }
  return [x0, y0, x1, y1]
}

function listPrims(out, group, prims, map, art, label = () => '') {
  for (const p of prims) {
    const b = primBox(p, art, map)
    const box = b ? `${Math.round(b[0])},${Math.round(b[1])} ${Math.round(b[2] - b[0])}x${Math.round(b[3] - b[1])}` : '-'
    const blend = p.additive ? 'add(light)' : p.multiply ? 'multiply' : 'over'
    const rgba = p.rgba.map((v) => +v.toFixed(3)).join(',')
    const what = p.kind === 'image' ? `image ${p.bitmap}${art(p.bitmap) ? ` (art ${art(p.bitmap).width}x${art(p.bitmap).height})` : ' (NO ART)'}${p.twoTone ? ' two-tone' : ''}${p.meter ? ' meter' : ''}${p.tint && p.tint !== 'modulate' ? ` tint ${p.tint}` : ''}` : p.kind === 'text' ? `text "${p.text}" ${p.face.family} ${p.face.weight} ${+p.size.toFixed(1)}` : p.kind === 'stroke' ? `stroke w${+p.width.toFixed(2)}${p.ring ? ' ring' : ''}` : 'fill'
    out.push(`  ${String(out.length).padStart(3)} ${group.padEnd(7)} ${what}${label(p)}  box ${box}  rgba ${rgba}  opacity ${+p.rgba[3].toFixed(3)}  ${blend}${p.outline > 0 ? ` outline ${+p.outline.toFixed(2)}` : ''}`)
  }
}

// ---- backdrop, composite, files -------------------------------------------------------------------

async function backdrop(spec, w, h, color) {
  const c = createCanvas(w, h)
  const g = c.getContext('2d')
  if (spec === 'checker') {
    for (let y = 0; y < h; y += 8) for (let x = 0; x < w; x += 8) { g.fillStyle = ((x + y) / 8) % 2 ? '#3a3a3a' : '#262626'; g.fillRect(x, y, 8, 8) }
  } else if (spec && !/^#[0-9a-f]{6}$/i.test(spec)) {
    const img = await loadImage(readFileSync(resolve(spec)))
    if (img.width !== w || img.height !== h) console.warn(`hud-paint: the backdrop is ${img.width}x${img.height}, the paint ${w}x${h}: stretched`)
    g.drawImage(img, 0, 0, w, h)
  } else {
    g.fillStyle = color; g.fillRect(0, 0, w, h)
  }
  return c
}

function lin(c) { return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
function enc(v) { const c = Math.min(1, Math.max(0, v)); return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055 }

/**
 * composite: the backdrop with the cover laid and the light added, as the app shows them: the 3D
 * pass's `coverOf` (linear, scene x (1 - a g) + lin(color) x a g) when `linearCover`, else the page's
 * own sRGB layering at the HUD group's opacity (the reticle's page canvas); then `lightOf`, the
 * light (sRGB-encoded premultiplied) decoded and added in linear light x gain (hudLight3d.ts).
 */
function composite(bg, cover, light, linearCover, gain, [dx, dy]) {
  const w = bg.width, h = bg.height
  const shift = (src) => { const c = createCanvas(w, h); c.getContext('2d').drawImage(src, dx, dy); return c.getContext('2d').getImageData(0, 0, w, h).data }
  const b = bg.getContext('2d').getImageData(0, 0, w, h)
  const cv = shift(cover), lt = shift(light)
  const d = b.data
  for (let i = 0; i < d.length; i += 4) {
    const a = Math.min(1, (cv[i + 3] / 255) * gain), la = lt[i + 3] / 255
    for (let j = 0; j < 3; j++) {
      let s
      if (linearCover) s = lin(d[i + j] / 255) * (1 - a) + lin(cv[i + j] / 255) * a
      else s = lin((d[i + j] / 255) * (1 - a) + (cv[i + j] / 255) * a)
      s += lin((lt[i + j] / 255) * la) * gain
      d[i + j] = Math.round(enc(s) * 255)
    }
    d[i + 3] = 255
  }
  const out = createCanvas(w, h)
  out.getContext('2d').putImageData(b, 0, 0)
  return out
}

function meanRgb(c, [x, y, w, h]) {
  const d = c.getContext('2d').getImageData(x, y, w, h).data
  let r = 0, g = 0, b = 0, n = 0
  for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++ }
  return n ? `(${Math.round(r / n)}, ${Math.round(g / n)}, ${Math.round(b / n)})` : '(none)'
}

function writePng(file, c) {
  const z = args.zoom ?? 1
  let src = c
  if (z > 1) {
    src = createCanvas(c.width * z, c.height * z)
    const g = src.getContext('2d')
    g.imageSmoothingEnabled = false
    g.drawImage(c, 0, 0, src.width, src.height)
  }
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, src.toBuffer('image/png'))
  return file
}
