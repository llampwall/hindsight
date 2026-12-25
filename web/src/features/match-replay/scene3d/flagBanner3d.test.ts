// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * Tests: the team banner of the CTF flag, read from the weapon library index (the values the
 * server reads from the installed game, `internal/weapons/banners_gamefiles_test.go`), and the
 * flag model dressed with it.
 */
import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import { clearLateCompiler, setLateCompiler } from './compileReady3d'
import { FlagBanners, flagBannerInk } from './flagBanner3d'
import * as library from './indexField3d'
import { clothLayerAt, emblemFileOf, parseBanners, quadCenter } from './flagBanner3dModel'

const FLAG = '2a392328'

const emblems = Array.from({ length: 8 }, (_, k) => `banner-${FLAG}-emblem${k}.png`)

const index = {
  schema: 1,
  banners: {
    [FLAG]: {
      marker: [0.0037, 0.554, 0],
      cloth: { files: [`banner-${FLAG}-cloth.png`], width: 0.375, height: 0.2813, pivot: [-0.475, -0.05], offset: [0, 0, 0], across: [0, 0, -1], alpha: 0.5, additive: false },
      emblem: { files: emblems, width: 0.2, height: 0.2, pivot: [0, 0], offset: [0, -0.01, -0.175], across: [0, 0, -1], alpha: 0.5, additive: true },
    },
    // A malformed entry is left out.
    deadbeef: { marker: [0, 0], cloth: null },
  },
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('parseBanners', () => {
  it('reads the cloth and the emblem sheet of the flag, and leaves malformed entries out', () => {
    const table = parseBanners(index)!
    expect(Object.keys(table)).toEqual([FLAG])
    expect(table[FLAG].cloth.alpha).toBe(0.5)
    expect(table[FLAG].emblem?.files).toHaveLength(8)
    expect(table[FLAG].emblem?.additive).toBe(true)
  })

  it('treats an index without the field as not read yet', () => {
    expect(parseBanners({ schema: 1, reticle_ranges: {} })).toBeNull()
  })
})

function wavingFlag(layers = 30) {
  const properties = { frameIndex: { type: 1, min: 0, max: 0 }, animationRate: { type: 1, min: 0.5, max: 0.5 } }
  const render = {
    textures: [{ name: 'alphaMap', file: 'fx-ce45c9ba.png', layers }],
    constants: { alphaMap_texture_frameCount: [30] },
  }
  const systems = [
    { particle: 'e40c5d9f', emitter: { properties }, render: { textures: [{ name: 'alphaMap', file: 'fx-932de821.png', layers: 8 }] } },
    { particle: '89299b6f', emitter: { properties }, render },
  ]
  return { ...index, idle_effects: { [FLAG]: [{ systems }] } }
}

describe('the cloth animation', () => {
  it('reads the cloth alone and cycles its 30 frames every two film seconds', () => {
    const sheet = parseBanners(wavingFlag())![FLAG].animation!
    expect(sheet.file).toBe('fx-ce45c9ba.png')
    expect(Array.from({ length: 30 }, (_, i) => clothLayerAt(sheet, (i + 0.5) / 15))).toEqual(Array.from({ length: 30 }, (_, i) => i))
    expect(clothLayerAt(sheet, 2)).toBe(0)
    expect(clothLayerAt(sheet, -0.01)).toBe(29)
    expect(clothLayerAt({ ...sheet, start: 0.25, cyclesPerSecond: 1 }, 0.25)).toBe(15)
    expect(parseBanners(index)![FLAG].animation).toBeNull()
    expect(parseBanners(wavingFlag(8))![FLAG].animation).toBeNull()
  })

  it('shares a single top-first strip across teams and clones through pause, seek and rewind', async () => {
    const load = vi.spyOn(library, 'libraryTexture').mockImplementation(() => {
      const texture = new THREE.Texture()
      texture.image = { height: 4920, width: 256 }
      return texture
    })
    const banners = new FlagBanners('/api/weapons', async () => wavingFlag())
    try {
      banners.update(1)
      const model = new THREE.Group()
      const a = await banners.prepare(model, FLAG, 0)
      const b = await banners.prepare(model, FLAG, 1)
      const mapOf = (flag: THREE.Object3D, i: number) =>
        (flag.getObjectByName('team-banner')!.children[i] as THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>).material.map!
      const map = mapOf(a.clone(), 0)
      expect(map).toBe(mapOf(b, 0))
      expect(map.repeat.y).toBeCloseTo(1 / 30)
      expect(map.offset.y).toBeCloseTo(14 / 30)
      const version = map.version
      banners.update(1)
      expect(map.offset.y).toBeCloseTo(14 / 30)
      banners.update(1.99)
      expect(map.offset.y).toBe(0)
      banners.update(0)
      expect(map.offset.y).toBeCloseTo(29 / 30)
      expect(map.version).toBe(version)
      expect(mapOf(a, 1).repeat.y).toBe(1)
      expect(mapOf(a, 1).offset.y).toBe(0)
      expect(mapOf(a, 1)).not.toBe(mapOf(b, 1))
      expect(load.mock.calls.filter(([url]) => url.endsWith('fx-ce45c9ba.png'))).toHaveLength(1)
    } finally {
      banners.dispose()
      load.mockRestore()
    }
  })

  it('retains the cloth PNG when a sheet fails to decode', async () => {
    const load = vi.spyOn(library, 'libraryTexture').mockImplementation((url) => {
      const texture = new THREE.Texture()
      texture.name = url
      return texture
    })
    const banners = new FlagBanners('/api/weapons', async () => wavingFlag())
    try {
      const flag = await banners.prepare(new THREE.Group(), FLAG, null)
      const cloth = flag.getObjectByName('team-banner')!.children[0] as THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>
      expect(cloth.material.map?.name).toBe(`/api/weapons/banner-${FLAG}-cloth.png`)
    } finally {
      banners.dispose()
      load.mockRestore()
    }
  })
})

describe('the banner quads', () => {
  const b = parseBanners(index)![FLAG]

  it('hangs the cloth from its edge at the marker, its middle where the emblem is moved to', () => {
    const [x, y, z] = quadCenter(b.marker, b.cloth)
    expect(x).toBeCloseTo(0.0037, 6)
    // 0.05 of the height below the marker (the engine's rect, y = 2 cy - 1), 0.475 of the width out along `across` (-Z).
    expect(y).toBeCloseTo(0.554 - 0.05 * 0.2813, 6)
    expect(z).toBeCloseTo(-0.475 * 0.375, 6)
    const e = quadCenter(b.marker, b.emblem!)
    expect(e[2]).toBeCloseTo(-0.175, 6)
    expect(Math.abs(e[2] - z)).toBeLessThan(0.01)
  })

  it('anchors the cloth at its own system location, not the attachment marker, so it hangs below the pole top', () => {
    // The flag's effect: attached at f6738069 (y 0.554), its systems emitted at 6bcc95e3 (y 0.4068).
    const withIdle = {
      ...index,
      idle_effects: {
        [FLAG]: [{
          marker: 'f6738069',
          markers: { '6bcc95e3': [[-0.0249, 0.4068, 0]], f6738069: [[0.0037, 0.554, 0]] },
          systems: [{ particle: '2378843f', location: 'f6738069' }, { particle: '89299b6f', location: '6bcc95e3' }],
        }],
      },
    }
    const placed = parseBanners(withIdle)![FLAG]
    expect(placed.marker).toEqual([-0.0249, 0.4068, 0])
    const [, y] = quadCenter(placed.marker, placed.cloth)
    // Top edge below the pole's top (GLB max y 0.582); before, the cloth's middle sat there.
    expect(y + placed.cloth.height / 2).toBeLessThan(0.582)
    // An index without the system keeps the attachment marker.
    expect(b.marker).toEqual([0.0037, 0.554, 0])
  })

  it('turns the cloth and emblem by the cloth system emitter frame: marker rotation times its relative yaw', () => {
    // 6bcc95e3's rotation (0, 1, 0, 0) and 89299b6f's relative yaw -pi/2: +90 degrees about up.
    const withFrame = {
      ...index,
      idle_effects: {
        [FLAG]: [{
          marker: 'f6738069',
          markers: { '6bcc95e3': [[-0.0249, 0.4068, 0]] },
          markerRotations: { '6bcc95e3': [[0, 1, 0, 0]] },
          systems: [{ particle: '89299b6f', location: '6bcc95e3', flags: 0, emitter: { relativeAngles: [[-Math.PI / 2, 0, 0], [0, 0, 0]], properties: {} } }],
        }],
      },
    }
    const placed = parseBanners(withFrame)![FLAG]
    // The across (emitter Halo +Y, GLB -Z) lands on the model's GLB -X, the style-10 quad side the
    // cloth's glows take (particleDraw3d localFacingOf, uFacing 5).
    expect(placed.cloth.across).toEqual([-1, 0, 0])
    // The emblem's offset (0.175 along the emitter's +Y) follows it, to the cloth's middle.
    expect(placed.emblem!.across).toEqual([-1, 0, 0])
    expect(placed.emblem!.offset).toEqual([-0.175, -0.01, 0])
    // No yaw: the marker's turn alone.
    const noYaw = structuredClone(withFrame)
    delete (noYaw.idle_effects[FLAG][0].systems[0].emitter as { relativeAngles?: unknown }).relativeAngles
    expect(parseBanners(noYaw)![FLAG].cloth.across).toEqual([0, 0, 1])
  })

  it('shows the emblem of the flag team, none for a flag of no team', () => {
    expect(emblemFileOf(b.emblem, 0)).toBe(emblems[0])
    expect(emblemFileOf(b.emblem, 1)).toBe(emblems[1])
    expect(emblemFileOf(b.emblem, null)).toBeNull()
    expect(emblemFileOf(b.emblem, -1)).toBeNull()
    expect(emblemFileOf(b.emblem, 8)).toBeNull()
  })
})

describe('FlagBanners', () => {
  it('dresses a copy of the flag per team once the index is read, and leaves other weapons bare', async () => {
    const fetchJson = vi.fn((_url: string, _signal: AbortSignal) => Promise.resolve<unknown>(index))
    const banners = new FlagBanners('/api/weapons', fetchJson)
    const flag = new THREE.Group()
    expect(banners.dress(flag, FLAG, 0, null)).toBe(flag) // index not read yet
    await flush()
    const eagle = banners.dress(flag, FLAG, 0, null)
    const cobra = banners.dress(flag, FLAG, 1, null)
    const neutral = banners.dress(flag, FLAG, null, null)
    expect(eagle).not.toBe(flag)
    expect(banners.dress(flag, FLAG, 0, null)).toBe(eagle)
    expect(cobra).not.toBe(eagle)
    const quads = (o: THREE.Object3D) => o.getObjectByName('team-banner')?.children as THREE.Mesh[]
    expect(quads(eagle)).toHaveLength(2)
    expect(quads(neutral)).toHaveLength(1)
    const [cloth, emblem] = quads(cobra)
    expect((cloth.material as THREE.MeshBasicMaterial).blending).toBe(THREE.NormalBlending)
    expect((emblem.material as THREE.MeshBasicMaterial).blending).toBe(THREE.AdditiveBlending)
    // The quad's width runs along `across` (-Z), its height up.
    const xAxis = new THREE.Vector3(1, 0, 0).applyQuaternion(cloth.quaternion)
    expect(xAxis.z).toBeCloseTo(-1, 6)
    expect(cloth.scale.x).toBeCloseTo(0.375, 6)
    const other = new THREE.Group()
    expect(banners.dress(other, '2b1824d5', 0, null)).toBe(other)
    expect(fetchJson).toHaveBeenCalledTimes(1)
    banners.dispose()
  })

  it('tints the cloth with the team ink and keeps the emblem white; no ink keeps the effect white', async () => {
    const banners = new FlagBanners('/api/weapons', () => Promise.resolve<unknown>(index))
    banners.dress(new THREE.Group(), FLAG, 0, null)
    await flush()
    const flag = new THREE.Group()
    const ally = new THREE.Color(0.1, 0.4, 0.9)
    const [cloth, emblem] = banners.dress(flag, FLAG, 0, ally).getObjectByName('team-banner')!.children as THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>[]
    expect(cloth.material.color.equals(ally)).toBe(true)
    expect(emblem.material.color.equals(new THREE.Color())).toBe(true)
    banners.dress(flag, FLAG, 0, null)
    expect(cloth.material.color.equals(new THREE.Color())).toBe(true)
    banners.dispose()
  })

  it('keeps its quads out of the team outline', async () => {
    const banners = new FlagBanners('/api/weapons', () => Promise.resolve<unknown>(index))
    banners.dress(new THREE.Group(), FLAG, 0, null)
    await flush()
    const quads = banners.dress(new THREE.Group(), FLAG, 0, null).getObjectByName('team-banner')!.children
    expect(quads.every((q) => q.userData.noOutline === true)).toBe(true)
    banners.dispose()
  })

  it('hands out the bare model while the banner links, the dressed one once it is shown', async () => {
    let link: () => void = () => undefined
    const compiler = () => new Promise<void>((resolve) => { link = resolve })
    setLateCompiler(compiler)
    try {
      const banners = new FlagBanners('/api/weapons', () => Promise.resolve<unknown>(index))
      const flag = new THREE.Group()
      banners.dress(flag, FLAG, 0, null)
      await flush()
      // A pool cloning this now would keep the banner hidden for good: the bare model instead.
      expect(banners.dress(flag, FLAG, 0, null)).toBe(flag)
      link()
      await flush()
      const dressed = banners.dress(flag, FLAG, 0, null)
      expect(dressed).not.toBe(flag)
      expect(dressed.getObjectByName('team-banner')!.visible).toBe(true)
      banners.dispose()
    } finally {
      clearLateCompiler(compiler)
    }
  })
})

describe('flagBannerInk', () => {
  const inputs = {
    allegiance: { ofTeam: (t: number | null | undefined) => (t === 0 ? true : t === 1 ? false : null), ofXuid: () => null },
    // A banner is in the world: it takes the side's in-world color.
    inks: { teamWorldOf: (ally: boolean) => (ally ? 'ally-ink' : 'enemy-ink') },
  } as unknown as Parameters<typeof flagBannerInk>[0]
  const ink = { of: (css: string | null | undefined) => new THREE.Color().setHSL(css === 'ally-ink' ? 0.6 : 0, 1, 0.5) }

  it('is the side ink of the flag team from the followed point of view, none for a team it does not place', () => {
    expect(flagBannerInk(inputs, 0, ink)?.equals(ink.of('ally-ink'))).toBe(true)
    expect(flagBannerInk(inputs, 1, ink)?.equals(ink.of('enemy-ink'))).toBe(true)
    expect(flagBannerInk(inputs, -1, ink)).toBeNull()
  })
})
