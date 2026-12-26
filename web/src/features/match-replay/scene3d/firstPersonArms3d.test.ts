// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import type { Dress } from './armory3d'
import { verticalFovOf, viewmodelScale, zoomedVerticalFovOf } from '../model/fovLogic'
import { FirstPersonArms3d, firstPersonCharmCopy, isArmMaterial, isPaintedMaterial, linkLateRig, samePaint, paintArmMaterial, VIEWMODEL_FOV } from './firstPersonArms3d'
import { clearLateCompiler, setLateCompiler } from './compileReady3d'
import { LoadGate } from './loadGate3d'
import { clearPlayerReflectionVariant, setPlayerCompileProbes, setPlayerReflectionVariant, standardMaterials, withPlayerCompileProbes } from './playerProbe3d'
import type { FirstPersonFrameEvents } from './firstPersonActions3d'
import type { FirstPersonRig } from './firstPersonRig3d'

// A rig download that never settles: a rig left mid-load stays in-flight, which the gate test needs.
const { fetchMesh } = vi.hoisted(() => ({ fetchMesh: vi.fn(() => new Promise<void>(() => {})) }))
vi.mock('./meshFetch', () => ({ fetchMesh }))

// The index and the arm catalog come over the api client; the tests answer them by URL.
const { getResponse } = vi.hoisted(() => ({ getResponse: vi.fn() }))
vi.mock('@/lib/api/client', () => ({ api: { getResponse }, API_BASE_URL: '' }))

it('warms the first-person charm copy on the level probe without changing its source or an attached gadget', () => {
  const level = new THREE.Texture(), atlas = new THREE.Texture()
  const read = () => level
  setPlayerReflectionVariant(read, () => atlas)
  setPlayerCompileProbes(read, { level, atlas })
  try {
    const original = new THREE.MeshStandardMaterial()
    const source = new THREE.Mesh(new THREE.BoxGeometry(), [original])
    const charm = firstPersonCharmCopy(source, (m) => m.clone())
    const gadget = new THREE.MeshStandardMaterial()
    const rig = new THREE.Group()
    rig.add(charm, new THREE.Mesh(new THREE.BoxGeometry(), gadget))
    const [copy] = standardMaterials([charm])
    withPlayerCompileProbes([rig, source], () => {
      expect(copy.envMap).toBe(level)
      expect(gadget.envMap).toBeNull()
      expect(original.envMap).toBeNull()
    })
    expect(copy.envMap).toBeNull()
  } finally { clearPlayerReflectionVariant(read) }
})

describe('isArmMaterial', () => {
  it('recognizes the raw surface without picking up the weapon\'s materials', () => {
    const arm = new THREE.MeshStandardMaterial()
    arm.userData.surfaceBrute = { asg: 0 }
    expect(isArmMaterial(arm)).toBe(true)
    const weapon = new THREE.MeshStandardMaterial()
    expect(isArmMaterial(weapon)).toBe(false)
    arm.map = new THREE.Texture()
    expect(isArmMaterial(arm)).toBe(false)
    expect(isArmMaterial(new THREE.MeshBasicMaterial())).toBe(false)
  })

  it('a raw rig weapon material (rigWeapon) is painted but is not an arm', () => {
    const weapon = new THREE.MeshStandardMaterial()
    weapon.userData.surfaceBrute = { asg: 0 }
    weapon.userData.rigWeapon = true
    expect(isPaintedMaterial(weapon)).toBe(true)
    expect(isArmMaterial(weapon)).toBe(false)
    const arm = new THREE.MeshStandardMaterial()
    arm.userData.surfaceBrute = { asg: 0 }
    expect(isPaintedMaterial(arm)).toBe(true)
    expect(isArmMaterial(arm)).toBe(true)
  })
})


