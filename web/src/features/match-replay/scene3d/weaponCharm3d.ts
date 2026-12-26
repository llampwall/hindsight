// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * weaponCharm3d.ts — THE PLAYERS' WEAPON CHARMS, hung on the weapon each holds in third person.
 *
 * The server serves each player's equipped weapon's charm (`weapon_coatings[].charm_key`, the
 * charm's `ocad`, `/api/matches/{id}/spartans`), and the weapon library index carries `charms`
 * (Go `weapons.CharmIndex`, `internal/weapons/charms.go`): `models` (charm `ocad` -> model key
 * `attach-<bloc>`) and `markers` (weapon model key -> its "charm" marker frame c64d3300, model
 * space of the third-person model, GLB axes, as a sight part's, `weaponModels3d.placedPart`).
 *
 * Made at load (CLAUDE.md, "Anything new that draws"): `prepare` loads every charm model the
 * match's players equip and puts one hidden copy of each in the scene for the warm-up; a charm hung
 * later is a clone of that compiled source (shared materials). A charm whose model was not
 * prepared is never hung, so nothing links late.
 *
 * The charm hangs at the marker's frame at scale 1 and swings from it (`charmSwing3d`, the
 * charm's `phmo` chain as a pendulum); its `ocad` marker record has a scale (+0x1c) that is not
 * read (INFERRED scale 1; docs/TODO.md).
 */
import * as THREE from 'three'

import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js'
import { shareShadowDepth } from './bodyShadow3d'
import { swingCharm } from './charmSwing3d'
import { IndexField, type FetchJson } from './indexField3d'

/** A weapon's "charm" marker frame: origin `p`, rotation `q` (x, y, z, w), GLB axes. */
export interface CharmFrame {
  p: [number, number, number]
  q: [number, number, number, number]
}

/** The weapon library index's `charms` field. */
export interface CharmIndex {
  models: Record<string, string>
  markers: Record<string, CharmFrame>
  /** Charm model key -> what its swing collides with (Go `weapons.CharmCollision`); absent: nothing. */
  collision: Record<string, CharmCollision>
}

/**
 * A charm phmo's gun proxy and charm sphere (Go `weapons.CharmCollision`, GLB axes): the keyframed
 * hull on node `hullNode` (0, the marker frame) as planes (nx, ny, nz, d; n.p + d <= 0 inside) with
 * its convex radius, the charm sphere's center in node `sphereNode` and radius, and whether the
 * self-collision pairs hold {hull, sphere}.
 */
export interface CharmCollision {
  hullNode: number
  hullRadius: number
  planes: [number, number, number, number][]
  sphereNode: number
  sphereCenter: [number, number, number]
  sphereRadius: number
  pair: boolean
}

/** A charm to hang: its loaded model (the source, cloned) and the weapon's marker frame. */
export interface WeaponCharm {
  key: string
  model: THREE.Object3D
  frame: CharmFrame
  /** What its swing collides with; null: nothing. */
  collision?: CharmCollision | null
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null
}

function nums(v: unknown, n: number): v is number[] {
  return Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'number' && Number.isFinite(x))
}

/** parseCharmIndex reads `charms` out of the weapon library index (null: absent); malformed entries are dropped. */
export function parseCharmIndex(doc: unknown): CharmIndex | null {
  if (!isRecord(doc) || !isRecord(doc.charms)) return null
  const raw = doc.charms
  const out: CharmIndex = { models: {}, markers: {}, collision: {} }
  if (isRecord(raw.models)) {
    for (const [ocad, key] of Object.entries(raw.models)) {
      if (/^[0-9a-f]{8}$/.test(ocad) && typeof key === 'string' && /^attach-[0-9a-f]{8}$/.test(key)) out.models[ocad] = key
    }
  }
  if (isRecord(raw.markers)) {
    for (const [weapon, f] of Object.entries(raw.markers)) {
      if (!isRecord(f) || !nums(f.p, 3) || !nums(f.q, 4)) continue
      out.markers[weapon] = { p: [f.p[0], f.p[1], f.p[2]], q: [f.q[0], f.q[1], f.q[2], f.q[3]] }
    }
  }
  if (isRecord(raw.collision)) {
    for (const [key, c] of Object.entries(raw.collision)) {
      if (!/^attach-[0-9a-f]{8}$/.test(key) || !isRecord(c) || !Array.isArray(c.planes) || !nums(c.sphereCenter, 3)) continue
      if (typeof c.hullNode !== 'number' || typeof c.sphereNode !== 'number' || typeof c.hullRadius !== 'number' || typeof c.sphereRadius !== 'number') continue
      const planes = c.planes.filter((p): p is number[] => nums(p, 4)).map((p) => [p[0], p[1], p[2], p[3]] as [number, number, number, number])
      if (planes.length === 0) continue
      out.collision[key] = {
        hullNode: c.hullNode, hullRadius: c.hullRadius, planes, sphereNode: c.sphereNode,
        sphereCenter: [c.sphereCenter[0], c.sphereCenter[1], c.sphereCenter[2]], sphereRadius: c.sphereRadius, pair: c.pair === true,
      }
    }
  }
  return out
}

/** The weapon marker a charm hangs at ("charm", Go `weaponicons.CharmMarker`), as the first-person index's effect markers name it. */
export const CHARM_MARKER = 'c64d3300'

/** The name of a hung charm's copy under the weapon copy. */
export const CHARM_NAME = 'weapon-charm'

/** charmChanged: whether `hangCharm(weapon, charm)` would change what hangs on `weapon`. */
export function charmChanged(weapon: THREE.Object3D, charm: WeaponCharm | null): boolean {
  const hung = weapon.children.find((c) => c.name === CHARM_NAME) ?? null
  return (hung?.userData.charmSource ?? null) !== (charm?.model ?? null)
}

/**
 * hangCharm hangs `charm` on weapon copy `weapon` (a child at the marker frame, scale 1), replacing
 * the one hung before if it differs; null takes any hung charm off. Only re-clones on change.
 */
export function hangCharm(weapon: THREE.Object3D | null, charm: WeaponCharm | null): void {
  if (!weapon) return
  const hung = weapon.children.find((c) => c.name === CHARM_NAME) ?? null
  if (hung && charm && hung.userData.charmSource === charm.model) return
  hung?.removeFromParent()
  if (!charm) return
  const copy = cloneSkinned(charm.model) // a skinned charm needs its own skeleton
  copy.name = CHARM_NAME
  copy.userData.charmSource = charm.model
  copy.userData.charm = charm.key
  copy.position.set(charm.frame.p[0], charm.frame.p[1], charm.frame.p[2])
  copy.quaternion.set(charm.frame.q[0], charm.frame.q[1], charm.frame.q[2], charm.frame.q[3])
  copy.scale.setScalar(1)
  // Hung after the warm-up gave every caster its kind's shadow material, and a clone does not carry it over.
  copy.traverse((o) => { if ((o as THREE.Mesh).isMesh) shareShadowDepth(o as THREE.Mesh) })
  weapon.add(copy)
  swingCharm(copy, charm.collision ?? null)
}

/** What a match's charms need: each player's charm per weapon model key. */
export type CharmKeyOf = (xuid: string, weaponKey: string) => string | null

export class WeaponCharms {
  private readonly field: IndexField<CharmIndex>
  private readonly loaded: (key: string) => Promise<THREE.Object3D | null>
  private readonly charmKeyOf: CharmKeyOf
  private index: CharmIndex | null = null
  /** Loaded charm models by charm `ocad`; only these are ever hung. */
  private readonly models = new Map<string, THREE.Object3D>()
  private readonly warm: THREE.Object3D[] = []

  /**
   * `indexUrl`: the weapon library (`WeaponModels.base`); `loaded`: a library model by key, once
   * loaded (`WeaponModels.attachmentLoaded`); `charmKeyOf`: the player's charm on a weapon
   * (`SpartanArmory.charmKey`).
   */
  constructor(indexUrl: string, loaded: (key: string) => Promise<THREE.Object3D | null>, charmKeyOf: CharmKeyOf, fetchJson?: FetchJson) {
    this.field = new IndexField(indexUrl, parseCharmIndex, fetchJson)
    this.loaded = loaded
    this.charmKeyOf = charmKeyOf
  }

  /**
   * prepare loads the models of `charms` (the match's charm `ocad`s) and puts one hidden copy of
   * each under `root` for the warm-up; returns the copies.
   */
  async prepare(charms: Iterable<string>, root: THREE.Object3D): Promise<THREE.Object3D[]> {
    const wanted = [...new Set(charms)]
    if (wanted.length === 0) return []
    this.index = await this.field.read()
    if (!this.index) return []
    const out: THREE.Object3D[] = []
    for (const ocad of wanted) {
      if (this.models.has(ocad)) continue
      const key = this.index.models[ocad]
      const model = key ? await this.loaded(key) : null
      if (!model) {
        console.warn(`3D replay: charm ${ocad} not drawn (${key ? `model ${key} not loaded` : 'not in the weapon index'})`)
        continue
      }
      this.models.set(ocad, model)
      const copy = cloneSkinned(model)
      copy.name = `charm-warm:${ocad}`
      copy.visible = false
      root.add(copy)
      this.warm.push(copy)
      out.push(copy)
    }
    return out
  }

  /** sources: the prepared charm models (`prepare`), the only ones `charmFor` returns; the first-person rigs warm a copy of each (`FirstPersonArms3d.prepareCharms`). */
  sources(): THREE.Object3D[] {
    return [...this.models.values()]
  }

  /** charmFor: player `xuid`'s charm on weapon model `weaponKey`, null without one (or not prepared, or no marker). */
  charmFor(xuid: string, weaponKey: string | null): WeaponCharm | null {
    if (!weaponKey || !this.index) return null
    const ocad = this.charmKeyOf(xuid, weaponKey)
    const model = ocad ? this.models.get(ocad) : undefined
    const frame = this.index.markers[weaponKey]
    if (!ocad || !model || !frame) return null
    return { key: ocad, model, frame, collision: this.index.collision[this.index.models[ocad]] ?? null }
  }

  dispose(): void {
    for (const c of this.warm) c.removeFromParent()
    this.warm.length = 0
    this.models.clear()
    this.field.dispose()
  }
}
