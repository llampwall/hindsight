// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * sharedResources3d.ts — THE THREE.JS RESOURCES A MODULE SHARES BETWEEN SCENES (a geometry, a
 * material every scene's meshes draw with), made on first use and released with the session.
 *
 * Why they must be released: the first time a renderer draws a geometry, material or texture, three
 * puts its own `dispose` listener on it (a closure over the renderer, its WebGL context and what it
 * last drew). A resource kept at module level for good keeps that listener, and with it the
 * renderer, its context and the scene it drew, even after the renderer is disposed and its context
 * lost: one more renderer, context and scene for every session. Calling the resource's `dispose`
 * is what takes the listener off.
 *
 * So a module never keeps a GPU resource in a variable of its own: it declares it with
 * `sharedResource(make)` and reads it through the getter. `releaseSharedResources` (called by
 * `releaseSceneSession`) disposes every resource made so far and forgets it; the next read makes a
 * fresh one. A guard (`sharedResources3d.guard.test.ts`) refuses a module-level geometry, material,
 * texture or render target declared any other way.
 */

/** What a shared resource must offer: three's `dispose`. */
export interface Disposable {
  dispose(): void
}

/** A map of disposable resources (the materials of a tier, a ring, a side): its `dispose` disposes each and forgets them. */
export class DisposableMap<K, V extends Disposable> extends Map<K, V> implements Disposable {
  dispose(): void {
    for (const value of this.values()) value.dispose()
    this.clear()
  }
}

interface Slot {
  value: Disposable | null
}

/** The slots holding a resource right now. */
const held = new Set<Slot>()

/** sharedResource: a getter for a resource made by `make` on first use and kept until `releaseSharedResources`. */
export function sharedResource<T extends Disposable>(make: () => T): () => T {
  const slot: Slot = { value: null }
  return () => {
    if (!slot.value) {
      slot.value = make()
      held.add(slot)
    }
    return slot.value as T
  }
}

/** releaseSharedResources disposes every shared resource made so far; the next read of each makes a new one. */
export function releaseSharedResources(): void {
  for (const slot of held) {
    slot.value?.dispose()
    slot.value = null
  }
  held.clear()
}

/** heldSharedResources: how many shared resources are made and not released (tests). */
export function heldSharedResources(): number {
  return held.size
}
