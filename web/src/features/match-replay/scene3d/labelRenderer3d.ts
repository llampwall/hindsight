// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * labelRenderer3d.ts — THE HTML LABELS (name tags, pad markers, action labels), placed at the cost
 * of the labels alone.
 *
 * three's CSS2DRenderer places the same labels, but each frame it updates the world matrix of the
 * WHOLE scene, walks the whole scene twice (thousands of map objects for a few dozen labels) and
 * rewrites every label's display, transform and z-index: about 10 ms of script on Empyrean
 * (2026-11-22 frame budget). Here a label registers itself when it is made (`Label`); a frame
 * projects the registered labels of the scene drawn, and writes a style only when its value
 * changes. What shows is CSS2DRenderer's: a label under an invisible object, behind the camera,
 * past the far plane or off the camera's layers is hidden; the nearest label is on top
 * (`renderOrder` first).
 *
 * On the draw thread the labels are drawn in the picture instead (`labelPaint3d`): one given with
 * its mark (`PaintedLabels`) is placed the same way and handed to the painter, and its element
 * stays out of the page.
 */
import * as THREE from 'three'
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'

import type { LabelMark3d } from './navMarks3d'

/** A registered label: its object (held weakly), its element and the last styles written. */
interface Entry {
  ref: WeakRef<Label>
  el: HTMLElement
  transform: string
  display: string
  z: number
  /** Squared distance to the camera at the last frame it showed; -1 hidden. */
  dist: number
  /** Drawn in the picture this frame: its mark, and its point in the layer (CSS px). */
  mark: LabelMark3d | null
  x: number
  y: number
}

/** The labels drawn in the picture instead of as HTML: each one's mark, by its label, and what draws it. */
export interface PaintedLabels {
  marks: ReadonlyMap<THREE.Object3D, LabelMark3d>
  /** Draws `mark` with its point at (x, y) CSS px of the layer; called from the farthest to the nearest. */
  paint: (mark: LabelMark3d, x: number, y: number) => void
}

/** The labels made, the live ones and those collected since (their entry drops on the next frame). */
const LIVE = new Set<Entry>()

/** Label — a CSS2DObject the label renderer finds without walking the scene. */
export class Label extends CSS2DObject {
  constructor(element: HTMLElement) {
    super(element)
    LIVE.add({ ref: new WeakRef(this), el: this.element, transform: '', display: '', z: -1, dist: -1, mark: null, x: 0, y: 0 })
  }
}

const VP = new THREE.Matrix4()
const V = new THREE.Vector3()
const A = new THREE.Vector3()

function setDisplay(e: Entry, display: string): void {
  if (e.display === display) return
  e.display = display
  e.el.style.display = display
}

/** The nearest first, `renderOrder` before that. */
function nearestFirst(a: Entry, b: Entry): number {
  const ra = a.ref.deref()?.renderOrder ?? 0
  const rb = b.ref.deref()?.renderOrder ?? 0
  return ra !== rb ? rb - ra : a.dist - b.dist
}

/** LabelRenderer — CSS2DRenderer's interface (domElement, setSize, getSize, render), for `Label`s. */
export class LabelRenderer {
  readonly domElement: HTMLElement
  private width = 0
  private height = 0
  private readonly shown: Entry[] = []
  private readonly drawn: Entry[] = []

  constructor(element: HTMLElement = document.createElement('div')) {
    this.domElement = element
    element.style.overflow = 'hidden'
    // Each label's depth order is a z-index (`render`). The layer is its own stacking context, so
    // those z-indexes order the labels among themselves only: without it they competed with the
    // HUD drawn over the view, and a ping or name tag painted over the reticle. The HUD draws
    // above every label (Jordan, 2026-12-09).
    element.style.isolation = 'isolate'
    element.style.zIndex = '0'
  }

  getSize(): { width: number; height: number } {
    return { width: this.width, height: this.height }
  }

  setSize(width: number, height: number): void {
    this.width = width
    this.height = height
    this.domElement.style.width = `${width}px`
    this.domElement.style.height = `${height}px`
  }

