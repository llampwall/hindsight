// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * glBytes3d.ts — WHAT THE VIEWER ASKED THE GPU TO HOLD, by kind, for the load report.
 *
 * Counted at the WebGL calls that allocate (texture storage, renderbuffers, buffers) and free, so it
 * covers everything on the context whoever made it: maps, weapons, screen buffers, shadow maps. The
 * sizes are the formats' own; the driver's padding and copies, ANGLE's and the window's own buffers
 * are not in it, so it is less than the video memory Windows reports for the app.
 *
 * On with diagnostics only. The bound object is asked with `getParameter`, which the browser answers
 * from its own state for bindings (no wait on the GPU process), and only at an allocation.
 */

export type GlKind = 'compressed' | 'array' | 'texture' | 'cube' | 'target' | 'renderbuffer' | 'vertex' | 'index' | 'buffer'

type Entry = { kind: GlKind; bytes: number; what: string; levels?: Map<string, number> }

/** One point of the running totals: ms (performance.now) and each kind's MB. */
export type GlBytesPoint = { at: number; mb: Partial<Record<GlKind, number>> }

export type GlBytesReport = {
  totalMB: number
  kinds: Partial<Record<GlKind, { n: number; mb: number }>>
  /** The largest groups of one kind, format and size. */
  largest: { kind: GlKind; what: string; n: number; mb: number }[]
}

const POINT_EVERY_MS = 1000
const POINTS_KEPT = 1200
const MB = 1 << 20

/** Bytes per 4x4 block of the compressed formats (WEBGL_compressed_texture_*). */
const BLOCK_BYTES: Record<number, number> = {
  0x83f0: 8, 0x83f1: 8, 0x83f2: 16, 0x83f3: 16, // DXT1 RGB/RGBA, DXT3, DXT5
  0x8c4c: 8, 0x8c4d: 8, 0x8c4e: 16, 0x8c4f: 16, // their sRGB forms
  0x8e8c: 16, 0x8e8d: 16, 0x8e8e: 16, 0x8e8f: 16, // BC7, BC7 sRGB, BC6H
  0x8dbb: 8, 0x8dbc: 8, 0x8dbd: 16, 0x8dbe: 16, // BC4, BC5
}

/** Bytes per texel of the sized formats; anything else counts 4 (RGBA8). */
const TEXEL_BYTES: Record<number, number> = {
  0x8229: 1, 0x8f94: 1, 0x8232: 1, 0x1909: 1, 0x1906: 1, 0x1903: 1, // R8, R8_SNORM, R8UI, LUMINANCE, ALPHA, RED
  0x822b: 2, 0x822d: 2, 0x8234: 2, 0x81a5: 2, // RG8, R16F, R16UI, DEPTH16
  0x822f: 4, 0x822e: 4, 0x8236: 4, 0x8c3a: 4, 0x8c3d: 4, // RG16F, R32F, R32UI, R11F_G11F_B10F, RGB9_E5
  0x881a: 8, 0x881b: 8, 0x8230: 8, 0x8d76: 8, 0x823c: 8, // RGBA16F, RGB16F, RG32F, RGBA16UI, RG32UI
  0x8814: 16, 0x8815: 16, 0x8d70: 16, // RGBA32F, RGB32F, RGBA32UI
  0x8cad: 8, // DEPTH32F_STENCIL8
}

/** levelBytes: one mip level of a format. */
export function levelBytes(format: number, width: number, height: number, depth = 1): number {
  const block = BLOCK_BYTES[format]
  if (block) return Math.ceil(width / 4) * Math.ceil(height / 4) * block * depth
  return width * height * depth * (TEXEL_BYTES[format] ?? 4)
}

/** storageBytes: a mip chain of `levels`; an array's layers stay, a 3D texture's halve. */
export function storageBytes(format: number, levels: number, width: number, height: number, depth = 1, volume = false): number {
  let bytes = 0
  for (let l = 0; l < levels; l++) {
    bytes += levelBytes(format, Math.max(1, width >> l), Math.max(1, height >> l), volume ? Math.max(1, depth >> l) : depth)
  }
  return bytes
}

