// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// moves/capture.mjs — the theater tool's CAPTURE: pictures and video written to disk.
// One registry entry per move (tools/theater/registry.mjs has the shape). `legacy: true` entries
// still run from theater.mjs's own dispatch; `detail` is their usage text as the old hand usage
// comment at the top of theater.mjs had it, word for word. `verdict: null` means the move does not
// prove its result yet (help and the drill print `no proof yet`); `drill: null` is a NO CASE.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { APP_JS, awaitPicture, createCdp, notDrawnLine, writePicture } from '../cdp.mjs'
import { captureFormat, jpegSize, proveJpeg, viewportLabel, viewportPixels } from '../captureLib.mjs'
import { clearShots, notEvidenceLine, writeMarked } from '../markLib.mjs'

/**
 * `shot <file> [<w>x<h>] | <file> --crop <selector|ui name>`. With a size, the page is laid out at
 * that CSS viewport for this picture only (a device-metrics override on this session, cleared
 * before it ends), so a narrow-window check never resizes Jordan's window. `--crop` is the one crop
 * path `look ui:` takes (cropLib: found, proven shown and uncovered, shot by its rect; exit 7 when
 * hidden or covered, 2 when absent). Either way the written file is proven (captureLib.mjs
 * proveJpeg): on disk and a decodable JPEG, and the whole page's the size of the viewport it was
 * laid out at; exit 7 otherwise. The drill showed `shot` as NO PROOF before this. A name ending in
 * .png is written as a PNG: two pictures compared pixel by pixel need one, because a JPEG turns a
 * difference of one step into a whole 8x8 or 16x16 block.
 */
