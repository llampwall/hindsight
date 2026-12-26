// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { buildFilmAllegiance } from '@/lib/replay/filmAllegiance'
import type { ReplayPlayer } from '@/lib/replay/rosterLogic'

import { dispositionEntry } from '../settings/dispositionPalette'
import type { ActionContext } from './actionScene3d'
import { scriptOutlines, type CameraScript } from './cameraScript3d'
import { BodyFx3d } from './bodyFx3d'
import { buildBodyShadow, maskMergeOf } from './bodyShadow3d'
import type { BodyFxState } from './bodyShell3d'
import { distanceRamp, fillAlpha, LINE_INTENSITY, lineAlpha, maskDrawOf, MAX_WEIGHT_PX, Outline3d, PLAYER_FILL, projectedHeightPx, OBSERVER_OUTLINE, STAND_BELOW_PX, weightPx } from './outline3d'
import { OUTLINE_PATTERN_SLOTS, parseOutlinePatterns, patternOffset, patternScale } from './outlinePatterns3d'
import { LINE_FRAGMENT, SUBJECT_FRAGMENT, TILE_FRAGMENT } from './outlineShaders3d'
import { passMaterials } from './warmup3d'
import { skeletonOf, STAND_LIMBS, StandFigure } from './outlineStand3d'
import { PlayerHide } from './playerHide3d'
import { NO_SHIELD_FX } from './shields3d'

const ALLY = new THREE.Color(0.1, 0.8, 0.2)
const ENEMY = new THREE.Color(0.9, 0.1, 0.1)

function fx(ally: boolean | null, over: Partial<BodyFxState> = {}): BodyFxState {
  return {
    shield: { ...NO_SHIELD_FX },
    equip: { camo: 0, overshield: 0, overshieldAge: -1 },
    phase: 0,
    ally,
    teamColor: (ally ? ALLY : ENEMY).clone(),
    outlineColor: (ally ? ALLY : ENEMY).clone(),
    overshieldColor: new THREE.Color(),
    camoColor: new THREE.Color(),
    shieldHit: null,
    impacts: [],
    shieldEvents: [],
    ...over,
  }
}

describe('Outline3d — the players drawn in one frame', () => {
  it('every player with a team, at its team, under camo too; none with no team', () => {
    const o = new Outline3d(new THREE.PerspectiveCamera())
    const [a, b, c, d] = [new THREE.Group(), new THREE.Group(), new THREE.Group(), new THREE.Group()]
    o.begin()
    o.add(a, fx(true))
    o.add(b, fx(false))
    o.add(c, fx(null))
    o.add(d, fx(false, { equip: { camo: 1, overshield: 0, overshieldAge: -1 } }))
    expect(o.subjectsOf()).toEqual([
      { root: a, ally: true },
      { root: b, ally: false },
      { root: d, ally: false },
    ])
    o.begin()
    expect(o.subjectsOf()).toEqual([])
    o.dispose()
  })
})