describe('counter-scaling the holder to the camera field', () => {
  it('keeps the projection tuned at VIEWMODEL_FOV and does not scale depth', () => {
    // The arm catalog is unreachable in tests: silence the fallback warning.
    const silence = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const scene = new THREE.Scene()
    const arms = new FirstPersonArms3d(scene, '/first-person')
    const holder = scene.children[0]
    const camera = new THREE.PerspectiveCamera(VIEWMODEL_FOV, 16 / 9)
    arms.place(camera)
    expect(holder.scale.x).toBe(1)
    expect(holder.scale.y).toBe(1)
    expect(holder.scale.z).toBe(1)
    const large = verticalFovOf(120)
    camera.fov = large
    arms.place(camera)
    const scale = viewmodelScale(large, VIEWMODEL_FOV)
    expect(holder.scale.x).toBeCloseTo(scale, 6)
    expect(holder.scale.y).toBeCloseTo(scale, 6)
    expect(holder.scale.z).toBe(1)
    arms.dispose()
    silence.mockRestore()
  })

  it("is invariant to the FOV setting and the scope zoom: the rig's on-screen size does not move", () => {
    const silence = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const scene = new THREE.Scene()
    const arms = new FirstPersonArms3d(scene, '/first-person')
    const holder = scene.children[0]
    const camera = new THREE.PerspectiveCamera(verticalFovOf(78), 16 / 9)
    arms.place(camera)
    const scaleAt78 = holder.scale.x
    camera.fov = verticalFovOf(108)
    arms.place(camera)
    const scaleAt108 = holder.scale.x
    camera.fov = zoomedVerticalFovOf(108, 1.6, 16 / 9)
    arms.place(camera)
    const scaleZoomed = holder.scale.x
    // The projected size at fixed distance is holder.scale x tan(VIEWMODEL_FOV/2) / tan(camera.fov/2)
    // (viewmodelScale's own ratio, inverted): it must come out the same no matter the setting or zoom.
    const sizeAt = (scale: number, fov: number) => scale * Math.tan((VIEWMODEL_FOV * Math.PI) / 360) / Math.tan((fov * Math.PI) / 360)
    const a = sizeAt(scaleAt78, verticalFovOf(78))
    const b = sizeAt(scaleAt108, verticalFovOf(108))
    const c = sizeAt(scaleZoomed, zoomedVerticalFovOf(108, 1.6, 16 / 9))
    expect(b).toBeCloseTo(a, 6)
    expect(c).toBeCloseTo(a, 6)
    arms.dispose()
    silence.mockRestore()
  })
})

describe('loadedRoots', () => {
  it('returns the roots of loaded rigs, empty with no rig loaded', () => {
    // The arm catalog is unreachable in tests: silence the fallback warning.
    const silence = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const scene = new THREE.Scene()
    const arms = new FirstPersonArms3d(scene, '/first-person')
    expect(arms.loadedRoots()).toEqual([])
    arms.dispose()
    silence.mockRestore()
  })

  it('prepares every loaded rig and waits for each one\'s pieces before painting', () => {
    const silence = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const arms = new FirstPersonArms3d(new THREE.Scene(), '/first-person')
    const internal = arms as unknown as {
      entries: Map<string, { root: THREE.Object3D } | null>
      dressing: { refresh: (f: string, r: THREE.Object3D) => void; busy: (f: string) => boolean }
      paint: { refresh: (f: string, r: THREE.Object3D) => void }
    }
    const a = new THREE.Group(), b = new THREE.Group()
    internal.entries.set('a', { root: a })
    internal.entries.set('b', { root: b })
    const dress = vi.spyOn(internal.dressing, 'refresh').mockImplementation(() => {})
    vi.spyOn(internal.dressing, 'busy').mockImplementation((f) => f === 'b')
    const paint = vi.spyOn(internal.paint, 'refresh').mockImplementation(() => {})
    arms.prepareRig()
    expect(dress).toHaveBeenCalledTimes(2)
    expect(paint).toHaveBeenCalledOnce()
    expect(paint).toHaveBeenCalledWith('a', a)
    internal.entries.clear()
    arms.dispose()
    silence.mockRestore()
  })

  it('prepares again, held by the gate, when a dress pending at preparation lands', async () => {
    const silence = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const gate = new LoadGate()
    const arms = new FirstPersonArms3d(new THREE.Scene(), '/first-person', gate)
    const internal = arms as unknown as {
      entries: Map<string, { root: THREE.Object3D } | null>
      dressing: { refresh: (f: string, r: THREE.Object3D) => void; busy: (f: string) => boolean }
      paint: { refresh: (f: string, r: THREE.Object3D) => void }
    }
    const a = new THREE.Group()
    internal.entries.set('a', { root: a })
    vi.spyOn(internal.dressing, 'refresh').mockImplementation(() => {})
    vi.spyOn(internal.dressing, 'busy').mockImplementation(() => false)
    const paint = vi.spyOn(internal.paint, 'refresh').mockImplementation(() => {})
    let land!: () => void
    const landed = new Promise<void>((resolve) => { land = resolve })
    let pending = true
    const asked: string[] = []
    const armory = { pending: () => pending, dressed: () => (pending ? landed : null), dress: (x: string) => { asked.push(x); return null } }
    arms.preparePlayer('1', armory as never)
    arms.prepareRig() // a second ask while it waits adds no second wait
    expect(asked).toContain('1')
    expect(paint).not.toHaveBeenCalled()
    const base = gate.pending
    pending = false
    land()
    await landed
    await Promise.resolve()
    expect(paint).toHaveBeenCalledOnce()
    expect(paint).toHaveBeenCalledWith('a', a)
    expect(gate.pending).toBeLessThanOrEqual(base)
    internal.entries.clear()
    arms.dispose()
    silence.mockRestore()
  })
})

