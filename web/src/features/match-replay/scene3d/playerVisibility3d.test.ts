// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * playerVisibility3d: the host's solo and hide lists, in one predicate, and the proof that every
 * layer that draws content belonging to a player asks it.
 *
 *  - the predicate: hidden, solo, both, bots, what names no player;
 *  - the LIST OF LAYERS of the action scene (read from `actionLayers3d.ts`, so a layer added there
 *    without a line here fails): each is declared as drawing per-player content or none, and each
 *    that does is shown to import the predicate;
 *  - each of those layers drawn on a two-player film: nothing of a hidden player, everything of the
 *    shown one, nothing of the others under a solo, and what belongs to no player kept.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import { testReplayDoc } from '../test/testDoc'
import type { Action3dInputs } from './action3dInputs'
import type { ActionContext } from './actionScene3d'
import { AIDS3D_DEFAULT } from './aids3d'
import { Carriers3dLayer, carryingAt } from './carriers3d'
import { Deaths3dLayer } from './deaths3d'
import { Equipment3dLayer } from './equipment3d'
import { FlashLights } from './flash3d'
import { GameShotEffects, type ShieldBodyEffect } from './gameShotEffects3d'
import { HeldWeapons3d } from './heldWeapon3d'
import { Flights3dLayer } from './flights3d'
import { Objectives3dLayer } from './objectives3d'
import { Shots3dLayer } from './shots3d'
import { botKey } from '@/lib/replay/rosterLogic'
import { NO_PLAYER_FILTER, playerFilterOf, slotOwnerAt, slotShown, slotsShown, killsShown, xuidHighlighted, xuidShown, xuidsShown, type PlayerFilter3d } from './playerVisibility3d'

const here = path.dirname(fileURLToPath(import.meta.url))

