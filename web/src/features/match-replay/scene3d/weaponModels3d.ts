// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * weaponModels3d.ts — THE WEAPONS' 3D MODELS, pulled from the installed game (`cmd/mapmesh-build --armes`).
 *
 * One GLB per weapon, under its key: its identifier's family (the `weap` tag's GlobalID, 8
 * lowercase hex digits, the same rule as the server's `meshproto.CleArme`). The model's frame:
 * the map's three.js axes (X toward the barrel's muzzle, Y up), origin at the grip, in world units.
 * Each thrown grenade kind's projectile has its own, under `grenade<rank>` (`meshproto.CleGrenade`).
 * Each equipment object of the title's manifest has its own, under its `eqip` GlobalID (same form
 * as a weapon key); a power-up pad names its item by family, resolved by `equipmentKeys3d`.
 * The skinned Spartan (the game's skeleton, feet at the origin) has its own under `spartan`
 * (`meshproto.CleSpartan`), with the game's animations, stored beside its scene (`clips3d.spartanClipsOf`).
 *
 * A model loads on its first request and the view keeps its simple shape while waiting. Absent
 * (404: not built yet, or a weapon with no model), it is requested again after `RETRY_MS`: a
 * build started during viewing shows up with no page reload.
 *
 * Painted materials (`extras.surfaceBrute`) receive their raw masks into `userData.armorMaps`
 * (`armorLibrary3d.rawMaps`): the view paints the player's weapons with their coating
 * (`weaponCoat3d`).
 */
import * as THREE from 'three'
import type { LoadGate } from './loadGate3d'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'
import type { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'

import { isNotFound } from '@/lib/replay/queries'

import { disposeScene, rawMaps } from './armorLibrary3d'
import { clipsOf, registerSpartanClips, type GltfAnimationJson, type WeaponClips } from './clips3d'
import { measureSyncPhases } from './clipSample3d'
import { EquipmentKeys } from './equipmentKeys3d'
import { PadOffsets, type PadOffset } from './padOffsets3d'
import { HeldEquipmentTables, type HeldTables } from './heldEquipment3d'
import { IndexField } from './indexField3d'
import { parseHandIk, type HandIk, type HandIkTable } from './leftHandIk3d'
import { drawRecorder } from './drawRecorder3d'
import { darkMetalFallback } from './fallbackMetal3d'
import { drawHolograms, type HologramTextureLoader } from './energyField3d'
import { drawShieldMaterials } from './dropWallMaterial3d'
import { FlagBanners } from './flagBanner3d'
import { driveModelGlow, GlowAnimator } from './glowAnimation3d'
import { graftHeroLights } from './heroLightShader3d'
import { releasePickupOutline } from './itemOutline3d'
import { copyPerProbe, giveFiniteNormal, shadesFaceted } from './lighting'
import type { BakedLight } from './bakedLightShader'
import { assignPlayerProbes, markProbeRecipient, type CarriedReflection } from './playerProbe3d'
import { fetchMesh } from './meshFetch'
import { ReticleRanges, type SightPart } from './reticleRanges3d'
import { surfaceModelBytes } from './sessionResourceBytes3d'
import { withKtx2 } from './ktx2Textures3d'

/** Delay before requesting an absent model again (ms). */
const RETRY_MS = 15_000
/** The Spartan's key, `meshproto.CleSpartan`'s own. */
const SPARTAN_KEY = 'spartan'

/** weaponModelKey — the replay's model key for a weapon, null for an identifier that is not one. */
export function weaponModelKey(id: string): string | null {
  const m = /^(?:0[xX])?([0-9a-fA-F]{8})([0-9a-fA-F]{8})?$/.exec(id)
  if (!m) return null
  // A bare hex string carries only the family.
  if (!/^0[xX]/.test(id) && m[2]) return null
  return m[1].toLowerCase()
}

/** The separator of a weapon model's library key, the server's `weapons.WeaponModelPair.Key`. */
const WEAPON_MODEL_SEP = '@model-'

/**
 * weaponModelVariantKey — the library key of weapon `key` drawn as weapon model `weaponModel`
 * (a player's cosmetic "Weapon Model", StringID hex): `<key>@model-<hex>`, served as
 * `GET /api/weapons/<key>@model-<hex>.glb`. A weapon model id means something only in its own
 * weapon's list, so the key is always the pair.
 */
export function weaponModelVariantKey(key: string, weaponModel: string): string {
  return `${key}${WEAPON_MODEL_SEP}${weaponModel}`
}

/**
 * One player's carried weapon as the load made its held copy (`ReplayScene3d.prepareCarriedCopies`),
 * read as `window.__it3dHeldWeapons`: the weapon key, the weapon model his film names for it (null:
 * the default), and the library key the copy was made from (null: no model loaded, the bar).
 */
export interface HeldWeaponRecord {
  xuid: string
  weapon: string
  weaponModel: string | null
  drawn: string | null
}

/** publishHeldWeapons sets `window.__it3dHeldWeapons` (plain records, no scene references). */
export function publishHeldWeapons(records: readonly HeldWeaponRecord[]): void {
  if (typeof window === 'undefined') return
  ;(window as { __it3dHeldWeapons?: readonly HeldWeaponRecord[] }).__it3dHeldWeapons = Object.freeze(records.map((r) => Object.freeze({ ...r })))
}

/** baseKey: the weapon key of a library key (a weapon model's key loses its `@model-` part). */
function baseKey(key: string): string {
  const i = key.indexOf(WEAPON_MODEL_SEP)
  return i < 0 ? key : key.slice(0, i)
}

function noProgress(): void {}

type Entry = { model: THREE.Object3D } | { loading: Promise<void> } | { absentUntil: number }

export class WeaponModels {
  private readonly entries = new Map<string, Entry>()
  private readonly owned: THREE.Object3D[] = []
  /** The vehicle shield textures (drawShieldMaterials), disposed with the pool. */
  private shieldTextures: THREE.Texture[] = []
  private readonly abort = new AbortController()
  readonly base: string
  /**
   * The current match's load gate, tracked for its still-pending model loads. Mutable (`useGate`):
   * this library may be session-cached (`sessionAssetCache3d`) and reused by a later match whose
   * own gate must see any load this library starts from then on, not the gate of whichever match
   * first built it.
   */
  private _gate?: LoadGate
  get gate(): LoadGate | undefined { return this._gate }
  /** useGate rebinds the match load gate this library tracks new loads against; called by the caller when a cached instance is handed to a new match. */
  useGate(gate?: LoadGate): void { this._gate = gate }
  /** The red-reticle ranges and zoom magnifications of the library's index (served at `base`). */
  readonly reticles: ReticleRanges
  /** The team banners of the library's index (the CTF flag's). */
  private readonly banners: FlagBanners
  /** The model key of each equipment family of the library's index (a power-up pad's item). */
  private readonly equipment: EquipmentKeys
  /** How a pad holds each model (its `weapon_pad_offset` marker), from the library's index. */
  private readonly pads: PadOffsets
  /** Where held equipment hangs on the Spartan (`body_markers`, `held_equipment`), from the library's index. */
  private readonly held: HeldEquipmentTables
  /** Each weapon's left-hand IK (`hand_ik`: its `left_hand_spartan` marker and modes), from the library's index. */
  private readonly handIk: IndexField<HandIkTable>
  /** The renderer's KTX2 loader (ktx2Textures3d); null = load PNG only (older cache). */
  private readonly ktx2: KTX2Loader | null
  /** Called after a weapon/Spartan/grenade GLB finishes loading: `loadedBytes()` just grew, so
   *  this library's session-cache entry (`sessionAssetCache3d.ts`) is stale. The caller re-stores
   *  it with a fresh count; never called on dispose or a failed/absent load. */
  private readonly onGrowth?: () => void
  /**
   * The self-lit materials of the loaded models whose light the game animates
   * (`glowAnimation3d.driveModelGlow`). The copies share their source's materials, so one entry
   * drives every copy; the scene ticks it on match time, as it does the map's.
   */
  readonly glowAnimation = new GlowAnimator()

  /** `base`: the served folder of models (`…/replay/weapons`). */
  constructor(
    base: string,
    gate?: LoadGate,
    reticles: ReticleRanges = new ReticleRanges(base),
    banners: FlagBanners = new FlagBanners(base),
    equipment: EquipmentKeys = new EquipmentKeys(base),
    ktx2: KTX2Loader | null = null,
    onGrowth?: () => void,
  ) {
    this.base = base
    this._gate = gate
    this.reticles = reticles
    this.banners = banners
    this.equipment = equipment
    this.pads = new PadOffsets(base)
    this.held = new HeldEquipmentTables(base)
    this.handIk = new IndexField(base, parseHandIk)
    this.ktx2 = ktx2
    this.onGrowth = onGrowth
  }

  /** loadedBytes: the estimated footprint of the models loaded so far (see `ArmorLibrary.loadedBytes`). */
  loadedBytes(): number {
    let bytes = 0
    for (const root of this.owned) bytes += surfaceModelBytes(root)
    return bytes
  }

  /** reticleRange is the red-reticle range of the weapon `id` at `zoomLevel`, null when it has none. */
  reticleRange(id: string, zoomLevel: number): number | null {
    const key = weaponModelKey(id)
    return key ? this.reticles.range(key, zoomLevel) : null
  }

  /**
   * model returns the model (to clone) of weapon `id`, null until it is there. An `id` that is
   * not a weapon identifier is read as an equipment family (a power-up pad's item,
   * `powerup_camo`) and resolves through the index's equipment table.
   */
  model(id: string): THREE.Object3D | null {
    const key = this.modelKey(id)
    return key ? this.byKey(key) : null
  }

  /** heldTables: where carried and used equipment hangs on the Spartan (`heldEquipment3d`), null while not read (or an older library). */
  heldTables(): HeldTables | null {
    return this.held.get()
  }

  /** heldTablesRead: `heldTables` once the index is read (null when absent). */
  heldTablesRead(): Promise<HeldTables | null> {
    return this.held.read()
  }

  /** padOffset: how a pad holds the model of weapon or equipment family id, null when not known (yet). */
  padOffset(id: string): PadOffset | null {
    const key = this.modelKey(id)
    return key ? this.pads.of(key) : null
  }

  /** leftHandIk: the left-hand IK of weapon `id` (`leftHandIk3d`), null when it has none or the index is not read (yet). */
  leftHandIk(id: string): HandIk | null {
    const key = weaponModelKey(id)
    return key ? this.handIk.get()?.get(key) ?? null : null
  }

  /** groundScale: the ground scale of weapon or equipment family `id`'s item (its size in the world and on a pad), null when not known (yet). */
  groundScale(id: string): number | null {
    const key = this.modelKey(id)
    return key ? this.pads.groundScale(key) : null
  }

  /** modelKey: the library key of weapon `id`, or of equipment family `id` (`model`'s resolution); null when it has none (yet). */
  modelKey(id: string): string | null {
    return weaponModelKey(id) ?? this.equipment.key(id)
  }

  /**
   * flagModel is the model (to clone) of the flag `id` dressed with the banner of team `team`
   * (null: a flag of no team), its cloth tinted `ink` (null: the effect's white), the bare model
   * while the banner is not known; null until the model is loaded.
   */
  flagModel(id: string, team: number | null, ink: THREE.Color | null): THREE.Object3D | null {
    const key = weaponModelKey(id)
    const model = key ? this.byKey(key) : null
    return key && model ? this.banners.dress(model, key, team, ink) : null
  }

  updateFlags(seconds: number): void {
    this.banners.update(seconds)
  }

  /**
   * flagModelLoaded: at load, `flagModel(id, team, ...)` once the model is loaded and the banner
   * is linked (`FlagBanners.prepare`): the source later `flagModel` calls hand out; null without a
   * model.
   */
  async flagModelLoaded(id: string, team: number | null): Promise<THREE.Object3D | null> {
    const key = weaponModelKey(id)
    if (!key || !(await this.modelLoaded(id))) return null
    const model = this.byKey(key)
    return model ? this.banners.prepare(model, key, team) : null
  }

  /** spartan returns the skinned Spartan (to clone with `SkeletonUtils`, see `spartan3d`), null until it is there. */
  spartan(): THREE.Object3D | null {
    return this.byKey(SPARTAN_KEY)
  }

  /** grenade returns the model (to clone) of the projectile for grenade rank `rank`, null until it is there. */
  grenade(rank: number): THREE.Object3D | null {
    return Number.isInteger(rank) && rank >= 0 ? this.byKey(`grenade${rank}`) : null
  }

  /**
   * grenadeLoaded resolves with `grenade(rank)` once its load has settled (the load is requested
   * if it was not): the model, or null when it failed or there is none. A caller that must have
   * it in the scene before the warm-up waits on this, not on the load gate, which may be past.
   */
  async grenadeLoaded(rank: number): Promise<THREE.Object3D | null> {
    const model = this.grenade(rank)
    if (model) return model
    const e = this.entries.get(`grenade${rank}`)
    if (e && 'loading' in e) await e.loading
    return this.grenade(rank)
  }

  /** projectile returns the model (to clone) of library key `key` (`weapons.ProjectileKey`: a weapon's barrel projectile), null until it is there. */
  projectile(key: string): THREE.Object3D | null {
    return /^proj[0-9a-f]{8}$/.test(key) ? this.byKey(key) : null
  }

  /** projectileLoaded: `grenadeLoaded` for a barrel projectile's model (`projectile`). */
  async projectileLoaded(key: string): Promise<THREE.Object3D | null> {
    return /^proj[0-9a-f]{8}$/.test(key) ? this.keyLoaded(key) : null
  }

  /** attachmentLoaded: `grenadeLoaded` for an attached object's model (`attach-<object>`: a sight part, a weapon charm, `weaponCharm3d`). */
  async attachmentLoaded(key: string): Promise<THREE.Object3D | null> {
    return /^attach-[0-9a-f]{8}$/.test(key) ? this.keyLoaded(key) : null
  }

  /** modelLoaded: `grenadeLoaded` for weapon or equipment `id`'s model (a vehicle's, by its key). */
  async modelLoaded(id: string): Promise<THREE.Object3D | null> {
    const model = this.model(id)
    if (model) return model
    const key = this.modelKey(id)
    const e = key ? this.entries.get(key) : undefined
    if (e && 'loading' in e) await e.loading
    return this.model(id)
  }

  /**
   * loadedSources: the loaded models, not attached to the scene (their copies are). Their
   * materials and textures are shared by the copies: compiling and loading their textures once
   * covers every copy.
   */
  loadedSources(): THREE.Object3D[] {
    return this.owned
  }

  /**
   * sightParts: the objects the sight of weapon model key `key` puts on it (`ReticleRanges.sightParts`),
   * each with its loaded model (the source, to clone), once the index and the models are read; a
   * part whose model is not in the library is left out. Empty for any key that is not a weapon's.
   */
  async sightParts(key: string): Promise<{ object: THREE.Object3D; part: SightPart }[]> {
    if (!/^[0-9a-f]{8}$/.test(key)) return []
    const out: { object: THREE.Object3D; part: SightPart }[] = []
    for (const part of await this.reticles.sightParts(key)) {
      const object = await this.keyLoaded(part.model)
      if (object) out.push({ object, part })
    }
    return out
  }

  /**
   * weaponModel: weapon `key` drawn as weapon model `weaponModel` (the player's film's choice),
   * null while loading or when the server has none for that pair (404 `weapon_model_not_found`,
   * logged once and never asked again): the caller then draws the default model.
   */
  weaponModel(key: string, weaponModel: string): THREE.Object3D | null {
    return /^[0-9a-f]{8}$/.test(key) && /^[0-9a-f]{8}$/.test(weaponModel) ? this.byKey(weaponModelVariantKey(key, weaponModel)) : null
  }

  /** weaponModelLoaded: `grenadeLoaded` for `weaponModel(key, weaponModel)`. */
  async weaponModelLoaded(key: string, weaponModel: string): Promise<THREE.Object3D | null> {
    return /^[0-9a-f]{8}$/.test(key) && /^[0-9a-f]{8}$/.test(weaponModel) ? this.keyLoaded(weaponModelVariantKey(key, weaponModel)) : null
  }

  /** keyLoaded: the model of library key `key` once its load settles (requested if it was not); null when absent. */
  private async keyLoaded(key: string): Promise<THREE.Object3D | null> {
    const model = this.byKey(key)
    if (model) return model
    const e = this.entries.get(key)
    if (e && 'loading' in e) await e.loading
    const settled = this.entries.get(key)
    return settled && 'model' in settled ? settled.model : null
  }

  private byKey(key: string): THREE.Object3D | null {
    const e = this.entries.get(key)
    if (e && 'model' in e) return e.model
    if (e && ('loading' in e || performance.now() < e.absentUntil)) return null
    this.load(key)
    return null
  }

  dispose(): void {
    this.abort.abort()
    this.reticles.dispose()
    this.banners.dispose()
    this.equipment.dispose()
    this.pads.dispose()
    this.handIk.dispose()
    this.held.dispose()
    for (const t of this.shieldTextures) t.dispose()
    this.shieldTextures = []
    // The painted materials' raw masks (`userData.armorMaps`) go too: left out, every eviction of
    // this library from the session cache kept them on the GPU and the next load made them again.
    for (const root of this.owned) disposeScene(root)
    this.entries.clear()
  }

  private load(key: string): void {
    // Set before the load starts: a load that settles at once replaces it with its own entry.
    const pending = { loading: Promise.resolve() }
    this.entries.set(key, pending)
    const loading = (async () => {
      try {
        const buffer = await fetchMesh(`${this.base}/${key}.glb`, noProgress, this.abort.signal)
        const gltf = await withKtx2(new GLTFLoader(), this.ktx2).parseAsync(buffer, '')
        const extras = gltf.parser.json.asset?.extras as {
          vehicleSeats?: Record<string, [number, number, number]>
          vehicleMuzzles?: Record<string, [number, number, number][]>
          shieldMaterials?: unknown
        } | undefined
        if (extras?.vehicleSeats) gltf.scene.userData.vehicleSeats = extras.vehicleSeats
        if (extras?.vehicleMuzzles) gltf.scene.userData.vehicleMuzzles = extras.vehicleMuzzles
        // A vehicle's energy-shield faces (the Shade Turret's plates) get the shield program at load.
        if (extras?.shieldMaterials) this.shieldTextures.push(...drawShieldMaterials(gltf.scene, extras.shieldMaterials, this.base))
        // A blade with the game's real Hologram material (extras.hologram) is drawn by the real
        // pixel program, before prepareModel's darkMetalFallback would otherwise give it the flat
        // energize() fill (energyField3d.ts); the swap leaves a MeshBasicMaterial, which
        // darkMetalFallback's own checks (all MeshStandardMaterial) then leave alone.
        drawHolograms(gltf.scene, ((i: number) => gltf.parser.getDependency('texture', i)) as HologramTextureLoader)
        prepareModel(gltf.scene)
        // Its own light at the game's color x force, and the light the game animates, as a map's.
        driveModelGlow(gltf.scene, this.glowAnimation)
        await rawMaps(gltf.scene, gltf.parser).catch((error: unknown) => {
          if (!this.abort.signal.aborted) console.warn('3D replay: weapon masks unavailable', key, error)
        })
        if (gltf.animations.length > 0) registerClips(gltf)
        // What the weapon's sight puts on it (the Bandit Evo's Holopoint), a child of the source at
        // its marker, so every copy carries it and the warm-up compiles it with the weapon.
        for (const { object, part } of await this.sightParts(baseKey(key))) gltf.scene.add(placedPart(object.clone(), part))
        this.owned.push(gltf.scene)
        this.entries.set(key, { model: gltf.scene })
        this.onGrowth?.()
      } catch (err) {
        if (this.abort.signal.aborted) return
        if (baseKey(key) !== key) {
          // A weapon model the server does not have (or could not build) is not asked again: the
          // player's weapon draws its default model.
          console.warn('3D replay: weapon model unavailable, default model drawn', key, isNotFound(err) ? 'weapon_model_not_found' : err)
          this.entries.set(key, { absentUntil: Number.POSITIVE_INFINITY })
          return
        }
        if (!isNotFound(err)) console.warn('3D replay: weapon model failed to load', key, err)
        this.entries.set(key, { absentUntil: performance.now() + RETRY_MS })
      }
    })()
    pending.loading = loading
    void (this._gate?.track(loading) ?? loading)
  }
}

/**
 * placedPart poses a copy of a sight part's model at its weapon marker's frame (model space of the
 * weapon, GLB axes) and marks it (`userData.sightPart`, the part's model key).
 */
export function placedPart(object: THREE.Object3D, part: SightPart): THREE.Object3D {
  object.position.set(part.p[0], part.p[1], part.p[2])
  object.quaternion.set(part.q[0], part.q[1], part.q[2], part.q[3])
  object.userData.sightPart = part.model
  return object
}

/**
 * registerClips stores a model's (the Spartan's) animations beside its scene: catalogue read
 * from the animations and the GLB's JSON (`clips3d`), sync phases measured on a copy of the bones.
 */
function registerClips(gltf: GLTF): void {
  const json = gltf.parser.json as {
    animations?: GltfAnimationJson[]
    asset?: { extras?: { weaponClips?: WeaponClips; equipmentActivation?: Record<string, string> } }
  }
  const extras = json.asset?.extras
  const clips = clipsOf(gltf.animations, json.animations ?? [], extras?.weaponClips, extras?.equipmentActivation)
  measureSyncPhases(gltf.scene, clips)
  registerSpartanClips(gltf.scene, clips)
}

/**
 * applyDecalDraw: the draw of a colored sheet decal (`extras.decal`, himap decal.go): blended
 * over the surface beneath it, depth write off and pulled forward in depth so its coplanar quad
 * never fights the body, and no cast shadow. Inert on any other material. The weapon models
 * (`prepareModel`) and the first-person rigs (`firstPersonArms3d.loadRig`) share it.
 */
export function applyDecalDraw(object: THREE.Object3D, m: THREE.Material): void {
  if (m.userData?.decal !== true) return
  m.transparent = true
  m.depthWrite = false
  m.polygonOffset = true
  m.polygonOffsetFactor = -1
  m.polygonOffsetUnits = -1
  object.castShadow = false
}

/**
 * prepareModel: smooth on the game's vertex normals, faceted only for a GLB built before it carried
 * them (`shadesFaceted`), with a finite constant normal for the sun's shadow lookup there
 * (`giveFiniteNormal`, inert where the geometry has normals), cast and receive shadows, dark metal
 * on texture-less materials (`darkMetalFallback`), and the draw of a colored sheet decal
 * (`applyDecalDraw`) (the map's decals, `mapModel.decalPrintMaterial`, take the same treatment).
 */
export function prepareModel(root: THREE.Object3D): void {
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return
    // A blade already drawn by the real Hologram material (drawHolograms, called before this) is
    // a MeshBasicMaterial, double-sided by design; none of this function's MeshStandardMaterial
    // treatment (and its forced FrontSide) applies to it.
    if (!(o.material instanceof THREE.MeshStandardMaterial)) return
    const m = o.material
    darkMetalFallback(m)
    m.flatShading = shadesFaceted(o.geometry as THREE.BufferGeometry)
    giveFiniteNormal(m)
    // A camera script's hero lights reach the weapon the model is (`heroLightShader3d`); off, nothing changes.
    graftHeroLights(m)
    m.side = THREE.FrontSide
    m.needsUpdate = true
    o.castShadow = true
    o.receiveShadow = true
    applyDecalDraw(o, m)
  })
}

