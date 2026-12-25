// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/** bench.ts: 7 players of 120 bones, two skeletons each, posed and handed to the card's array, by step. */
import * as THREE from 'three'

import '../../src/features/match-replay/scene3d/matrixWalk3d'

const PLAYERS = 7, BONES = 120, LAYERS = 3
const rnd = (() => { let s = 7; return () => ((s = (s * 48271) % 2147483647) / 2147483647) })()
interface Player { group: THREE.Group; root: THREE.Object3D; bones: THREE.Bone[]; parent: Int16Array; q: Float32Array; t: Float32Array; clips: Float32Array[]; skeletons: THREE.Skeleton[] }

function player(): Player {
  const group = new THREE.Group(), root = new THREE.Group(), bones: THREE.Bone[] = [], parent = new Int16Array(BONES)
  group.add(root)
  for (let i = 0; i < BONES; i++) {
    const b = new THREE.Bone()
    // A chain of limbs: most bones hang from one a few places back.
    const p = i === 0 ? -1 : Math.max(0, i - 1 - Math.floor(rnd() * 6))
    parent[i] = p
    b.position.set(rnd() * 0.1, rnd() * 0.1, rnd() * 0.1)
    b.quaternion.set(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5, rnd() + 0.5).normalize()
    ;(p < 0 ? root : bones[p]).add(b)
    bones.push(b)
  }
  group.updateMatrixWorld(true)
  // As the app's are served: 32-bit numbers, the last row exact.
  const inverses = () => bones.map((b) => { const m = b.matrixWorld.clone().invert(); m.elements.forEach((v, i) => { m.elements[i] = i % 4 === 3 ? (i === 15 ? 1 : 0) : Math.fround(v) }); return m })
  const skeletons = [new THREE.Skeleton(bones, inverses()), new THREE.Skeleton(bones, inverses())]
  const clips = Array.from({ length: LAYERS }, () => Float32Array.from({ length: BONES * 4 * 24 }, () => rnd() - 0.5))
  return { group, root, bones, parent, q: new Float32Array(4 * BONES), t: new Float32Array(3 * BONES), clips, skeletons }
}

const slerp = (d: Float32Array, o: number, a: Float32Array, ai: number, b: Float32Array, bi: number, t: number) => THREE.Quaternion.slerpFlat(d as unknown as number[], o, a as unknown as number[], ai, b as unknown as number[], bi, t)
function blend(p: Player, f: number): void {
  const s = new Float32Array(4)
  for (let l = 0; l < LAYERS; l++) {
    const c = p.clips[l], k0 = f % 24, k1 = (f + 1) % 24
    for (let i = 0; i < BONES; i++) {
      slerp(s, 0, c, 4 * (k0 * BONES + i), c, 4 * (k1 * BONES + i), 0.37)
      if (l === 0) p.q.set(s, 4 * i); else slerp(p.q, 4 * i, p.q, 4 * i, s, 0, 0.3)
    }
  }
  for (let i = 0; i < BONES; i++) { const x = p.q[4 * i], y = p.q[4 * i + 1], z = p.q[4 * i + 2], w = p.q[4 * i + 3], n = 1 / Math.hypot(x, y, z, w); p.q[4 * i] = x * n; p.q[4 * i + 1] = y * n; p.q[4 * i + 2] = z * n; p.q[4 * i + 3] = w * n; p.t[3 * i] = 0.05; p.t[3 * i + 1] = 0.01 * (i % 7); p.t[3 * i + 2] = 0.03 }
}

function refresh(o: THREE.Object3D): void {
  if (o.matrixAutoUpdate) o.updateMatrix()
  if (o.matrixWorldAutoUpdate) { if (o.parent === null) o.matrixWorld.copy(o.matrix); else o.matrixWorld.multiplyMatrices(o.parent.matrixWorld, o.matrix) }
  o.matrixWorldNeedsUpdate = false
  for (let i = 0; i < o.children.length; i++) if ((o.children[i] as THREE.Bone).isBone) refresh(o.children[i])
}

