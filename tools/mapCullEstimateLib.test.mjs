// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  binPrimitive, boxVisible, collectPrimitives, estimate, frustumOf, haloToGlb, parseGlb, parsePoses, viewReader,
} from './mapCullEstimateLib.mjs'

/** A GLB from a JSON document and a binary chunk (both padded to 4 bytes). */
function buildGlb(json, bin) {
  let js = new TextEncoder().encode(JSON.stringify(json))
  const jsPad = (4 - (js.length % 4)) % 4
  const binPad = (4 - (bin.length % 4)) % 4
  const total = 12 + 8 + js.length + jsPad + 8 + bin.length + binPad
  const out = new Uint8Array(total)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, 0x46546c67, true)
  dv.setUint32(4, 2, true)
  dv.setUint32(8, total, true)
  dv.setUint32(12, js.length + jsPad, true)
  dv.setUint32(16, 0x4e4f534a, true)
  out.set(js, 20)
  out.fill(0x20, 20 + js.length, 20 + js.length + jsPad)
  const at = 20 + js.length + jsPad
  dv.setUint32(at, bin.length + binPad, true)
  dv.setUint32(at + 4, 0x004e4942, true)
  out.set(bin, at + 8)
  return out
}

/**
 * The fixture: one `structure` node, two materials over four cells of side 10 along +x
 * (x in [1,9], [11,19], [21,29], [31,39]). Material 0 has one triangle in each cell (4); material
 * 1 has one in cell 0 and one in cell 3 (2). One `ombre` node that must be skipped.
 */
function fixture() {
  const tri = (x0) => [[x0, 0, 0], [x0 + 8, 0, 0], [x0 + 4, 1, 0]]
  const verts = [...[1, 11, 21, 31].flatMap(tri), ...[1, 31].flatMap(tri)]
  const pos = new Float32Array(verts.flat())
  const idxA = new Uint32Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
  const idxB = new Uint32Array([12, 13, 14, 15, 16, 17])
  const bin = new Uint8Array(pos.byteLength + idxA.byteLength + idxB.byteLength)
  bin.set(new Uint8Array(pos.buffer), 0)
  bin.set(new Uint8Array(idxA.buffer), pos.byteLength)
  bin.set(new Uint8Array(idxB.buffer), pos.byteLength + idxA.byteLength)
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0, 1] }],
    nodes: [{ name: 'structure', mesh: 0 }, { name: 'ombre', mesh: 1 }],
    meshes: [
      { primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }, { attributes: { POSITION: 0 }, indices: 2, material: 1 }] },
      { primitives: [{ attributes: { POSITION: 0 }, indices: 2, material: 1 }] },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: pos.length / 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5125, count: idxA.length, type: 'SCALAR' },
      { bufferView: 2, componentType: 5125, count: idxB.length, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: pos.byteLength },
      { buffer: 0, byteOffset: pos.byteLength, byteLength: idxA.byteLength },
      { buffer: 0, byteOffset: pos.byteLength + idxA.byteLength, byteLength: idxB.byteLength },
    ],
    buffers: [{ byteLength: bin.length }],
  }
  return buildGlb(json, bin)
}

test('two materials, four cells, a camera that sees two cells', () => {
  const { json, bin } = parseGlb(fixture())
  const { prims, skipped } = collectPrimitives(json, viewReader(json, bin))
  assert.equal(prims.length, 2)
  assert.deepEqual(Object.values(skipped), [1]) // the ombre primitive
  const binned = prims.map((p) => binPrimitive(p.positions, p.indices, 10))
  assert.deepEqual(binned.map((b) => b.cells.length), [4, 2])
  assert.deepEqual(binned.map((b) => b.tris), [4, 2])
  // At x = -5 looking down +x, far plane 20: the frustum ends at x = 15, so cells 0 and 1 show.
  const planes = frustumOf({ cam: [-5, 0, 0], dir: [1, 0, 0], fov: 90, aspect: 1, near: 0.1, far: 20 })
  const est = estimate(binned, planes)
  assert.deepEqual(est.today, { draws: 2, tris: 6 }) // both whole primitives reach into view
  assert.deepEqual(est.perCell, { draws: 3, tris: 3 }) // A0, A1, B0
  assert.deepEqual(est.batched, { draws: 2, tris: 3 }) // one multi-draw per material, visible cells only
  assert.deepEqual(est.total, { prims: 2, cells: 6, tris: 6 })
})

