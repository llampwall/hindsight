// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * shownChildren3d.ts: THE OBJECTS A PASS OVER THE SCENE MEETS. The three we ship keeps, on every object, the list of its
 * children that show (`SHOWN` in web/threeInternals.ts) and the flat list of all that draws under it (`DRAWS`), so that no
 * pass goes past thousands of hidden objects, bones and groups. Three's own passes use them; ours take them from here:
 *
 *  - `drawsOf(o)`: the lights, meshes, lines, points and sprites under `o`, itself first, in the order a walk meets them,
 *    whatever their layers. `null` where a flat list will not do (a group with a draw order, no patch, `mode` 3): walk then;
 *  - `drawNext(list)`: what the next render draws in place of its scene's own list, each object alone;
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
  draws(o: THREE.Object3D): readonly THREE.Object3D[] | null
  forget(o: THREE.Object3D): void
  /** 0: the kept lists. 1: the same, each compared with one made anew before it is used (`faults`). 2: no lists. 3: only those of the children. */
  mode: number
  given: readonly THREE.Object3D[] | null
  /** Flat lists made; lists of children made, the children read to make them; the lists compared under `mode` 1, and those that were wrong, by object. */
  gathered: number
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
export const drawsOf = (shownLists?.draws ?? (() => null)) as (o: THREE.Object3D) => readonly Shown[] | null
export function drawNext(list: readonly THREE.Object3D[] | null): void { if (shownLists) shownLists.given = list }
export const forgetShown: (o: THREE.Object3D) => void = shownLists?.forget ?? (() => {})

declare global {
  interface Window {
    /** The kept lists' switch and counts (`ShownLists`), on the thread that draws. */
    __it3dShownLists?: ShownLists
  }
}
if (typeof window !== 'undefined') window.__it3dShownLists = shownLists
