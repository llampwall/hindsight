// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * avatar3d.ts — THE PLAYER IN THE 3D SCENE: the game's Spartan tinted to their team
 * (`spartan3d`, posed by `pose3d`), a capsule in their color while the model is not loaded, an
 * aim cone, and their tag (their name). The scene (`ReplayScene3d`) poses them
 * every frame.
 *
 * The Spartan wears an energy shell (`bodyShell3d`): the shield that takes hits, breaks or
 * recharges, the overshield and the camo outline are drawn on it, at the state the scene gives it
 * every frame (`showBodyFx`); under camo, the game's screen-space camo draws over the armor
 * (`activeCamo3d`).
 *
 * The weapon in hand is the game's model when it is loaded (`weaponModels3d`), otherwise a bar
 * tinted to its shots. In third person, the model is carried by the Spartan's right hand (bone
 * `b_r_grip`) the way the game attaches it (`GRIP_TO_WEAPON`): the clips hold the weapon with both
 * hands, torso pitch lifts it with them. In first person and without a Spartan, the weapon is
 * carried by the cone. On fire, the weapon recoils (`recoil3d`, posed by `recoilPose3d`): in third
 * person with both arms. The model is painted with the player's weapon coating (`Coat` from
 * `armory3d`) by material copies (`armorMaterial3d`), applied by `showWeapon`, released by
 * `releaseWeapon`.
 */
import * as THREE from 'three'
import type { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'

import { Label } from './labelRenderer3d'
import { TAG_CLASS } from './actionKit'
import type { Coat } from './armorCoat3d'
import { armorMaterial } from './armorMaterial3d'
import { buildCamo, buildHeldCamo, camoLook, releaseCamo, releaseHeldCamo, showCamo, showHeldCamo, type CamoOverlay, type HeldCamo } from './activeCamo3d'
import { energyCopy, energyTintOf, isEnergized } from './energyField3d'
import type { Dress } from './armory3d'
import { bakedLightOf, type BakedLight } from './bakedLightShader'
import { AIM_HEIGHT, BODY_CENTER, BODY_LENGTH, BODY_RADIUS, CROUCH_DROP, EYE_HEIGHT } from './body3d'
import { drawShellOnce, makeShell, releaseShell, showShell, type BodyFxState, type BodyShell } from './bodyShell3d'
import { costEnd, costRow, costStart } from './effectCost3d'
import { buildRigidShadow, releaseMergedShadow } from './bodyShadow3d'
import { newClipMix, type ClipMix } from './clipSample3d'
import { compileLate } from './compileReady3d'
import type { BodyMarker } from './heldEquipment3d'
import { graftHeroLights } from './heroLightShader3d'
import { leftHandTarget, leftHandWeight, solveLeftArm, type HandIk } from './leftHandIk3d'
import { poseSpartan, refreshSpartanMatrices, type SpartanPose } from './pose3d'
import { assignPlayerProbes, markProbeRecipient, onAtlas, playerCompileProbes, withHeldWorldProbes, playerAtlasVariant, playerReflectionVariant, standardMaterials, withReflection, type CarriedReflection } from './playerProbe3d'
import { recoilActive, type Recoil } from './recoil3d'
import { recoilArms, recoilModel } from './recoilPose3d'
import { makeShellMergeDoubles, releaseShellMergeDoubles, syncShellMergeDoubles, type ShellMergeDoubles } from './shellMerge3d'
import { drawOnce } from './singlePass3d'
import { cloakedBy, copySpartan, ownBlendOf, releaseSpartan, syncSpartanCvw, syncSpartanMerge, type SpartanCopy } from './spartan3d'
import { makeMark, type MarkLabel } from './teamMarks3d'
import { aimDirThree } from './tracks3d'
import type { ViewGrip } from './viewGrip3d'
import { charmChanged, hangCharm, type WeaponCharm } from './weaponCharm3d'
import { WeaponMerge, weaponMergeOn } from './weaponMerge3d'

// The weapon in hand: a bar at the end of the aim cone, slightly right and under the eye (in the
// cone's own frame, whose Z follows the aim: its right is its -X).
const GUN_SIZE = new THREE.Vector3(0.045, 0.06, 0.32)
const GUN_OFFSET = new THREE.Vector3(-0.07, -0.05, 0.16)
// The game's model without a Spartan: its grip (its origin) in the hand, in front of the chest,
// slightly right; the stock touches the body (radius 0.12 u) and the barrel (model X) follows the
// aim (cone Z).
const MODEL_GRIP = new THREE.Vector3(-0.06, -0.12, 0.17)
export const MODEL_TURN = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -Math.PI / 2, 0))
const BARREL = new THREE.Vector3(0, 0, 1)
/**
 * The barrel and top of the weapon model in the `b_r_grip` bone's frame, measured on the GLB's
 * rifle idle pose (`combat:rifle:idle`, frame 0: the rifle aims straight ahead, no cant); across the
 * rifle aim clips the barrel carried this way stays within 1.3° of the model's forward, the left hand
 * 0.113 u ahead of the grip along the barrel.
 */
const GRIP_BARREL = new THREE.Vector3(0.101, -0.171, -0.98).normalize()
const GRIP_UP = new THREE.Vector3(0.146, 0.977, -0.155)
/** GRIP_TO_WEAPON: the weapon model's orientation (X barrel, Y up) in the `b_r_grip` frame. */
export const GRIP_TO_WEAPON = gripToWeapon(GRIP_BARREL, GRIP_UP)

