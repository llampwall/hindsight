// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * The top wire group rastered offline through `rasterizeWires`, from the Library's reference exports
 * (`HUD_WIRES_REF_DIR` = infinite-library docs/research/img/hud-wires: the top mesh's OBJ and its
 * bitmap's PNG), written as a PNG for a look against Jordan's visor frame. Skipped without the folder:
 * nothing of the game is in the repository. The quads are the screen's (7f222033, `libtool cui`):
 * left box x -128, y -276, 2048 x 512; right the same mirrored (flipx) from x 1920; main stack opacity
 * 0.7, color_right alpha 0, Cur 0.5, edge 0.03, tint hud_wires x hud_wires (its own hud_wires tint,
 * multiply); ghosts 0.15, 0.1, 0.015, both colors white, tint hud_wires (no own tint).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync, inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { HUD_WIRES_REGION, rasterizeWires, type HudWireMesh } from './hudWires'
import { warpCanvasToView } from './hudWarp'
import { HUD_WARP_SHIELD } from './hudWarp.testdata'
import { resampleWarped, warpLookup } from '../ui/hudWarpPaint'
import { lightToRgba } from '../ui/hudWiresPaint'
import { cuiVertexColor, type Argb } from './reticleScreens'
import type { ShieldLightQuad } from './shieldScreen'

const refDir = process.env.HUD_WIRES_REF_DIR
const outDir = process.env.HUD_WIRES_OUT_DIR ?? join(process.cwd(), 'test-output')

function readObj(text: string): HudWireMesh {
  const positions: number[] = [], uvs: number[] = [], indices: number[] = []
  for (const line of text.split(/\r?\n/)) {
    const p = line.trim().split(/\s+/)
    if (p[0] === 'v') positions.push(+p[1], +p[2], +p[3])
    else if (p[0] === 'vt') uvs.push(+p[1], +p[2])
    else if (p[0] === 'f') for (const k of p.slice(1, 4)) indices.push(parseInt(k.split('/')[0], 10) - 1)
  }
  return { positions, uvs, indices }
}

function decodePng(buf: Buffer): { w: number; h: number; data: Uint8Array } {
  let pos = 8, w = 0, h = 0, type = 0
  const idat: Buffer[] = []
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos), tag = buf.toString('latin1', pos + 4, pos + 8), body = buf.subarray(pos + 8, pos + 8 + len)
    if (tag === 'IHDR') { w = body.readUInt32BE(0); h = body.readUInt32BE(4); type = body[9] }
    else if (tag === 'IDAT') idat.push(body)
    pos += 12 + len
  }
  const ch = type === 6 ? 4 : 3
  const raw = inflateSync(Buffer.concat(idat)), stride = w * ch, out = new Uint8Array(w * h * ch)
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? out[y * stride + x - ch] : 0, b = y > 0 ? out[(y - 1) * stride + x] : 0, c = x >= ch && y > 0 ? out[(y - 1) * stride + x - ch] : 0
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
      const pred = f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : f === 4 ? (pa <= pb && pa <= pc ? a : pb <= pc ? b : c) : 0
      out[y * stride + x] = (src[x] + pred) & 255
    }
  }
  const rgba = new Uint8Array(w * h * 4)
  for (let i = 0; i < w * h; i++) for (let k = 0; k < 4; k++) rgba[i * 4 + k] = k < ch ? out[i * ch + k] : 255
  return { w, h, data: rgba }
}