describe("the observer outline style (ostd 747b452e, INFERRED choice) through the game's resolve (b928f0b9)", () => {
  it('carries the tag values (libtool outline 747b452e)', () => {
    expect(OBSERVER_OUTLINE).toEqual({
      opacity: 1, additiveness: 0.25, intensity: 0.8, outlineWeight: 2.5, inlineWeight: 0.2,
      distanceFadeStart: 0, distanceFadeEnd: 35, distanceFadeEndValue: 1.6,
      distanceThinStart: 2, distanceThinEnd: 7, distanceThinEndValue: 0.25,
    })
  })

  it('weighs one pixel at 1080 lines, two at 2160, never past 6', () => {
    expect(weightPx(1, 1080)).toBe(1)
    expect(weightPx(1, 2160)).toBe(2)
    expect(weightPx(1, 1440)).toBeCloseTo(1.333, 3)
    expect(weightPx(10, 2160)).toBe(MAX_WEIGHT_PX)
  })

  it('a near player: the first ring past the seeds full, falling to nothing over the 2.5 px weight', () => {
    expect(lineAlpha(0, 0, 1080)).toBe(1)
    expect(lineAlpha(1.25, 0, 1080)).toBeCloseTo(0.5)
    expect(lineAlpha(2.51, 0, 1080)).toBe(0)
    expect(lineAlpha(2.5, 0, 2160)).toBeCloseTo(0.5)
  })

  it('thins from 2 u to a quarter by 7 u, the fade rising to 1.6 by 35 u', () => {
    expect(distanceRamp(2, 2, 7, 0.25)).toBe(1)
    expect(distanceRamp(4.5, 2, 7, 0.25)).toBeCloseTo(0.625)
    expect(distanceRamp(40, 2, 7, 0.25)).toBe(0.25)
    // 1080 lines, 35 u: w = 0.625 (alpha x w under a pixel), fade 1.6.
    expect(lineAlpha(0, 35, 1080)).toBeCloseTo(1)
    expect(lineAlpha(0.7, 35, 1080)).toBe(0)
  })

  it('inside, only the seed pixels take the inline weight', () => {
    expect(lineAlpha(0, 0, 1080, true)).toBeCloseTo(0.2)
    expect(lineAlpha(0.21, 0, 1080, true)).toBe(0)
  })
  it('the shader carries the same ramps, alpha and composite', () => {
    expect(LINE_FRAGMENT).toContain('uBlend.x * (1.0 - max(s, 0.0) / w)')
    expect(LINE_FRAGMENT).toContain('1.0 - a * (1.0 - uBlend.y)')
    expect(LINE_FRAGMENT).not.toContain('uFlare')
  })
})

/** spartanAt: a group placed at `z` carrying a skeleton with the stick-figure silhouette's bones. */
function spartanAt(z: number): THREE.Group {
  const names = [...new Set(STAND_LIMBS.flatMap(([a, b]) => [a, b]))]
  const bones = names.map((name, i) => {
    const b = new THREE.Bone()
    b.name = name
    b.position.set(0.01 * i, 0.04 * i - 0.3, 0)
    return b
  })
  const root = new THREE.Bone()
  root.add(...bones)
  const skin = new THREE.SkinnedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())
  skin.add(root)
  skin.bind(new THREE.Skeleton(bones))
  const g = new THREE.Group()
  g.add(skin)
  g.position.set(0, 0, z)
  g.updateMatrixWorld(true)
  return g
}

describe('Outline3d — who enters the mask, and how', () => {
  it('out of view: nothing; far: as sticks if it has a skeleton; near: whole', () => {
    expect(maskDrawOf(false, 500, true)).toBe('skip')
    expect(maskDrawOf(true, STAND_BELOW_PX - 1, true)).toBe('stand')
    expect(maskDrawOf(true, STAND_BELOW_PX - 1, false)).toBe('whole')
    expect(maskDrawOf(true, STAND_BELOW_PX, true)).toBe('whole')
  })

  it('the on-screen height decreases with distance, infinite behind the eye', () => {
    const near = projectedHeightPx(2, 55, 440)
    expect(near).toBeGreaterThan(projectedHeightPx(4, 55, 440))
    expect(projectedHeightPx(4, 55, 440)).toBeCloseTo(near / 2)
    expect(projectedHeightPx(2, 55, 880)).toBeCloseTo(2 * near)
    expect(projectedHeightPx(0, 55, 440)).toBe(Infinity)
    // 0.69 u at 2 u under 55 degrees on 440 px: ~146 px.
    expect(near).toBeCloseTo(145.8, 0)
  })

  it('plan: nothing behind the camera, whole near, sticks far, whole with no skeleton', () => {
    const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.02, 700)
    camera.updateMatrixWorld()
    const o = new Outline3d(camera)
    const behind = spartanAt(5)
    const near = spartanAt(-2)
    const far = spartanAt(-30)
    const capsule = new THREE.Group()
    capsule.add(new THREE.Mesh(new THREE.CapsuleGeometry(0.12, 0.45)))
    capsule.position.set(0, 0, -30)
    capsule.updateMatrixWorld(true)
    o.begin()
    for (const g of [behind, near, far, capsule]) o.add(g, fx(false))
    expect(o.plan(440)).toEqual(['skip', 'whole', 'stand', 'whole'])
    o.dispose()
  })
})