function gripToWeapon(barrel: THREE.Vector3, up: THREE.Vector3): THREE.Quaternion {
  const y = up.clone().addScaledVector(barrel, -up.dot(barrel)).normalize()
  const z = barrel.clone().cross(y)
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(barrel, y, z))
}
// Flag 2a392328 has its pole along local +Y. In graph 000033ce, the direction
// from b_l_grip to b_r_grip in the right grip's frame is (0.2513, 0.9321,
// -0.2607) at combat:hammer:idle frame 0, also in sprint and airborne_arc.
// Correct only the pole's axis, preserving the banner's twist. A rifle's up
// axis misses the lower hand by 0.040 world units (pole radius 0.012).
const FLAG_POLE = new THREE.Vector3(0.2513, 0.9321, -0.2607).normalize()
const GRIP_TO_FLAG = new THREE.Quaternion()
  .setFromUnitVectors(new THREE.Vector3(0, 1, 0).applyQuaternion(GRIP_TO_WEAPON), FLAG_POLE)
  .multiply(GRIP_TO_WEAPON)
// The first-person rig's and held equipment's camo fade (`cloak`, `camouflageRig3d`, `heldEquipment3d`)
// still uses this; the third-person Spartan draws the game's camo (`activeCamo3d`).
const CAMO_OPACITY = 0.08

export interface Avatar {
  group: THREE.Group
  body: THREE.Mesh
  aim: THREE.Mesh
  gun: THREE.Mesh
  /** The game's model in hand (a copy), null without a loaded model. */
  model: THREE.Object3D | null
  /** The model `model` is a copy of. */
  modelSource: THREE.Object3D | null
  /** The material copies painted on `model`, by source material, null without an applied coating. */
  weaponCoat: Map<THREE.Material, THREE.Material> | null
  /** The coating (`armory3d.weaponCoat`) whose copies are applied to `model`. */
  weaponCoatFor: Coat | null
  /**
   * Every painted copy this player's coatings made, by coating then source material, kept for the
   * match: disposing a copy on a weapon switch let three free its program, and holding that weapon
   * again compiled it again (10-16 ms each, 5 times in 100 s on Streets, 2026-11-29). Freed by
   * `releaseWeapon`.
   */
  coatCopies?: Map<Coat, Map<THREE.Material, THREE.Material>>
  /**
   * The painted `model` drawn merged (`weaponMerge3d`, tagged with the `weaponCoat` it was built
   * on), built only while `window.__it3dWeaponMerge` is on; released with the coat or the model.
   */
  weaponMerge?: WeaponMerge | null
  /** The player's Spartan (a tinted copy), null without a loaded model. */
  spartan: SpartanCopy | null
  /** The model `spartan` is a copy of (set even if the copy failed: no retry). */
  spartanSource: THREE.Object3D | null
  /**
   * False while the copy's programs link (`compilePlayerCopy`): the copy stays hidden until then,
   * never linked inside its first draw. Unset or true: shown.
   */
  spartanLinked?: boolean
  /** The player's outfit worn by `spartan` (`armory3d`), null: the model's default armor. */
  dress: Dress | null
  /** The map's baked light the player's copies take (`wearSpartan`): the armor and the coated weapon. */
  baked?: BakedLight | null
  /** The reflection `placePlayer` last handed the armor (third person only; null in first person). */
  reflection?: THREE.Texture | CarriedReflection | null
  /** The Spartan's energy shell (`bodyShell3d`), null without a Spartan. */
  shell: BodyShell | null
  /**
   * The shell's merged-body doubles (`shellMerge3d`): a second, parallel set over the merge's
   * meshes, built with the shell and following it (`showBodyFx` syncs at the merge's frame state);
   * null without a shell.
   */
  shellMerge?: ShellMergeDoubles | null
  /** The Spartan's active camo overlay (`activeCamo3d`), built with the copy; null without a Spartan. */
  camo?: CamoOverlay | null
  /** The weapon in hand's share of that camo (`activeCamo3d.buildHeldCamo`), built on the copy in hand. */
  weaponCamo?: HeldCamo | null
  /**
   * The player's other weapon copies, by source model, each made, coated, camo'd and merged, kept
   * hidden where it was held (`parkCopy`). A switch back to a weapon (or a state that empties the
   * hand for a moment, an equipment use) takes its copy back instead of building a new one: a
   * rebuilt copy's merge was an object made while the match showed (`[merge:weapon-merged] Group <
   * b_r_grip`, 756 ms, Live Fire 84057a7d at 1:04 under camo, 2026-12-08). Made at load for every
   * weapon the player carries in the film (`prepareHeldCopy`).
   */
  parked?: Map<THREE.Object3D, ParkedCopy>
  tag: CSS2DObject
  /** The teammate marker under the tag (death X, engagement "!"; `teamMarks3d`), hidden by default. */
  mark: MarkLabel
  /** `tag`'s opacity as placed by `placeTag` for the last frame; the export paints it (0: hidden). */
  tagOpacity: number
  /** How far (u) `tag` is down with his lowered head this frame (`nameTags3d.tagDropOf`). Unset counts as 0. */
  tagDrop?: number
  name: string
  color: string
  /** The team tint, which multiplies the Spartan's colors. */
  tint: THREE.Color
  /** The player's clip mix, rewritten every frame (`motion3d`). */
  mix: ClipMix
  /**
   * The Spartan's clavicles are at this frame's fresh pose (`placePlayer` posed them), so
   * `showWeapon` may add the recoil to them once; false on a held pose, which still carries the
   * recoil of the frame it was posed on. Unset counts as fresh.
   */
  armsFresh?: boolean
}