describe('the predicate', () => {
  it('shows everyone without a list, and nothing is highlighted', () => {
    expect(playerFilterOf({})).toBe(NO_PLAYER_FILTER)
    expect(playerFilterOf({ solo: [], hidden: [], highlighted: [] })).toBe(NO_PLAYER_FILTER)
    expect(xuidShown(undefined, 'A')).toBe(true)
    expect(xuidShown(NO_PLAYER_FILTER, 'A')).toBe(true)
    expect(xuidHighlighted(NO_PLAYER_FILTER, 'A')).toBe(false)
  })

  it('hides the hidden players only', () => {
    const f = playerFilterOf({ hidden: ['A'] })
    expect(xuidShown(f, 'A')).toBe(false)
    expect(xuidShown(f, 'B')).toBe(true)
  })

  it('shows the solo players only, and an empty solo is no solo', () => {
    const f = playerFilterOf({ solo: ['A'] })
    expect(xuidShown(f, 'A')).toBe(true)
    expect(xuidShown(f, 'B')).toBe(false)
    expect(xuidShown(playerFilterOf({ solo: [], hidden: ['B'] }), 'A')).toBe(true)
  })

  it('a player in both lists is hidden', () => {
    const f = playerFilterOf({ solo: ['A', 'B'], hidden: ['A'] })
    expect(xuidShown(f, 'A')).toBe(false)
    expect(xuidShown(f, 'B')).toBe(true)
  })

  it('what names no player is shown, whatever the lists', () => {
    const f = playerFilterOf({ solo: ['A'], hidden: ['B'] })
    for (const none of [null, undefined, '']) expect(xuidShown(f, none)).toBe(true)
  })

  it('highlighting hides nothing', () => {
    const f = playerFilterOf({ highlighted: ['A'] })
    expect(f.active).toBe(false)
    expect(xuidShown(f, 'B')).toBe(true)
    expect(xuidHighlighted(f, 'A')).toBe(true)
    expect(xuidHighlighted(f, 'B')).toBe(false)
  })

  const doc = testReplayDoc({
    tracks: [
      { slot: 3, xuid: 'A', team: 0, startFrame: 0, endFrame: 99, points: [{ t: 0, x: 0, y: 0 }, { t: 99, x: 0, y: 0 }] },
      { slot: 3, xuid: 'B', team: 1, startFrame: 100, endFrame: 199, points: [{ t: 100, x: 0, y: 0 }, { t: 199, x: 0, y: 0 }] },
      { slot: 7, team: 1, startFrame: 0, endFrame: 199, points: [{ t: 0, x: 0, y: 0 }, { t: 199, x: 0, y: 0 }] },
      { slot: 8, bot: 'Rex', team: 1, startFrame: 0, endFrame: 199, points: [{ t: 0, x: 0, y: 0 }, { t: 199, x: 0, y: 0 }] },
      { slot: 9, bot: 'Ada', team: 1, startFrame: 0, endFrame: 199, points: [{ t: 0, x: 0, y: 0 }, { t: 199, x: 0, y: 0 }] },
    ],
  })
  const ctx = (f: PlayerFilter3d) => ({ doc, inputs: () => ({ players: f }) })

  it('resolves a slot to its player at the frame, a bot to no xuid, an unknown slot to no player', () => {
    expect(slotOwnerAt(doc, 3, 10)).toBe('A')
    expect(slotOwnerAt(doc, 3, 150)).toBe('B')
    expect(slotOwnerAt(doc, 7, 10)).toBeNull() // a life with neither xuid nor bot name: nobody to name
    expect(slotOwnerAt(doc, 8, 10)).toBe('bot:Rex') // a bot: its key, `botKey(name)`
    expect(slotOwnerAt(doc, 99, 10)).toBeUndefined()
  })

  it('shows a slot by its player at the frame', () => {
    const hideA = ctx(playerFilterOf({ hidden: ['A'] }))
    expect(slotShown(hideA, 3, 10)).toBe(false)
    expect(slotShown(hideA, 3, 150)).toBe(true)
  })

  it('an anonymous life (no xuid, no bot name) cannot be named: a solo hides it, a hide list cannot reach it', () => {
    expect(slotShown(ctx(playerFilterOf({ solo: ['A'] })), 7, 10)).toBe(false)
    expect(slotShown(ctx(playerFilterOf({ hidden: ['A'] })), 7, 10)).toBe(true)
  })

  it('a bot is named by its bot:<name> key: hide it, solo it', () => {
    expect(botKey('Rex')).toBe('bot:Rex')
    // Hide a bot: it goes, the other bot and the players stay.
    const hide = ctx(playerFilterOf({ hidden: ['bot:Rex'] }))
    expect(slotShown(hide, 8, 10)).toBe(false)
    expect(slotShown(hide, 9, 10)).toBe(true)
    expect(slotShown(hide, 3, 10)).toBe(true)
    expect(xuidShown(hide.inputs().players, 'bot:Rex')).toBe(false)
    // Solo a bot: the other bots and the players are out, the bot stays.
    const solo = ctx(playerFilterOf({ solo: ['bot:Rex'] }))
    expect(slotShown(solo, 8, 10)).toBe(true)
    expect(slotShown(solo, 9, 10)).toBe(false)
    expect(slotShown(solo, 3, 10)).toBe(false)
    // In both lists: hidden. A solo of a player hides every bot it does not name.
    expect(slotShown(ctx(playerFilterOf({ solo: ['bot:Rex'], hidden: ['bot:Rex'] })), 8, 10)).toBe(false)
    expect(slotShown(ctx(playerFilterOf({ solo: ['A'] })), 8, 10)).toBe(false)
  })

  it('an element between a hidden bot and a shown player is still drawn (any party), and out only when both are', () => {
    const hideBot = playerFilterOf({ hidden: ['bot:Rex'] })
    expect(xuidsShown(hideBot, ['bot:Rex', 'A'])).toBe(true)
    expect(slotsShown(ctx(hideBot), [8, 3], 10)).toBe(true)
    expect(slotsShown(ctx(hideBot), [8, 8], 10)).toBe(false)
    expect(slotsShown(ctx(playerFilterOf({ hidden: ['bot:Rex', 'A'] })), [8, 3], 10)).toBe(false)
    // A solo of the bot shows what it is a party of, and hides the rest.
    const soloBot = ctx(playerFilterOf({ solo: ['bot:Rex'] }))
    expect(slotsShown(soloBot, [8, 3], 10)).toBe(true)
    expect(slotsShown(soloBot, [9, 3], 10)).toBe(false)
  })

  it('an unknown or absent slot names no player: shown even under a solo', () => {
    const solo = ctx(playerFilterOf({ solo: ['A'] }))
    for (const slot of [99, -1, null, undefined]) expect(slotShown(solo, slot, 10)).toBe(true)
  })

  it('keeps the feed lines whose killer or victim is shown, and the whole list without a hiding filter', () => {
    const kills = [{ xuid: 'A', victimXuid: 'B' }, { xuid: 'B', victimXuid: 'C' }, { xuid: 'C', victimXuid: 'C' }]
    expect(killsShown(kills, playerFilterOf({ solo: ['A'] }))).toEqual([kills[0]])
    expect(killsShown(kills, playerFilterOf({ hidden: ['C'] }))).toEqual([kills[0], kills[1]])
    expect(killsShown(kills, playerFilterOf({ highlighted: ['A'] }))).toBe(kills)
    expect(killsShown(kills, undefined)).toBe(kills)
  })

  it('an element that names several players shows as soon as one of them is shown', () => {
    const lists = [{ hidden: ['A'] }, { hidden: ['B'] }, { solo: ['A'] }, { solo: ['B'] }, { solo: ['C'] }, { hidden: ['A', 'B'] }]
    const expected = [true, true, true, true, false, false] // A and B named: shown unless both are out
    const bySlot = [true, true, true, false, false, true] // A and a bot: a hide list cannot name the bot, a solo of others hides it
    lists.forEach((l, i) => {
      expect(xuidsShown(playerFilterOf(l), ['A', 'B']), JSON.stringify(l)).toBe(expected[i])
      // The same by slot: slot 3 is A at frame 10, slot 7 is a bot (a solo hides it, a hide list cannot name it).
      expect(slotsShown(ctx(playerFilterOf(l)), [3, 7], 10), JSON.stringify(l)).toBe(bySlot[i])
    })
  })

  it('an element whose players cannot be read stays shown, and a named one is not guessed from it', () => {
    const solo = playerFilterOf({ solo: ['A'] })
    expect(xuidsShown(solo, [])).toBe(true)
    expect(xuidsShown(solo, ['', null, undefined])).toBe(true)
    expect(xuidsShown(solo, ['', 'B'])).toBe(false) // the named one is read, and is out
    expect(xuidsShown(solo, ['', 'A'])).toBe(true)
    const c = ctx(solo)
    expect(slotsShown(c, [], 10)).toBe(true)
    expect(slotsShown(c, [99, -1, null, undefined], 10)).toBe(true)
    expect(slotsShown(c, [99, 3], 10)).toBe(true) // slot 3 is A
    expect(slotsShown(c, [99, 7], 10)).toBe(false) // slot 7 is a bot, out of a solo
    expect(xuidsShown(undefined, ['B'])).toBe(true)
  })
})