test('a primitive wholly out of view costs nothing in any case', () => {
  const { json, bin } = parseGlb(fixture())
  const { prims } = collectPrimitives(json, viewReader(json, bin))
  const binned = prims.map((p) => binPrimitive(p.positions, p.indices, 10))
  const behind = frustumOf({ cam: [-5, 0, 0], dir: [-1, 0, 0], fov: 90, aspect: 1, near: 0.1, far: 100 })
  const est = estimate(binned, behind)
  assert.deepEqual([est.today, est.perCell, est.batched], [{ draws: 0, tris: 0 }, { draws: 0, tris: 0 }, { draws: 0, tris: 0 }])
})

test('frustum sides: a box right of a narrow view is out, ahead is in', () => {
  const planes = frustumOf({ cam: [0, 0, 0], look: [10, 0, 0], fov: 20, aspect: 1, far: 100 })
  assert.equal(boxVisible(planes, [9, -1, -1], [11, 1, 1]), true)
  assert.equal(boxVisible(planes, [9, -1, 20], [11, 1, 22]), false)
  assert.equal(boxVisible(planes, [9, 20, -1], [11, 22, 1]), false)
})

test('EXT_meshopt_compression views decode through meshoptimizer (as the export writes them)', async () => {
  const lib = new URL('../web/node_modules/meshoptimizer/', import.meta.url)
  const { MeshoptEncoder } = await import(new URL('meshopt_encoder.module.js', lib).href)
  const { MeshoptDecoder } = await import(new URL('meshopt_decoder.module.js', lib).href)
  await MeshoptEncoder.ready
  await MeshoptDecoder.ready
  const { json, bin } = parseGlb(fixture())
  // Compress every view as internal/geocompress does: positions ATTRIBUTES, indices TRIANGLES.
  const parts = []
  let at = 0
  json.bufferViews.forEach((v, i) => {
    const raw = bin.subarray(v.byteOffset, v.byteOffset + v.byteLength)
    const attr = i === 0
    const stride = attr ? 12 : 4
    const count = v.byteLength / stride
    const enc = MeshoptEncoder.encodeGltfBuffer(raw, count, stride, attr ? 'ATTRIBUTES' : 'TRIANGLES')
    v.extensions = { EXT_meshopt_compression: { buffer: 0, byteOffset: at, byteLength: enc.length, byteStride: stride, count, mode: attr ? 'ATTRIBUTES' : 'TRIANGLES' } }
    v.buffer = 1
    parts.push(enc)
    at += enc.length
  })
  const packed = new Uint8Array(at)
  let o = 0
  for (const p of parts) { packed.set(p, o); o += p.length }
  const { prims } = collectPrimitives(json, viewReader(json, packed, MeshoptDecoder))
  const binned = prims.map((p) => binPrimitive(p.positions, p.indices, 10))
  const est = estimate(binned, frustumOf({ cam: [-5, 0, 0], dir: [1, 0, 0], fov: 90, aspect: 1, near: 0.1, far: 20 }))
  assert.deepEqual([est.today, est.perCell, est.batched], [{ draws: 2, tris: 6 }, { draws: 3, tris: 3 }, { draws: 2, tris: 3 }])
})

test('a compressed view without a decoder is refused', () => {
  const json = { bufferViews: [{ buffer: 1, byteLength: 12, extensions: { EXT_meshopt_compression: { buffer: 0, byteLength: 4, byteStride: 4, count: 3, mode: 'ATTRIBUTES' } } }] }
  assert.throws(() => viewReader(json, new Uint8Array(4))(0), /no decoder/)
})

test('poses: Halo coordinates convert to the GLB frame, defaults apply', () => {
  assert.deepEqual(haloToGlb([1, 2, 3]), [1, 3, -2])
  const { glb, cells, poses } = parsePoses(['--glb', 'm.glb', '--cell', '16,32', '--fov', '60', '--halo', '--cam', '1,2,3', '--look', '4,5,6', '--cam', '0,0,0', '--dir', '1,0,0', '--aspect', '2'])
  assert.equal(glb, 'm.glb')
  assert.deepEqual(cells, [16, 32])
  assert.deepEqual(poses[0].cam, [1, 3, -2])
  assert.deepEqual(poses[0].look, [4, 6, -5])
  assert.equal(poses[0].fov, 60)
  assert.equal(poses[1].aspect, 2)
  assert.throws(() => parsePoses(['--cam', '1,2,3']), /--look or a --dir/)
})