/** A weapon copy kept hidden while another is in hand (`Avatar.parked`): the copy and what was built on it. */
interface ParkedCopy {
  model: THREE.Object3D
  weaponCoat: Map<THREE.Material, THREE.Material> | null
  weaponCoatFor: Coat | null
  weaponMerge: WeaponMerge | null
  weaponCamo: HeldCamo | null
}

/** makeAvatar creates player `name` in color `color` and adds it to `scene`. */
export function makeAvatar(scene: THREE.Scene, name: string, color: THREE.Color): Avatar {
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(BODY_RADIUS, BODY_LENGTH, 4, 12), new THREE.MeshLambertMaterial({ color }))
  const aim = new THREE.Mesh(new THREE.ConeGeometry(0.03, 0.2, 10), new THREE.MeshBasicMaterial({ color }))
  aim.geometry.rotateX(Math.PI / 2)
  aim.geometry.translate(0, 0, 0.18)
  // The weapon follows the aim: it is carried by the cone, in its own frame.
  const gun = new THREE.Mesh(new THREE.BoxGeometry(GUN_SIZE.x, GUN_SIZE.y, GUN_SIZE.z), new THREE.MeshLambertMaterial())
  gun.position.copy(GUN_OFFSET)
  gun.visible = false
  body.castShadow = true
  gun.castShadow = true
  aim.add(gun)
  const group = new THREE.Group()
  group.add(body, aim)
  const el = document.createElement('div')
  el.className = TAG_CLASS
  el.style.borderLeftColor = color.getStyle()
  el.append(name)
  const tag = new Label(el)
  scene.add(group, tag)
  const mark = makeMark(scene, color.getStyle())
  return {
    group, body, aim, gun, model: null, modelSource: null, weaponCoat: null, weaponCoatFor: null,
    spartan: null, spartanSource: null, dress: null, shell: null,
    tag, mark, tagOpacity: 0, name, color: color.getStyle(), tint: color.clone(), mix: newClipMix(),
  }
}

/**
 * wearSpartan dresses the player in model `source` (a copy, added to their group), wearing outfit
 * `dress` once it is ready (null: the model's default armor, tinted), only re-copying when either
 * one changes; `source` null: the copy is released and the capsule comes back. `baked`: the map's
 * baked light, grafted onto the copy's armor.
 */
export function wearSpartan(a: Avatar, source: THREE.Object3D | null, dress: Dress | null = null, baked: BakedLight | null = null): void {
  if (source === a.spartanSource && dress === a.dress) return
  if (a.shell) releaseShell(a.shell)
  if (a.shellMerge) releaseShellMergeDoubles(a.shellMerge)
  a.shellMerge = null
  dropWeaponCamo(a)
  if (a.camo) releaseCamo(a.camo)
  a.camo = null
  if (a.spartan) releaseSpartan(a.spartan)
  a.spartanSource = source
  a.dress = dress
  a.baked = baked
  a.spartan = source ? copySpartan(source, a.tint, dress, baked) : null
  a.shell = a.spartan ? makeShell(a.spartan.rig.root) : null
  // The shells' merged-body doubles with the shell (`shellMerge3d`): the merge (built in
  // `copySpartan` above, before the shell) may already be there; a merge built later is followed
  // by `showBodyFx`'s sync. Hidden where built: they share the shell's material, whose program
  // the copy's compile below links with the per-piece sets.
  a.shellMerge = a.shell && a.spartan ? makeShellMergeDoubles(a.shell, a.spartan.rig.root, a.spartan.merge ?? null) : null
  if (source && !a.spartan) console.warn('3D replay: the Spartan model does not have the expected bones')
  if (a.spartan) a.group.add(a.spartan.rig.root)
  // The camo overlay is built with the copy, so the copy's compile below links it.
  a.camo = a.spartan ? buildCamo(a.spartan.rig.root, a.spartan.materials) : null
  // The kept weapon copies go to the new Spartan's hand with the new camo, before its compile.
  if (a.parked) for (const p of a.parked.values()) {
    if (p.weaponCamo) releaseHeldCamo(p.weaponCamo)
    p.weaponCamo = null
    if (!a.spartan) continue
    a.spartan.rig.rightGrip.add(p.model)
    if (a.camo) p.weaponCamo = parkedCamo(p.model, a.camo)
  }
  // A new copy is new materials, made at the load or later (the outfit arrives after the warm-up):
  // linked now, in the reflection states it will draw in, and shown once linked.
  const copy = a.spartan
  const linked = copy ? compilePlayerCopy(copy.rig.root, copy.materials) : null
  a.spartanLinked = linked === null
  // Its energy shell is a new material too, and draws nothing until a hit lights it: drawn once
  // lit, hidden, as soon as it is linked, so that first lit frame meets a built draw state.
  const shell = a.shell
  if (linked) void linked.then(() => {
    if (shell && a.shell === shell) drawShellOnce(shell)
    if (a.spartan === copy) a.spartanLinked = true
  })
}

/**
 * compilePlayerCopy links `root`, a player's copy (a Spartan, a coated weapon) made after the
 * warm-up, off the main thread, in the states it draws in: `cloaked` (the materials `showBodyFx`
 * cloaks) as its first frame leaves them (`cloak` at 0: each in its own blend state, a blended
 * decal transparent) and under camo; and, when the level's probes are another size than the
 * captured ones (`playerReflectionVariant`), the same under the level probe it will carry.
 * Streets d2d08aa2, 2026-12-01: an outfit's Spartan copy made at the countdown linked
 * `mat_ab771bde` (a transparent piece) inside its first draw at ready, 8.4 s, envMapCubeUVHeight
 * 1024 -> 256 and opaque. Null with no late compiler (no live scene).
 */