type Els = number[]
/** The flat rig: every bone's local and world matrices side by side, and where each is handed back. */
class Flat {
  readonly world = new Float64Array(12 * BONES)
  readonly locals: Els[]; readonly worlds: Els[]
  readonly inv: Float64Array[]
  constructor(readonly p: Player) {
    this.locals = p.bones.map((b) => b.matrix.elements); this.worlds = p.bones.map((b) => b.matrixWorld.elements)
    this.inv = p.skeletons.map((s) => { const v = new Float64Array(12 * BONES); s.boneInverses.forEach((m, i) => { const e = m.elements; for (let c = 0; c < 4; c++) for (let r = 0; r < 3; r++) v[12 * i + 3 * c + r] = e[4 * c + r] }); return v })
    for (const b of p.bones) b.matrixAutoUpdate = false
  }
  pose(): void {
    const { q, t, parent, root } = this.p, w = this.world, pe = root.matrixWorld.elements
    for (let i = 0; i < BONES; i++) {
      const x = q[4 * i], y = q[4 * i + 1], z = q[4 * i + 2], qw = q[4 * i + 3]
      const x2 = x + x, y2 = y + y, z2 = z + z, xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2, wx = qw * x2, wy = qw * y2, wz = qw * z2
      const l0 = 1 - (yy + zz), l1 = xy + wz, l2 = xz - wy, l4 = xy - wz, l5 = 1 - (xx + zz), l6 = yz + wx, l8 = xz + wy, l9 = yz - wx, l10 = 1 - (xx + yy), l12 = t[3 * i], l13 = t[3 * i + 1], l14 = t[3 * i + 2]
      let a0: number, a1: number, a2: number, a3: number, a4: number, a5: number, a6: number, a7: number, a8: number, a9: number, a10: number, a11: number
      const j = 12 * parent[i]
      if (j < 0) { a0 = pe[0]; a1 = pe[1]; a2 = pe[2]; a3 = pe[4]; a4 = pe[5]; a5 = pe[6]; a6 = pe[8]; a7 = pe[9]; a8 = pe[10]; a9 = pe[12]; a10 = pe[13]; a11 = pe[14] }
      else { a0 = w[j]; a1 = w[j + 1]; a2 = w[j + 2]; a3 = w[j + 3]; a4 = w[j + 4]; a5 = w[j + 5]; a6 = w[j + 6]; a7 = w[j + 7]; a8 = w[j + 8]; a9 = w[j + 9]; a10 = w[j + 10]; a11 = w[j + 11] }
      const o = 12 * i, L = this.locals[i], W = this.worlds[i]
      W[0] = w[o] = a0 * l0 + a3 * l1 + a6 * l2; W[1] = w[o + 1] = a1 * l0 + a4 * l1 + a7 * l2; W[2] = w[o + 2] = a2 * l0 + a5 * l1 + a8 * l2
      W[4] = w[o + 3] = a0 * l4 + a3 * l5 + a6 * l6; W[5] = w[o + 4] = a1 * l4 + a4 * l5 + a7 * l6; W[6] = w[o + 5] = a2 * l4 + a5 * l5 + a8 * l6
      W[8] = w[o + 6] = a0 * l8 + a3 * l9 + a6 * l10; W[9] = w[o + 7] = a1 * l8 + a4 * l9 + a7 * l10; W[10] = w[o + 8] = a2 * l8 + a5 * l9 + a8 * l10
      W[12] = w[o + 9] = a0 * l12 + a3 * l13 + a6 * l14 + a9; W[13] = w[o + 10] = a1 * l12 + a4 * l13 + a7 * l14 + a10; W[14] = w[o + 11] = a2 * l12 + a5 * l13 + a8 * l14 + a11
      L[0] = l0; L[1] = l1; L[2] = l2; L[4] = l4; L[5] = l5; L[6] = l6; L[8] = l8; L[9] = l9; L[10] = l10; L[12] = l12; L[13] = l13; L[14] = l14
    }
  }
  /** The card's array from the bones' own matrices, one hop away (whoever moved a bone after the pose is followed). */
  skin(k: number): void { skinFrom(this.worlds, this.inv[k], this.p.skeletons[k].boneMatrices as unknown as Float32Array) }
}
function skinFrom(worlds: Els[], inv: Float64Array, out: Float32Array): void {
  for (let i = 0, n = worlds.length; i < n; i++) {
    const e = worlds[i], b = 12 * i, o = 16 * i
    const a0 = e[0], a1 = e[1], a2 = e[2], a4 = e[4], a5 = e[5], a6 = e[6], a8 = e[8], a9 = e[9], a10 = e[10]
    for (let c = 0; c < 4; c++) {
      const x = inv[b + 3 * c], y = inv[b + 3 * c + 1], z = inv[b + 3 * c + 2]
      if (c < 3) { out[o + 4 * c] = a0 * x + a4 * y + a8 * z; out[o + 4 * c + 1] = a1 * x + a5 * y + a9 * z; out[o + 4 * c + 2] = a2 * x + a6 * y + a10 * z }
      else { out[o + 12] = a0 * x + a4 * y + a8 * z + e[12]; out[o + 13] = a1 * x + a5 * y + a9 * z + e[13]; out[o + 14] = a2 * x + a6 * y + a10 * z + e[14] }
    }
  }
}

