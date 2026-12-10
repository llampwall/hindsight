// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * orbitControls3d.ts — THE FREE CAMERA'S ORBIT CONTROLS, which let go of their key listener even
 * when the canvas has already left the page.
 *
 * three's `OrbitControls` puts a `keydown` listener on the canvas's root node when it connects
 * (`getRootNode()`: the document while the canvas is in it) and takes it off the root node it
 * finds when it disconnects. The scene is torn down by the view's effect cleanup, which React runs
 * after it has removed the view's elements: the canvas's root node is then its detached subtree,
 * the listener stays on the document, and with it the controls, their camera and the shared
 * canvas, one more for every opening of the scene. These controls remember the node they listened
 * on and take the listener off that one.
 */
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'

/** The bound key handler three keeps on the controls (`connect` adds it, `disconnect` removes it). */
type KeyInterceptor = { _interceptControlDown: EventListener }

/**
 * The node each connected controls put its key listener on. Not a class field: three's constructor
 * calls `connect` before a subclass's fields are initialized, which would reset it.
 */
const keyRoots = new WeakMap<SceneOrbitControls, Node>()

export class SceneOrbitControls extends OrbitControls {
  override connect(): void {
    super.connect()
    if (this.domElement) keyRoots.set(this, this.domElement.getRootNode())
  }

  override disconnect(): void {
    super.disconnect()
    const root = keyRoots.get(this)
    keyRoots.delete(this)
    if (root && root !== this.domElement?.getRootNode()) {
      root.removeEventListener('keydown', (this as unknown as KeyInterceptor)._interceptControlDown, { capture: true })
    }
  }
}