type Fn = (...args: never[]) => unknown

export class GlBytes3d {
  private readonly entries = new Map<object, Entry>()
  private readonly totals: Partial<Record<GlKind, number>> = {}
  private readonly series: GlBytesPoint[] = []
  private on = true
  private readonly now: () => number

  constructor(gl: WebGL2RenderingContext, now: () => number = () => performance.now()) {
    this.now = now
    this.install(gl)
  }

  /** Off, it counts nothing and forgets what it had. */
  setOn(on: boolean): void {
    this.on = on
    if (!on) this.clear()
  }

  /** clear: everything is gone (a lost context). */
  clear(): void {
    this.entries.clear()
    this.series.length = 0
    for (const k of Object.keys(this.totals) as GlKind[]) delete this.totals[k]
  }

  report(kept = 25): GlBytesReport {
    const kinds: GlBytesReport['kinds'] = {}
    const groups = new Map<string, { kind: GlKind; what: string; n: number; mb: number }>()
    let total = 0
    for (const e of this.entries.values()) {
      const mb = e.bytes / MB
      total += mb
      const k = (kinds[e.kind] ??= { n: 0, mb: 0 })
      k.n++
      k.mb += mb
      const key = `${e.kind} ${e.what}`
      const g = groups.get(key) ?? { kind: e.kind, what: e.what, n: 0, mb: 0 }
      g.n++
      g.mb += mb
      groups.set(key, g)
    }
    for (const k of Object.values(kinds)) k.mb = round(k.mb)
    const largest = [...groups.values()].sort((a, b) => b.mb - a.mb).slice(0, kept).map((g) => ({ ...g, mb: round(g.mb) }))
    return { totalMB: round(total), kinds, largest }
  }

  /** since: the running totals from `t0` on, with the last point before it (what an earlier match left). */
  since(t0: number): GlBytesPoint[] {
    const first = this.series.findIndex((p) => p.at >= t0)
    return first < 0 ? this.series.slice(-1) : this.series.slice(Math.max(0, first - 1))
  }

  private put(object: object | null, entry: Entry): void {
    if (!object) return
    this.drop(object)
    this.entries.set(object, entry)
    this.add(entry.kind, entry.bytes)
  }

  private drop(object: object | null): void {
    const old = object && this.entries.get(object)
    if (!old) return
    this.entries.delete(object)
    this.add(old.kind, -old.bytes)
  }

  private add(kind: GlKind, bytes: number): void {
    this.totals[kind] = (this.totals[kind] ?? 0) + bytes
    const at = this.now()
    const last = this.series[this.series.length - 1]
    if (last && at - last.at < POINT_EVERY_MS) return
    const mb: GlBytesPoint['mb'] = {}
    for (const k of Object.keys(this.totals) as GlKind[]) mb[k] = Math.round(this.totals[k]! / MB)
    this.series.push({ at, mb })
    if (this.series.length > POINTS_KEPT) this.series.splice(0, this.series.length - POINTS_KEPT)
  }