/**
 * The map's light on a pool's copies (the vehicles, `vehicles3d`): each copy owns its standard
 * materials (`copyPerProbe`: hooks, textures and `userData` shared with the source) with the map's
 * baked light grafted (`BakedLight.apply`: its probes, lamps, the game's lobe and the probe atlas),
 * and takes the level's reflection where it stands each frame (`Lighting.reflectionAt`), as a
 * player's armor does. The sources stay as loaded: the library is session-cached across maps
 * (`sessionAssetCache3d`), the graft belongs to one map.
 */
export interface PoolLight {
  /** The map's baked light, null without one (the copies then share the source's materials). */
  baked(): BakedLight | null
  /** The reflection at a world point (`ActionContext.reflectionAt`); absent: the copies keep none. */
  reflectionAt?(position: THREE.Vector3): THREE.Texture | CarriedReflection | null
  /**
   * Links a copy made after the warm-up off the main thread (`avatar3d.compilePlayerCopy`: as it
   * stands and under the reflections it will carry); null: no live compiler, drawn at once. The copy
   * stays hidden until it resolves.
   */
  link?(copy: THREE.Object3D): Promise<void> | null
}

/**
 * lightCopyMaterials gives `copy` (a `clone` of a library model, sharing its source's materials) its
 * own standard materials, each a `copyPerProbe` of its source with the map's baked light grafted
 * (`BakedLight.apply`), and returns them by source material. A blade drawn by the real Hologram
 * material (a MeshBasicMaterial) keeps its own. The pool's lit copies (`WeaponModelPool`) and the
 * dispensers' grenades (`forgeProps3d`) are made this way.
 */