  /**
   * render places the registered labels of `scene` for `camera` (its matrices those of the frame
   * just drawn): those with a mark in `painted` in the picture, the others as HTML.
   */
  render(scene: THREE.Object3D, camera: THREE.Camera, painted: PaintedLabels | null = null): void {
    if (camera.parent === null && camera.matrixWorldAutoUpdate) camera.updateMatrixWorld()
    VP.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    camera.getWorldPosition(A)
    const hw = this.width / 2
    const hh = this.height / 2
    const { shown, drawn } = this
    shown.length = drawn.length = 0
    for (const e of LIVE) {
      const obj = e.ref.deref()
      if (!obj) {
        // Collected without being removed: its element goes with it.
        e.el.remove()
        LIVE.delete(e)
        continue
      }
      // In this scene, and every ancestor visible (CSS2DRenderer hides a label under a hidden object).
      let visible = obj.visible
      let root: THREE.Object3D = obj
      while (root.parent) {
        root = root.parent
        if (!root.visible) visible = false
      }
      if (root !== scene) continue // another scene's, or detached: not this renderer's to place
      if (!visible || !obj.layers.test(camera.layers)) {
        setDisplay(e, 'none')
        continue
      }
      // Its own world matrix from its parent's, current after the frame's draw.
      obj.updateMatrixWorld(true)
      V.setFromMatrixPosition(obj.matrixWorld).applyMatrix4(VP)
      if (!(V.z >= -1 && V.z <= 1)) {
        setDisplay(e, 'none')
        continue
      }
      const x = V.x * hw + hw
      const y = -V.y * hh + hh
      e.dist = A.distanceToSquared(V.setFromMatrixPosition(obj.matrixWorld))
      e.mark = painted?.marks.get(obj) ?? null
      if (e.mark) {
        setDisplay(e, 'none')
        e.x = x
        e.y = y
        drawn.push(e)
        continue
      }
      setDisplay(e, '')
      const t = `translate(${-100 * obj.center.x}%,${-100 * obj.center.y}%)translate(${x}px,${y}px)`
      if (t !== e.transform) {
        e.transform = t
        e.el.style.transform = t
      }
      if (e.el.parentNode !== this.domElement) this.domElement.appendChild(e.el)
      shown.push(e)
    }
    if (painted) {
      drawn.sort(nearestFirst)
      for (let i = drawn.length - 1; i >= 0; i--) painted.paint(drawn[i].mark!, drawn[i].x, drawn[i].y)
    }
    // The nearest on top; a z-index written only when it changes.
    shown.sort(nearestFirst)
    for (let i = 0; i < shown.length; i++) {
      const z = shown.length - i
      if (shown[i].z !== z) {
        shown[i].z = z
        shown[i].el.style.zIndex = String(z)
      }
    }
  }
}

/**
 * warmLabels: `samples` (label roots built by the layers' own code, `hudWarmSamples`) shown in
 * `renderer`'s own layer as a label is shown there: CSS2DObject's absolute position, a 2D translate
 * of the same form `render` writes (centered, at a pixel spot inside the layer) and a z-index, so
 * their first raster is the one a label's first show would build. The layer lies under the
 * pre-game page until ready. Returns the remover (each sample taken out).
 */
export function warmLabels(renderer: LabelRenderer, samples: readonly HTMLElement[]): () => void {
  if (samples.length === 0) return () => {}
  const { width, height } = renderer.getSize()
  const w = width > 0 ? width : 1280
  const h = height > 0 ? height : 720
  const columns = Math.max(1, Math.ceil(Math.sqrt(samples.length)))
  const rows = Math.ceil(samples.length / columns)
  samples.forEach((el, i) => {
    const x = (((i % columns) + 0.5) / columns) * w
    const y = ((Math.floor(i / columns) + 0.5) / rows) * h
    el.style.position = 'absolute'
    el.style.userSelect = 'none'
    el.style.transform = `translate(-50%,-50%)translate(${x}px,${y}px)`
    el.style.zIndex = String(i + 1)
    renderer.domElement.appendChild(el)
  })
  return () => { for (const el of samples) el.remove() }
}

/** The registered labels (tests). */
export function liveLabelCount(): number {
  return LIVE.size
}