describe("show: the rig shows exactly as it is, never falling back to the static model while painting is pending", () => {
  /** A null frame: `show` only reads the camera and the rig. */
  const events = {
    reloads: [], strikes: [], shots: [], grenades: [], weaponSwitches: [], sprints: [],
    slides: [], crouches: [], jumps: [], falls: [], climbs: [], usages: [], gait: { weight: 0, phase: 0 }, frame: 0, fps: 30,
    reloadValid: () => false,
  } as unknown as FirstPersonFrameEvents

  /** The loaded rig: a root with an arm material and a playable idle clip. */
  function setupLoadedRig(file: string, arms: FirstPersonArms3d): THREE.Group {
    const material = new THREE.MeshStandardMaterial()
    material.userData.surfaceBrute = {}
    const root = new THREE.Group()
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), material))
    const clip = {
      name: 'idle', action: 'idle', variant: 0, type: 'base', overlay: false,
      frameCount: 60, frameRate: 30, durationSeconds: 2,
    }
    const rig = { file, bones: 1, triangles: 1, bytes: 1, clips: [clip], actions: [{ action: 'idle', variant: 0, clip: 'idle' }], missingActions: [] } as unknown as FirstPersonRig
    const idle = { time: 0, weight: 1 }
    const internal = arms as unknown as {
      entries: Map<string, unknown>
      weapons: Map<string, unknown>
      weaponFiles: Map<string, string>
      dressing: { refresh: (f: string, r: THREE.Object3D) => void; busy: (f?: string) => boolean }
      paint: { refresh: (f: string, r: THREE.Object3D) => void; busy: (f?: string) => boolean }
      xuid: string | null
      armory: { pending: (x: string) => boolean; defaultArmor: (x: string) => boolean; regions: (x: string) => unknown; dress: (x: string) => unknown } | null
    }
    internal.entries.set(file, { root, materials: [material], mixer: { update: () => {} }, rig, actions: new Map([[clip.name, idle]]), actionList: [idle], clip, counters: [], parts: new Map() })
    internal.weapons.set('weapon', rig)
    internal.weaponFiles.set(file, 'weapon')
    return root
  }

  function armsScene(): { arms: FirstPersonArms3d; internal: { dressing: { busy: (f?: string) => boolean }; paint: { busy: (f?: string) => boolean }; xuid: string | null; armory: { pending: (x: string) => boolean; defaultArmor: (x: string) => boolean; regions: (x: string) => unknown; dress: (x: string) => unknown } | null } } {
    const silence = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const arms = new FirstPersonArms3d(new THREE.Scene(), '/first-person')
    const internal = arms as unknown as ReturnType<typeof armsScene>['internal']
    ;(arms as unknown as { dispose: () => void }).dispose = () => { silence.mockRestore() }
    return { arms, internal }
  }

  it('shows the rig (true) while painting is in progress, with the coating applied', () => {
    const { arms, internal } = armsScene()
    const root = setupLoadedRig('a.glb', arms)
    const camera = new THREE.PerspectiveCamera(55, 16 / 9)
    internal.paint.busy = () => true
    expect(arms.show(camera, 'weapon', events, null)).toBe(true)
    expect(root.visible).toBe(true)
  })

  it('shows the rig (true) while pieces are in progress, with the default embedded arms', () => {
    const { arms, internal } = armsScene()
    const root = setupLoadedRig('a.glb', arms)
    const camera = new THREE.PerspectiveCamera(55, 16 / 9)
    internal.dressing.busy = () => true
    expect(arms.show(camera, 'weapon', events, null)).toBe(true)
    expect(root.visible).toBe(true)
  })

  it('shows the rig (true) with no armor loaded, without waiting on the armory', () => {
    const { arms, internal } = armsScene()
    setupLoadedRig('a.glb', arms)
    const camera = new THREE.PerspectiveCamera(55, 16 / 9)
    internal.xuid = '1'
    internal.armory = { pending: () => true, defaultArmor: () => false, regions: () => null, dress: () => null }
    expect(arms.show(camera, 'weapon', events, null)).toBe(true)
  })
})

