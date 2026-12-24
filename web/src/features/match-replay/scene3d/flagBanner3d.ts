// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * flagBanner3d.ts — THE CTF FLAG DRESSED WITH ITS TEAM BANNER (`flagBanner3dModel`).
 *
 * A dressed flag is a copy of the flag model with the banner's quads as children, at the marker
 * of the team effects: the cloth (alpha blended, the effect's constant opacity) and the team's
 * emblem (additive, its own opacity). Both are unlit (the game's particles carry their own light),
 * double-sided and do not write depth. All copies share the cloth's film-time animation.
 *
 * Color: the effect's color is a white constant; the team color is applied at runtime. The cloth
 * takes the ink the caller gives for the flag's team (the side ink of the followed point of view,
 * so the allied flag shows the allied color); a flag of no team keeps the effect's white. The
 * emblem stays white and additive, so it reads as a lighter shape over the tinted cloth.
 *
 * One dressed copy per (flag, team), built once the index and the model are loaded; until then
 * (and for a weapon without a banner) the bare model is used. The copies share the model's
 * geometries and materials; the banner's own are released by `dispose`.
 */
import { drawOnce } from './singlePass3d'
import { linkThenShow } from './compileReady3d'
import * as THREE from 'three'

import {
  BANNER_UP,
  clothLayerAt,
  type ClothAnimation,
  emblemFileOf,
  parseBanners,
  quadCenter,
  type BannerLayer,
  type BannerTable,
  type FlagBanner,
} from './flagBanner3dModel'
import { IndexField, libraryTexture, libraryTextureLoaded, type FetchJson } from './indexField3d'
import { sideInkOf } from './objectives3dModel'
import type { Action3dInputs } from './action3dInputs'
import type { InkCache } from './actionKit'

/** The effect's own color, a white constant (three's default color). */
const EFFECT_WHITE = new THREE.Color()

/**
 * flagBannerInk — the ink of the banner of a flag of team `team`: the side ink of that team from
 * the followed point of view (`sideInkOf`, the objectives' own rule, so it follows the user's
 * side colors), null for a flag of no team or a team the point of view does not place.
 */
export function flagBannerInk(
  inputs: Pick<Action3dInputs, 'allegiance' | 'inks'>,
  team: number,
  ink: Pick<InkCache, 'of'>,
): THREE.Color | null {
  // A banner is in the world: the side's disposition in-world color.
  const css = sideInkOf(inputs.allegiance, inputs.inks.teamWorldOf)(team)
  return css === null ? null : ink.of(css)
}

interface ClothStrip {
  sheet: ClothAnimation
  texture: THREE.Texture
  layer: number
}

// libraryTexture flips the source image on decode. The sheet's first frame is the TOP row.
function setClothLayer(strip: ClothStrip, seconds: number): void {
  const layer = clothLayerAt(strip.sheet, seconds)
  if (layer === strip.layer) return
  strip.layer = layer
  strip.texture.offset.y = (strip.sheet.layers - 1 - layer) / strip.sheet.layers
}

export class FlagBanners {
  private readonly table: IndexField<BannerTable>
  private readonly base: string
  private readonly dressedByTeam = new Map<string, { model: THREE.Object3D; dressed: THREE.Object3D; cloth: THREE.MeshBasicMaterial; shown: { value: boolean }; ready: Promise<void> }>()
  private readonly textures = new Map<string, THREE.Texture>()
  private readonly strips: ClothStrip[] = []
  private seconds = 0
  private readonly geometry = new THREE.PlaneGeometry(1, 1)
  private readonly materials: THREE.Material[] = []

  /** `base`: the served folder of the weapon library (its index, its models and banner images). */
  constructor(base: string, fetchJson?: FetchJson) {
    this.base = base
    this.table = new IndexField(base, parseBanners, fetchJson)
  }

  /**
   * dress — the flag model `model` (weapon key `key`) with the banner of team `team` (null: a flag
   * of no team), its cloth tinted `ink` (null: the effect's white); `model` itself while the index
   * is not read, when the weapon has no banner, or while the banner's programs are still linking
   * (`linkThenShow`). All copies of one team share the cloth's tint.
   *
   * The dressed source is handed out only once its banner is shown: a caller's pool clones the
   * source (`WeaponModelPool`), and a clone taken while the banner group was still hidden kept it
   * hidden for good (the flag at home on its stand, cloned at its first draw, showed a bare pole
   * while the carried copy, cloned later, had its cloth).
   */
  dress(model: THREE.Object3D, key: string, team: number | null, ink: THREE.Color | null): THREE.Object3D {
    const banner = this.table.get()?.[key]
    if (!banner) return model
    const id = `${key}:${team ?? 'none'}`
    let entry = this.dressedByTeam.get(id)
    if (entry?.model !== model) {
      const dressed = model.clone()
      const shown = { value: false }
      const { group, cloth, ready } = this.bannerOf(banner, team, shown)
      dressed.add(group)
      entry = { model, dressed, cloth, shown, ready }
      this.dressedByTeam.set(id, entry)
    }
    entry.cloth.color.copy(ink ?? EFFECT_WHITE)
    return entry.shown.value ? entry.dressed : model
  }

  /**
   * prepare — at load: the flag model `model` (weapon key `key`) dressed with team `team`'s banner,
   * resolved once the banner is linked and shown (the same source `dress` hands out from then on),
   * or `model` itself when the weapon has no banner. The banner and the copies made from it are then
   * in the scene before the warm-up, not built at the flag's first frame (two late links per team
   * at the countdown, Aquarius 2026-12-21). The cloth's ink is set by the first `dress` that draws.
   */
  async prepare(model: THREE.Object3D, key: string, team: number | null): Promise<THREE.Object3D> {
    await this.table.read()
    const out = this.dress(model, key, team, null)
    const entry = this.dressedByTeam.get(`${key}:${team ?? 'none'}`)
    if (!entry) return out
    await entry.ready
    return entry.dressed
  }

  /** One UV translation per sheet for the whole scene. Pool clones share their source material. */
  update(seconds: number): void {
    this.seconds = seconds
    for (let i = 0; i < this.strips.length; i++) setClothLayer(this.strips[i], seconds)
  }

  dispose(): void {
    this.table.dispose()
    this.geometry.dispose()
    for (const m of this.materials) m.dispose()
    for (const t of this.textures.values()) t.dispose()
    this.materials.length = 0
    this.strips.length = 0
    this.textures.clear()
    this.dressedByTeam.clear()
  }

  private bannerOf(banner: FlagBanner, team: number | null, shown: { value: boolean }): { group: THREE.Group; cloth: THREE.MeshBasicMaterial; ready: Promise<void> } {
    const group = new THREE.Group()
    group.name = 'team-banner'
    const cloth = this.quad(banner, banner.cloth, banner.cloth.files[0], 0)
    const imageReady = banner.animation ? this.animateCloth(cloth.material, banner.animation) : Promise.resolve()
    group.add(cloth)
    const emblem = emblemFileOf(banner.emblem, team)
    if (banner.emblem && emblem) group.add(this.quad(banner, banner.emblem, emblem, 1))
    // Made at the flag's first dress, after the load's warm-up: shown once its programs are linked
    // (`linkThenShow`), not linked inside its first draw (0.5 s after ready on Breaker, 2026-11-30).
    let linked!: () => void
    const ready = new Promise<void>((resolve) => { linked = resolve })
    group.visible = linkThenShow(group, () => { group.visible = true; shown.value = true; linked() }, false, 'flag-banner')
    shown.value = group.visible
    if (group.visible) linked()
    return { group, cloth: cloth.material, ready: Promise.all([ready, imageReady]).then(() => undefined) }
  }

  /** Keep the static cloth if the sheet is missing or truncated. Swapping one map for another
   * retains the program linked at load. Emblems use their own maps and never get this transform. */
  private async animateCloth(material: THREE.MeshBasicMaterial, sheet: ClothAnimation): Promise<void> {
    const texture = this.texture(sheet.file)
    await libraryTextureLoaded(texture)
    const image = texture.image as { height: number } | null
    if (!image?.height || image.height % sheet.layers || !this.textures.has(sheet.file)) return
    if (!this.strips.some((s) => s.texture === texture)) {
      texture.repeat.y = 1 / sheet.layers
      // Whole-sheet mip levels blend adjacent frames at a distance.
      texture.generateMipmaps = false
      texture.minFilter = THREE.LinearFilter
      const strip = { sheet, texture, layer: -1 }
      setClothLayer(strip, this.seconds)
      this.strips.push(strip)
    }
    material.map = texture
  }

  /** quad — one layer's quad: unit plane scaled to the layer, its +X along `across`, +Y up. */
  private quad(banner: FlagBanner, layer: BannerLayer, file: string, order: number): THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> {
    const material = drawOnce(new THREE.MeshBasicMaterial({
      map: this.texture(file),
      transparent: true,
      opacity: layer.alpha,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: layer.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    }))
    this.materials.push(material)
    const mesh = new THREE.Mesh(this.geometry, material)
    const across = new THREE.Vector3(...layer.across)
    const up = new THREE.Vector3(...BANNER_UP)
    mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(across, up, new THREE.Vector3().crossVectors(across, up)))
    mesh.position.set(...quadCenter(banner.marker, layer))
    mesh.scale.set(layer.width, layer.height, 1)
    mesh.renderOrder = order
    mesh.castShadow = false
    mesh.receiveShadow = false
    // A see-through cloth: the team outline's mask would trace the whole quad as a rectangle
    // around the banner (`outline3d` hides `noOutline` meshes from its mask, as it does the shells).
    mesh.userData.noOutline = true
    return mesh
  }

  private texture(file: string): THREE.Texture {
    let t = this.textures.get(file)
    if (!t) {
      t = libraryTexture(`${this.base}/${file}`, (err) => {
        console.warn('replay 3D: banner image unavailable', file, err)
      })
      t.colorSpace = THREE.SRGBColorSpace
      this.textures.set(file, t)
    }
    return t
  }
}
