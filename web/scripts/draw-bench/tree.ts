// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * tree.ts: a tree whose objects are hidden, shown, added, taken out, moved to another parent and cleared at random, between
 * pictures and in the middle of one, met by every walk a picture has: the matrices, the after-occlusion layer, a hidden
 * player, three's own three. `step` draws and returns what each walk met, in order. With the kept lists (`shownChildren3d`)
 * and without them it must come out the same.
 */
import * as THREE from 'three'

import { AFTER_AO_LAYER, afterAoAlone, afterAoList, moveAfterAoObjects } from '../../src/features/match-replay/scene3d/afterAoLayer3d'
import { hideBareBones } from '../../src/features/match-replay/scene3d/bareBones3d'
import { updateVisibleMatrices } from '../../src/features/match-replay/scene3d/matrixWalk3d'
import { PlayerHide } from '../../src/features/match-replay/scene3d/playerHide3d'
import { drawNext, drawsOf, forgetShown } from '../../src/features/match-replay/scene3d/shownChildren3d'

/** `flat`: how many pictures so far had the scene's list of what draws, and were not walked. */
export interface Tree { frames: number; flat(): number; step(renderer: THREE.WebGLRenderer, frame: number): string[] }

const drawn = (o: THREE.Object3D): boolean => { const d = o as THREE.Mesh & { isLight?: boolean }; return d.isMesh === true || d.isLight === true }
/** What draws under `o`, asked of a walk. */
const walked = (o: THREE.Object3D, out: THREE.Object3D[] = []): THREE.Object3D[] => {
  if ((o.visible as unknown) === false) return out
  if (drawn(o)) out.push(o)
  for (const c of o.children) walked(c, out)
  return out
}

