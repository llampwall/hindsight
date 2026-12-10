// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * Contract test of the embed entry point (`embed/index.ts`): the shape of `SceneHost` and
 * `SceneHandle`, `mountScene` then `unmount` in jsdom with the scene replaced by a stub, the
 * server base reaching every address, the build gate, and the entry point's own limits (it
 * mounts neither the app nor its hash-router hooks).
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { registerReplay3DExport, type Replay3DExportSource } from '@/features/match-replay/export/replay3dExportStore'
import type { Replay3DViewProps } from '@/features/match-replay/ui/Replay3DView'
import { NO_PLAYER_FILTER, xuidHighlighted, xuidShown } from '@/features/match-replay/scene3d/playerVisibility3d'
import { dispositionEntry } from '@/features/match-replay/settings/dispositionPalette'
import { getServerBase, serverUrl, setServerBase } from '@/lib/api/client'

import { mountScene, type Export3dSetup, type PageAction3dInputs, type SceneHandle, type SceneHost, type ServedReplayDocument } from './index'

const view = vi.hoisted(() => ({ props: [] as unknown[] }))
vi.mock('@/features/match-replay/ui/Replay3DView', () => ({
  Replay3DView: (props: unknown) => {
    view.props.push(props)
    return <div data-testid="scene-stub" />
  },
}))

const lastProps = (): Replay3DViewProps => view.props[view.props.length - 1] as Replay3DViewProps

const FRAME = { current: 0 }

/** The film's frame in ms: the unit of every differential time column of the full rate. */
const FRAME_MS = 100

/**
 * A document as the server serves it (the decoder's JSON plus its `killCauses` key), with the fields the scene
 * reads through its boundary: a life with a full rate that has no `aimT` (differential columns), a projectile
 * with a full-rate flight and a raw `attach`, a grenade throw with a partial `deto` and one with a whole one,
 * and the lists the scene reads by life (damage, actions, shots, kill causes).
 */
function servedDocument(): ServedReplayDocument {
  return {
    matchId: 'm1',
    titleSlug: 'halo_infinite',
    schemaVersion: 130,
    frameCount: 40,
    frameIntervalMs: FRAME_MS,
    bounds: { minX: 0, minY: 0, maxX: 100, maxY: 100 },
    roster: [{ filmIndex: 3, name: 'Alpha', xuid: 'xuid-1', seat: 0 }],
    tracks: [
      {
        slot: 7,
        team: 0,
        xuid: 'xuid-1',
        startFrame: 2,
        points: [{ t: 2, x: 10, y: 20 }],
        // Differential columns: the first value is absolute, the next ones are gaps. No `aimT`, `h` or `p`: a life without aim.
        fullRate: { t: [200, 100, 50], x: [1000, 50, -25], y: [2000, 0, 100], z: [300, 10, 0], gaps: [2] },
      },
    ],
    projectiles: [
      {
        t0: 4,
        detoT: 9,
        detoX: 1,
        detoY: 2,
        p: [[0, 1, 2], [1, 3, 4]],
        z: [5],
        fullRate: { t: [400, 100], x: [100, 100], y: [0, 50], z: [500, 10] },
        attach: { fromFrame: 6, parentSlot: 7, node: 12, pose: [32768, 0, 65535] },
      },
    ],
    grenades: [
      { i: 0, rank: 1, s: 'frag', slot: 7, t: 5, x: 1, y: 2, deto: { t: 9, x: 1, y: 2 } },
      { i: 1, rank: 1, s: 'frag', slot: 7, t: 6, x: 3, y: 4, deto: { t: 12, x: 3, y: 4, z: 1.5 } },
    ],
    shots: [
      { slot: 7, t: 3, x: 1, y: 2, o: 4 },
      { slot: 7, t: 4, x: 1, y: 2 },
    ],
    damages: [
      { t: 5, slot: 7, by: 8, category: 'shield' },
    ],
    actions: [{ kind: 'melee', ms: 700, slot: 7, t: 7 }],
    ammoReads: [{ ms: 500, slot: 7, src: 'film', t: 5, w: 1, mag: 8 }],
    drawnWeapons: [{ slot: 7, t: 3, d: 1 }],
    killCauses: [{ feedMs: 1200, killer: 'xuid-1', class: 'weapon' }],
  } satisfies ServedReplayDocument
}