export function lightCopyMaterials(copy: THREE.Object3D, baked: BakedLight): Map<THREE.MeshStandardMaterial, THREE.MeshStandardMaterial> {
  const materials = new Map<THREE.MeshStandardMaterial, THREE.MeshStandardMaterial>()
  copy.traverse((o) => {
    if (!(o instanceof THREE.Mesh) || !(o.material instanceof THREE.MeshStandardMaterial)) return
    const source = o.material
    let own = materials.get(source)
    if (!own) {
      own = copyPerProbe(source)
      baked.apply(own)
      materials.set(source, own)
    }
    o.material = own
  })
  return materials
}

/** carrySourceGlow: the source's animated glow (`driveModelGlow` writes the source's emissive) on each lit copy. */
export function carrySourceGlow(materials: ReadonlyMap<THREE.MeshStandardMaterial, THREE.MeshStandardMaterial>): void {
  for (const [source, own] of materials) {
    if (!own.emissive.equals(source.emissive)) own.emissive.copy(source.emissive)
    own.emissiveIntensity = source.emissiveIntensity
  }
}

/** modelCenter: the bounding-box center of a library model in its own frame (origin when empty): where a copy asks for its reflection. */
export function modelCenter(model: THREE.Object3D): THREE.Vector3 {
  const box = new THREE.Box3().setFromObject(model)
  return box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3())
}