describe('gate: first-person rig loading', () => {
  const events = {
    reloads: [], strikes: [], shots: [], grenades: [], weaponSwitches: [], sprints: [],
    slides: [], crouches: [], jumps: [], falls: [], climbs: [], usages: [], gait: { weight: 0, phase: 0 }, frame: 0, fps: 30,
    reloadValid: () => false,
  } as unknown as FirstPersonFrameEvents

  function armsWithWeapon(gate: LoadGate): { arms: FirstPersonArms3d; internal: { weapons: Map<string, unknown>; weaponFiles: Map<string, string>; indexReady: boolean } } {
    const arms = new FirstPersonArms3d(new THREE.Scene(), '/first-person', gate)
    const clip = {
      name: 'idle', action: 'idle', variant: 0, type: 'base', overlay: false,
      frameCount: 60, frameRate: 30, durationSeconds: 2,
    }
    const rig = { file: 'a.glb', bones: 1, triangles: 1, bytes: 1, clips: [clip], actions: [{ action: 'idle', variant: 0, clip: 'idle' }], missingActions: [] } as unknown as FirstPersonRig
    const internal = arms as unknown as { weapons: Map<string, unknown>; weaponFiles: Map<string, string>; indexReady: boolean }
    internal.weapons.set('weapon', rig)
    internal.weaponFiles.set('a.glb', 'weapon')
    internal.indexReady = true
    return { arms, internal }
  }

  it('does not start the preload until it is armed (the gate idle)', () => {
    const silence = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const gate = new LoadGate()
    const { arms } = armsWithWeapon(gate)
    fetchMesh.mockClear()
    // Recording the preload starts no download...
    arms.preload(['weapon'])
    expect(fetchMesh).not.toHaveBeenCalled()
    // ...until the gate-idle trigger arms it.
    arms.armPreload()
    expect(fetchMesh).toHaveBeenCalledTimes(1)
    arms.dispose()
    silence.mockRestore()
  })

  it('loads every player\'s weapon model rig of a carried weapon, gated, not only the followed player\'s', () => {
    const silence = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const gate = new LoadGate()
    const { arms } = armsWithWeapon(gate)
    const models: Record<string, string> = { '1': 'aaaa0001', '2': 'bbbb0002' }
    const armory = {
      pending: () => true, defaultArmor: () => false, regions: () => null, dress: () => null,
      weaponModels: () => Object.entries(models).map(([xuid, weaponModel]) => ({ xuid, modelKey: 'weapon', weaponModel })),
      weaponModelOf: (xuid: string, key: string) => (key === 'weapon' ? models[xuid] ?? null : null),
    } as unknown as Parameters<FirstPersonArms3d['prepareArmory']>[0]
    fetchMesh.mockClear()
    const base = gate.pending
    arms.preloadGated(['weapon'])
    arms.prepareArmory(armory)
    // Nobody is followed yet: the default rig and both players' weapon model rigs load, each held by the gate.
    const paths = (fetchMesh.mock.calls as unknown as [string][]).map(([p]) => decodeURIComponent(p))
    expect(paths.some((p) => p.endsWith('/a.glb'))).toBe(true)
    expect(paths.some((p) => p.endsWith('weapon@model-aaaa0001.glb'))).toBe(true)
    expect(paths.some((p) => p.endsWith('weapon@model-bbbb0002.glb'))).toBe(true)
    expect(gate.pending - base).toBe(3)
    arms.dispose()
    silence.mockRestore()
  })

  it('shows a rig gated, even if the preload only recorded it', () => {
    const silence = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const gate = new LoadGate()
    const { arms } = armsWithWeapon(gate)
    arms.preload(['weapon'])
    // The constructor already tracks the bras.json index load, so measure the rig's delta.
    const base = gate.pending
    // Showing the rig loads it, gated.
    const camera = new THREE.PerspectiveCamera(55, 16 / 9)
    expect(arms.show(camera, 'weapon', events, null)).toBe(false)
    expect(gate.pending - base).toBe(1)
    arms.dispose()
    silence.mockRestore()
  })
})