describe('the player fill (shbc c6e4eae7)', () => {
  it('A is opacity x the 0..15 u fade to 0 x the pattern factor (ostd 747b452e)', () => {
    expect(fillAlpha(0, 1)).toBe(1)
    expect(fillAlpha(7.5, 1)).toBeCloseTo(0.5)
    expect(fillAlpha(15, 1)).toBe(0)
    expect(fillAlpha(0, 0.8, 0.5)).toBeCloseTo(0.4)
    expect(PLAYER_FILL.intensity).toBe(0.05)
    expect(LINE_INTENSITY).toEqual({ ally: 0.8, enemy: 0.8 })
  })

  it('the patterns are the osgd slots, their uv per pixel scale / the bitmap size, the scroll velocity / size x time modulo 1', () => {
    expect(OUTLINE_PATTERN_SLOTS.map((s) => s.bitmap)).toEqual(['10e083fe', 'e97972df', '10e083fe', '50724b27'])
    const files = parseOutlinePatterns({ outline_patterns: { textures: [
      { id: '10e083fe', file: 'fx-10e083fe.png', srgb: false, width: 64, height: 64 },
      { id: 'e97972df', file: 'fx-e97972df.png', srgb: false, width: 64, height: 64 },
      { id: '50724b27', file: 'fx-50724b27.png', srgb: true, width: 256, height: 256 },
    ] } })
    expect(files?.get('50724b27')).toMatchObject({ srgb: true, width: 256 })
    expect(parseOutlinePatterns({ outline_patterns: null })).toBeNull()
    // Before the library's bitmaps arrive each slot is a 1 x 1 white texel.
    expect(patternScale(0)).toEqual([0.1, 0.1])
    expect(patternOffset(2, 0.5)).toEqual([0, 0])
  })

  it('the mask carries the pattern factor; the line pass composites the fill in linear light before the line', () => {
    expect(SUBJECT_FRAGMENT).toContain('gl_FragColor = vec4(uSide.xy, p, vDepth)')
    expect(SUBJECT_FRAGMENT).toContain('1.0 + influence * (textureLod(t, q * scale + offset, 0.0).r - 1.0)')
    expect(LINE_FRAGMENT).toContain('uBlend.x * ramp(here.a, uFillFade) * here.b')
    expect(LINE_FRAGMENT).toContain('inkOf(here) * uIntensity.z')
    expect(LINE_FRAGMENT).toContain('toScreen(lin)')
  })
})

describe('the X-ray outline — it passes through the map', () => {
  it('the mask keeps the hidden player: no scene depth sample, no pixel discarded', () => {
    expect(SUBJECT_FRAGMENT).not.toContain('tDepth')
    expect(SUBJECT_FRAGMENT).not.toContain('discard')
  })

  it('the line ignores scene depth, a wall in front included', () => {
    expect(LINE_FRAGMENT).not.toContain('tDepth')
    expect(LINE_FRAGMENT).not.toContain('inFront')
  })
})

