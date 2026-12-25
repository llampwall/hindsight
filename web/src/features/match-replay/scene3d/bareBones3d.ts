// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * bareBones3d.ts — THE BONES NOTHING HANGS FROM, LEFT OUT OF THE DRAW'S WALKS.
 *
 * A Spartan's skinned pieces sit beside its skeleton, not under it: most of its bones lead to nothing
 * that draws, yet every walk of a frame (three's `projectObject` in each render, its shadow walk, the
 * after-occlusion walk, the outline mask's, the hidden player's) went down each of them, for each
 * player and each corpse. A bare bone is one with only bones below it; `hideBareBones` turns it
 * `visible` false, which every one of those walks already honors by not entering it. A bone draws
 * nothing itself, and skinning reads its world matrix, so the picture is the same.
 *
 * The matrices: `updateMatrixWorld` ignores `visible`, and the frame's own walk (`matrixWalk3d`), which
 * skips hidden objects, goes through the bare ones (`isBare`).
 *
 * Something hung on a bare bone later (a weapon on the grip, an item on the hip) shows it again, with
 * the bones above it, through three's `childadded` event. It stays shown afterwards: a hand that held
 * a weapon will hold one again.
 */
import * as THREE from 'three'

const BARE = Symbol.for('it3dBareBone')
type Marked = THREE.Object3D & { [BARE]?: boolean }

/** isBare: `o` is hidden only because nothing hangs from it: its matrices still count. */
export function isBare(o: THREE.Object3D): boolean {
  return (o as Marked)[BARE] === true
}

/** A child came to a bone: unless it is a bare bone itself, the bone and those above it show. */
function onChild(this: unknown, event: { child: THREE.Object3D; target: THREE.Object3D }): void {
  if (isBare(event.child)) return
  for (let o: THREE.Object3D | null = event.target; o && isBare(o); o = o.parent) {
    ;(o as Marked)[BARE] = false
    o.visible = true
    o.removeEventListener('childadded', onChild)
  }
}

/** hideBareBones hides every bone under `root` that has only bones below it; returns how many. */
export function hideBareBones(root: THREE.Object3D): number {
  let hidden = 0
  const bare = (o: THREE.Object3D): boolean => {
    let all = (o as THREE.Bone).isBone === true && o.visible
    // Every child is walked even once one is known to draw: its own branches may be bare.
    for (const c of o.children) if (!bare(c)) all = false
    if (!all) return false
    ;(o as Marked)[BARE] = true
    o.visible = false
    o.addEventListener('childadded', onChild)
    hidden++
    return true
  }
  bare(root)
  return hidden
}