const DOC = servedDocument()

/** Every ink of the replay, typed by the exported contract: the scene reads `body.overshield` on its first image. */
const INKS: PageAction3dInputs['inks'] = {
  teamColorOf: (isAlly) => (isAlly ? '#1' : '#2'),
  teamOf: (isAlly) => dispositionEntry(isAlly ? 'friendly' : 'enemy', ''),
  teamWorldOf: (isAlly) => (isAlly ? '#11' : '#22'),
  geometry: '#g',
  shot: '#s',
  grenade: '#n',
  floor: { fill: '#f', edge: '#e' },
  neutral: '#u',
  zone: { fill: '#z', outline: '#o' },
  pad: { powerup: '#p1', power: '#p2', classic: '#p3' },
  fx: {
    tint: { kinetic: '#k', plasma_cool: '#c', plasma_green: '#pg', plasma_hot: '#h', forerunner: '#fo', electric: '#el', needle: '#ne', blast: '#b', neutral: '#nu' },
    core: '#core',
  },
  grapple: '#a',
  labelStroke: '#l',
  self: '#y',
  wall: '#w',
  rift: { rim: '#r1', core: '#r2' },
  shroud: { core: '#sc', glow: '#sg', cell: '#sl' },
  body: { overshield: '#gold' },
  mark: { fill: '#m1', outline: '#m2' },
}
/** Only the fields the tests read; the inks above are whole. */
const ACTION = { colorOfXuid: () => '#fff', inks: INKS } as unknown as PageAction3dInputs

function host(over: Partial<SceneHost> = {}): SceneHost {
  return {
    serverBase: '/s',
    matchId: 'm1',
    document: DOC,
    frameRef: FRAME,
    followedXuid: null,
    cameraMode: 'fp',
    view: '3d',
    quality: 'standard',
    locale: 'en',
    action: ACTION,
    ...over,
  }
}

function json(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as Response
}

/** A server that answers the build gate with `meshState` and the variant check with `variantState`. */
function serve(meshState: string, variantState = 'ready') {
  const calls: { url: string; method: string }[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET' })
    if (url.includes('/mesh/')) return json({ state: meshState, moduleKey: 'mod' })
    if (url.includes('/variant/')) return json({ state: variantState })
    return { ok: false, status: 404, json: async () => ({}) } as Response
  }))
  return calls
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
}

let el: HTMLElement
let handle: SceneHandle | null

beforeEach(() => {
  view.props.length = 0
  el = document.createElement('div')
  document.body.appendChild(el)
  handle = null
})

afterEach(() => {
  act(() => handle?.unmount())
  el.remove()
  setServerBase('')
  vi.unstubAllGlobals()
})