describe('index re-read when the held weapon has no rig', () => {
  const events = {
    reloads: [], strikes: [], shots: [], grenades: [], weaponSwitches: [], sprints: [],
    slides: [], crouches: [], jumps: [], falls: [], climbs: [], usages: [], gait: { weight: 0, phase: 0 }, frame: 0, fps: 30,
    reloadValid: () => false,
  } as unknown as FirstPersonFrameEvents

  /** One index body: no rig for the weapon, or one rig it shares with the weapon `weapon`. */
  function indexBody(weapon: string | null) {
    return weapon
      ? { schema: 14, rigs: [{ file: 'a.glb' }], weapons: [{ weapon, file: 'a.glb' }] }
      : { schema: 14, rigs: [], weapons: [] }
  }

  it('re-reads the index at most once every 30 s, and picks up a rig added later', async () => {
    const silence = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers()
    const t0 = Date.parse('2026-01-01T00:00:00Z')
    vi.setSystemTime(t0)
    try {
      const indexUrl = '/first-person/index.json'
      const indexCalls = () => getResponse.mock.calls.filter((c) => c[0] === indexUrl).length
      getResponse.mockImplementation(async () => ({ json: async () => indexBody(null) }))
      const arms = new FirstPersonArms3d(new THREE.Scene(), '/first-person')
      await arms.load()
      expect(indexCalls()).toBe(1)
      const camera = new THREE.PerspectiveCamera(55, 16 / 9)
      // The held weapon has no rig entry: the first re-read runs right away...
      expect(arms.show(camera, '2b1824d5', events, null)).toBe(false)
      await vi.advanceTimersByTimeAsync(0)
      expect(indexCalls()).toBe(2)
      // ...and the next ones wait for the 30 s interval.
      expect(arms.show(camera, '2b1824d5', events, null)).toBe(false)
      expect(indexCalls()).toBe(2)
      vi.setSystemTime(t0 + 29_000)
      expect(arms.show(camera, '2b1824d5', events, null)).toBe(false)
      expect(indexCalls()).toBe(2)
      // At 30 s: re-read; the index now carries the rig, so the next show finds it.
      getResponse.mockImplementation(async () => ({ json: async () => indexBody('2b1824d5') }))
      vi.setSystemTime(t0 + 30_000)
      expect(arms.show(camera, '2b1824d5', events, null)).toBe(false)
      await vi.advanceTimersByTimeAsync(0)
      expect(indexCalls()).toBe(3)
      expect(arms.rigLoaded('2b1824d5')).toBe(true)
      arms.dispose()
    } finally {
      vi.useRealTimers()
      silence.mockRestore()
      getResponse.mockReset()
    }
  })
})