describe('StandFigure — the stick-figure silhouette follows the bones', () => {
  it('one segment per found bone pair, centered between them and stretched along them', () => {
    const g = spartanAt(0)
    const skeleton = skeletonOf(g) as THREE.Skeleton
    expect(skeleton).not.toBeNull()
    const figure = new StandFigure()
    figure.pose(skeleton)
    expect(figure.mesh.count).toBe(STAND_LIMBS.length)
    const [from, to, r] = STAND_LIMBS[0]
    const at = (name: string) => new THREE.Vector3().setFromMatrixPosition((skeleton.getBoneByName(name) as THREE.Bone).matrixWorld)
    const m = new THREE.Matrix4()
    figure.mesh.getMatrixAt(0, m)
    const center = new THREE.Vector3()
    const scale = new THREE.Vector3()
    m.decompose(center, new THREE.Quaternion(), scale)
    const a = at(from)
    const b = at(to)
    expect(center.distanceTo(a.clone().add(b).multiplyScalar(0.5))).toBeLessThan(1e-6)
    expect(scale.y).toBeCloseTo(a.distanceTo(b) / 2 + r)
    expect(scale.x).toBeCloseTo(r)
    figure.mesh.dispose()
  })

  it("a hidden weapon part's stale world matrix does not stretch the barrel (14 to 20 m lines on Breaker, 2026-11-30)", () => {
    const root = new THREE.Group()
    const grip = new THREE.Bone()
    grip.name = 'b_r_grip'
    grip.position.set(5, 1, 0)
    root.add(grip)
    const weapon = new THREE.Group()
    grip.add(weapon)
    weapon.add(new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.1, 0.1)))
    const scope = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1))
    scope.position.set(0.1, 0.1, 0)
    weapon.add(scope)
    root.updateMatrixWorld(true)
    // The frame's walk skips hidden parts: this one's world matrix is left where it last showed.
    scope.visible = false
    scope.matrixWorld.makeTranslation(30, 1, 0)
    const figure = new StandFigure()
    figure.pose(new THREE.Skeleton([grip]))
    expect(figure.mesh.count).toBe(1)
    const m = new THREE.Matrix4()
    figure.mesh.getMatrixAt(0, m)
    const scale = new THREE.Vector3()
    m.decompose(new THREE.Vector3(), new THREE.Quaternion(), scale)
    expect(2 * scale.y).toBeLessThan(1)
    figure.mesh.dispose()
  })

  it('with no skinned mesh, no skeleton', () => {
    expect(skeletonOf(new THREE.Group())).toBeNull()
  })
})

describe("BodyFx3d — the outline's team is the page's, not the tracked player's", () => {
  const players = [
    { xuid: 'moi', team: 0 },
    { xuid: 'ami', team: 0 },
    { xuid: 'rival', team: 1 },
  ] as unknown as ReplayPlayer[]

  function bodyFxOf(colors: { ally: string; enemy: string }) {
    const ally = dispositionEntry('friendly', colors.ally)
    const enemy = dispositionEntry('enemy', colors.enemy)
    const inputs = {
      framesPerSecond: 10,
      // The tracked viewpoint is the rival: its allegiance would flip the teams.
      allegiance: buildFilmAllegiance(players, 'rival'),
      pageAllegiance: buildFilmAllegiance(players, 'moi'),
      inks: { teamOf: (isAlly: boolean) => (isAlly ? ally : enemy), fx: { core: 'white' }, body: { overshield: 'lime' } },
    }
    const ctx = {
      inputs: () => inputs,
      tracks: { shield: () => undefined, sample: () => null },
      doc: { equipmentEpisodes: [] },
      ink: { of: (css: string) => new THREE.Color(css) },
    } as unknown as ActionContext
    return new BodyFx3d(ctx)
  }

  it('tracking an opponent does not flip the colors; changing the settings color follows it', () => {
    const body = bodyFxOf({ ally: 'green', enemy: 'light_red' })
    expect(body.at('ami', 5).ally).toBe(true)
    const rival = body.at('rival', 5)
    expect(rival.ally).toBe(false)
    // The shell takes the entry's fx color, the outline its outline color (dcgd light_red differ).
    const lightRed = dispositionEntry('enemy', 'light_red')
    expect(rival.teamColor.toArray()).toEqual(lightRed.fx.map((v) => expect.closeTo(v, 6)))
    expect(rival.outlineColor.toArray()).toEqual(lightRed.outline.map((v) => expect.closeTo(v, 6)))
    const recolored = bodyFxOf({ ally: 'green', enemy: 'blue' })
    expect(recolored.at('rival', 5).teamColor.toArray()).toEqual(dispositionEntry('enemy', 'blue').fx.map((v) => expect.closeTo(v, 6)))
  })
})