async function runShot(ctx, argv) {
  const ui = argv.includes('--ui')
  if (ui) argv.splice(argv.indexOf('--ui'), 1)
  const out = argv[0]
  const cropAt = argv.indexOf('--crop')
  if (cropAt >= 0) {
    const sel = argv.slice(cropAt + 1).join(' ')
    if (!out || cropAt === 0 || !sel) { console.log('FAIL shot <out.jpg> --crop <selector|ui name>'); return 1 }
    try { fs.unlinkSync(path.resolve(out)) } catch {}
    const { runCrop } = await import('./lookMove.mjs')
    const code = await runCrop({ port: ctx.port, page: ctx.page }, argv, 'ui', sel, out)
    if (code !== 0) return code
    const p = proveJpeg(path.resolve(out))
    console.log(p.ok ? `proof: ${p.line}` : `FAIL ${p.line}`)
    return p.ok ? 0 : 7
  }
  if (!out || argv.length > 2) { console.log('FAIL shot <out.jpg> [<w>x<h>] [--ui] | shot <out.jpg> --crop <selector|ui name>'); return 1 }
  const size = argv[1] === undefined ? null : /^(\d+)x(\d+)$/.exec(argv[1])
  if (argv[1] !== undefined && !size) { console.log(`FAIL shot: ${argv[1]} is no <w>x<h> size`); return 1 }
  const file = path.resolve(out)
  // A stale file of the same name must never pass for this shot's picture.
  clearShots(file)
  const cdp = createCdp({ port: ctx.port, page: ctx.page ?? 'main', cmd: 'shot', rest: argv })
  await cdp.connect()
  const { send } = cdp
  let vp = null
  let wrote = false
  // The free camera at a view no look has proven (`viewProof`): the picture is marked, exit 7.
  let unproven = null
  let marked = null
  let pic = null
  let stale = null
  try {
    if (size) {
      await send('Emulation.setDeviceMetricsOverride', { width: Number(size[1]), height: Number(size[2]), deviceScaleFactor: 0, mobile: false })
      // The 3D view re-lays out its buffers and HUD only after the size settles
      // (settledResize3d RESIZE_SETTLE_MS, 150 ms): wait past it, or the HUD is the old layout's.
      await new Promise((r) => setTimeout(r, 750))
    }
    // A resting paused view (Replay3DView's IdleDraw) draws again before the picture is taken, and a
    // scene on its own thread has drawn the page's frame (cdp.mjs awaitPicture).
    pic = await awaitPicture(send)
    // The viewport the picture is taken at (CSS px and the device ratio): what its size must be.
    const v = await send('Runtime.evaluate', { expression: '({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio || 1 })', returnByValue: true }, 3000)
    vp = v.result?.result?.value ?? null
    const proof = await send('Runtime.evaluate', { expression: `((window) => window.__it3dPlayer?.viewProof?.() ?? null)(${APP_JS})`, returnByValue: true }, 3000)
    const seen = proof.result?.result?.value ?? null
    if (seen?.hand && seen.why && !ui) unproven = seen.why
    const m = await send('Page.captureScreenshot', captureFormat(file))
    // Not drawn at the page's frame: marked UNPROVEN by writePicture, ahead of any other reason.
    if (m.result?.data && !pic.proven) stale = writePicture(file, Buffer.from(m.result.data, 'base64'), pic, { log: () => {} })
    else if (m.result?.data && unproven) marked = writeMarked(Buffer.from(m.result.data, 'base64'), file, 'UNPROVEN', `${unproven}. Prove it: look <subject>, or goto ... --subject <subject>`)
    else if (m.result?.data) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, Buffer.from(m.result.data, 'base64'))
      wrote = true
    }
  } finally {
    if (size) await send('Emulation.clearDeviceMetricsOverride', {})
    cdp.close()
  }
  if (stale) {
    // Printed after the finally, so the NOT EVIDENCE line with both frames is the last one.
    console.log(`FAIL ${pic.line}`)
    console.log(notDrawnLine(file, stale.marked, pic))
    return stale.code
  }
  if (marked) {
    console.log(`FAIL shot of an unproven view: ${unproven} (look <subject> or goto ... --subject <subject> proves one; --ui for a picture of the interface)`)
    console.log(notEvidenceLine(file, marked, 'no subject was proven in this view'))
    return 7
  }
  if (!wrote) { console.log('FAIL no screenshot (page busy?)'); return 3 }
  if (!vp) { console.log('FAIL the page did not answer its viewport size, so the picture cannot be proven'); return 7 }
  if (size && (vp.w !== Number(size[1]) || vp.h !== Number(size[2]))) { console.log(`FAIL the page laid out at ${vp.w}x${vp.h} CSS px, not the asked ${size[1]}x${size[2]}`); return 7 }
  const p = proveJpeg(file, viewportPixels(vp), viewportLabel(vp))
  if (!p.ok) { console.log(`FAIL ${p.line}`); return 7 }
  if (ui) console.log('--ui: a picture of the interface, no subject checked')
  console.log(`shot ${out}${size ? ` at ${size[1]}x${size[2]}` : ''}`)
  console.log(`proof: ${p.line}`)
  return 0
}

/** A shot's file as the drill reads it back: its JPEG size, or why not. */
function sizeOf(r, file) {
  if (r.code !== 0) return { error: `exit ${r.code}: ${r.last}` }
  if (!/^proof: /m.test(r.out ?? '')) return { error: `no proof line: ${r.last}` }
  try { return jpegSize(fs.readFileSync(file)) } catch { return { error: `${file} not on disk` } }
}