export function makeTree(renderer: THREE.WebGLRenderer): Tree {
  let seed = 11
  const rand = (n: number) => { seed = (seed * 1664525 + 1013904223) >>> 0; return Math.floor((seed / 4294967296) * n) }
  renderer.shadowMap.enabled = true
  const scene = new THREE.Scene()
  const sun = new THREE.DirectionalLight(0xffffff, 1)
  sun.position.set(5, 5, 5)
  sun.castShadow = true
  scene.add(sun)
  const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 1000)
  camera.position.z = 40
  camera.layers.enableAll()
  camera.updateMatrixWorld()
  const geometry = new THREE.BoxGeometry(1, 1, 1)
  const materials = [new THREE.MeshStandardMaterial({ color: 0x336699 }), new THREE.MeshBasicMaterial({ color: 0x996633 }), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false })]
  const all: THREE.Object3D[] = []
  const spare: THREE.Object3D[] = []
  const under = (o: THREE.Object3D, top: THREE.Object3D): boolean => { for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p === top) return true; return false }
  /** A place in the tree for `o`: never under itself. */
  const home = (o: THREE.Object3D): THREE.Object3D => {
    for (let k = 0; k < 20; k++) { const p = all[rand(all.length)]; if (p && under(p, scene) && !under(p, o)) return p }
    return scene
  }
  for (let i = 0; i < 180; i++) {
    const kind = rand(6)
    const o: THREE.Object3D = kind === 0 ? new THREE.Group() : kind < 3 ? new THREE.Bone() : new THREE.Mesh(geometry, materials[kind - 3])
    o.name = `n${i}`
    // A group with a draw order cannot be told in a flat list: with one of these in sight every pass walks.
    if (kind === 0 && i > 160) o.renderOrder = 1
    o.castShadow = rand(2) === 0
    o.position.set(rand(9) - 4, rand(9) - 4, rand(5) - 2)
    if (rand(4) > 0) home(o).add(o)
    else scene.add(o)
    all.push(o)
  }
  hideBareBones(scene)
  const some = () => all[rand(all.length)]
  const takeOut = (o: THREE.Object3D) => { if (o.parent) { o.parent.remove(o); spare.push(o) } }
  const CHANGES: (() => void)[] = [
    () => { const o = some(); o.visible = !o.visible },
    () => { const o = some(); o.visible = false },
    () => { const o = some(); o.visible = true },
    () => { some().visible = some().visible },
    () => { takeOut(some()) },
    () => { const o = spare.pop(); if (o) home(o).add(o) },
    () => { const o = some(); if (under(o, scene)) home(o).attach(o) },
    () => { const o = some(); if (o.children.length > 0 && o.children.length < 4) { spare.push(...o.children); o.clear() } },
    () => { const a = some(), b = some(); if (a.parent) a.parent.visible = b.visible },
    // Hidden and shown again before anyone looks, as the shells over the armor are: alone, all of one parent's, with a child leaving in between.
    () => { const o = some(); o.visible = !o.visible; o.visible = !o.visible },
    () => { const kids = some().children; for (const c of kids) c.visible = !c.visible; for (const c of kids) c.visible = !c.visible },
    () => { const o = some(), at = o.parent; o.visible = !o.visible; if (at && at.children.length > 1) takeOut(at.children[rand(at.children.length)]); o.visible = !o.visible },
    () => { for (const c of some().children) c.visible = !c.visible },
    // Not false is shown, as three takes it.
    () => { (some() as unknown as { visible: unknown }).visible = undefined },
    () => { (some() as unknown as { visible: unknown }).visible = 1 },
  ]
  // A mesh whose draw hides one object and shows another in the middle of the picture.
  const hook = all.find((o) => (o as THREE.Mesh).isMesh) as THREE.Mesh
  hook.onBeforeRender = () => { const a = some(), b = some(); a.visible = false; b.visible = true }
  const holder = new THREE.Group()
  const lent: THREE.Object3D[] = []
  const hidden = new PlayerHide()
  const names = (l: readonly THREE.Object3D[] | null) => (l === null ? 'none' : l.map((o) => o.name).join(' '))
  let flat = 0
  return {
    frames: 160,
    flat: () => flat,
    step(r, frame) {
      const met: string[] = []
      for (let k = rand(7); k > 0; k--) CHANGES[rand(CHANGES.length)]()
      for (let i = 0; i < all.length; i++) all[i].position.x += (i % 7) * 0.01
      updateVisibleMatrices(scene, frame % 5 === 0)
      scene.matrixWorldAutoUpdate = false
      met.push(`places ${all.map((o) => o.matrixWorld.elements[12].toFixed(2)).join(' ')}`)
      moveAfterAoObjects(scene)
      const late = afterAoList()
      const alone = afterAoAlone()
      if (alone) flat++
      // The topmost objects of that layer's pass, or each of them alone, or the whole scene: what the pass draws is the same.
      const meets = (o: THREE.Object3D): THREE.Object3D[] => (alone ? [o] : walked(o)).filter((x) => (x as THREE.Light).isLight || x.layers.isEnabled(AFTER_AO_LAYER))
      met.push(`late ${names((late ?? [scene]).flatMap(meets))}`)
      // A list is of what is under the object: whether that shows is for the pass to ask.
      met.push(`draws ${names((scene.visible ? drawsOf(scene) : null) ?? walked(scene))}`)
      const kids = scene.children, mask = camera.layers.mask
      camera.layers.set(AFTER_AO_LAYER)
      if (late !== null && alone) drawNext(late)
      else if (late !== null) {
        // The scene lent another list for one draw, the same array each time.
        lent.length = 0
        lent.push(...late)
        scene.children = lent
        forgetShown(scene)
      }
      r.render(scene, camera)
      scene.children = kids
      camera.layers.mask = mask
      const seen: string[] = []
      // The outline mask's way: what it meets it may hide, and shows again after the draw.
      const away: THREE.Object3D[] = []
      scene.traverseVisible((o) => { seen.push(o.name); if (rand(12) === 0) { o.visible = false; away.push(o) } })
      // Half of them back before the draw: their lists stand as they were.
      if (frame % 2 === 0) for (const o of away.splice(0)) o.visible = true
      met.push(`seen ${seen.join(' ')}`)
      r.render(scene, camera)
      for (const o of away) o.visible = true
      r.render(scene, camera)
      // The outline mask's holder: its list is edited in place and adopts nobody.
      holder.children.length = 0
      for (let k = 0; k < 4; k++) holder.children.push(some())
      forgetShown(holder)
      r.render(holder, camera)
      hidden.hide([scene])
      met.push(`layers ${all.map((o) => o.layers.mask.toString(16)).join(' ')}`)
      hidden.restore()
      r.render(scene, camera)
      scene.matrixWorldAutoUpdate = true
      return met
    },
  }
}