describe('arm painting', () => {
  it('keeps the fallback with no outfit, style, or masks, and excludes weapons', () => {
    const arm = new THREE.MeshStandardMaterial()
    const outfit = {} as Dress
    arm.userData.surfaceBrute = {}
    expect(paintArmMaterial(arm, outfit)).toBe(false)
    arm.userData.style = {}
    expect(paintArmMaterial(arm, outfit)).toBe(false)
    arm.userData.armorMaps = {}
    expect(paintArmMaterial(arm, null)).toBe(false)
    expect(paintArmMaterial(arm, outfit)).toBe(true)
    arm.map = new THREE.Texture()
    expect(paintArmMaterial(arm, outfit)).toBe(false)
  })

  it('identifies the cache by file and outfit identity', () => {
    const outfit = {} as Dress
    expect(samePaint('a', 'a', outfit, outfit)).toBe(true)
    expect(samePaint('a', 'b', outfit, outfit)).toBe(false)
    expect(samePaint('a', 'a', outfit, {} as Dress)).toBe(false)
    expect(samePaint('a', 'a', null, outfit)).toBe(false)
  })
})

describe('showGadget: a gadget that stays on its use marker is worn while carried', () => {
  const marker = { bone: 'b_l_forearm_fixup', p: new THREE.Vector3(), q: new THREE.Quaternion(), region: '', permutation: '' }

  /** A rig with a left forearm bone and no clip for any use: only a carried gadget can show. */
  function setup(stays: boolean): { arms: FirstPersonArms3d; bone: THREE.Object3D; show: (carried: string | null) => void } {
    const silence = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const arms = new FirstPersonArms3d(new THREE.Scene(), '/first-person')
    const root = new THREE.Group()
    const bone = new THREE.Object3D()
    bone.name = 'b_l_forearm_fixup'
    root.add(bone)
    const model = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
    arms.useGadgets((family) => (family === 'grapple' ? { model, marker, stays } : null))
    const rig = { file: 'a.glb', clips: [], actions: [] } as unknown as FirstPersonRig
    const entry = { root, rig }
    const internal = arms as unknown as { showGadget: (e: unknown, ev: FirstPersonFrameEvents, camo: number) => void }
    const show = (carried: string | null) => {
      const events = { usages: [], carried, frame: 10, fps: 30 } as unknown as FirstPersonFrameEvents
      internal.showGadget(entry, events, 0)
    }
    silence.mockRestore()
    return { arms, bone, show }
  }

  it('hangs the grapple on the forearm bone whenever the life carries it', () => {
    const { arms, bone, show } = setup(true)
    show('grapple')
    expect(bone.children).toHaveLength(1)
    show(null)
    expect(bone.children).toHaveLength(0)
    arms.dispose()
  })

  it('leaves a gadget that moves between carry and use to its use clip', () => {
    const { arms, bone, show } = setup(false)
    show('grapple')
    expect(bone.children).toHaveLength(0)
    arms.dispose()
  })
})

describe('linkLateRig', () => {
  // A rig loaded after the warm-up began (the deferred preload) was put in the scene hidden and
  // never compiled: its first show linked its decal and dark-metal programs inside the draw
  // (Live Fire 19628ee2, 2026-12-05: 659 ms into the meter's 192x108 target).
  it('compiles a rig that lands after the warm-up began, and leaves earlier ones to the warm-up', async () => {
    const compiled: THREE.Object3D[] = []
    const compiler = (object: THREE.Object3D) => { compiled.push(object); return Promise.resolve() }
    setLateCompiler(compiler)
    try {
      const early = new THREE.Group()
      expect(linkLateRig(early, false)).toBeNull()
      const late = new THREE.Group()
      const linking = linkLateRig(late, true)
      expect(linking).not.toBeNull()
      await linking
      expect(compiled).toEqual([late])
    } finally { clearLateCompiler(compiler) }
  })

  it('draws at once with no live compiler (no scene)', () => {
    expect(linkLateRig(new THREE.Group(), true)).toBeNull()
  })
})