/** A pool copy's own lit materials, by source material, and whether its programs are linked. */
interface LitCopy {
  materials: Map<THREE.MeshStandardMaterial, THREE.MeshStandardMaterial>
  linked: boolean
}

/** What a pool tells about its copies' merged draws (`weaponMerge3d.CopyMerges`). */
export interface PoolMerges {
  /** A copy placed this frame. */
  update(copy: THREE.Object3D): void
  /** The pool is released. */
  releaseAll(): void
}

/**
 * WeaponModelPool — model copies placed on every frame (the same contract as the instance
 * batches: `begin`, then `add`). The copies share geometries and materials. `merges`: told of
 * each placed copy, for its merged draw (`weaponMerge3d`).
 */
export class WeaponModelPool {
  private readonly free = new Map<THREE.Object3D, THREE.Object3D[]>()
  private readonly used: THREE.Object3D[] = []
  private readonly root: THREE.Object3D
  private readonly merges: PoolMerges | null
  private readonly light: PoolLight | null
  private readonly lit = new WeakMap<THREE.Object3D, LitCopy>()
  /** Each source's bounding-box center in its own frame: where a copy asks for its reflection. */
  private readonly centers = new WeakMap<THREE.Object3D, THREE.Vector3>()
  private readonly at = new THREE.Vector3()