it('a frame with no player still ends the mask with a render, so the cleared mask is resolved', () => {
  // The mask is multisampled: only render() copies its samples into the texture the line reads.
  const o = new Outline3d(new THREE.PerspectiveCamera())
  const calls: string[] = []
  const renderer = {
    getRenderTarget: () => null,
    getClearColor: (c: THREE.Color) => c,
    getClearAlpha: () => 0,
    setRenderTarget: () => calls.push('target'),
    setClearColor: () => {},
    clear: () => calls.push('clear'),
    render: () => calls.push('render'),
    autoClear: true,
  } as unknown as THREE.WebGLRenderer
  const read = new THREE.WebGLRenderTarget(8, 8)
  o.begin()
  o.maskPass.render(renderer, read, read, 0, false)
  expect(calls.slice(calls.indexOf('clear'))).toContain('render')
  read.dispose()
  o.dispose()
})

it('the line pass notes the blocks of the mask that hold a player, then draws the line into its target', () => {
  const o = new Outline3d(new THREE.PerspectiveCamera())
  const targets: (THREE.WebGLRenderTarget | null)[] = [], drawn: { target: THREE.WebGLRenderTarget | null; material: THREE.ShaderMaterial }[] = []
  const renderer = {
    getRenderTarget: () => null,
    getClearColor: (c: THREE.Color) => c,
    getClearAlpha: () => 0,
    setRenderTarget: (t: THREE.WebGLRenderTarget | null) => { targets.push(t) },
    setClearColor: () => {},
    clear: () => {},
    render: (root: THREE.Object3D) => { drawn.push({ target: targets.at(-1) ?? null, material: (root as THREE.Mesh).material as THREE.ShaderMaterial }) },
    autoClear: true,
  } as unknown as THREE.WebGLRenderer
  const read = new THREE.WebGLRenderTarget(1921, 1080), write = new THREE.WebGLRenderTarget(1921, 1080)
  o.begin()
  o.maskPass.render(renderer, write, read, 0, false)
  drawn.length = 0
  o.linePass.render(renderer, write, read, 0, false)
  expect(drawn).toHaveLength(2)
  const [note, line] = drawn
  // A column past a whole block has a block of its own.
  expect([note.target?.width, note.target?.height]).toEqual([241, 135])
  expect(note.material.fragmentShader).toBe(TILE_FRAGMENT)
  expect(line.target).toBe(write)
  expect(line.material.uniforms.tTiles.value).toBe(note.target?.texture)
  // Both programs are found by the warm-up's walk of the passes.
  expect(passMaterials([o.linePass])).toEqual(expect.arrayContaining([note.material, line.material]))
  read.dispose()
  write.dispose()
  o.dispose()
})

it('draws every whole player in one mask render, dressed during it, restored and not adopted after', () => {
  const camera = new THREE.PerspectiveCamera()
  camera.updateMatrixWorld()
  const o = new Outline3d(camera)
  const scene = new THREE.Scene()
  const players = [-1, 1].map((x) => {
    const root = new THREE.Group()
    root.position.set(x, 0, -4)
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
    root.add(mesh)
    scene.add(root)
    return { root, mesh, material: mesh.material }
  })
  scene.updateMatrixWorld()
  const renders: { roots: THREE.Object3D[]; dressed: boolean }[] = []
  const renderer = {
    getRenderTarget: () => null,
    getClearColor: (c: THREE.Color) => c,
    getClearAlpha: () => 0,
    setRenderTarget: () => {},
    setClearColor: () => {},
    clear: () => {},
    render: (root: THREE.Object3D) => renders.push({ roots: [...root.children], dressed: players.every((p) => p.mesh.material !== p.material) }),
    autoClear: true,
  } as unknown as THREE.WebGLRenderer
  const read = new THREE.WebGLRenderTarget(8, 8)
  o.begin()
  o.add(players[0].root, fx(true))
  o.add(players[1].root, fx(false))
  o.maskPass.render(renderer, read, read, 0, false)
  // One render for both players, then the stick figures' own.
  expect(renders.length).toBe(2)
  expect(renders[0]).toEqual({ roots: [players[0].root, players[1].root], dressed: true })
  for (const p of players) {
    expect(p.mesh.material).toBe(p.material)
    expect(p.root.parent).toBe(scene)
  }
  read.dispose()
  o.dispose()
})