export default [
  {
    name: "shot",
    with: true,
    drives: true,
    args: "<out.jpg> [<w>x<h>] [--ui] | <out.jpg> --crop <selector|ui name>",
    does: "shoots the page to a jpg, optionally laid out at a given viewport size, or one element's crop",
    verdict: "reads the written file back: on disk, a decodable JPEG (its SOF dimensions) and, for the page, the size of the viewport it was laid out at (CSS px times devicePixelRatio; the asked WxH); exit 7 otherwise, and exit 7 with the picture saved as <name>.UNPROVEN.jpg on the free camera at a view the last look did not prove (--ui: not asked, and says so); on a scene drawn on its own thread, exit 7 with the picture saved as <name>.UNPROVEN.jpg when the frame it drew is not the page's within 30 s (both frames named; every picture move waits the same way: look and goto --subject --out, compare, key --out, --crop, and record refuses to start); 3 no picture from the page; --crop exits 7 hidden or covered, 2 absent",
    detail: [
      "  node tools/theater.mjs shot <out.jpg> [<w>x<h>]          with a size: laid out at that viewport for this picture only;",
      "                                                      the file is read back (a JPEG of the viewport's size) or exit 7;",
      "                                                      on the free camera, a view no look has proven is saved as",
      "                                                      <name>.UNPROVEN.jpg (exit 7); --ui: a picture of the interface",
      "                                                      <out.png> keeps every pixel (to compare two pictures exactly);",
      "  node tools/theater.mjs shot <out.jpg> --crop <selector|ui name>   one element's rect (look ui:'s path): exit 7",
      "                                                      when it is hidden or covered at its center, 2 when absent",
      "  --with name=on|off[,...] (shot, record, clip, look): those layers for this capture only, read back",
      "                                                      before it and restored (and checked) after it, in a finally",
    ],
    // The --with wrapper (cdp.mjs withLayers) around a shot: the minimap flipped for it, read back,
    // put back; a plain and a sized shot read back by size; --crop and an absent selector.
    drill: { needs: 'app', run: async (ctx) => {
      const list = async () => { const r = await ctx.tool(['eval', 'JSON.stringify(window.__it3dLayers?.list() ?? null)']); try { return JSON.parse(r.out.trim().split(/\r?\n/).at(-1)) } catch { return null } }
      const before = await list()
      const mini = before?.find((l) => l.name === 'minimap')
      if (!mini) return { ok: false, detail: 'no minimap layer listed' }
      const flip = mini.on ? 'off' : 'on'
      const r = await ctx.tool(['shot', path.join(os.tmpdir(), 'theater-drill-with.jpg'), '--ui', '--with', `minimap=${flip}`])
      const after = await list()
      const ok = r.code === 0 && r.out.includes(`with: minimap ${flip} (read back)`) && /with: restored \d+ layers/.test(r.out) && after?.find((l) => l.name === 'minimap')?.on === mini.on
      if (!ok) return { ok, detail: `exit ${r.code}: ${r.last}` }
      const plain = path.join(os.tmpdir(), 'theater-drill-shot.jpg')
      const sa = sizeOf(await ctx.tool(['shot', plain, '--ui']), plain)
      const sized = path.join(os.tmpdir(), 'theater-drill-shot-800.jpg')
      const sb = sizeOf(await ctx.tool(['shot', sized, '800x600', '--ui']), sized)
      // 800x600 CSS px at the page's device ratio: at least 800 wide, the same 4:3 shape (a pixel of rounding).
      const sizedOk = !sb.error && sb.width >= 800 && Math.abs(sb.width * 600 - sb.height * 800) <= 800
      if (sa.error || !sizedOk) return { ok: false, detail: `plain: ${sa.error ?? `${sa.width}x${sa.height}`}; 800x600: ${sb.error ?? `${sb.width}x${sb.height}`}` }
      // --crop: the page's root element crops (its center is its own); an absent selector is exit 2.
      const crop = await ctx.tool(['shot', path.join(os.tmpdir(), 'theater-drill-crop.jpg'), '--crop', 'html'])
      const none = await ctx.tool(['shot', path.join(os.tmpdir(), 'theater-drill-crop.jpg'), '--crop', '.it3d-drill-no-such-element'])
      const cropOk = crop.code === 0 && /^crop: \d+x\d+ px/m.test(crop.out ?? '') && /^proof: /m.test(crop.out ?? '') && none.code === 2
      return { ok: cropOk, detail: cropOk ? `shot with minimap ${flip}, read back, restored; a ${sa.width}x${sa.height} shot and an 800x600 one (${sb.width}x${sb.height} px), each proven; --crop html proven, an absent selector exit 2` : `--crop html exit ${crop.code}: ${crop.last}; absent exit ${none.code}` }
    } },
    run: runShot,
  },
  {
    name: "record",
    with: true,
    drives: true,
    args: "<dir> <seconds> [--from <docSeconds>] [--until <docSeconds>] [--speed <x>] [--mp4 <out.mp4>]",
    does: "records frames of the film for some seconds (c-NNNN.jpg, frames.txt), optionally an mp4",
    verdict: null,
    detail: [
      "  node tools/theater.mjs record <dir> <seconds> [--from <docSeconds>] [--until <docSeconds>] [--speed <x>] [--mp4 <out.mp4>]",
      "                                                      <seconds> are wall seconds; --until stops once the film reaches",
      "                                                      that doc time (the seconds then only bound it)",
    ],
    drill: null,
    legacy: true,
  },
  {
    name: "intro",
    drives: true,
    args: "<dir> [--mp4 <out.mp4>]",
    does: "replays the map intro flythrough and records it",
    verdict: null,
    detail: [
      "  node tools/theater.mjs intro <dir> [--mp4 <out.mp4>]   (replays the map intro flythrough and records it; frames.txt times are intro seconds)",
    ],
    drill: null,
    legacy: true,
  },
  {
    name: "clip",
    with: true,
    drives: true,
    args: "<matchId> <eventId> <outDir> [--seconds 7] [--speed 0.5] [--follow <gamertag>] [--view <1st|3rd|...>]",
    does: "THE way to look at an event: reaches it, records frames riding its object, writes an mp4 and a sheet",
    verdict: null,
    detail: [
      "  node tools/theater.mjs clip <matchId> <eventId> <outDir> [--seconds 7] [--speed 0.5] [--follow <gamertag>] [--view <1st|3rd|...>]",
      "                                                      THE way to look at an event: opens the match if needed,",
      "                                                      reaches the event, records <outDir>\\c-NNNN.jpg, writes",
      "                                                      <outDir>.mp4 and <outDir>-sheet.jpg; --follow/--view frame it from",
      "                                                      a player's eyes instead (a ping from its pinger: --view 1st --follow <pinger>)",
      "                                                      then the LATE notes (links --brief);",
      "                                                      --seconds counts FILM seconds from the lead frame (about 2 s before",
      "                                                      the event), at least the lead plus 1 s; the wall time is film / speed",
      "                                                      (printed, refused over 120 s); the sheet names the frame nearest the",
      "                                                      event, or exits 2 saying the event is outside the frames",
    ],
    drill: null,
    legacy: true,
  },
  {
    name: "sheet",
    args: "<dir> <out.jpg> [first] [step]",
    does: "a 4x4 contact sheet of recorded frames",
    verdict: null,
    detail: [
      "  node tools/theater.mjs sheet <dir> <out.jpg> [first] [step]   a 4x4 contact sheet of recorded frames",
    ],
    drill: null,
    legacy: true,
  },
  {
    name: "autoexport",
    drives: true,
    args: "<matchId> <script name | script.json> [blur=8] [ss=2] [clean=1] [sound=0] [format=1080p] [out=<name>] [stills=<ms>,...] [--data <dir>] [--stall 300] [--render-stall 150]",
    does: "uploads a camera script and renders it through the page's URL export, printing the saved path",
    verdict: null,
    detail: [
      "  node tools/theater.mjs autoexport <matchId> <script name | script.json> [blur=8] [ss=2] [clean=1] [sound=0] [format=1080p] [out=<name>] [stills=<ms>,...] [--data <dir>] [--stall 300] [--render-stall 150]",
      "                                                      upload a camera script (a .json), render it through the page's URL export",
      "                                                      (useAutoExport.ts; the match reloads), poll every 3 s, print the saved path;",
      "                                                      no change for --stall s ends the waiting; no new frame for --render-stall s",
      "                                                      while it renders also CLOSES the app (the driver hung during a stuck export)",
    ],
    drill: null,
    legacy: true,
  },
]