  private install(gl: WebGL2RenderingContext): void {
    const bound = (target: number): object | null => gl.getParameter(BINDING_OF[target] ?? gl.TEXTURE_BINDING_2D) as object | null
    const isCubeFace = (t: number) => t >= gl.TEXTURE_CUBE_MAP_POSITIVE_X && t <= gl.TEXTURE_CUBE_MAP_NEGATIVE_Z
    const BINDING_OF: Record<number, number> = {
      [gl.TEXTURE_2D]: gl.TEXTURE_BINDING_2D, [gl.TEXTURE_2D_ARRAY]: gl.TEXTURE_BINDING_2D_ARRAY,
      [gl.TEXTURE_3D]: gl.TEXTURE_BINDING_3D, [gl.TEXTURE_CUBE_MAP]: gl.TEXTURE_BINDING_CUBE_MAP,
      [gl.ARRAY_BUFFER]: gl.ARRAY_BUFFER_BINDING, [gl.ELEMENT_ARRAY_BUFFER]: gl.ELEMENT_ARRAY_BUFFER_BINDING,
      [gl.UNIFORM_BUFFER]: gl.UNIFORM_BUFFER_BINDING, [gl.PIXEL_PACK_BUFFER]: gl.PIXEL_PACK_BUFFER_BINDING,
      [gl.PIXEL_UNPACK_BUFFER]: gl.PIXEL_UNPACK_BUFFER_BINDING, [gl.COPY_READ_BUFFER]: gl.COPY_READ_BUFFER_BINDING,
      [gl.COPY_WRITE_BUFFER]: gl.COPY_WRITE_BUFFER_BINDING, [gl.TRANSFORM_FEEDBACK_BUFFER]: gl.TRANSFORM_FEEDBACK_BUFFER_BINDING,
    }
    for (let t = gl.TEXTURE_CUBE_MAP_POSITIVE_X; t <= gl.TEXTURE_CUBE_MAP_NEGATIVE_Z; t++) BINDING_OF[t] = gl.TEXTURE_BINDING_CUBE_MAP
    const kindOf = (target: number, format: number): GlKind =>
      target === gl.TEXTURE_CUBE_MAP || isCubeFace(target) ? 'cube'
        : target === gl.TEXTURE_2D_ARRAY || target === gl.TEXTURE_3D ? 'array'
          : BLOCK_BYTES[format] ? 'compressed' : 'texture'
    const name = (format: number, w: number, h: number, d = 1) => `0x${format.toString(16)} ${w}x${h}${d > 1 ? `x${d}` : ''}`
    // After the call itself, so a call that throws counts nothing; a fault here never reaches the caller.
    const after = (method: string, note: (args: unknown[]) => void) => {
      const host = gl as unknown as Record<string, Fn | undefined>
      const base = host[method]
      if (typeof base !== 'function') return
      host[method] = (...args: never[]) => {
        const out = base.apply(gl, args)
        if (this.on) { try { note(args) } catch { /* a count is a diagnostic */ } }
        return out
      }
    }
    const num = (x: unknown) => (typeof x === 'number' ? x : 0)

    after('texStorage2D', (a) => {
      const [target, levels, format, w, h] = a.map(num)
      const faces = target === gl.TEXTURE_CUBE_MAP ? 6 : 1
      this.put(bound(target), { kind: kindOf(target, format), bytes: faces * storageBytes(format, levels, w, h), what: name(format, w, h) })
    })
    after('texStorage3D', (a) => {
      const [target, levels, format, w, h, d] = a.map(num)
      this.put(bound(target), { kind: kindOf(target, format), bytes: storageBytes(format, levels, w, h, d, target === gl.TEXTURE_3D), what: name(format, w, h, d) })
    })
    // Level by level: the entry grows with each.
    const level = (target: number, l: number, format: number, w: number, h: number, d = 1) => {
      const texture = bound(target)
      const levels = (texture && this.entries.get(texture)?.levels) || new Map<string, number>()
      levels.set(`${target}:${l}`, levelBytes(format, w, h, d))
      const base = l === 0 ? name(format, w, h, d) : (texture && this.entries.get(texture)?.what) ?? name(format, w, h, d)
      this.put(texture, { kind: kindOf(target, format), bytes: [...levels.values()].reduce((x, y) => x + y, 0), what: base, levels })
    }
    after('texImage2D', (a) => {
      // (target, level, internal, w, h, border, format, type, data) or (…, internal, format, type, source)
      const type = num(a.length >= 9 ? a[7] : a[4])
      const internal = num(a[2])
      // An unsized format's size is its type's.
      const format = internal === gl.RGBA && type === gl.FLOAT ? gl.RGBA32F : internal === gl.RGBA && type === gl.HALF_FLOAT ? gl.RGBA16F : internal
      const src = a[5] as { videoWidth?: number; videoHeight?: number; width?: number; height?: number } | null
      const [w, h] = a.length >= 9 ? [num(a[3]), num(a[4])] : [num(src?.videoWidth ?? src?.width), num(src?.videoHeight ?? src?.height)]
      level(num(a[0]), num(a[1]), format, w, h)
    })
    after('texImage3D', (a) => level(num(a[0]), num(a[1]), num(a[2]), num(a[3]), num(a[4]), num(a[5])))
    after('compressedTexImage2D', (a) => level(num(a[0]), num(a[1]), num(a[2]), num(a[3]), num(a[4])))
    after('compressedTexImage3D', (a) => level(num(a[0]), num(a[1]), num(a[2]), num(a[3]), num(a[4]), num(a[5])))
    after('generateMipmap', (a) => {
      // Storage made by texStorage has its levels already; a lone level 0 gains a third.
      const texture = bound(num(a[0]))
      const e = texture && this.entries.get(texture)
      if (!e?.levels || [...e.levels.keys()].some((k) => !k.endsWith(':0'))) return
      const base = [...e.levels.values()].reduce((x, y) => x + y, 0)
      this.put(texture, { ...e, bytes: Math.round((base * 4) / 3) })
    })
    // A texture drawn into is a target from then on.
    const target = (texture: unknown) => {
      const e = this.entries.get(texture as object)
      if (e && e.kind !== 'target') this.put(texture as object, { ...e, kind: 'target' })
    }
    after('framebufferTexture2D', (a) => target(a[3]))
    after('framebufferTextureLayer', (a) => target(a[2]))
    after('renderbufferStorage', (a) => {
      const [, format, w, h] = a.map(num)
      this.put(gl.getParameter(gl.RENDERBUFFER_BINDING) as object | null, { kind: 'renderbuffer', bytes: levelBytes(format, w, h), what: name(format, w, h) })
    })
    after('renderbufferStorageMultisample', (a) => {
      const [, samples, format, w, h] = a.map(num)
      this.put(gl.getParameter(gl.RENDERBUFFER_BINDING) as object | null, { kind: 'renderbuffer', bytes: Math.max(1, samples) * levelBytes(format, w, h), what: `${name(format, w, h)} ${samples} samples` })
    })
    after('bufferData', (a) => {
      const t = num(a[0])
      const data = a[1] as number | ArrayBufferView | ArrayBuffer | null
      const [offset, length] = [num(a[3]), num(a[4])]
      const each = (data as { BYTES_PER_ELEMENT?: number } | null)?.BYTES_PER_ELEMENT ?? 1
      const bytes = typeof data === 'number' ? data : length ? length * each : (data?.byteLength ?? 0) - offset * each
      const kind: GlKind = t === gl.ARRAY_BUFFER ? 'vertex' : t === gl.ELEMENT_ARRAY_BUFFER ? 'index' : 'buffer'
      this.put(bound(t), { kind, bytes, what: bytes >= MB ? 'over 1 MB' : 'under 1 MB' })
    })
    after('deleteTexture', (a) => this.drop(a[0] as object | null))
    after('deleteRenderbuffer', (a) => this.drop(a[0] as object | null))
    after('deleteBuffer', (a) => this.drop(a[0] as object | null))
  }
}

function round(x: number): number { return Math.round(x * 10) / 10 }

let session: GlBytes3d | null = null

/** installGlBytes: counts on the session's context from now on. */
export function installGlBytes(gl: WebGL2RenderingContext): GlBytes3d {
  session = new GlBytes3d(gl)
  return session
}

/** sessionGlBytes: the session context's count, null before a renderer was made. */
export function sessionGlBytes(): GlBytes3d | null { return session }