/** A skinned box on bone 0 of `skeleton`, casting a shadow (mergeable unless its material is a cutout). */
function skinnedBox(skeleton: THREE.Skeleton, material: THREE.Material): THREE.SkinnedMesh {
  const geometry = new THREE.BoxGeometry(0.2, 0.4, 0.2)
  const n = geometry.getAttribute('position').count
  const weight = new Float32Array(n * 4)
  for (let i = 0; i < n; i++) weight[i * 4] = 1
  geometry.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint16Array(n * 4), 4))
  geometry.setAttribute('skinWeight', new THREE.BufferAttribute(weight, 4))
  const mesh = new THREE.SkinnedMesh(geometry, material)
  mesh.castShadow = true
  mesh.bind(skeleton, new THREE.Matrix4())
  return mesh
}

/** A player whose Spartan copy has a merged shadow: two merged pieces, a cutout left out, an energy shell. */
function mergedPlayer() {
  const player = new THREE.Group()
  player.position.set(0, 0, -2)
  const copy = new THREE.Group()
  player.add(copy)
  const bone = new THREE.Bone()
  copy.add(bone)
  player.updateMatrixWorld(true)
  const skeleton = new THREE.Skeleton([bone])
  const pieces = [skinnedBox(skeleton, new THREE.MeshStandardMaterial()), skinnedBox(skeleton, new THREE.MeshStandardMaterial())]
  const cutout = skinnedBox(skeleton, new THREE.MeshStandardMaterial({ alphaTest: 0.5, map: new THREE.Texture() }))
  // The cutout first: the traversal meets pieces before and after it, all before the merged mesh.
  copy.add(pieces[0], cutout, pieces[1])
  const shell = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
  shell.userData.noOutline = true
  copy.add(shell)
  // One with a mesh under it: neither is drawn in the mask.
  const nest = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
  nest.userData.noOutline = true
  nest.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()))
  copy.add(nest)
  const shadow = buildBodyShadow(copy)
  const proxy = shadow.meshes[0]
  player.updateMatrixWorld(true)
  return { player, pieces, cutout, shell, nest, shadow, proxy, materials: { pieces: pieces.map((p) => p.material), cutout: cutout.material, proxy: proxy.material } }
}