export function compilePlayerCopy(root: THREE.Object3D, cloaked: readonly THREE.Material[] = []): Promise<void> | null {
  const all: (Promise<void> | null)[] = []
  const states = () => {
    withCloak(cloaked, 0, () => all.push(compileLate(root)))
    if (cloaked.length > 0) withCloak(cloaked, 0.5, () => all.push(compileLate(root)))
  }
  states()
  if (all[0] === null) return null
  const probes = playerCompileProbes()
  if (probes) {
    withHeldWorldProbes(root, probes, states)
    return Promise.all(all).then(() => undefined)
  }
  // The level probe, and the probe atlas on the grafted armor (`Lighting.reflectionAt`).
  const atlas = playerAtlasVariant()
  for (const variant of [playerReflectionVariant(), atlas ? onAtlas(atlas) : null]) {
    if (variant) withReflection(standardMaterials([root]), variant, states)
  }
  return Promise.all(all).then(() => undefined)
}

/** withCloak cloaks `materials` at camo strength `camo` while `render` (a compile) runs, then puts back their own state. */
function withCloak(materials: readonly THREE.Material[], camo: number, render: () => void): void {
  const own = materials.map((m) => [m.transparent, m.depthWrite, m.opacity, cloakedBy.get(m)] as const)
  try {
    cloak(materials, camo)
    render()
  } finally {
    materials.forEach((m, i) => {
      const [transparent, depthWrite, opacity, cloaked] = own[i]!
      if (cloaked === undefined) cloakedBy.delete(m)
      else cloakedBy.set(m, cloaked)
      if (m.transparent !== transparent) { m.transparent = transparent; m.needsUpdate = true }
      m.depthWrite = depthWrite
      m.opacity = opacity
    })
  }
}

/**
 * showBodyFx sets what the body shows this frame (null: nothing): the energy shell, and the armor
 * fading out under camo.
 */
/** The shield shell's show step per player (`showShell`), a CPU cost row (`effectCost3d`). */
const SHELL_COST = costRow('BodyFx', 'shield shell', 'per player: shell uniforms')

export function showBodyFx(a: Avatar, fx: BodyFxState | null): void {
  if (a.shell) {
    const cost = costStart()
    // A hidden body (the first person's own, a copy still linking) shows no shell: nothing to work out for it.
    showShell(a.shell, a.spartan && !a.spartan.rig.root.visible ? null : fx)
    // The shield shell's per-player uniforms (hit, event and translocator shells), timed in `av` (`effectCost3d`).
    if (cost) costEnd(SHELL_COST, cost, fx?.impacts.length ?? 0)
  }
  if (!a.spartan) return
  // Active camo: the game's screen-space draw over the armor (`activeCamo3d`); the armor itself is
  // left as it is (the overlay covers it at the camo amount). Marked cloaked so the merged draw
  // stays off: the camo'd meshes draw after the scene copy, in their own order.
  const camo = fx?.equip.camo ?? 0
  for (const m of a.spartan.materials) cloakedBy.set(m, camo > 0)
  if (a.camo) showCamo(a.camo, camo, performance.now() / 1000)
  // The weapon in the Spartan's hand goes under the same camo; its merged draw gives the parts back
  // meanwhile (a merged weapon would draw before the scene copy, which would show it again).
  const held = a.weaponCamo
  if (held) {
    const was = held.on
    showHeldCamo(held, a.model !== null && a.model.parent === a.spartan.rig.rightGrip, camo > 0)
    if (held.on !== was) a.weaponMerge?.update(weaponMergeOn() && !held.on)
  }
  // The level's CVW team override, on the page's team (before the merged draw: a change rebuilds it).
  if (fx) syncSpartanCvw(a.spartan, fx.ally)
  // The armor's merged draw (`spartanMerge3d`, behind `window.__it3dSpartanMerge`), after the probe
  // (`placeBody`), the first-person hiding (`showWeapon`) and the camo above: it follows them.
  syncSpartanMerge(a.spartan)
  // The shells' merged-body doubles (`shellMerge3d`) after the merge's frame state: `showShell`
  // above left the per-piece visibility they copy, and a merge released or rebuilt above is
  // followed here in the same frame, before any render.
  if (a.shellMerge) syncShellMergeDoubles(a.shellMerge, a.spartan.merge ?? null)
}

/**
 * cloak makes the armor transparent at camo strength `camo` (opacity `CAMO_OPACITY` at full
 * strength, times the material's own); at 0 each material is back to its own blend state, a
 * blended decal still blended. The switch of `transparent` only happens on change: it recompiles
 * the material.
 */
export function cloak(materials: readonly THREE.Material[], camo: number): void {
  const see = camo > 0
  for (const m of materials) {
    const own = ownBlendOf(m)
    cloakedBy.set(m, see)
    const transparent = see || own.transparent
    if (m.transparent !== transparent) {
      m.transparent = transparent
      drawOnce(m) // translucent and double-sided: one pass at once, as camouflageRig3d
      m.needsUpdate = true
    }
    m.depthWrite = see ? false : own.depthWrite
    m.opacity = own.opacity * cloakOpacity(camo)
  }
}

const CLOAK_LOOK = new THREE.Vector4()

/**
 * cloakOpacity: the armor's opacity under camo amount `camo` (0 visible, 1 full): it fades by the
 * game's body replacement, activeCamoFactor.x (`camoLook`, the glgo row's ValueToTransparency), so
 * the armor stays whole until the curve lifts.
 */
export function cloakOpacity(camo: number): number {
  return 1 - (1 - CAMO_OPACITY) * camoLook(camo, CLOAK_LOOK).x
}

