// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * shownChildren3d.ts: THE CHILDREN A WALK MEETS. The three we ship keeps, on every object, the list of its children that
 * show (`SHOWN` in web/threeInternals.ts), so that a walk of the scene does not go past thousands of hidden ones. Three's own
 * walks use it; ours take it from here:
 *
 *  - `shownOf(o)`: the children that show, in `children`'s order;
 *  - `posedOf(o)`: those, and the hidden bones whose places still count (`bareBones3d`);
 *  - `forgetShown(o)`: call it after changing `o.children` in place (a push, a new length) without `add` and `remove`.
 *
 * A walk still looks at `it3dVisible` before it enters a child: with the lists switched off (`mode` 2, to time them) it
 * gets every child. `it3dVisible` is the field behind `visible`, which is a call on the three we ship.
 * On a three without the patch (the dev server, the unit tests) every walk gets every child.
 */
import * as THREE from 'three'

/** Optional for the casts to three's other classes: every object has it. */
export type Shown = THREE.Object3D & { readonly it3dVisible?: boolean }

interface ShownLists {
  shown(o: THREE.Object3D): readonly THREE.Object3D[]
  posed(o: THREE.Object3D): readonly THREE.Object3D[]
  forget(o: THREE.Object3D): void
  /** 0: the kept lists. 1: the same, each compared with one made anew before it is used (`faults`). 2: no lists. */
  mode: number
  /** Lists made, the children read to make them, the lists compared under `mode` 1, and those that were wrong, by object. */
  built: number
  read: number
  checked: number
  faults: Record<string, number>
}

export const shownLists = (THREE.Object3D as unknown as { it3dLists?: ShownLists }).it3dLists

if (shownLists === undefined && !('it3dVisible' in THREE.Object3D.prototype)) {
  Object.defineProperty(THREE.Object3D.prototype, 'it3dVisible', { get(this: THREE.Object3D) { return this.visible } })
}

const everyChild = (o: THREE.Object3D): readonly THREE.Object3D[] => o.children

export const shownOf = (shownLists?.shown ?? everyChild) as (o: THREE.Object3D) => readonly Shown[]
export const posedOf = (shownLists?.posed ?? everyChild) as (o: THREE.Object3D) => readonly Shown[]
export const forgetShown: (o: THREE.Object3D) => void = shownLists?.forget ?? (() => {})

declare global {
  interface Window {
    /** The kept lists' switch and counts (`ShownLists`), on the thread that draws. */
    __it3dShownLists?: ShownLists
  }
}
if (typeof window !== 'undefined') window.__it3dShownLists = shownLists