function crc32(b: Buffer): number {
  let c = ~0
  for (const v of b) { c ^= v; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)) }
  return ~c >>> 0
}
function encodePng(w: number, h: number, rgb: Uint8Array): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < h; y++) Buffer.from(rgb.buffer, rgb.byteOffset + y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1)
  const chunk = (tag: string, body: Buffer) => {
    const t = Buffer.concat([Buffer.from(tag, 'latin1'), body]), len = Buffer.alloc(4), crc = Buffer.alloc(4)
    len.writeUInt32BE(body.length); crc.writeUInt32BE(crc32(t))
    return Buffer.concat([len, t, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

const HUD_WIRES: [number, number, number] = [0.553, 0.784, 1]
const vertex = (c: Argb, ink: readonly number[]): Argb => cuiVertexColor([c[0] * ink[0], c[1] * ink[1], c[2] * ink[2], c[3]] as Argb)

/** A group's eight quads, as the screen lays them out (see the header); `y` the stacks' top, `ghosts` their opacity and ink. */
function groupQuads(geo: string, y: number, mainOpacity: number, ghosts: { opacity: number; ink: readonly number[] }[]): ShieldLightQuad[] {
  const mainInk = HUD_WIRES.map((v) => v * v)
  const layers = [
    ...ghosts.map((g) => ({ ...g, right: [1, 1, 1, 1], edge: 0 })),
    { opacity: mainOpacity, ink: mainInk, right: [1, 1, 1, 0], edge: 0.03 },
  ]
  return layers.flatMap((l) => [false, true].map((flipX) => ({
    bitmap: geo, geo, w: 2048, h: 512, flipX, flipY: false, tint: [1, 1, 1] as [number, number, number], opacity: l.opacity,
    m: [1, 0, 0, 1, flipX ? 1920 : -128, y] as ShieldLightQuad['m'],
    twoTone: { cur: 0.5, min: 0, max: 1, edge: l.edge, minEdge: 0, maxEdge: 0, left: vertex([1, 1, 1, 1], l.ink), right: vertex(l.right as Argb, l.ink) },
  })))
}
// The bottom's second ghost lerps (mode 1, weight 0.2) toward its own tint (0.918, 0.871, 0.871).
const lerped = HUD_WIRES.map((v, i) => v + ([0.918, 0.871, 0.871][i] - v) * 0.2)
const GROUPS = {
  top: { obj: 'rtgo-3b3aa610-top.obj', png: 'bitm-11a040bc-top.png', quads: () => groupQuads('top', -276, 0.7, [{ opacity: 0.15, ink: HUD_WIRES }, { opacity: 0.1, ink: HUD_WIRES }, { opacity: 0.015, ink: HUD_WIRES }]) },
  bottom: { obj: 'rtgo-35ced0e7-bottom.obj', png: 'bitm-707fe9a9-bottom.png', quads: () => groupQuads('bottom', 1890, 0.4, [{ opacity: 0.09, ink: HUD_WIRES }, { opacity: 0.03, ink: lerped }, { opacity: 0.015, ink: HUD_WIRES }]) },
}

function writeRgba(name: string, w: number, h: number, rgba: Uint8ClampedArray | Uint8Array) {
  // Over black: the light canvas's straight color times its alpha.
  const rgb = new Uint8Array(w * h * 3)
  for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) rgb[i * 3 + c] = Math.round((rgba[i * 4 + c] * rgba[i * 4 + 3]) / 255)
  mkdirSync(outDir, { recursive: true })
  writeFileSync(join(outDir, name), encodePng(w, h, rgb))
}

describe.skipIf(!refDir || !existsSync(join(refDir ?? '', 'rtgo-3b3aa610-top.obj')))('the wire groups, rastered offline', () => {
  it('writes hud-wires-top.png (Res4k canvas space, 1920 x 1080, flat)', () => {
    const g = GROUPS.top
    const mesh = readObj(readFileSync(join(refDir!, g.obj), 'utf8'))
    const tex = decodePng(readFileSync(join(refDir!, g.png)))
    const k = 0.5, w = 1920, h = 1080
    const light = new Float32Array(w * h * 3)
    expect(rasterizeWires(g.quads(), { top: mesh }, () => tex, light, w, h, k)).toBeGreaterThan(0)
    const rgba = new Uint8ClampedArray(w * h * 4)
    lightToRgba(light, w * h, rgba)
    writeRgba('hud-wires-top.png', w, h, rgba)
  })
  it('writes hud-wires-warped.png (both groups through the shield warp, a 1280 x 720 view) and puts the bar slot under the double line', () => {
    const R = HUD_WIRES_REGION, k = 0.5
    const fw = Math.ceil(R.w * k), fh = Math.ceil(R.h * k)
    const light = new Float32Array(fw * fh * 3)
    for (const [key, g] of Object.entries(GROUPS)) {
      const mesh = readObj(readFileSync(join(refDir!, g.obj), 'utf8'))
      const tex = decodePng(readFileSync(join(refDir!, g.png)))
      rasterizeWires(g.quads(), { [key]: mesh }, () => tex, light, fw, fh, k, R.x, R.y)
    }
    const flat = new Uint8ClampedArray(fw * fh * 4)
    lightToRgba(light, fw * fh, flat)
    const vw = 1280, vh = 720
    const lk = warpLookup(R, fw, fh, HUD_WARP_SHIELD, vw, vh, 1)!
    const out = resampleWarped(flat, fw, fh, lk)
    const view = new Uint8ClampedArray(vw * vh * 4)
    // The output box is resampled at density q (WARP_MAX_PIXELS): each view pixel reads its nearest.
    for (let vy = 0; vy < vh; vy++) for (let vx = 0; vx < vw; vx++) {
      const x = Math.floor((vx - lk.x0) * lk.q), y = Math.floor((vy - lk.y0) * lk.q)
      if (x < 0 || y < 0 || x >= lk.w || y >= lk.h) continue
      for (let c = 0; c < 4; c++) view[(vy * vw + vx) * 4 + c] = out[(y * lk.w + x) * 4 + c]
    }
    writeRgba('hud-wires-warped.png', vw, vh, view)
    // The shield bar group's box (1480, 80, 880 x 64, shieldGroupBox) through the same warp.
    const barTop = warpCanvasToView(HUD_WARP_SHIELD, 1920, 80, vw, vh)[1], barBottom = warpCanvasToView(HUD_WARP_SHIELD, 1920, 144, vw, vh)[1]
    console.log(`bar slot at view y ${barTop.toFixed(1)}..${barBottom.toFixed(1)} of ${vh}`)
  })
})