/**
 * placePlayer places the player, feet at `feet` (three axes): the group and the capsule (squashed
 * when crouching, `crouch`), the Spartan's pose (pitch, clips, torso, via `poseSpartan`), and the
 * aim (from the eye in first person). `eyeDrop`: the eye's drop while fading in (world units),
 * which only the first-person aim follows — the body pose stays instant (`crouch`). `probe`: the
 * map's environment probe at the feet point, applied to the Spartan's armor (`playerProbe3d`).
 *
 * `posed` false (the screen's half rate, an unseen player on his off frame) holds the Spartan's
 * pose (`poseSpartan`: heading, clips, torso bends, the expensive half) as it was last frame;
 * everything else here runs every frame. Either way the bones' world matrices are left stale
 * until `refreshPoseMatrices`, which the caller runs every frame (the scene does not update world
 * matrices itself, so a held pose still follows the player's place this frame).
 */
export function placePlayer(a: Avatar, feet: THREE.Vector3, pose: SpartanPose & { crouch: boolean; eyeDrop: number }, firstPerson: boolean, probe: THREE.Texture | CarriedReflection | null = null, posed = true): void {
  const crouch = pose.crouch ? CROUCH_DROP : 0
  a.group.position.set(feet.x, feet.y + BODY_CENTER - crouch / 2, feet.z)
  a.body.scale.y = 1 - crouch
  if (a.spartan) {
    // The model's feet are its origin; crouching is carried by the clips.
    a.spartan.rig.root.position.set(0, crouch / 2 - BODY_CENTER, 0)
    if (posed) poseSpartan(a.spartan.rig, pose)
    a.armsFresh = posed
  }
  const d = aimDirThree(pose.h, pose.p)
  // In first person, the aim starts at the camera's eye (placeCamera): the weapon follows the view,
  // and the eye at its fade-in drop (eyeDrop), independent of the body pose (crouch).
  const aimY = firstPerson ? EYE_HEIGHT - (BODY_CENTER - crouch / 2) - pose.eyeDrop : AIM_HEIGHT - crouch
  a.aim.position.set(0, aimY, 0)
  a.aim.lookAt(a.group.position.x + d[0], a.group.position.y + aimY + d[1], a.group.position.z + d[2])
  // The armor picks up the map's environment where the player is standing (null probe: reflections off).
  if (a.spartan) assignPlayerProbes(a.spartan.materials, probe)
  // The coated weapon in hand takes the same, in third person (`showWeapon` gives a new coat the
  // last one). In first person the view's weapon keeps its own (the rig's first-person intensity).
  a.reflection = firstPerson ? null : probe
  if (a.weaponCoat && !firstPerson) assignPlayerProbes([...a.weaponCoat.values()], probe)
}

/**
 * refreshPoseMatrices pushes the Spartan's bones through to their world matrices (`placePlayer`
 * leaves them stale), every frame, a held pose included. Without a Spartan (the capsule body),
 * there are no pose bones: nothing refreshes.
 */
export function refreshPoseMatrices(a: Avatar): void {
  if (a.spartan) refreshSpartanMatrices(a.spartan.rig)
}

/**
 * placeBody places the player for the frame: `placePlayer` and, the same frame,
 * `refreshPoseMatrices`. Kept as the one-step call for callers that never split the two (the
 * export, tests, the held player); the screen's half rate calls them apart.
 */
export function placeBody(a: Avatar, feet: THREE.Vector3, pose: SpartanPose & { crouch: boolean; eyeDrop: number }, firstPerson: boolean, probe: THREE.Texture | CarriedReflection | null = null): void {
  placePlayer(a, feet, pose, firstPerson, probe)
  refreshPoseMatrices(a)
}

/**
 * showWeapon: the weapon in hand (the game's `model` if loaded, the bar otherwise). `view`: the
 * player is the camera (first person), only their weapon is drawn, held in the view the way `view`
 * says (viewGrip3d); null otherwise. `coat`: the player's weapon coating, painted as material
 * copies onto the model's copy; null when it is not ready. After `placeBody`.
 * `kept`: the player is the camera but the first-person rig draws his weapon: the third-person
 * copy stays held on the Spartan's grip (hidden with the body) instead of being dropped, so a
 * switch to another player finds it made, coated, merged and warmed. Dropped, it was rebuilt at
 * the switch and its first draw froze the view (3.2 s, Live Fire deb8c6b1 at 0:40, 2026-12-02).
 * `charm`: the player's charm on this weapon (`weaponCharm3d`), hung on the copy at its marker
 * before the camo, coat and merge below read the copy; null: none.
 * `leftHand`: the weapon's left-hand IK (`leftHandIk3d`), with `mix` the frame's clip mix the pose
 * was made from: on a fresh third-person pose, the left arm is pulled onto the weapon's marker by
 * the weight the mix gives it. Null: the left hand plays its clip as baked.
 */
