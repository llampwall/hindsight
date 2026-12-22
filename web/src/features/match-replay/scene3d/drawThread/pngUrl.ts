// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * pngUrl.ts — an image as a PNG data URL, made at once. A worker's canvas has no `toDataURL` (only an
 * async `convertToBlob`), and the capture ring's masks (`zoneMeter3d`) go into a CSS mask as they are
 * made. The PNG stores its rows uncompressed: the masks are small (96 px).
 */
const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (const b of bytes) c = CRC[(c ^ b) & 255]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function adler32(bytes: Uint8Array): number {
  let a = 1
  let b = 0
  for (const v of bytes) {
    a = (a + v) % 65521
    b = (b + a) % 65521
  }
  return ((b << 16) | a) >>> 0
}

const be32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]

function chunk(name: string, body: Uint8Array): Uint8Array {
  const typed = new Uint8Array(4 + body.length)
  typed.set([...name].map((c) => c.charCodeAt(0)))
  typed.set(body, 4)
  const out = new Uint8Array(12 + body.length)
  out.set(be32(body.length))
  out.set(typed, 4)
  out.set(be32(crc32(typed)), 8 + body.length)
  return out
}

/** pngBytes: RGBA rows (top first) as a PNG file. */
export function pngBytes(data: ArrayLike<number>, width: number, height: number): Uint8Array {
  const row = width * 4
  const raw = new Uint8Array((row + 1) * height)
  for (let y = 0; y < height; y++) for (let i = 0; i < row; i++) raw[y * (row + 1) + 1 + i] = data[y * row + i]!
  const parts: Uint8Array[] = [new Uint8Array([0x78, 1])]
  for (let at = 0; at < raw.length || at === 0; at += 65535) {
    const block = raw.subarray(at, at + 65535)
    const last = at + 65535 >= raw.length ? 1 : 0
    parts.push(new Uint8Array([last, block.length & 255, block.length >> 8, ~block.length & 255, (~block.length >> 8) & 255]), block)
  }
  parts.push(new Uint8Array(be32(adler32(raw))))
  const file = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', new Uint8Array([...be32(width), ...be32(height), 8, 6, 0, 0, 0])),
    chunk('IDAT', joined(parts)),
    chunk('IEND', new Uint8Array(0)),
  ]
  return joined(file)
}

function joined(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

/** pngUrl: the same as a data URL. */
export function pngUrl(data: ArrayLike<number>, width: number, height: number): string {
  const bytes = pngBytes(data, width, height)
  let text = ''
  for (let at = 0; at < bytes.length; at += 8192) text += String.fromCharCode(...bytes.subarray(at, at + 8192))
  return `data:image/png;base64,${btoa(text)}`
}
