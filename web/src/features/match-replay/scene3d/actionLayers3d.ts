// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * actionLayers3d.ts — the ACTION LAYERS of a 3D scene, in their build order.
 *
 * Vehicles come first: they own the position of their embarked players, which other layers
 * (deaths, held objects) read back in the same frame.
 *
 * A layer another one reads (pickups, vehicles, objectives) is handed to it as a live handle
 * (`live`), which forwards to the layer the scene holds now.
 */
import { ActionScene3d, type ActionContext, type ActionLayer3d } from './actionScene3d'
import { Deaths3dLayer } from './deaths3d'
import { Equipment3dLayer } from './equipment3d'
import { Flights3dLayer } from './flights3d'
import { HeldWeapons3d } from './heldWeapon3d'
import { ObjectiveNavpoints3dLayer } from './objectiveNavpoints3d'
import { Objectives3dLayer } from './objectives3d'
import { Pickups3dLayer } from './pickups3d'
import { PadNavpoints3dLayer } from './padNavpointMarkers3d'
import { PingMarkers3dLayer } from './pingMarkers3d'
import { Shots3dLayer } from './shots3d'
import { Vehicles3dLayer } from './vehicles3d'
import { WeaponIdleEffects3dLayer } from './weaponIdleEffects3d'
import { LevelEffects3dLayer } from './levelEffects3d'
import { KillEffects3dLayer } from './killEffects3d'

/** named gives layer layer its cost row's name (ActionLayer3d.costName): class names do not survive the minified build. */
function named<T extends ActionLayer3d>(name: string, layer: T): T {
  layer.costName = name
  return layer
}

/**
 * live: a handle that forwards every read to the layer `current()` returns (its methods bound to it),
 * so a dependent keeps reading the layer the scene holds after a live remake.
 */
function live<T extends object>(current: () => T): T {
  return new Proxy({} as T, {
    get(_, key) {
      const target = current()
      const value = Reflect.get(target, key, target) as unknown
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value
    },
    has(_, key) {
      return Reflect.has(current(), key)
    },
  })
}

export function buildActionScene(ctx: ActionContext): ActionScene3d {
  // The scene, once made: the live handles read its current layers.
  let scene: ActionScene3d | null = null
  const makeObjectives = () => new Objectives3dLayer(ctx, {
    // Allegiance and per-family toggles are re-read every frame (point of view, drawer panel).
    get allegiance() {
      return ctx.inputs().allegiance
    },
    families: () => {
      const { flags, vipCrown, bombCarrier } = ctx.inputs().show
      return { flags, vipCrown, bombCarrier }
    },
  })
  // The pickups layer is built first: the pad navpoint markers read what it drew (`spot.last`)
  // in the same frame, so they must follow it.
  let pickups = new Pickups3dLayer(ctx)
  // The shots layer reads a vehicle shot's muzzle on its chassis' markers.
  let vehicles = new Vehicles3dLayer(ctx)
  let objectives = makeObjectives()
  // The kill effects attach to the victims' bodies as the deaths layer draws them.
  const deaths = new Deaths3dLayer(ctx)
  // One per-frame cache of the held weapons, read by the avatars and the idle effects alike.
  const held = new HeldWeapons3d(ctx.doc, () => ctx.inputs().locale)
  // Build indexes of the layers others read (below): their live handles read the scene's layer there.
  const PICKUPS = 3
  const VEHICLES = 2
  const OBJECTIVES = 7
  const DEATHS = 12
  const at = <T extends ActionLayer3d>(i: number, built: () => T) => live<T>(() => (scene ? (scene.layerAt(i) as T) : built()))
  const pickupsLive = at(PICKUPS, () => pickups)
  const vehiclesLive = at(VEHICLES, () => vehicles)
  const objectivesLive = at(OBJECTIVES, () => objectives)
  const deathsLive = at(DEATHS, () => deaths)

  const entries: [string, ActionLayer3d][] = [
    // The drawer's "Map effects" switch (`Look3d.levelEffects`, off by default) as the match
    // opened decides whether it builds everything (`ActionContext.levelEffectsEnabled`); off, it
    // builds, warms and draws only the noticed effects (`NOTICED_LEVEL_EFFECTS`: Live Fire's Grad
    // Board). Built, the switch hides the rest live through `setEnabled`; turned on mid-match, it
    // applies at the next open.
    ['LevelEffects', new LevelEffects3dLayer(ctx)],
    // The effects a Forge map's placed objects carry as their own attachments (a gravity lift's
    // column, `forge_object_effects.json`): always on, not gated by the Map effects switch. A map
    // without the file makes nothing (`LevelEffects3dLayer` 'forge-objects'). It also plays the weapon
    // pads' incoming effect on the pickups layer's pad spots (`padIncomingPlacements`), read through
    // the live handle.
    ['ForgeObjectEffects', new LevelEffects3dLayer(ctx, 'forge-objects', pickupsLive)],
    ['Vehicles', vehicles],
    ['Pickups', pickups],
    // The pad navpoints anchor on the item the pickups layer just drew (its icon and countdown).
    ['PadNavpoints', new PadNavpoints3dLayer(ctx, pickupsLive)],
    // The viewpoint's team's pings: a diamond and its distance at each pinged spot.
    ['PingMarkers', new PingMarkers3dLayer(ctx)],
    // A grapple's cable ends on the pad item the pickups layer just drew (its flight to the hand).
    ['Equipment', new Equipment3dLayer(ctx, pickupsLive)],
    ['Objectives', objectives],
    // The objective waypoint over each flag and the Oddball, where the objectives layer places them.
    ['ObjectiveNavpoints', new ObjectiveNavpoints3dLayer(ctx, objectivesLive)],
    ['Shots', new Shots3dLayer(ctx, vehiclesLive)],
    // The held weapons' idle particle effects (the Shock Rifle's electricity), from their tags, and
    // those of the objects the objectives layer just placed on the ground (the Oddball, a flag).
    ['WeaponIdleEffects', new WeaponIdleEffects3dLayer(ctx, undefined, held, objectivesLive)],
    ['Flights', new Flights3dLayer(ctx)],
    ['Deaths', deaths],
    // Each killer's weapon kill effect on his victims (the drawer's "Kill effects", on by default),
    // at its markers on their bodies as the deaths layer just drew them.
    ['KillEffects', new KillEffects3dLayer(ctx, deathsLive)],
    // The shield break's sparks (ShieldSparks3dLayer) are off: drawn from efge 309c8665 they came
    // out as dozens of big soft glows lasting over a second, where the game shows 4 to 8 short
    // jagged arcs gone by 0.42 s (infinite-library reference-video-equipment.md 3.2). Jordan,
    // 2026-11-26: "gotta go". To be rebuilt against that catalog.
  ]
  // The handles' indexes above must match the build order.
  if (entries[PICKUPS][1] !== pickups || entries[VEHICLES][1] !== vehicles || entries[OBJECTIVES][1] !== objectives || entries[DEATHS][1] !== deaths) {
    throw new Error('actionLayers3d: live handle indexes out of build order')
  }
  scene = new ActionScene3d(
    ctx,
    entries.map(([name, layer]) => named(name, layer)),
    held,
  )
  return scene
}