export function showWeapon(
  a: Avatar,
  held: { color: THREE.Color; key?: string | null; recoil?: Recoil | null } | null,
  model: THREE.Object3D | null,
  view: ViewGrip | null,
  coat: Coat | null = null,
  kept = false,
  charm: WeaponCharm | null = null,
  leftHand: HandIk | null = null,
  mix: ClipMix | null = null,
): void {
  const firstPerson = view !== null || kept
  const spartan = view !== null ? null : a.spartan
  const holder = spartan ? spartan.rig.rightGrip : a.aim
  const source = held ? model : null
  // The copy in hand is parked with its coat, camo and merge; a kept copy of `source` comes back.
  holdModel(a, source, holder)
  dressHeld(a, coat, charm, firstPerson)
  if (a.model && view) {
    a.model.position.set(view.x, view.y, view.z)
    a.model.quaternion.setFromAxisAngle(BARREL, view.roll).multiply(MODEL_TURN)
  } else if (a.model && spartan) {
    a.model.position.set(0, 0, 0)
    a.model.quaternion.copy(held?.key === '2a392328' ? GRIP_TO_FLAG : GRIP_TO_WEAPON)
  } else if (a.model) {
    a.model.position.copy(MODEL_GRIP)
    a.model.quaternion.copy(MODEL_TURN)
  }
  // Fire recoil, on top of the pose: the arms carry it in third person (the hands stay on the
  // weapon), the model alone otherwise. The first-person camera does not move.
  // The arms take it only on a fresh pose, once: a held pose (the half rate, every frame of a
  // paused view) still carries the recoil it was posed with, and adding it again compounded it
  // frame after frame until the arms' triangles reached 1e18 m and streaked across the view in
  // the team's outline color (Vacancy paused 20 min, Breaker at 10 fps, 2026-11-30).
  const recoil = held?.recoil
  // A kept copy is not seen: it takes no recoil. Without a Spartan its holder is the aim, in front
  // of the eye, so it hides itself.
  if (a.model) a.model.visible = !(kept && !spartan)
  if (a.model && !kept && recoilActive(recoil)) {
    const fresh = a.armsFresh !== false
    const armed = spartan ? (fresh ? recoilArms(spartan.rig.arms, spartan.rig.rightGrip, GRIP_TO_WEAPON, recoil) : spartan.rig.arms.length > 0) : false
    if (!armed) recoilModel(a.model, recoil)
  }
  // The left hand onto the weapon, after the recoil (the grip has moved with it), on a fresh pose
  // only: a held pose keeps the arm it was solved with (its bones' local rotations).
  const arm = spartan?.rig.leftArm
  if (a.model && spartan && arm && leftHand && !kept && a.armsFresh !== false) {
    const w = leftHandWeight(mix, leftHand.modes)
    if (w > 0) solveLeftArm(arm, leftHandTarget(spartan.rig.rightGrip, a.model, leftHand.marker, IK_TARGET), w)
  }
  if (spartan) a.armsFresh = false
  syncWeaponMerge(a)
  if (a.spartan) a.spartan.rig.root.visible = !firstPerson && a.spartanLinked !== false
  a.body.visible = !firstPerson && !a.spartan
  // The fallback bar does not show in first person: pressed to the eye, it would block the view.
  a.gun.visible = held !== null && a.model === null && !firstPerson
  // The Spartan or the model in hand already shows the aim: the cone (its carrier) no longer draws, its children still do.
  ;(a.aim.material as THREE.Material).visible = a.model === null && !firstPerson && !a.spartan
  if (held) (a.gun.material as THREE.MeshLambertMaterial).color.copy(held.color)
}

const IK_TARGET = new THREE.Vector3()

/**
 * dressHeld puts on the copy in hand what it wears: the charm, the Spartan's camo, the coat (with
 * the map's light), each only on change. A copy taken back from `parked` already wears them.
 */
function dressHeld(a: Avatar, coat: Coat | null, charm: WeaponCharm | null, firstPerson: boolean): void {
  // A new charm on the same copy: the camo built over the old one is rebuilt with the new one.
  if (a.model && charmChanged(a.model, charm)) {
    dropWeaponCamo(a)
    hangCharm(a.model, charm)
  }
  // The copy in hand shares the Spartan's camo (`showBodyFx` switches it). Built with the copy, so
  // the coat's compile below links its overlays; linked here too when no coat follows.
  if (a.weaponCamo && (a.weaponCamo.root !== a.model || a.weaponCamo.carrier !== a.camo)) dropWeaponCamo(a)
  if (!a.weaponCamo && a.model && a.camo) {
    a.weaponCamo = buildHeldCamo(a.model, a.camo)
    if (a.weaponCoatFor === coat) void compileLate(a.model)
  }
  if (a.model && a.weaponCoatFor !== coat) {
    detachWeaponCoat(a)
    a.weaponCoatFor = coat
    a.weaponCoat = coat ? applyWeaponCoating(a.model, coat, coatCopiesOf(a, coat)) : null
    // The map's baked light (its probes, lamps and the game's lobe) on the coated copies, as on the
    // armor holding them and on a pad's coated item (`pickups3d.paintedObject`): without it the
    // weapon in hand had no lamp light at all (audit 2026-12-01 row 5). Once per copy (the copies
    // are kept for the match, `coatCopies`).
    if (a.weaponCoat) for (const m of a.weaponCoat.values()) markProbeRecipient(m, 'held')
    if (a.weaponCoat && a.baked) {
      for (const m of a.weaponCoat.values()) if (!bakedLightOf(m)) a.baked.apply(m)
      if (!firstPerson) assignPlayerProbes([...a.weaponCoat.values()], a.reflection ?? null)
    }
    // The coated copies are new materials, often made after the load's warm-up (the coat arrives
    // later): link them now, off the main thread, as `rigPaint3d` does for a painted rig (a coated
    // weapon on b_r_grip linked inside a draw for 1.6 s after ready, Empyrean 2026-11-30).
    if (a.weaponCoat) void compilePlayerCopy(a.model)
  }
}

/**
 * prepareHeldCopy makes, at load, player `a`'s copy of weapon `model` as `showWeapon` would at its
 * first hold (coat, charm, camo, merged draw) and parks it hidden in the Spartan's hand, so a later
 * switch to it takes the copy back instead of building it while the match shows. The copy in hand
 * stays in hand. Without a Spartan yet it waits on the aim (`wearSpartan` moves it to the hand).
 * False (nothing made) for the weapon in hand or one already kept.
 */