describe('first-person charms', () => {
  // A loaded rig with one weapon whose "charm" marker sits on b_r_hand; the weapon id carries its model key.
  const WEAPON = '0x1a2b3c4d5e6f7a8b'
  function charmRig() {
    const silence = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const arms = new FirstPersonArms3d(new THREE.Scene(), '/first-person')
    const internal = arms as unknown as {
      entries: Map<string, { root: THREE.Object3D } | null>
      weapons: Map<string, { file: string }>
      effectMarkers: Map<string, { marker: string; bone: string; position: [number, number, number] }[]>
      xuid: string | null
      showCharm: (entry: { root: THREE.Object3D; rig: { file: string } }, weaponKey: string) => void
    }
    const root = new THREE.Group()
    const bone = new THREE.Object3D()
    bone.name = 'b_r_hand'
    root.add(bone)
    internal.entries.set('a.glb', { root, rig: { file: 'a.glb' }, parts: new Map() } as { root: THREE.Object3D })
    internal.weapons.set(WEAPON, { file: 'a.glb' })
    internal.effectMarkers.set(WEAPON, [{ marker: 'c64d3300', bone: 'b_r_hand', position: [0, 0.1, 0] }])
    internal.xuid = 'x1'
    const source = new THREE.Group()
    source.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()))
    return { arms, internal, root, bone, source, silence }
  }
  // What the warm-up's compile sees: three's `compile` walks every material under the roots, hidden ones included.
  const compiledUnder = (roots: THREE.Object3D[]) => {
    const out = new Set<THREE.Material>()
    for (const r of roots) r.traverse((o) => { if (o instanceof THREE.Mesh) out.add(o.material as THREE.Material) })
    return out
  }

  it('hangs each charm hidden on the loaded rigs before the warm-up, and shows that same compiled copy', () => {
    const { arms, internal, root, bone, source, silence } = charmRig()
    arms.prepareCharms([source])
    const compiled = compiledUnder(arms.loadedRoots())
    const prepared = bone.children[0]
    expect(prepared).toBeDefined()
    expect(prepared.visible).toBe(false)
    arms.useCharms(() => ({ key: 'c1', model: source, frame: { p: [0, 0, 0], q: [0, 0, 0, 1] } }))
    internal.showCharm({ root, rig: { file: 'a.glb' } }, WEAPON)
    const shown = bone.children.filter((c) => c.visible)
    expect(shown).toEqual([prepared])
    // Its own materials (the rig's camo fades them), every one compiled with the rig at the load.
    const mesh = prepared.children[0] as THREE.Mesh
    expect(mesh.material).not.toBe((source.children[0] as THREE.Mesh).material)
    expect(compiled.has(mesh.material as THREE.Material)).toBe(true)
    // Taken off (no charm now): hidden and kept, its programs with it.
    arms.useCharms(() => null)
    internal.showCharm({ root, rig: { file: 'a.glb' } }, WEAPON)
    expect(prepared.parent).toBe(bone)
    expect(prepared.visible).toBe(false)
    arms.dispose()
    silence.mockRestore()
  })

  it("prepares the charm on every player's weapon model rig too, so any player's follow shows a prepared copy", () => {
    const { arms, internal, bone, source, silence } = charmRig()
    const models: Record<string, string> = { p1: 'aaaa0001', p2: 'bbbb0002' }
    const more = internal as unknown as {
      armory: unknown
      rigOf: (xuid: string, key: string) => { file: string } | undefined
    }
    more.armory = { weaponModelOf: (xuid: string, key: string) => (key === WEAPON ? models[xuid] ?? null : null) }
    // Each player's model rig, loaded (the same bones as the default rig): a root with its own charm bone.
    const modelBones = new Map<string, THREE.Object3D>()
    for (const xuid of Object.keys(models)) {
      const file = more.rigOf(xuid, WEAPON)!.file
      expect(file).toBe(`${WEAPON}@model-${models[xuid]}.glb`)
      const r = new THREE.Group()
      const b = new THREE.Object3D()
      b.name = 'b_r_hand'
      r.add(b)
      internal.entries.set(file, { root: r, rig: { file }, parts: new Map() } as { root: THREE.Object3D })
      modelBones.set(xuid, b)
    }
    arms.prepareCharms([source])
    // Every loaded rig carries one hidden copy: the default rig and each player's model rig.
    expect(arms.preparedCharmCopies()).toHaveLength(3)
    for (const b of [bone, ...modelBones.values()]) {
      expect(b.children).toHaveLength(1)
      expect(b.children[0].visible).toBe(false)
    }
    // Following p2 shows his model rig's prepared copy, and makes none.
    arms.useCharms(() => ({ key: 'c1', model: source, frame: { p: [0, 0, 0], q: [0, 0, 0, 1] } }))
    internal.xuid = 'p2'
    const file = more.rigOf('p2', WEAPON)!.file
    const entry = internal.entries.get(file)!
    const prepared = modelBones.get('p2')!.children[0]
    internal.showCharm({ root: entry.root, rig: { file } }, WEAPON)
    expect(modelBones.get('p2')!.children).toEqual([prepared])
    expect(prepared.visible).toBe(true)
    arms.dispose()
    silence.mockRestore()
  })

  it('keeps a charm the load did not prepare hidden until its programs link', async () => {
    const { arms, internal, root, bone, source, silence } = charmRig()
    let finish: () => void = () => {}
    const compiler = () => new Promise<void>((resolve) => { finish = resolve })
    setLateCompiler(compiler)
    try {
      arms.useCharms(() => ({ key: 'c1', model: source, frame: { p: [0, 0, 0], q: [0, 0, 0, 1] } }))
      internal.showCharm({ root, rig: { file: 'a.glb' } }, WEAPON)
      const copy = bone.children[0]
      expect(copy.visible).toBe(false)
      finish()
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
      expect(copy.visible).toBe(true)
    } finally { clearLateCompiler(compiler) }
    arms.dispose()
    silence.mockRestore()
  })

  it('links every prepared charm copy under camo for the warm-up when the match has camo, nothing without', async () => {
    const { arms, bone, source, silence } = charmRig()
    arms.prepareCharms([source])
    const prepared = bone.children[0]
    const material = (prepared.children[0] as THREE.Mesh).material as THREE.Material
    const seen: { object: THREE.Object3D; transparent: boolean }[] = []
    const compiler = (object: THREE.Object3D) => {
      object.traverse((o) => { if (o instanceof THREE.Mesh) seen.push({ object, transparent: (o.material as THREE.Material).transparent }) })
      return Promise.resolve()
    }
    setLateCompiler(compiler)
    try {
      expect(arms.compileCharmStates()).toBeNull() // no camo in the match: no camo state to link
      arms.useCamo(() => true)
      const linking = arms.compileCharmStates()
      expect(linking).not.toBeNull()
      await linking
      expect(arms.preparedCharmCopies()).toEqual([prepared])
      expect(seen).toEqual([{ object: prepared, transparent: true }])
      // Back in its own state after the compile.
      expect(material.transparent).toBe(false)
    } finally { clearLateCompiler(compiler) }
    arms.dispose()
    silence.mockRestore()
  })

  it('a rig released takes its charms off first, leaving the library model whole', () => {
    const { arms, bone, source, silence } = charmRig()
    arms.prepareCharms([source])
    const geometry = (source.children[0] as THREE.Mesh).geometry
    const disposed = vi.fn()
    geometry.addEventListener('dispose', disposed)
    arms.dispose()
    expect(bone.children).toEqual([])
    expect(disposed).not.toHaveBeenCalled()
    silence.mockRestore()
  })
})