it('draws a merged body in the mask through its merged mesh, its pieces left out, a cutout on its own, restored after', () => {
  const camera = new THREE.PerspectiveCamera()
  camera.updateMatrixWorld()
  const o = new Outline3d(camera)
  const p = mergedPlayer()
  expect(p.shadow.merged).toBe(2)
  const layers = { proxy: p.proxy.layers.mask, pieces: p.pieces.map((m) => m.layers.mask), shell: p.shell.layers.mask, nest: p.nest.layers.mask }
  /** What the mask's render draws of `m` and below it. */
  const drawn = (m: THREE.Object3D) => { let n = 0; m.traverseVisible((o) => { if (o.layers.test(camera.layers)) n++ }); return n }
  let seen: Record<string, unknown> | null = null
  const renderer = {
    getRenderTarget: () => null,
    getClearColor: (c: THREE.Color) => c,
    getClearAlpha: () => 0,
    setRenderTarget: () => {},
    setClearColor: () => {},
    clear: () => {},
    render: (root: THREE.Object3D) => {
      if (seen || !root.children.includes(p.player)) return
      seen = {
        proxyDressed: p.proxy.material instanceof THREE.ShaderMaterial,
        proxySeen: p.proxy.layers.test(camera.layers),
        sameMask: p.proxy.material === p.cutout.material,
        piecesSeen: p.pieces.map((m) => m.layers.test(camera.layers)),
        piecesMaterial: p.pieces.map((m, i) => m.material === p.materials.pieces[i]),
        cutoutSwapped: p.cutout.material !== p.materials.cutout,
        shellDrawn: drawn(p.shell),
        nestDrawn: drawn(p.nest),
      }
    },
    autoClear: true,
  } as unknown as THREE.WebGLRenderer
  const read = new THREE.WebGLRenderTarget(8, 2000)
  o.begin()
  o.add(p.player, fx(true))
  o.maskPass.render(renderer, read, read, 0, false)
  expect(seen).toEqual({
    proxyDressed: true,
    proxySeen: true,
    sameMask: true,
    piecesSeen: [false, false],
    piecesMaterial: [true, true],
    cutoutSwapped: true,
    shellDrawn: 0,
    nestDrawn: 0,
  })
  const restored = () => {
    expect(p.proxy.material).toBe(p.materials.proxy)
    expect(p.proxy.layers.mask).toBe(layers.proxy)
    expect(p.pieces.map((m) => m.layers.mask)).toEqual(layers.pieces)
    expect(p.cutout.material).toBe(p.materials.cutout)
    expect([p.shell.visible, p.nest.visible]).toEqual([true, true])
    expect([p.shell.layers.mask, p.nest.layers.mask]).toEqual([layers.shell, layers.nest])
    expect(maskMergeOf(p.proxy)?.maskPieces).toBe(0)
  }
  restored()
  // The render throws: everything is given back all the same.
  const failing = { ...renderer, render: () => { throw new Error('render') } } as unknown as THREE.WebGLRenderer
  o.begin()
  o.add(p.player, fx(false))
  expect(() => o.maskPass.render(failing, read, read, 0, false)).toThrow('render')
  restored()
  p.shadow.dispose()
  read.dispose()
  o.dispose()
})

it('draws a player hidden from the main view (playerHide3d) in the mask as if it were not hidden', () => {
  const camera = new THREE.PerspectiveCamera()
  camera.updateMatrixWorld()
  const o = new Outline3d(camera)
  const p = mergedPlayer()
  const hide = new PlayerHide()
  hide.hide([p.player])
  const hiddenMasks = [...p.pieces, p.cutout].map((m) => m.layers.mask)
  let seen: Record<string, unknown> | null = null
  const renderer = {
    getRenderTarget: () => null,
    getClearColor: (c: THREE.Color) => c,
    getClearAlpha: () => 0,
    setRenderTarget: () => {},
    setClearColor: () => {},
    clear: () => {},
    render: (root: THREE.Object3D) => {
      if (seen || !root.children.includes(p.player)) return
      seen = {
        mainCameraSeesNothing: !p.cutout.layers.test(new THREE.PerspectiveCamera().layers),
        mergedPieces: maskMergeOf(p.proxy)?.maskPieces,
        proxySeen: p.proxy.layers.test(camera.layers),
        cutoutSeen: p.cutout.layers.test(camera.layers),
        cutoutSwapped: p.cutout.material !== p.materials.cutout,
      }
    },
    autoClear: true,
  } as unknown as THREE.WebGLRenderer
  const read = new THREE.WebGLRenderTarget(8, 2000)
  o.begin()
  o.add(p.player, fx(true))
  o.maskPass.render(renderer, read, read, 0, false)
  expect(seen).toEqual({ mainCameraSeesNothing: true, mergedPieces: 2, proxySeen: true, cutoutSeen: true, cutoutSwapped: true })
  // The camera and the hidden pieces' layers are as they were before the mask.
  expect(camera.layers.mask).toBe(1)
  expect([...p.pieces, p.cutout].map((m) => m.layers.mask)).toEqual(hiddenMasks)
  hide.restore()
  expect([...p.pieces, p.cutout].map((m) => m.layers.mask)).toEqual([1, 1, 1])
  p.shadow.dispose()
  read.dispose()
  o.dispose()
})