export function prepareHeldCopy(a: Avatar, model: THREE.Object3D, coat: Coat | null, charm: WeaponCharm | null = null): boolean {
  if (model === a.modelSource || a.parked?.has(model)) return false
  const previous = a.modelSource
  const previousParent = a.model?.parent ?? null
  holdModel(a, model, a.spartan ? a.spartan.rig.rightGrip : a.aim)
  dressHeld(a, coat, charm, false)
  syncWeaponMerge(a)
  holdModel(a, previous, previousParent)
  return true
}

/** parkedCopies: the sources of player `a`'s kept copies (tests, the console). */
export function parkedCopies(a: Avatar): THREE.Object3D[] {
  return a.parked ? [...a.parked.keys()] : []
}

/** parkedCamo: camo overlays on a kept copy, off until it is in hand again. */
function parkedCamo(model: THREE.Object3D, carrier: CamoOverlay): HeldCamo {
  const camo = buildHeldCamo(model, carrier)
  showHeldCamo(camo, false, false)
  return camo
}

/** parkCopy puts the copy in hand, with its coat, camo and merge, in `a.parked`, hidden where it is. */
function parkCopy(a: Avatar): void {
  if (!a.model || !a.modelSource) return
  if (a.weaponCamo) showHeldCamo(a.weaponCamo, false, false)
  a.model.visible = false
  a.parked ??= new Map()
  a.parked.set(a.modelSource, {
    model: a.model, weaponCoat: a.weaponCoat, weaponCoatFor: a.weaponCoatFor,
    weaponMerge: a.weaponMerge ?? null, weaponCamo: a.weaponCamo ?? null,
  })
  a.model = null
  a.modelSource = null
  a.weaponCoat = null
  a.weaponCoatFor = null
  a.weaponMerge = null
  a.weaponCamo = null
}

/** The weapon model drawn in a player's hand: the applied copy, and the model it is a copy of. */
/** Where an attached projectile's bone is (`ActionContext.attachBone`). */
export type AttachBone = 'drawn' | 'hidden' | 'none'

/**
 * attachBoneOf: the world matrix of bone `node` of the Spartan drawn for `a` (the skin joint of that
 * rank, which is the render model's node of that rank), written in `out`, after `placeBody`. In
 * first person (`firstPerson`), the body is not drawn: the bone of the same name of the first-person
 * rig (`rigBone`) when it has one, else 'hidden'. 'none' without a drawn Spartan or such a bone.
 */
export function attachBoneOf(
  a: Avatar | undefined, node: number, firstPerson: boolean,
  rigBone: ((name: string, out: THREE.Matrix4) => boolean) | null, out: THREE.Matrix4,
): AttachBone {
  const bone = a?.spartan?.skeletons[0]?.bones[node]
  if (!a || !bone || !a.group.visible) return 'none'
  if (firstPerson) return rigBone?.(bone.name, out) ? 'drawn' : 'hidden'
  bone.updateWorldMatrix(true, false)
  out.copy(bone.matrixWorld)
  return 'drawn'
}
/**
 * attachBoneNamedOf: attachBoneOf for the bone named `name` (a body marker's bone, `BodyMarker.bone`):
 * its world matrix in `out` ('drawn'); in first person the rig's bone of that name, else 'hidden';
 * 'none' without a drawn Spartan or such a bone.
 */
export function attachBoneNamedOf(
  a: Avatar | undefined, name: string, firstPerson: boolean,
  rigBone: ((name: string, out: THREE.Matrix4) => boolean) | null, out: THREE.Matrix4,
): AttachBone {
  const bone = a?.spartan?.skeletons[0]?.bones.find((b) => b.name === name)
  if (!a || !bone || !a.group.visible) return 'none'
  if (firstPerson) return rigBone?.(bone.name, out) ? 'drawn' : 'hidden'
  bone.updateWorldMatrix(true, false)
  out.copy(bone.matrixWorld)
  return 'drawn'
}

/**
 * markerHeightOf: body marker `marker`'s world height on player `a`'s Spartan as posed, read off the
 * bone's world matrix `refreshPoseMatrices` left this frame (no recompute); null without a Spartan,
 * the marker or its bone.
 */
export function markerHeightOf(a: Avatar, marker: BodyMarker | undefined): number | null {
  const bone = marker && a.spartan?.skeletons[0]?.bones.find((b) => b.name === marker.bone)
  if (!marker || !bone) return null
  const e = bone.matrixWorld.elements
  return e[1] * marker.p.x + e[5] * marker.p.y + e[9] * marker.p.z + e[13]
}

export interface DrawnWeapon {
  model: THREE.Object3D
  source: THREE.Object3D
}

/**
 * drawnWeapon: the weapon the last pose (`showWeapon`) draws in player `a`'s hand, null without a
 * model in hand or when it does not draw (player hidden, carried in first person).
 */
export function drawnWeapon(a: Avatar | undefined): DrawnWeapon | null {
  if (!a?.model || !a.modelSource) return null
  for (let o: THREE.Object3D | null = a.model; o; o = o.parent) {
    if (!o.visible) return null
    if (o === a.group) return { model: a.model, source: a.modelSource }
  }
  return null
}

/**
 * holdModel puts a copy of `model` in `holder` (null: none; `holder` null: where it is), only on
 * change: the copy in hand is parked (`parkCopy`, hidden, with its coat, camo and merge) and a kept
 * copy of `model` comes back; only a weapon never held before is copied (a last resort: the load
 * makes every carried weapon's copy, `prepareHeldCopy`). The copy's shadow is drawn in one mesh
 * (`bodyShadow3d.buildRigidShadow`), released with the copy.
 */