describe('mountScene', () => {
  it('takes the server base of the host for every address', async () => {
    serve('ready')
    await act(async () => { handle = mountScene(el, host()) })
    await settle()
    expect(getServerBase()).toBe('/s')
    expect(serverUrl('/api/a')).toBe('/s/api/a')
    expect(lastProps().meshPath).toBe('/s/api/matches/m1/mesh.glb')
    expect(lastProps().weaponsPath).toBe('/s/api/weapons')
    expect(lastProps().armor).toEqual({ matchId: 'm1', piecesPath: '/s/api/spartan-pieces' })
  })

  it("composes the view with the host's document, clock, followed player and colors", async () => {
    serve('ready')
    await act(async () => { handle = mountScene(el, host({ followedXuid: 'x1', cameraMode: 'tp', view: 'top', timeLimitMs: 600000 })) })
    await settle()
    const p = lastProps()
    expect(p.doc.matchId).toBe('m1')
    expect(p.frameRef).toBe(FRAME)
    expect(p.viewpoint).toBe('x1')
    expect(p.cameraMode).toBe('tp')
    expect(p.view).toBe('top')
    expect(p.colorOfXuid).toBe(ACTION.colorOfXuid)
    expect(p.action).toBe(ACTION)
    expect(p.timeLimitMs).toBe(600000)
    expect(p.playWindow).toBeNull()
    expect(p.locale).toBe('en')
    expect(el.querySelector('[data-testid="scene-stub"]')).not.toBeNull()
  })

  it('shows the variant layer the server serves', async () => {
    serve('ready', 'ready')
    await act(async () => { handle = mountScene(el, host()) })
    await settle()
    expect(lastProps().variantPath).toBe('/s/api/matches/m1/variant.glb')
  })

  it("applies a later change of the host and keeps the one mounted view", async () => {
    serve('ready')
    await act(async () => { handle = mountScene(el, host()) })
    await settle()
    await act(async () => handle!.update({ followedXuid: 'x2', cameraMode: 'free' }))
    expect(lastProps().viewpoint).toBe('x2')
    expect(lastProps().cameraMode).toBe('free')
    expect(el.querySelectorAll('[data-testid="scene-stub"]')).toHaveLength(1)
  })

  it('mounts nothing until the map is built, and reports the build state', async () => {
    const calls = serve('absent')
    const states: unknown[] = []
    await act(async () => { handle = mountScene(el, host({ onBuildState: (s) => states.push(s) })) })
    await settle()
    expect(el.querySelector('[data-testid="scene-stub"]')).toBeNull()
    expect(states).toContainEqual({ phase: 'absent' })
    // It asks, it does not build: starting a build is the host's choice (`autoBuild`).
    expect(calls.some((c) => c.url.includes('/mesh/build'))).toBe(false)
  })

  it('starts the build of an absent map when the host asks for it', async () => {
    const calls = serve('absent')
    await act(async () => { handle = mountScene(el, host({ autoBuild: true })) })
    await settle()
    expect(calls.some((c) => c.url === '/s/api/matches/m1/mesh/build' && c.method === 'POST')).toBe(true)
  })

  it('gives the standalone defaults when the host sets no list, no minimap choice, no kill feed choice and no carriers', async () => {
    serve('ready')
    await act(async () => { handle = mountScene(el, host()) })
    await settle()
    expect(lastProps().players).toBe(NO_PLAYER_FILTER)
    expect(lastProps().minimap).toBe(true)
    expect(lastProps().killFeed).toBe(true)
    expect(lastProps().carriers).toBe(false)
  })

  it('hides the scene kill feed when the host draws its own, and applies a later change', async () => {
    serve('ready')
    await act(async () => { handle = mountScene(el, host({ killFeed: false })) })
    await settle()
    expect(lastProps().killFeed).toBe(false)
    await act(async () => handle!.update({ killFeed: true }))
    expect(lastProps().killFeed).toBe(true)
    await act(async () => handle!.update({ killFeed: false }))
    expect(lastProps().killFeed).toBe(false)
  })

  it('passes the solo, hide and highlight lists, the minimap and the carriers, and applies a later change', async () => {
    serve('ready')
    await act(async () => {
      handle = mountScene(el, host({ solo: ['x1', 'x2'], hidden: ['x2'], highlighted: ['x1'], minimap: false, carriers: true }))
    })
    await settle()
    let p = lastProps()
    expect(xuidShown(p.players, 'x1')).toBe(true)
    expect(xuidShown(p.players, 'x2')).toBe(false) // in both lists: hidden
    expect(xuidShown(p.players, 'x3')).toBe(false) // outside the solo
    expect(xuidHighlighted(p.players, 'x1')).toBe(true)
    expect(xuidHighlighted(p.players, 'x2')).toBe(false)
    expect(p.minimap).toBe(false)
    expect(p.carriers).toBe(true)
    const before = p.players
    // The same lists in new arrays keep the same filter: no needless rebuild of what depends on it.
    await act(async () => handle!.update({ solo: ['x1', 'x2'], hidden: ['x2'], highlighted: ['x1'] }))
    expect(lastProps().players).toBe(before)
    await act(async () => handle!.update({ solo: [], hidden: ['x1'], minimap: true, carriers: false }))
    p = lastProps()
    expect(xuidShown(p.players, 'x1')).toBe(false)
    expect(xuidShown(p.players, 'x3')).toBe(true)
    expect(xuidHighlighted(p.players, 'x1')).toBe(true)
    expect(p.minimap).toBe(true)
    expect(p.carriers).toBe(false)
  })

  it('names a bot by its bot:<name> key in the solo, hide and highlight lists', async () => {
    serve('ready')
    await act(async () => { handle = mountScene(el, host({ hidden: ['bot:Rex'], highlighted: ['bot:Ada'] })) })
    await settle()
    let p = lastProps()
    expect(xuidShown(p.players, 'bot:Rex')).toBe(false)
    expect(xuidShown(p.players, 'bot:Ada')).toBe(true)
    expect(xuidShown(p.players, 'x1')).toBe(true)
    expect(xuidHighlighted(p.players, 'bot:Ada')).toBe(true)
    await act(async () => handle!.update({ hidden: [], solo: ['bot:Rex'] }))
    p = lastProps()
    expect(xuidShown(p.players, 'bot:Rex')).toBe(true)
    expect(xuidShown(p.players, 'bot:Ada')).toBe(false) // another bot: out of the solo
    expect(xuidShown(p.players, 'x1')).toBe(false)
  })

  it('passes the load state of the view to the host', async () => {
    serve('ready')
    const onLoadState = vi.fn()
    await act(async () => { handle = mountScene(el, host({ onLoadState })) })
    await settle()
    expect(lastProps().onLoadState).toBe(onLoadState)
  })

  it('lends the loaded scene to the host frame by frame, and nothing before it is registered', async () => {
    serve('ready')
    await act(async () => { handle = mountScene(el, host()) })
    await settle()
    expect(handle!.exportSource()).toBeNull()
    const source = {} as Replay3DExportSource
    let unregister = () => {}
    act(() => { unregister = registerReplay3DExport({ source, live: true, camera: 'fp', pov: null }) })
    expect(handle!.exportSource()).toBe(source)
    act(() => unregister())
    expect(handle!.exportSource()).toBeNull()
  })

  it('hands the host a source whose export takes the radar and the HUD as typed options, off by default', async () => {
    serve('ready')
    await act(async () => { handle = mountScene(el, host()) })
    await settle()
    const beginExport = vi.fn()
    let unregister = () => {}
    act(() => { unregister = registerReplay3DExport({ source: { beginExport } as unknown as Replay3DExportSource, live: true, camera: 'fp', pov: null }) })
    const plain: Export3dSetup = { width: 1920, height: 1080, camera: 'fp', pov: 'x1', frame: 0, frameMs: 100 }
    const composed: Export3dSetup = { ...plain, overlays: { minimap: true, hud: { locale: 'fr', timeLimitMs: 600_000, playWindow: null } } }
    handle!.exportSource()!.beginExport(plain)
    handle!.exportSource()!.beginExport(composed)
    expect(beginExport.mock.calls[0][0]).not.toHaveProperty('overlays')
    expect(beginExport.mock.calls[1][0].overlays).toEqual({ minimap: true, hud: { locale: 'fr', timeLimitMs: 600_000, playWindow: null } })
    act(() => unregister())
  })

  it('removes its view on unmount and lets a scene be mounted again', async () => {
    serve('ready')
    await act(async () => { handle = mountScene(el, host()) })
    await settle()
    act(() => handle!.unmount())
    expect(el.childElementCount).toBe(0)
    handle = null
    await act(async () => { handle = mountScene(el, host()) })
    await settle()
    expect(el.querySelector('[data-testid="scene-stub"]')).not.toBeNull()
  })

  it('refuses a second scene while one is mounted (one scene per page)', async () => {
    serve('ready')
    await act(async () => { handle = mountScene(el, host()) })
    const other = document.createElement('div')
    expect(() => mountScene(other, host())).toThrow(/one scene per page/i)
  })
})