/** Three's own Skeleton.update, kept by matrixWalk3d.ts under this name; the prototype's is ours. */
const three = (THREE.Skeleton.prototype as unknown as Record<symbol, (this: THREE.Skeleton) => void>)[Symbol.for('it3dSkeletonUpdate')]
const elsewhere = new Float64Array(12_000_000)
let walked = 0
const med = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1]
for (const cold of [false, true]) {
  const now = Array.from({ length: PLAYERS }, player), flats = Array.from({ length: PLAYERS }, player).map((p) => new Flat(p))
  // Both arms are the same players.
  flats.forEach((f, i) => { f.p.clips.forEach((c, l) => c.set(now[i].clips[l])); f.p.parent.set(now[i].parent) })
  const T: Record<string, number[]> = {}
  const time = (name: string, run: () => void) => { if (cold) for (let i = 0; i < elsewhere.length; i += 8) walked += elsewhere[i]; const t = performance.now(); run(); (T[name] ??= []).push(performance.now() - t) }
  for (let f = 0; f < (cold ? 240 : 1200); f++) {
    for (const p of now) { p.group.position.set(f, 1, 2); p.root.rotation.set(0, f / 30, 0) }
    for (const { p } of flats) { p.group.position.set(f, 1, 2); p.root.rotation.set(0, f / 30, 0); p.group.updateMatrix(); p.group.matrixWorld.copy(p.group.matrix); p.root.updateMatrix(); p.root.matrixWorld.multiplyMatrices(p.group.matrixWorld, p.root.matrix) }
    for (const p of now) { p.group.updateMatrix(); p.group.matrixWorld.copy(p.group.matrix) }
    time('blend (both ways)', () => { for (const p of now) blend(p, f) })
    flats.forEach((x, i) => { x.p.q.set(now[i].q); x.p.t.set(now[i].t) })
    time('now:  give the bones their pose', () => { for (const p of now) for (let i = 0; i < BONES; i++) { p.bones[i].quaternion.fromArray(p.q as unknown as number[], 4 * i); p.bones[i].position.fromArray(p.t as unknown as number[], 3 * i) } })
    time('now:  world matrices', () => { for (const p of now) refresh(p.root) })
    time('now:  skeletons', () => { for (const p of now) for (const s of p.skeletons) s.update() })
    time('three: skeletons', () => { for (const p of now) for (const s of p.skeletons) three.call(s) })
    time('flat: pose and world matrices', () => { for (const x of flats) x.pose() })
    time('flat: skeletons', () => { for (const x of flats) { x.skin(0); x.skin(1) } })
  }
  console.log(cold ? 'cold cache' : 'hot'); for (const [k, v] of Object.entries(T)) console.log(`  ${k.padEnd(34)} ${med(v.slice(v.length >> 1)).toFixed(3)} ms`)
}
if (walked !== 0) console.log(walked)
