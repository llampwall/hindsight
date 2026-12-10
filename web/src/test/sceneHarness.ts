// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * sceneHarness.ts — WHAT A TEST NEEDS TO MOUNT THE WHOLE SCENE IN JSDOM through `mountScene` and
 * read what it leaves behind: a served document with two players and a little action, the host's
 * action inputs, a server answering the build gates, the wait for `ready`, and the garbage collector
 * (`--expose-gc` turned on at run time) to tell whether an object is still kept.
 * The WebGL context is `fakeWebgl`'s, installed by the test.
 */
import v8 from 'node:v8'
import vm from 'node:vm'

import { act } from '@testing-library/react'

import type { PageAction3dInputs, SceneHost, ServedReplayDocument } from '@/embed/index'

v8.setFlagsFromString('--expose_gc')
const gc = vm.runInNewContext('gc') as () => void

/** Two players and a little action, so the action layers have something to build. */
export function servedDocument(): ServedReplayDocument {
  return {
    matchId: 'm1',
    titleSlug: 'halo_infinite',
    schemaVersion: 130,
    frameCount: 40,
    frameIntervalMs: 100,
    bounds: { minX: 0, minY: 0, maxX: 100, maxY: 100 },
    roster: [{ filmIndex: 3, name: 'Alpha', xuid: 'xuid-1', seat: 0 }, { filmIndex: 4, name: 'Bravo', xuid: 'xuid-2', seat: 1 }],
    tracks: [
      { slot: 7, team: 0, xuid: 'xuid-1', startFrame: 2, points: [{ t: 2, x: 10, y: 20 }, { t: 30, x: 12, y: 22 }] },
      { slot: 8, team: 1, xuid: 'xuid-2', startFrame: 2, points: [{ t: 2, x: 30, y: 20 }, { t: 30, x: 32, y: 22 }] },
    ],
    grenades: [{ i: 0, rank: 1, s: 'frag', slot: 7, t: 5, x: 1, y: 2, deto: { t: 12, x: 3, y: 4, z: 1.5 } }],
    shots: [{ slot: 7, t: 3, x: 1, y: 2, o: 4 }, { slot: 8, t: 4, x: 1, y: 2 }],
    damage: [{ t: 5, slot: 7, by: 8, effect: 'shield', shield: 10, body: 0 }],
    drawnWeapons: [{ slot: 7, t: 3, d: 1 }],
    killCauses: [{ feedMs: 1200, killer: 'xuid-1', class: 'weapon' }],
  } as ServedReplayDocument
}

/** Every ink reads as one color: the tests read what is kept, not what is drawn. */
const anyInk: unknown = new Proxy(() => '#fff', {
  get: (_target, key) => (key === 'teamOf' ? () => ({ fx: [1, 1, 1], outline: [1, 1, 1] }) : anyInk),
})
export const ACTION = {
  shotFx: [],
  kills: [],
  mapObjectives: [],
  allegiance: { ofTeam: () => 'ally', ofXuid: () => 'ally' },
  pageAllegiance: { ofXuid: () => 'ally' },
  inks: anyInk,
  show: {
    shots: true, kills: true, weaponPads: true, groundWeapons: true, groundWeaponsSpecialOnly: false, groundWeaponsStarting: true,
    placements: true, vehicles: true, objectives: true, flags: true, vipCrown: true, bombCarrier: true,
  },
  shotHoldFrames: 3,
  framesPerSecond: 10,
  deathHoldFrames: 10,
  colorOfSlot: () => '#fff',
  colorOfXuid: () => '#fff',
  nameOfSlot: () => null,
  nameOfXuid: () => 'A',
  seatedOfXuid: () => true,
  locale: 'en',
} as unknown as PageAction3dInputs

function json(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as Response
}

/** The server: the map is built, the variant layer failed (no layer), everything else is absent. */
export async function serve(url: string): Promise<Response> {
  if (url.includes('/mesh/')) return json({ state: 'ready', moduleKey: 'mod' })
  if (url.includes('/variant/')) return json({ state: 'failed' })
  return { ok: false, status: 404, json: async () => ({}), text: async () => '' } as unknown as Response
}

/** Lets the scene load, in act, until it says `ready` (bounded). */
export async function untilReady(): Promise<string | undefined> {
  const end = Date.now() + 10_000
  while (Date.now() < end && document.documentElement.dataset.it3dSceneLoad !== 'ready') {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
  }
  return document.documentElement.dataset.it3dSceneLoad
}

/** Whether `ref`'s object has been collected after a few collections, each in its own turn. */
export async function collected(ref: WeakRef<object>, afterHusk = false): Promise<boolean> {
  // A closed scene's own timer empties it two seconds after the close (`ReplayScene3d.dispose`): collected after that.
  if (afterHusk) await new Promise((resolve) => setTimeout(resolve, 2100))
  for (let i = 0; i < 10; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0))
    gc()
    await new Promise((resolve) => setTimeout(resolve, 0))
    if (ref.deref() === undefined) return true
  }
  return false
}

/** hostOf: the host of the test match on `served`. */
export function hostOf(served: ServedReplayDocument): SceneHost {
  return {
    serverBase: '/s', matchId: 'm1', document: served, frameRef: { current: 3 }, followedXuid: 'xuid-1',
    cameraMode: 'fp', view: '3d', quality: 'standard', locale: 'en', action: ACTION,
  }
}