  constructor(root: THREE.Object3D, merges: PoolMerges | null = null, light: PoolLight | null = null) {
    this.root = root
    this.merges = merges
    this.light = light
  }

  /**
   * prepare makes, at load, one copy of `model` for the warm-up to compile (hidden, in the free
   * list: the first `add` of that model takes it), and returns it; null when the pool already holds
   * one. A lit copy made here counts as linked: the warm-up compiles it.
   */
  prepare(model: THREE.Object3D): THREE.Object3D | null {
    if ((this.free.get(model)?.length ?? 0) > 0 || this.used.some((o) => o.userData.source === model)) return null
    const copy = this.copyOf(model, true)
    copy.visible = false
    this.free.get(model)!.push(copy)
    return copy
  }

  /** litMaterials: the copy's own lit materials (`PoolLight`), empty for a copy sharing its source's. */
  litMaterials(copy: THREE.Object3D): THREE.MeshStandardMaterial[] {
    const l = this.lit.get(copy)
    return l ? [...l.materials.values()] : []
  }

  private copyOf(model: THREE.Object3D, atLoad: boolean): THREE.Object3D {
    if (!this.free.has(model)) this.free.set(model, [])
    const copy = model.clone()
    copy.userData.source = model
    const baked = this.light?.baked() ?? null
    if (baked) {
      const materials = lightCopyMaterials(copy, baked)
      if (this.light?.reflectionAt) for (const m of materials.values()) markProbeRecipient(m, 'world')
      const entry: LitCopy = { materials, linked: true }
      this.lit.set(copy, entry)
      if (!atLoad && materials.size > 0) {
        const linking = this.light?.link?.(copy) ?? null
        if (linking) {
          entry.linked = false
          void linking.then(() => { entry.linked = true })
        }
      }
    }
    this.root.add(copy)
    return copy
  }