describe('the document the scene prepares', () => {
  /** The prepared document of the first drawn image of a scene mounted on `served`. */
  async function preparedOf(served: ServedReplayDocument, over: Partial<SceneHost> = {}) {
    serve('ready')
    await act(async () => { handle = mountScene(el, host({ document: served, ...over })) })
    await settle()
    return lastProps().doc
  }

  it('reads a life\'s full rate from its differential columns, and gives a life without aim empty aim columns', async () => {
    const doc = await preparedOf(servedDocument())
    const full = doc.tracks[0].fullRate
    // Frames are fractional (ms / the film's frame), world units are centi-units / 100, columns are cumulated.
    expect(full).toEqual({
      t: [2, 3, 3.5],
      x: [10, 10.5, 10.25],
      y: [20, 20, 21],
      z: [3, 3.1, 3.1],
      gaps: [2],
      aimT: [],
      h: [],
      p: [],
    })
    // The grid points go through untouched.
    expect(doc.tracks[0].points).toEqual([{ t: 2, x: 10, y: 20 }])
  })

  it('reads a projectile\'s flight at the film\'s rate, drops a height that does not follow its path and keeps its attach whole', async () => {
    const [pr] = (await preparedOf(servedDocument())).projectiles
    expect(pr.fullRate).toEqual({ t: [4, 5], x: [1, 2], y: [0, 0.5], z: [5, 5.1] })
    expect(pr.z).toBeUndefined()
    // Kept whole, without the published pose offset, which the scene does not read.
    expect(pr.attach).toEqual({ fromFrame: 6, parentSlot: 7, node: 12 })
  })

  it('keeps a throw\'s detonation only when it is whole', async () => {
    const [partial, whole] = (await preparedOf(servedDocument())).grenades
    expect(partial.deto).toBeUndefined()
    expect(whole.deto).toEqual({ t: 12, x: 3, y: 4, z: 1.5 })
  })

  it('keeps a projectile\'s height when it follows its path point for point', async () => {
    const served = servedDocument()
    served.projectiles![0].z = [5, 6]
    expect((await preparedOf(served)).projectiles[0].z).toEqual([5, 6])
  })

  it('fills in what the scene reads and the server does not always write', async () => {
    const doc = await preparedOf(servedDocument())
    expect(doc.shots.map((s) => s.o)).toEqual([4, 0])
    expect(doc.damages).toEqual([{ t: 5, slot: 7, by: 8, category: 'shield' }])
    // The actions cross the boundary whole.
    expect(doc.actions).toEqual([{ t: 7, ms: 700, slot: 7, kind: 'melee' }])
    expect(doc.ammoReads).toHaveLength(1)
    expect(doc.drawnWeapons).toEqual([{ slot: 7, t: 3, d: 1 }])
    expect(doc.killCauses).toEqual([{ feedMs: 1200, killer: 'xuid-1', class: 'weapon' }])
  })

  it('gives empty lists for the ones a document does not carry', async () => {
    const served = servedDocument()
    delete served.shots
    delete served.damages
    delete served.killCauses
    const doc = await preparedOf(served)
    expect(doc.shots).toEqual([])
    expect(doc.damages).toEqual([])
    expect(doc.killCauses).toEqual([])
    expect(doc.zoneStates).toEqual([])
  })

  it('holds back the full rate of a document that does not say its frame interval', async () => {
    const served = servedDocument()
    delete served.frameIntervalMs
    const doc = await preparedOf(served)
    // Differential columns read as absolute ones would put the life in the wrong place: the scene falls back on the grid.
    expect(doc.tracks[0].fullRate).toBeUndefined()
    expect(doc.projectiles[0].fullRate).toBeUndefined()
  })

  it('prepares a document once: a later change of the host keeps the same prepared document', async () => {
    const first = await preparedOf(servedDocument(), { document: DOC })
    await act(async () => handle!.update({ followedXuid: 'x2', cameraMode: 'tp' }))
    expect(lastProps().doc).toBe(first)
    // The same raw document handed again (a scene mounted after another) is not prepared again either.
    act(() => handle!.unmount())
    handle = null
    await act(async () => { handle = mountScene(el, host({ document: DOC })) })
    await settle()
    expect(lastProps().doc).toBe(first)
  })

  it('prepares the new document when the host replaces it', async () => {
    const first = await preparedOf(servedDocument())
    const next = servedDocument()
    next.matchId = 'm2'
    await act(async () => handle!.update({ document: next }))
    expect(lastProps().doc).not.toBe(first)
    expect(lastProps().doc.matchId).toBe('m2')
  })

  it('hands the view the inks the host gave, whole', async () => {
    await preparedOf(servedDocument())
    expect(lastProps().action.inks.body.overshield).toBe('#gold')
  })
})

describe('the entry point', () => {
  it('mounts neither the app nor the hash-router hooks', () => {
    const dir = path.dirname(fileURLToPath(import.meta.url))
    const sources = fs.readdirSync(dir).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f))
    expect(sources).toContain('index.ts')
    for (const f of sources) {
      const text = fs.readFileSync(path.join(dir, f), 'utf8')
      const specifiers = [...text.matchAll(/from '([^']+)'/g)].map((m) => m[1])
      for (const spec of specifiers) expect(spec, f).not.toMatch(/(^|\/)(App|main|useDefaultViewpoint|useAutoExport)$/)
      const code = text.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n')
      expect(code, f).not.toContain('location.hash')
    }
  })
})
