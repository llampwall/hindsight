// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * corpses3d.ts — THE DEAD'S BODIES: one Spartan copy per recent death, in the victim's armor once
 * it is ready (`armory3d.Dress`, otherwise the default armor tinted for its team), that falls to
 * a ragdoll (its bake, `ragdollBake3d`, replayed at the death's age) then stays where it ended up
 * until the victim respawns (`corpseLife3d.bodyShown`). While the bake is not ready, the body falls through the
 * game's death clips (`fall3d`).
 *
 * Copies are kept from one frame to the next by key (victim and tint) and reused: a copy carries
 * nothing of the death it shows, everything is re-set each frame from the death and its age; it
 * is remade when the victim's outfit arrives. A new Spartan source (a reload) releases all copies.
 *
 * A body settled past its bake's end costs no pose work after the frame that settles it: the
 * final pose is applied and its matrices brought up to date once, and the copy's root is frozen
 * (`matrixWorldAutoUpdate` false) so the frame's matrix walk, skeleton updates and the body-cull
 * sphere fit all skip it. A frame that would move the picture (an earlier instant, a clip fall,
 * the head hidden again) unfreezes it and re-poses; its frozen matrices stay right until then,
 * nothing above the root moving.
 */
import * as THREE from 'three'

import type { Dress } from './armory3d'
import type { BakedLight } from './bakedLightShader'
import { spartanClipsOf } from './clips3d'
import { linkThenShow } from './compileReady3d'
import { newClipMix } from './clipSample3d'
import { drawRecorder } from './drawRecorder3d'
import { deathMix, fallHeading, fallPlacement, fallPose, fallsBackward, type FallKind, type FallPose } from './fall3d'
import { BODY_CENTER } from './body3d'
import { assignPlayerProbes, onAtlas, playerAtlasVariant, type CarriedReflection } from './playerProbe3d'
import { poseSpartan } from './pose3d'
import { SAMPLE_RATE, poseBake, type RagdollBake } from './ragdollBake3d'
import { bonesOf } from './ragdollBones3d'
import { copySpartan, releaseSpartan, syncSpartanMerge, type SpartanCopy } from './spartan3d'
import { aimDirThree } from './tracks3d'

/** What needs to be known about a death to place its body. */
export interface Corpse {
  /** Victim's feet at death (three.js axes). */
  at: THREE.Vector3
  /** The impulse: horizontal, unit length. */
  dir: THREE.Vector3
  /** Victim's heading at death (degrees). */
  h: number
  kind: FallKind
}

/** At most this many bodies at once: past that, the most recent ones win. */
const MAX_CORPSES = 24

interface Body {
  copy: SpartanCopy
  /** The outfit the copy wears (null: the default armor). */
  dress: Dress | null
  /** The body's spot, at the feet (the fall's slide and launch); the copy rotates there to its heading. */
  holder: THREE.Group
  /** The copy's bones aligned to a bake's names (`names`), read once per name list. */
  names: readonly string[] | null
  bones: (THREE.Bone | undefined)[]
  /** The copy's pelvis and head bones (by name, read once). */
  pelvis: THREE.Bone | null | undefined
  head: THREE.Bone | null | undefined
  /** Its programs are linked (`linkThenShow`): until then the body is posed but not drawn. */
  ready: boolean
  /**
   * The death this copy was last posed for, or null when its last frame re-posed nothing settled.
   * The frozen state belongs to this death, not the copy: a copy reused for another death (the
   * victim's next one, a seek to another moment) re-poses unless it is claimed by this same `c`
   * and that frame is settled (`add`), and every copy no death claimed is cleared here (`end`).
   */
  settledFor: Corpse | null
  /** Every bone of the copy (`bonesOf`, read once), for the stopgap's ground hold. */
  allBones?: THREE.Bone[]
}

const lowest = new THREE.Vector3()

/**
 * holdAboveGround raises `holder` (its position, three axes) so that no bone in `bones` (posed
 * under it) is below height `groundY`; a body already above it is left as it is. Updates the
 * holder's world matrices.
 */
export function holdAboveGround(holder: THREE.Object3D, bones: readonly THREE.Bone[], groundY: number): void {
  holder.updateMatrixWorld(true)
  let min = Infinity
  for (const b of bones) min = Math.min(min, lowest.setFromMatrixPosition(b.matrixWorld).y)
  if (!(min < groundY)) return
  holder.position.y += groundY - min
  holder.updateMatrixWorld(true)
}

export class Corpses3d {
  private source: THREE.Object3D | null = null
  private readonly bodies = new Map<string, Body[]>()
  private readonly used = new Map<string, number>()
  private count = 0
  private readonly pose: FallPose = { u: 0, slide: 0, lift: 0 }
  private readonly mix = newClipMix(4, 0)
  private readonly facing = new THREE.Vector3()
  private readonly parent: THREE.Object3D
  /**
   * The reflection at a point, the one living players take (`Lighting.reflectionAt`; reflections
   * off: null): a body keeps the look it had the frame before it died. Without one, bodies stand
   * with no probe.
   */
  private readonly probeAt: (position: THREE.Vector3) => THREE.Texture | CarriedReflection | null
  /** The map's baked light, grafted onto copies when they are created (`copySpartan`). */
  private readonly baked: BakedLight | null
  /** Per body key, the last body drawn: its fall and its pelvis (world), read by the death camera. */
  private readonly centers = new Map<string, { fall: Corpse | null; center: THREE.Vector3; body?: Body }>()
  /** Per body copy, its bones by name (`boneOf`), read once per name. */
  private readonly bonesByName = new WeakMap<Body, Map<string, THREE.Bone | null>>()
  private readonly probePoint = new THREE.Vector3()

  constructor(parent: THREE.Object3D, probeAt?: (position: THREE.Vector3) => THREE.Texture | CarriedReflection | null, baked: BakedLight | null = null) {
    this.parent = parent
    this.probeAt = probeAt ?? (() => null)
    this.baked = baked
  }

  /** begin opens a frame; `source` is the game's Spartan (null until it loads). */
  begin(source: THREE.Object3D | null): void {
    if (source !== this.source) {
      this.releaseAll()
      this.source = source
    }
    this.used.clear()
    this.count = 0
  }

  /** Prepares a hidden copy without claiming it for a death. */
  prepare(key: string, tint: THREE.Color, dress: Dress | null): THREE.Object3D | null {
    const list = this.bodies.get(key)
    const available = list?.find((body) => body.dress === dress)
    if (available) return available.holder
    const n = this.used.get(key) ?? 0
    const body = this.take(key, tint, dress)
    if (n) this.used.set(key, n)
    else this.used.delete(key)
    if (body) body.holder.visible = false
    return body?.holder ?? null
  }

  /**
   * add places body `c`, `t` seconds after death, in victim's outfit `dress` (null: the default
   * armor tinted `tint`), key `key`. `bake`: its ragdoll bake once it is ready
   * (`ragdollBake3d`), otherwise the fall through the game's death clips. Settled at its last
   * draw (baked, past the bake's end, head shown, `settled`), a body is not re-posed while the
   * picture would not move: its root stays frozen and the last pose holds; any frame that would
   * move it re-poses and the next settled frame refreezes it.
   */
  add(c: Corpse, t: number, tint: THREE.Color, key: string, dress: Dress | null = null, bake: RagdollBake | null = null, hideHead = false): void {
    if (!this.source || this.count >= MAX_CORPSES) return
    const body = this.take(key, tint, dress)
    if (!body) return
    this.count++
    drawRecorder.adds++
    // The programs' link can land between frames (`take`): a settled copy becomes visible with it.
    body.holder.visible = body.ready
    const settled = !!bake && !hideHead && t * SAMPLE_RATE >= bake.count - 1
    // The frozen state belongs to the death it was posed for: re-pose unless this same death
    // already posed a settled frame on this copy (`end` clears it when no death claims the copy).
    const reposing = body.settledFor !== c || !settled
    if (reposing) {
      body.holder.matrixWorldAutoUpdate = true
      this.placeBody(body, c, t, bake)
      // The head: hidden while the death camera starts inside it (hideCorpseHead), else whole.
      body.head ??= findBone(body.copy.rig.root, HEAD_BONE)
      if (body.head && (hideHead || body.head.scale.x !== 1)) body.head.scale.setScalar(hideHead ? HIDDEN_SCALE : 1)
      body.holder.updateMatrixWorld(true)
      if (settled) body.holder.matrixWorldAutoUpdate = false
    } else {
      // The picture already is the final pose and the root is frozen: the world matrices hold
      // (nothing above the holder moves) and the frame's cull fit already fitted the same pose.
    }
    body.settledFor = settled ? c : null
    body.pelvis ??= findBone(body.copy.rig.root, PELVIS_BONE)
    const entry = this.centers.get(key) ?? { fall: null as Corpse | null, center: new THREE.Vector3() }
    if (reposing) {
      // The pelvis (world) as posed this frame; a settled body keeps its last posed center instead
      // (nothing above the frozen root moves, the frame's cull fit already fitted the same pose).
      if (body.pelvis) body.pelvis.getWorldPosition(entry.center)
      else entry.center.copy(body.holder.position)
      entry.fall = c
      entry.body = body
    } else if (!entry.fall) entry.fall = c
    this.centers.set(key, entry)
  }

  /**
   * centerOf: the pelvis (world, three axes) of the last body drawn under `key` for the fall `c`,
   * written to `out`; null when that body was never drawn. It moves with the ragdoll (the bake's
   * pelvis track) while the body's feet (`bake.feet`) stay at the death spot; a settled body keeps
   * the pelvis of its last posed frame, and once the body is no longer drawn (removed after its
   * hold) it stays where the body was last drawn.
   */
  centerOf(key: string, c: Corpse, out: THREE.Vector3): THREE.Vector3 | null {
    const e = this.centers.get(key)
    return e && e.fall === c ? out.copy(e.center) : null
  }

  /**
   * boneOf: the world matrix of bone `name` of the last body drawn under `key` for the fall `c`, as
   * posed this frame (or at its settled pose), written to `out`; false when that body was not drawn
   * this frame or has no such bone.
   */
  boneOf(key: string, c: Corpse, name: string, out: THREE.Matrix4): boolean {
    const e = this.centers.get(key)
    const body = e?.fall === c ? e.body : undefined
    if (!body || !(this.used.get(key) ?? 0) || !body.holder.visible) return false
    let names = this.bonesByName.get(body)
    if (!names) this.bonesByName.set(body, (names = new Map()))
    let bone = names.get(name)
    if (bone === undefined) names.set(name, (bone = findBone(body.copy.rig.root, name)))
    if (!bone) return false
    out.copy(bone.matrixWorld)
    return true
  }

  private placeBody(body: Body, c: Corpse, t: number, bake: RagdollBake | null): void {
    if (bake) {
      if (body.names !== bake.names) {
        const byName = new Map(bonesOf(body.copy.rig.root).map((b) => [b.name, b]))
        body.bones = bake.names.map((n) => byName.get(n))
        body.names = bake.names
      }
      body.holder.position.copy(bake.feet)
      body.copy.rig.root.rotation.set(0, bake.yaw, 0)
      poseBake(bake, t, body.bones)
      this.illuminate(body)
      return
    }
    this.fall(body, c, t)
    this.illuminate(body)
  }

  /**
   * illuminate: the body's armor carries the reflection at the point where it stands, picked like a
   * living player's (its feet plus BODY_CENTER, `replayScene3d`), then its merged draw follows it
   * (`spartanMerge3d`, behind `window.__it3dSpartanMerge`).
   */
  private illuminate(body: Body): void {
    body.holder.getWorldPosition(this.probePoint)
    this.probePoint.y += BODY_CENTER
    assignPlayerProbes(body.copy.materials, this.probeAt(this.probePoint))
    syncSpartanMerge(body.copy)
  }

  /** fall places the body through the game's death clips (the bake is not ready). */
  private fall(body: Body, c: Corpse, t: number): void {
    const clips = this.source ? spartanClipsOf(this.source) : null
    const p = fallPose(t, c.kind, this.pose)
    const [fx, , fz] = aimDirThree(c.h, 0)
    const backward = fallsBackward(c.dir, this.facing.set(fx, 0, fz))
    const mix = clips ? deathMix(t, c.kind, backward, clips, this.mix) : null
    poseSpartan(body.copy.rig, { h: fallHeading(c.h, c.dir, backward, p.u), p: 0, mix })
    fallPlacement(c.at, c.dir, p, body.holder.position)
    // The root never goes below the death spot (`fallPlacement`: a horizontal slide and a hop),
    // but the landing clip lowers the bones under it: no bone of the stopgap goes below the
    // death spot's ground height.
    body.allBones ??= bonesOf(body.copy.rig.root)
    holdAboveGround(body.holder, body.allBones, c.at.y)
  }

  /** end hides the copies no death claimed this frame, clearing the settled state they carried. */
  end(): void {
    for (const [key, list] of this.bodies) {
      const n = this.used.get(key) ?? 0
      for (let i = n; i < list.length; i++) {
        list[i].holder.visible = false
        // No death claims this copy: its frozen pose belongs to a death it no longer shows.
        if (list[i].settledFor !== null) {
          list[i].settledFor = null
          list[i].holder.matrixWorldAutoUpdate = true
        }
      }
    }
  }

  dispose(): void {
    this.releaseAll()
  }

  private take(key: string, tint: THREE.Color, dress: Dress | null): Body | null {
    let list = this.bodies.get(key)
    if (!list) {
      list = []
      this.bodies.set(key, list)
    }
    const n = this.used.get(key) ?? 0
    // Any copy wearing another outfit is released: the next one, slid into its place, is checked in turn.
    while (n < list.length && list[n].dress !== dress) {
      release(list[n])
      list.splice(n, 1)
    }
    if (n >= list.length) {
      const copy = this.source ? copySpartan(this.source, tint, dress, this.baked) : null
      if (!copy) return null
      const holder = new THREE.Group()
      holder.add(copy.rig.root)
      this.parent.add(holder)
      const body: Body = { copy, dress, holder, names: null, bones: [], pelvis: undefined, head: undefined, ready: true, settledFor: null }
      list.splice(n, 0, body)
      // Linked in the state it draws in: the grafted armor under the probe atlas the body will carry
      // (`illuminate`; its slot is a uniform, set at the death).
      const atlas = playerAtlasVariant()
      if (atlas) withAtlas(copy.materials, atlas)
      // A copy's materials are its own, made after the load's warm-up (the copies are fronted after
      // the first frame, `prepCorpses`): linked off the main thread, the body hidden meanwhile
      // (they linked inside draws at the first deaths, 1 to 3.4 s each, Breaker 2026-11-30).
      body.ready = linkThenShow(holder, () => { body.ready = true }, false, 'corpse')
    }
    this.used.set(key, n + 1)
    return list[n]
  }

  private releaseAll(): void {
    for (const list of this.bodies.values()) for (const b of list) release(b)
    this.bodies.clear()
    this.used.clear()
  }
}

function release(b: Body): void {
  releaseSpartan(b.copy)
  b.holder.removeFromParent()
}

/** The Spartan rig's pelvis and head bones (the ragdoll drives them, `ragdollBones3d`). */
const PELVIS_BONE = 'b_pelvis'
const HEAD_BONE = 'b_head'
/** A hidden head: its bone scaled to almost nothing (a zero scale makes a singular matrix). */
const HIDDEN_SCALE = 1e-4

function findBone(root: THREE.Object3D, name: string): THREE.Bone | null {
  let found: THREE.Bone | null = null
  root.traverse((o) => { if (!found && (o as THREE.Bone).isBone && o.name === name) found = o as THREE.Bone })
  return found
}

/** withAtlas puts every grafted standard material of a new copy on the probe atlas (`onAtlas`'s rule). */
function withAtlas(materials: readonly THREE.Material[], atlas: THREE.Texture): void {
  const pick = onAtlas(atlas)
  for (const m of materials) {
    if (!(m instanceof THREE.MeshStandardMaterial)) continue
    const t = pick(m)
    if (t) m.envMap = t
  }
}