/**
 * THE LAYERS OF THE ACTION SCENE. Each one `buildActionScene` builds is named here, with what it
 * draws: 'player' content (it must ask the predicate) or 'none' (and why). The rest of the scene
 * (the bodies, name tags, outline, first-person arms, top-down markers, HUD) is covered below.
 */
const LAYERS: Record<string, { file: string; draws: 'player' | 'none'; why?: string; proof?: string; undrawn?: string }> = {
  Vehicles3dLayer: { file: 'vehicles3d.ts', draws: 'player', proof: 'vehicles3d.test.ts' },
  Pickups3dLayer: { file: 'pickups3d.ts', draws: 'none', why: 'pads and ground weapons belong to no player' },
  PadNavpoints3dLayer: { file: 'padNavpointMarkers3d.ts', draws: 'none', why: 'markers over pads belong to no player' },
  Equipment3dLayer: { file: 'equipment3d.ts', draws: 'player' },
  Objectives3dLayer: { file: 'objectives3d.ts', draws: 'player' },
  Shots3dLayer: { file: 'shots3d.ts', draws: 'player' },
  WeaponIdleEffects3dLayer: { file: 'weaponIdleEffects3d.ts', draws: 'player', proof: 'weaponIdleEffects3d.test.ts' },
  Flights3dLayer: { file: 'flights3d.ts', draws: 'player' },
  Deaths3dLayer: { file: 'deaths3d.ts', draws: 'player' },
  Carriers3dLayer: { file: 'carriers3d.ts', draws: 'player' },
  PingMarkers3dLayer: { file: 'pingMarkers3d.ts', draws: 'player', undrawn: 'its markers wait for the game library, which a test does not load' },
  ObjectiveNavpoints3dLayer: { file: 'objectiveNavpoints3d.ts', draws: 'player', undrawn: 'its markers wait for the game library, which a test does not load' },
  LevelEffects3dLayer: { file: 'levelEffects3d.ts', draws: 'none', why: 'the effects of the map belong to no player' },
}