  /**
   * lightCopy: a lit copy's frame. The source's animated glow (`driveModelGlow` writes the source's
   * emissive) is carried over, and the level's reflection at the copy's center is put on it.
   */
  private lightCopy(copy: THREE.Object3D, model: THREE.Object3D): void {
    const l = this.lit.get(copy)
    if (!l || l.materials.size === 0) return
    carrySourceGlow(l.materials)
    const reflectionAt = this.light?.reflectionAt
    if (!reflectionAt) return
    let center = this.centers.get(model)
    if (!center) {
      center = modelCenter(model)
      this.centers.set(model, center)
    }
    this.at.copy(center).multiply(copy.scale).applyQuaternion(copy.quaternion).add(copy.position)
    assignPlayerProbes([...l.materials.values()], reflectionAt(this.at))
  }

  begin(): void {
    for (const o of this.used) {
      o.visible = false
      this.free.get(o.userData.source as THREE.Object3D)?.push(o)
    }
    this.used.length = 0
  }

  /**
   * add poses a copy of `model` at `position`, oriented by `rotation`; `scale` multiplies the model's
   * own scale (an item's ground scale). Returns the placed copy (valid until the next `begin`).
   * `key`: the film object the copy draws (a vehicle's track, a projectile's flight): the copy that
   * drew it last frame draws it again, and carries it in `userData.moverKey`, so the TAA's object
   * velocity (`taaMovers3d`) reads the copy's previous transform as that object's.
   */
  add(model: THREE.Object3D, position: THREE.Vector3, rotation: THREE.Quaternion, scale: number | THREE.Vector3 = 1, key: object | null = null): THREE.Object3D {
    let list = this.free.get(model)
    if (!list) {
      list = []
      this.free.set(model, list)
    }
    const same = key ? list.findIndex((o) => o.userData.moverKey === key) : -1
    let copy = same >= 0 ? list.splice(same, 1)[0] : list.pop()
    if (!copy) copy = this.copyOf(model, false)
    copy.userData.moverKey = key
    copy.position.copy(position)
    copy.quaternion.copy(rotation)
    copy.scale.copy(model.scale)
    if (typeof scale === 'number') copy.scale.multiplyScalar(scale)
    else copy.scale.multiply(scale)
    this.lightCopy(copy, model)
    // A lit copy made after the warm-up stays hidden until its programs are linked (`PoolLight.link`).
    copy.visible = this.lit.get(copy)?.linked ?? true
    this.used.push(copy)
    this.merges?.update(copy)
    drawRecorder.adds++
    return copy
  }

  /** placed: the copies placed since the last `begin` (the frame's moving models, for the TAA's object velocity). */
  placed(): readonly THREE.Object3D[] {
    return this.used
  }

  dispose(): void {
    this.merges?.releaseAll()
    // The lit copies' own materials go with the pool (their textures are the source's, kept).
    for (const o of [...[...this.free.values()].flat(), ...this.used]) for (const m of this.litMaterials(o)) m.dispose()
    // An outlined item's copies carry their merged hulls' geometries (`itemOutline3d`).
    for (const o of [...[...this.free.values()].flat(), ...this.used]) releasePickupOutline(o)
    for (const list of this.free.values()) for (const o of list) this.root.remove(o)
    for (const o of this.used) this.root.remove(o)
    this.free.clear()
    this.used.length = 0
  }
}
