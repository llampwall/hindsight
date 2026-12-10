// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * fakeImageBitmaps.ts — IMAGEBITMAPS COUNTED, for tests in jsdom (which has neither `ImageBitmap`
 * nor `createImageBitmap`). `installFakeImageBitmaps()` makes `createImageBitmap` hand back a small
 * bitmap that records its closing, so a test reads how many bitmaps were made and how many are still
 * open. With `createImageBitmap` defined, three's GLTFLoader decodes a GLB's images through it, as in
 * a browser.
 *
 * `texturedGltf()` is a glTF of one triangle whose material has a base color, an emissive color and
 * both maps on one embedded PNG: what a GLB the scene loads carries, in a few hundred bytes.
 */

/** The stand-in bitmap: a size, and `close`. */
export class FakeImageBitmap {
  readonly width = 1
  readonly height = 1
  closed = false
  close(): void {
    this.closed = true
  }
}

export interface BitmapCount {
  made: FakeImageBitmap[]
  /** The bitmaps made and not closed. */
  open(): number
}

/** installFakeImageBitmaps defines `ImageBitmap` and `createImageBitmap`; returns the count and the restore. */
export function installFakeImageBitmaps(): { count: BitmapCount; restore: () => void } {
  const g = globalThis as unknown as Record<string, unknown>
  const had = { ImageBitmap: g.ImageBitmap, createImageBitmap: g.createImageBitmap }
  const made: FakeImageBitmap[] = []
  g.ImageBitmap = FakeImageBitmap
  g.createImageBitmap = async () => {
    const bitmap = new FakeImageBitmap()
    made.push(bitmap)
    return bitmap
  }
  return {
    count: { made, open: () => made.filter((b) => !b.closed).length },
    restore: () => {
      g.ImageBitmap = had.ImageBitmap
      g.createImageBitmap = had.createImageBitmap
    },
  }
}

/** A 1x1 PNG. */
const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

/** texturedGltf: the glTF (JSON) of one textured, emitting triangle, its buffer and image embedded. */
export function texturedGltf(): ArrayBuffer {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1])
  const uvs = new Float32Array([0, 0, 1, 0, 0, 1])
  const index = new Uint16Array([0, 1, 2, 0])
  const bytes = new Uint8Array(positions.byteLength + uvs.byteLength + index.byteLength)
  bytes.set(new Uint8Array(positions.buffer), 0)
  bytes.set(new Uint8Array(uvs.buffer), positions.byteLength)
  bytes.set(new Uint8Array(index.buffer), positions.byteLength + uvs.byteLength)
  const data = Buffer.from(bytes).toString('base64')
  const gltf = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] }],
    materials: [{
      pbrMetallicRoughness: { baseColorTexture: { index: 0 } },
      emissiveTexture: { index: 0 },
      emissiveFactor: [1, 1, 1],
    }],
    textures: [{ source: 0 }],
    images: [{ uri: `data:image/png;base64,${PNG_1X1}` }],
    buffers: [{ byteLength: bytes.byteLength, uri: `data:application/octet-stream;base64,${data}` }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
      { buffer: 0, byteOffset: positions.byteLength, byteLength: uvs.byteLength },
      { buffer: 0, byteOffset: positions.byteLength + uvs.byteLength, byteLength: 6 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 0, 1] },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' },
      { bufferView: 2, componentType: 5123, count: 3, type: 'SCALAR' },
    ],
  }
  // Copied into an ArrayBuffer of this realm: GLTFLoader tells a binary input by `instanceof ArrayBuffer`.
  const text = new TextEncoder().encode(JSON.stringify(gltf))
  const out = new ArrayBuffer(text.byteLength)
  new Uint8Array(out).set(text)
  return out
}