describe('the layers of the action scene', () => {
  const source = fs.readFileSync(path.join(here, 'actionLayers3d.ts'), 'utf8')
  const built = [...new Set([...source.matchAll(/new (\w+Layer)\(/g)].map((m) => m[1]))]

  it('lists every layer the scene builds, and no other', () => {
    expect(built.length).toBeGreaterThanOrEqual(10)
    expect([...built].sort()).toEqual(Object.keys(LAYERS).sort())
  })

  it('has each layer that draws content of a player ask the predicate, and each other say why not', () => {
    for (const name of built) {
      const layer = LAYERS[name]
      const text = fs.readFileSync(path.join(here, layer.file), 'utf8')
      if (layer.draws === 'player') {
        expect(text, `${name} (${layer.file})`).toMatch(/from '\.\/playerVisibility3d'/)
        if (layer.undrawn) continue
        // ... and is drawn under the host's lists in a test (this file, unless the layer names another).
        const proof = fs.readFileSync(path.join(here, layer.proof ?? 'playerVisibility3d.test.ts'), 'utf8')
        expect(proof, `${name} has no drawn proof`).toMatch(new RegExp(`new ${name}\\(`))
        expect(proof, `${name}'s proof names no list`).toMatch(/playerFilterOf|players:/)
      } else expect(layer.why, name).toBeTruthy()
    }
  })

  it('has the scene ask it for the bodies, tags, outline and top-down markers, and the HUD for the followed player', () => {
    const scene = fs.readFileSync(path.join(here, 'replayScene3d.ts'), 'utf8')
    expect(scene).toMatch(/from '\.\/playerVisibility3d'/)
    expect(scene).toContain('xuidShown(players, p.xuid)')
    expect(scene).toContain('this.post.outline.add(a.group, fx, highlighted)')
    const deaths = fs.readFileSync(path.join(here, 'deaths3d.ts'), 'utf8')
    expect(deaths).toContain('d.body && d.body.start <= frame && victimShown') // the victim's body is the victim's
    const view = fs.readFileSync(path.join(here, '..', 'ui', 'Replay3DView.tsx'), 'utf8')
    expect(view).toContain('followedShown={xuidShown(players, pov)}')
    expect(view).toContain('killsShown(action.kills, players)') // a feed line names two players
    // The HUD painted into an exported frame follows the same lists (`Export3dOverlays.hud`).
    const exported = fs.readFileSync(path.join(here, 'replayExportScene3d.ts'), 'utf8')
    expect(exported).toContain('killsShown(over?.kills ?? scene.kills, scene.players)')
    expect(exported).toContain('xuidShown(scene.players, pov)')
  })
})

// --- The layers, drawn --------------------------------------------------------------------

/** Two players, A on slot 3 and B on slot 4, alive all along. */
const FILM = {
  frameCount: 1000,
  frameIntervalMs: 100,
  tracks: [
    { slot: 3, xuid: 'A', team: 0, startFrame: 0, endFrame: 999, points: [{ t: 0, x: 0, y: 0 }, { t: 999, x: 0, y: 20 }] },
    { slot: 4, xuid: 'B', team: 1, startFrame: 0, endFrame: 999, points: [{ t: 0, x: 5, y: 0 }, { t: 999, x: 5, y: 20 }] },
  ],
}

/** The lists the host can give, and what each shows of A and B. */
const CASES: { name: string; lists: Parameters<typeof playerFilterOf>[0]; shows: { A: boolean; B: boolean } }[] = [
  { name: 'no list', lists: {}, shows: { A: true, B: true } },
  { name: 'hide A', lists: { hidden: ['A'] }, shows: { A: false, B: true } },
  { name: 'hide B', lists: { hidden: ['B'] }, shows: { A: true, B: false } },
  { name: 'hide both', lists: { hidden: ['A', 'B'] }, shows: { A: false, B: false } },
  { name: 'solo A', lists: { solo: ['A'] }, shows: { A: true, B: false } },
  { name: 'solo B', lists: { solo: ['B'] }, shows: { A: false, B: true } },
]

/** The number of instances posed by a root's pools at the last update. */
function instances(root: THREE.Object3D): number {
  let n = 0
  root.traverse((o) => {
    if (o instanceof THREE.InstancedMesh) n += o.count
  })
  return n
}

const INKS = {
  grapple: 'g',
  wall: 'w',
  rift: { rim: 'r', core: 'c' },
  shroud: { core: 'a', glow: 'b', cell: 'd' },
  fx: { core: 'core', tint: {} },
  floor: { edge: 'edge' },
  grenade: 'g',
  shot: 'shot',
}

/** A layer's context: only what the layer under test reads (the inputs are whatever fields it reads, hence `object`). */
function baseCtx(doc: ReturnType<typeof testReplayDoc>, root: THREE.Group, inputs: object, extra: Partial<ActionContext> = {}): ActionContext {
  const color = new THREE.Color(1, 0, 0)
  return {
    doc,
    root,
    tracks: { players: [], sample: () => null },
    originAboveFloor: 0.3,
    ground: { floorY: () => 0 },
    ink: { of: () => color },
    inputs: () => inputs as Action3dInputs,
    playerFeet: () => null,
    slotState: (slot: number) => (slot === 3 || slot === 4 ? { x: slot, y: 5, z: 0.3, h: 90, p: 0, crouch: false, dropOeil: 0, slot } : null),
    weaponModel: () => null,
    flagModel: () => null,
    grenadeModel: () => null,
    spartanModel: () => null,
    dressOf: () => null,
    drawnWeapon: () => null,
    firstPersonSlot: () => null,
    flashes: new FlashLights(new THREE.Scene()),
    ...extra,
  } as unknown as ActionContext
}

describe('Equipment3dLayer: the thruster exhaust and the grapple of each player', () => {
  const doc = testReplayDoc({
    ...FILM,
    abilityLabels: { '6': { fr: 'Grappin', en: 'Grapple', family: 'grapple' } },
    abilityImpulses: [{ t: 100, slot: 3, family: 'thruster' }, { t: 100, slot: 4, family: 'thruster' }],
    grappleLines: [
      { slot: 3, t0: 300, t1: 320, ax: 5, ay: 25, az: 1 },
      { slot: 4, t0: 300, t1: 320, ax: 9, ay: 25, az: 1 },
    ],
  })

  function drawn(lists: Parameters<typeof playerFilterOf>[0], frame: number): number {
    const root = new THREE.Group()
    const inputs = { show: { placements: true }, aids: AIDS3D_DEFAULT, inks: INKS, colorOfSlot: () => 'team', players: playerFilterOf(lists) }
    const layer = new Equipment3dLayer(baseCtx(doc, root, inputs))
    layer.update(frame)
    const n = instances(root)
    layer.dispose()
    return n
  }

  it('grapple: only the players the lists show', () => {
    const both = drawn({}, 310)
    expect(both).toBeGreaterThan(0)
    for (const c of CASES) {
      const shown = Number(c.shows.A) + Number(c.shows.B)
      expect(drawn(c.lists, 310), c.name).toBe((both / 2) * shown)
    }
  })

  it('thruster: the push of a player is drawn only when the lists show them', () => {
    // The effect needs the game's library, which a test does not load: the library's reads are stood in for, and the draws counted.
    const body = { locations: {} } as unknown as ShieldBodyEffect
    vi.spyOn(GameShotEffects.prototype, 'thrusterEvade').mockReturnValue(body)
    vi.spyOn(GameShotEffects.prototype, 'thrusterEvadeSeconds').mockReturnValue(1)
    const draw = vi.spyOn(GameShotEffects.prototype, 'drawThrusterEvade').mockReturnValue(true)
    const pushes = (lists: Parameters<typeof playerFilterOf>[0]): number => {
      draw.mockClear()
      const root = new THREE.Group()
      const inputs = { show: { placements: true }, aids: AIDS3D_DEFAULT, inks: INKS, colorOfSlot: () => 'team', players: playerFilterOf(lists) }
      const layer = new Equipment3dLayer(baseCtx(doc, root, inputs, { attachBoneNamed: () => null } as unknown as Partial<ActionContext>))
      layer.update(102)
      layer.dispose()
      return draw.mock.calls.length
    }
    try {
      expect(pushes({})).toBe(2)
      for (const c of CASES) expect(pushes(c.lists), c.name).toBe(Number(c.shows.A) + Number(c.shows.B))
    } finally {
      vi.restoreAllMocks()
    }
  })
})

describe('Equipment3dLayer: a knockback arrow names the pushed player and its author', () => {
  const doc = testReplayDoc({
    ...FILM,
    knockbacks: [
      { t: 100, slot: 3, by: 4, vx: 1, vy: 0, vz: 0 },
      { t: 100, slot: 3, vx: 0, vy: 1, vz: 0 },
    ],
  })

  function arrows(lists: Parameters<typeof playerFilterOf>[0]): number {
    const root = new THREE.Group()
    const inputs = { show: { placements: true }, aids: { ...AIDS3D_DEFAULT, knockbackArrows: true }, inks: INKS, colorOfSlot: () => 'team', players: playerFilterOf(lists) }
    const layer = new Equipment3dLayer(baseCtx(doc, root, inputs))
    layer.update(101)
    const n = instances(root)
    layer.dispose()
    return n
  }

  it('shows the arrow while either player is shown, and an arrow with no author by its pushed player', () => {
    const both = arrows({})
    expect(both).toBeGreaterThan(0)
    const per = both / 2
    // Arrow 1 (A pushed by B) shows unless both are out; arrow 2 (A alone) follows A.
    for (const c of CASES) expect(arrows(c.lists), c.name).toBe(per * ((c.shows.A || c.shows.B ? 1 : 0) + (c.shows.A ? 1 : 0)))
  })
})

describe('Flights3dLayer: the grenades and projectiles, their trails and their blasts', () => {
  /** A's frag and B's frag, thrown at frame 100, ending at 140, detonating at 160. */
  const doc = testReplayDoc({
    ...FILM,
    projectiles: [
      { t0: 100, p: [[0, 0, 0], [20, 2, 0], [40, 4, 0]], detoT: 160, detoX: 4, detoY: 0 },
      { t0: 100, p: [[0, 5, 0], [20, 7, 0], [40, 9, 0]], detoT: 160, detoX: 9, detoY: 0 },
    ],
    grenades: [
      { t: 90, slot: 3, i: 0, x: 0, y: 0, rank: 1, s: 'projectile', proj: 0 },
      { t: 90, slot: 4, i: 0, x: 5, y: 0, rank: 1, s: 'projectile', proj: 1 },
    ],
  })

  function drawn(lists: Parameters<typeof playerFilterOf>[0], frame: number): { flights: number; blasts: number } {
    const root = new THREE.Group()
    const inputs = {
      framesPerSecond: 60,
      inks: { fx: { tint: { plasma_cool: 'blue', blast: 'orange', neutral: 'orange' }, core: 'white' }, grenade: 'info' },
      aids: { projectilePaths: true, blastRadius: true },
      players: playerFilterOf(lists),
    }
    const layer = new Flights3dLayer(baseCtx(doc, root, inputs))
    layer.update(frame)
    // Pools in order: trails, heads, orb cores, orb halos, blasts, nappes, radii, then the explosion points.
    const count = (i: number) => (root.children[i] as THREE.InstancedMesh).count
    const points = root.children[7] as THREE.Points
    const out = { flights: count(0) + count(2) + count(3), blasts: points.geometry.drawRange.count + count(6) }
    layer.dispose()
    return out
  }

  it('flights: only the players the lists show', () => {
    const both = drawn({}, 120).flights
    expect(both).toBeGreaterThan(0)
    for (const c of CASES) expect(drawn(c.lists, 120).flights, c.name).toBe((both / 2) * (Number(c.shows.A) + Number(c.shows.B)))
  })

  it('blasts: only the players the lists show', () => {
    const both = drawn({}, 162).blasts
    expect(both).toBeGreaterThan(0)
    for (const c of CASES) expect(drawn(c.lists, 162).blasts, c.name).toBeCloseTo((both / 2) * (Number(c.shows.A) + Number(c.shows.B)), 5)
  })
})

describe('Carriers3dLayer: the marker over those who carry a power weapon or a power-up', () => {
  const POWER = 'hinf_s7_sniper'
  const doc = testReplayDoc({
    ...FILM,
    weaponLabels: { '0xAAAA': { en: 'S7 Sniper', fr: 'S7 Sniper', key: POWER, tint: 'kinetic' } },
    loadouts: [{ t: 0, slot: 3, w: ['0xAAAA'] }, { t: 0, slot: 4, w: ['0xAAAA'] }],
    equipmentEpisodes: [{ slot: 4, t0: 0, t1: 999, fam: 'overshield' }],
  })

  function drawn(lists: Parameters<typeof playerFilterOf>[0], carriers: boolean, firstPersonSlot: number | null = null): number {
    const root = new THREE.Group()
    const inputs = { carriers, locale: 'en', colorOfXuid: () => 'team', inks, players: playerFilterOf(lists) }
    const tracks = {
      players: [{ xuid: 'A', name: 'A', team: 0 }, { xuid: 'B', name: 'B', team: 1 }],
      sample: (xuid: string) => ({ slot: xuid === 'A' ? 3 : 4 }),
    }
    const feet = (xuid: string) => new THREE.Vector3(xuid === 'A' ? 0 : 5, 0, 0)
    const layer = new Carriers3dLayer(baseCtx(doc, root, inputs, { tracks, playerFeet: feet, firstPersonSlot: () => firstPersonSlot } as unknown as Partial<ActionContext>), held)
    layer.update(100)
    const n = instances(root)
    layer.dispose()
    return n
  }
  const inks = { shot: 'shot' } as unknown as Action3dInputs['inks']
  const held = new HeldWeapons3d(doc, () => 'en')

  it('reads what the scene already knows: the weapon held, the power-up running', () => {
    expect(carryingAt(doc, held, 3, 100)).toEqual({ weapon: true, powerUp: false })
    expect(carryingAt(doc, held, 4, 100)).toEqual({ weapon: true, powerUp: true })
    expect(carryingAt(doc, held, 9, 100)).toEqual({ weapon: false, powerUp: false })
  })

  it('draws nothing unless the host asks', () => {
    expect(drawn({}, false)).toBe(0)
  })

  it('draws a diamond per kind carried: one for A, two for B', () => {
    expect(drawn({}, true)).toBe(3)
  })

  it('draws none for a player the lists hide, and none for the camera in first person', () => {
    expect(drawn({ hidden: ['B'] }, true)).toBe(1)
    expect(drawn({ solo: ['B'] }, true)).toBe(2)
    expect(drawn({ hidden: ['A', 'B'] }, true)).toBe(0)
    expect(drawn({}, true, 4)).toBe(1)
  })
})

describe('Shots3dLayer: the tracers and flashes of each shooter', () => {
  const doc = testReplayDoc(FILM)
  const shot = (slot: number, index: number) => ({ frame: 100, time: 100, slot, x: slot, y: 0, h: 90, fam: 'ballistic', tint: 'kinetic', seed: index + 1, vehicleShot: null, index })
  const shots = [shot(3, 0), shot(4, 1)]

  function drawn(lists: Parameters<typeof playerFilterOf>[0]): number {
    const root = new THREE.Group()
    const inputs = {
      show: { shots: true },
      shotFx: shots,
      framesPerSecond: 10,
      shotHoldFrames: 100,
      locale: 'en',
      aids: { ...AIDS3D_DEFAULT, shotLines: true },
      inks: { fx: { core: 'core', tint: {} } },
      players: playerFilterOf(lists),
    }
    const ground = { floorY: () => 0, hit: () => null }
    const tracks = { players: [], sample: () => null, life: () => null }
    const layer = new Shots3dLayer(baseCtx(doc, root, inputs, { ground, tracks } as unknown as Partial<ActionContext>))
    layer.update(101)
    const n = instances(root)
    layer.dispose()
    return n
  }

  it('draws only the shots of the players the lists show', () => {
    const both = drawn({})
    expect(both).toBeGreaterThan(0)
    for (const c of CASES) expect(drawn(c.lists), c.name).toBe((both / 2) * (Number(c.shows.A) + Number(c.shows.B)))
  })
})

describe('Deaths3dLayer: the kill markers and the bodies', () => {
  const doc = testReplayDoc(FILM)
  const kill = (killer: string, victim: string, replayMs: number) =>
    ({ xuid: killer, victimXuid: victim, replayMs, weaponKey: '', weaponLabel: 'Rifle', medals: [] }) as unknown as Action3dInputs['kills'][number]

  /** The marker counts (crosses, links) at frame 105, five frames after A killed B and B killed A at once. */
  function markers(lists: Parameters<typeof playerFilterOf>[0], kills: Action3dInputs['kills']): number {
    const root = new THREE.Group()
    const inputs = {
      show: { kills: true },
      kills,
      framesPerSecond: 10,
      deathHoldFrames: 50,
      shotHoldFrames: 50,
      locale: 'en',
      aids: { ...AIDS3D_DEFAULT, deathMarkers: true, shotLines: true },
      inks: { fx: { core: 'core', tint: {} }, shot: 'shot' },
      colorOfXuid: () => 'team',
      nameOfXuid: (x: string) => x,
      seatedOfXuid: () => true,
      players: playerFilterOf(lists),
    }
    const alive = { x: 0, y: 5, z: 0.3, h: 90, p: 0, crouch: false, dropOeil: 0, slot: 3 }
    const tracks = {
      players: [],
      sample: () => alive,
      lastLifeBefore: () => alive,
      lifeEndBefore: () => null,
      life: () => null,
    }
    const ground = { floorY: () => 0, version: 0, surfaces: () => [] }
    const layer = new Deaths3dLayer(baseCtx(doc, root, inputs, { tracks, ground, playerFeet: () => new THREE.Vector3(0, 0, 0) } as unknown as Partial<ActionContext>))
    layer.update(105)
    const n = instances(root)
    layer.dispose()
    return n
  }

  it('shows a kill marker as soon as its killer or its victim is shown (the six combinations)', () => {
    const kills = [kill('A', 'B', 10000)]
    const drawn = markers({}, kills)
    expect(drawn).toBeGreaterThan(0)
    for (const c of CASES) expect(markers(c.lists, kills), c.name).toBe(c.shows.A || c.shows.B ? drawn : 0)
    expect(markers({ hidden: ['C'] }, kills)).toBe(drawn)
    // Both players readable and neither shown: hidden (a third player's solo shows neither).
    expect(markers({ solo: ['C'] }, kills)).toBe(0)
  })

  it('a kill between a hidden bot and a shown player is still drawn; between two hidden ones it is not', () => {
    const kills = [kill('bot:Rex', 'B', 10000)]
    const drawn = markers({}, kills)
    expect(drawn).toBeGreaterThan(0)
    expect(markers({ hidden: ['bot:Rex'] }, kills)).toBe(drawn)
    expect(markers({ hidden: ['B'] }, kills)).toBe(drawn)
    expect(markers({ hidden: ['bot:Rex', 'B'] }, kills)).toBe(0)
    expect(markers({ solo: ['bot:Rex'] }, kills)).toBe(drawn)
    expect(markers({ solo: ['bot:Ada'] }, kills)).toBe(0)
  })

  it('a death with no killer (a fall) belongs to its victim alone', () => {
    const kills = [kill('', 'B', 10000)]
    const drawn = markers({}, kills)
    expect(drawn).toBeGreaterThan(0)
    expect(markers({ hidden: ['A'] }, kills)).toBe(drawn)
    expect(markers({ hidden: ['B'] }, kills)).toBe(0)
  })
})

describe('Objectives3dLayer: what a player carries is its carrier\'s', () => {
  const doc = testReplayDoc({
    ...FILM,
    vipCrown: [{ xuid: 'A', t0: 0, t1: 999, closed: false }, { xuid: 'B', t0: 0, t1: 999, closed: false }],
  })

  function crowns(lists: Parameters<typeof playerFilterOf>[0]): number {
    const root = new THREE.Group()
    const inputs = {
      show: { objectives: true },
      mapObjectives: [],
      inks: { teamColorOf: () => 'team', neutral: 'n', floor: { edge: 'edge' }, zone: { fill: 'z' } },
      players: playerFilterOf(lists),
    }
    const page = { allegiance: { ofTeam: () => null, ofXuid: () => null }, families: () => ({ flags: false, vipCrown: true, bombCarrier: false }) }
    const feet = (xuid: string) => new THREE.Vector3(xuid === 'A' ? 0 : 5, 0, 0)
    const layer = new Objectives3dLayer(baseCtx(doc, root, inputs, { playerFeet: feet } as unknown as Partial<ActionContext>), page)
    layer.update(100)
    const n = instances(root)
    layer.dispose()
    return n
  }

  it("shows a crown only over a player the lists show", () => {
    const both = crowns({})
    expect(both).toBe(2)
    for (const c of CASES) expect(crowns(c.lists), c.name).toBe(Number(c.shows.A) + Number(c.shows.B))
  })
})