it('compiles the masks alone: what the mask leaves out wears no material meanwhile, and its own again after', () => {
  const old = window.__it3dPerfToggles
  const o = new Outline3d(new THREE.PerspectiveCamera())
  const p = mergedPlayer()
  const hidden = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
  hidden.visible = false
  p.player.add(hidden)
  const own = new Map<THREE.Object3D, unknown>()
  p.player.traverse((x) => { if (x instanceof THREE.Mesh) own.set(x, x.material) })
  const kinds = (fails = false) => {
    const seen = { masks: 0, own: 0, none: 0 }
    const run = () => o.compileMasks([p.player], (root) => {
      if (root !== p.player) return Promise.resolve()
      root.traverse((x) => {
        if (!(x instanceof THREE.Mesh)) return
        const m = x.material as THREE.Material | null
        if (m === null) seen.none++
        else if (m === own.get(x)) seen.own++
        else {
          expect((m as THREE.ShaderMaterial).fragmentShader).toBe(SUBJECT_FRAGMENT)
          seen.masks++
        }
      })
      if (fails) throw new Error('compile failed')
      return Promise.resolve()
    })
    if (fails) expect(run).toThrow('compile failed')
    else void run()
    for (const [mesh, material] of own) expect((mesh as THREE.Mesh).material).toBe(material)
    return seen
  }
  try {
    window.__it3dPerfToggles = {}
    // Before: the two merged pieces, the shell, the nest and the mesh under it, and the hidden mesh in their own.
    const before = kinds()
    expect(before.none).toBe(0)
    expect(before.own).toBeGreaterThanOrEqual(6)
    window.__it3dPerfToggles = { compileDrawnOnly: true }
    expect(kinds()).toEqual({ masks: before.masks, own: 0, none: before.own })
    expect(before.masks).toBeGreaterThan(0)
    expect(kinds(true).own).toBe(0)
  } finally {
    window.__it3dPerfToggles = old
    p.shadow.dispose()
    o.dispose()
  }
})

it('prepares both mask paths and restores the subjects even if the render fails', () => {
  const o = new Outline3d(new THREE.PerspectiveCamera())
  const previous = new THREE.Group()
  const prepare = spartanAt(1000)
  o.add(previous, fx(false))
  o.maskPass.enabled = false
  expect(() => o.withPreparedSubjects([prepare], (draw) => {
    expect(o.maskPass.enabled).toBe(true)
    draw('whole')
    expect(o.plan(1)).toEqual(['whole'])
    draw('stand')
    expect(o.plan(1)).toEqual(['stand'])
    throw new Error('render')
  })).toThrow('render')
  expect(o.subjectsOf()).toEqual([{ root: previous, ally: false }])
  expect(o.maskPass.enabled).toBe(false)
  o.dispose()
})

it("setDrawn takes both passes out and puts them back; a script's outlines:false only adds to the knob", () => {
  const o = new Outline3d(new THREE.PerspectiveCamera())
  expect(o.drawn).toBe(true)
  // The scene's rule (`replayScene3d.applyOutline`): the knob, and the playing script's switch.
  const apply = (knob: boolean, script: CameraScript | null) => o.setDrawn(knob && scriptOutlines(script))
  const base = { version: 1 as const, matchId: 'm', name: 's', keys: [] }
  apply(true, { ...base, outlines: false })
  expect(o.maskPass.enabled).toBe(false)
  expect(o.linePass.enabled).toBe(false)
  expect(o.drawn).toBe(false)
  apply(true, null) // the script stops: the knob's state returns
  expect(o.maskPass.enabled).toBe(true)
  expect(o.linePass.enabled).toBe(true)
  apply(true, { ...base, outlines: true })
  expect(o.drawn).toBe(true)
  apply(true, base) // absent: drawn
  expect(o.drawn).toBe(true)
  apply(false, base) // the user's knob off: a script never turns it back on
  expect(o.drawn).toBe(false)
  apply(false, null)
  expect(o.drawn).toBe(false)
  o.dispose()
})