function holdModel(a: Avatar, model: THREE.Object3D | null, holder: THREE.Object3D | null): void {
  if (model !== a.modelSource) {
    parkCopy(a)
    const kept = model ? a.parked?.get(model) : undefined
    if (model && kept) {
      a.parked?.delete(model)
      a.model = kept.model
      a.modelSource = model
      a.weaponCoat = kept.weaponCoat
      a.weaponCoatFor = kept.weaponCoatFor
      a.weaponMerge = kept.weaponMerge
      a.weaponCamo = kept.weaponCamo
      a.model.visible = true
    } else {
      a.modelSource = model
      a.model = model ? model.clone() : null
      if (a.model) buildRigidShadow(a.model)
    }
  }
  if (a.model && holder && a.model.parent !== holder) holder.add(a.model)
}

/**
 * applyWeaponCoating paints copy `model` of the weapon model with coating `coat`: one material
 * copy (`armorMaterial3d`) per painted source material, applied to the meshes; returns the source
 * to copy mapping (empty without a painted material).
 */
export function applyWeaponCoating(model: THREE.Object3D, coat: Coat, copies = new Map<THREE.Material, THREE.Material>()): Map<THREE.Material, THREE.Material> {
  // The energy fields (the sword's blade) glow in the weapon's own emissive swatch (`energyField3d`).
  const tint = energyTintOf(coat)
  model.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return
    const list = Array.isArray(o.material) ? o.material : [o.material]
    const next: THREE.Material[] = []
    for (const m of list) {
      const paint = coat.get(m)
      if (!paint && tint && isEnergized(m)) {
        let field = copies.get(m)
        if (!field) { field = energyCopy(m, tint); copies.set(m, field) }
        next.push(field)
        continue
      }
      if (!paint) { next.push(m); continue }
      let copy = copies.get(m)
      if (!copy) {
        copy = armorMaterial(m as THREE.MeshStandardMaterial, paint)
        // The copy drops the source's hero-light graft (`heroLightShader3d`): it takes its own.
        graftHeroLights(copy)
        copies.set(m, copy)
      }
      next.push(copy)
    }
    o.material = Array.isArray(o.material) ? next : next[0]
  })
  return copies
}

/** coatCopiesOf: the player's kept copies for coating `coat` (made empty on first use). */
function coatCopiesOf(a: Avatar, coat: Coat): Map<THREE.Material, THREE.Material> {
  a.coatCopies ??= new Map()
  let copies = a.coatCopies.get(coat)
  if (!copies) { copies = new Map(); a.coatCopies.set(coat, copies) }
  return copies
}

/**
 * syncWeaponMerge: the held model's merged draw for this frame (`weaponMerge3d`). Built on the
 * first frame the switch is on with a painted model, rebuilt when the coat's copies change, and
 * asked each frame whether it can draw (it falls back to the parts otherwise). With the switch
 * off and nothing built, nothing happens.
 */
function syncWeaponMerge(a: Avatar): void {
  const on = weaponMergeOn()
  if (a.weaponMerge && (a.weaponMerge.root !== a.model || a.weaponMerge.tag !== a.weaponCoat)) dropWeaponMerge(a)
  if (!a.weaponMerge) {
    if (!on || !a.model || !a.weaponCoat || a.weaponCoat.size === 0) return
    // The merged materials take the grafts the parts carry, read from the parts themselves.
    a.weaponMerge = WeaponMerge.build(a.model, a.weaponCoat)
  }
  // Under camo the parts draw (`showBodyFx`).
  a.weaponMerge.update(on && !(a.weaponCamo?.on ?? false))
}

/** dropWeaponCamo takes the held weapon's camo overlays off (a new copy in hand, a new Spartan, the end). */
function dropWeaponCamo(a: Avatar): void {
  if (a.weaponCamo) releaseHeldCamo(a.weaponCamo)
  a.weaponCamo = null
}

/** dropWeaponMerge gives the held model's parts their own draws back and releases its merge. */
function dropWeaponMerge(a: Avatar): void {
  a.weaponMerge?.release()
  a.weaponMerge = null
}

/** detachWeaponCoat returns the meshes to their source materials and releases the painted copies. */
function detachWeaponCoat(a: Avatar): void {
  dropWeaponMerge(a)
  if (!a.weaponCoat) return
  const copies = a.weaponCoat
  // The applied copies are the values; restoring looks up source material by copy.
  const sources = new Map<THREE.Material, THREE.Material>()
  for (const [src, cop] of copies) sources.set(cop, src)
  if (a.model) a.model.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return
    const list = Array.isArray(o.material) ? o.material : [o.material]
    const original = list.map((m) => sources.get(m) ?? m)
    o.material = Array.isArray(o.material) ? original : original[0]
  })
  // The copies stay in `coatCopies` (their programs with them) until `releaseWeapon`.
  a.weaponCoat = null
  a.weaponCoatFor = null
}

/** releaseWeapon releases the player's weapon coating and its merged shadow (end of the scene). */
export function releaseWeapon(a: Avatar): void {
  if (a.parked) for (const p of a.parked.values()) {
    if (p.weaponCamo) releaseHeldCamo(p.weaponCamo)
    p.weaponMerge?.release()
    releaseMergedShadow(p.model)
    p.model.removeFromParent()
  }
  a.parked?.clear()
  dropWeaponCamo(a)
  dropWeaponMerge(a)
  detachWeaponCoat(a)
  if (a.coatCopies) for (const copies of a.coatCopies.values()) for (const c of copies.values()) c.dispose()
  a.coatCopies?.clear()
  if (a.model) releaseMergedShadow(a.model)
}
