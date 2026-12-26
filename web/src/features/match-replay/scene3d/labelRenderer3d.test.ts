// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js'
import { describe, expect, it } from 'vitest'

import { Label, LabelRenderer } from './labelRenderer3d'
import type { LabelMark3d } from './navMarks3d'

function camera(): THREE.PerspectiveCamera {
  const c = new THREE.PerspectiveCamera(60, 2, 0.1, 100)
  c.position.set(0, 0, 10)
  c.lookAt(0, 0, 0)
  c.updateMatrixWorld()
  return c
}

/** A scene of `n` labels along x, each under its own group, and a crowd of plain objects. */
function scene(n: number): { scene: THREE.Scene; labels: Label[]; groups: THREE.Group[] } {
  const s = new THREE.Scene()
  for (let i = 0; i < 200; i++) s.add(new THREE.Object3D())
  const labels: Label[] = []
  const groups: THREE.Group[] = []
  for (let i = 0; i < n; i++) {
    const g = new THREE.Group()
    g.position.set(i - n / 2, 0, -i)
    const l = new Label(document.createElement('div'))
    l.position.y = 1
    g.add(l)
    s.add(g)
    labels.push(l)
    groups.push(g)
  }
  s.updateMatrixWorld()
  return { scene: s, labels, groups }
}

describe('LabelRenderer', () => {
  it('keeps its labels z order inside its own stacking context, under the HUD', () => {
    const r = new LabelRenderer()
    expect(r.domElement.style.isolation).toBe('isolate')
    expect(r.domElement.style.zIndex).toBe('0')
  })

  it('places the labels as CSS2DRenderer does: transform, display and z order', () => {
    const { scene: s, labels, groups } = scene(5)
    groups[1].visible = false // an invisible ancestor hides its label
    groups[3].position.z = 20 // behind the camera
    s.updateMatrixWorld()
    const cam = camera()
    const ours = new LabelRenderer()
    ours.setSize(800, 400)
    ours.render(s, cam)
    const mine = labels.map((l) => ({ t: l.element.style.transform, d: l.element.style.display, z: l.element.style.zIndex }))
    const stock = new CSS2DRenderer()
    stock.setSize(800, 400)
    stock.render(s, cam)
    labels.forEach((l, i) => {
      expect(mine[i].d).toBe(l.element.style.display)
      if (l.element.style.display !== 'none') {
        expect(mine[i].t).toBe(l.element.style.transform)
        expect(mine[i].z).toBe(l.element.style.zIndex)
      }
    })
    expect(mine[1].d).toBe('none')
    expect(mine[3].d).toBe('none')
  })

  it('hands a label with a mark to the painter, farthest first, and never puts it on the page', () => {
    const { scene: s, labels, groups } = scene(5)
    groups[3].position.z = 20 // behind the camera
    s.updateMatrixWorld()
    const cam = camera()
    const html = new LabelRenderer()
    html.setSize(800, 400)
    html.render(s, cam)
    const at = labels.map((l) => (l.element.style.transform.match(/[-\d.e]+(?=px)/g) ?? []).map(Number))
    labels.forEach((l) => l.element.remove())
    const r = new LabelRenderer()
    r.setSize(800, 400)
    const mark = (l: Label): LabelMark3d => ({ obj: l, scale: 1, opacity: 1, parts: [] })
    const painted: { obj: unknown; at: number[] }[] = []
    r.render(s, cam, {
      marks: new Map([0, 1, 3, 4].map((i) => [labels[i], mark(labels[i])])),
      paint: (m, x, y) => painted.push({ obj: m.obj, at: [x, y] }),
    })
    // The third label has no mark: it alone is on the page. The fourth is behind the camera.
    expect(labels.map((l) => l.element.parentNode === r.domElement)).toEqual([false, false, true, false, false])
    expect(painted.map((p) => p.obj)).toEqual([labels[4], labels[1], labels[0]])
    expect(painted.map((p) => p.at)).toEqual([at[4], at[1], at[0]])
    // The painter off: the page has them all again, one behind the camera hidden.
    r.render(s, cam)
    expect(labels.map((l) => l.element.style.display)).toEqual(['', '', '', 'none', ''])
  })

  it('leaves another scene\'s labels alone and writes a style only when it changes', () => {
    const a = scene(2)
    const b = scene(1)
    const cam = camera()
    const r = new LabelRenderer()
    r.setSize(800, 400)
    r.render(a.scene, cam)
    expect(b.labels[0].element.parentNode).toBeNull()
    expect(a.labels[0].element.parentNode).toBe(r.domElement)
    // A second frame with nothing moved writes nothing.
    let writes = 0
    const style = a.labels[0].element.style
    const proto = Object.getPrototypeOf(style) as object
    const desc = Object.getOwnPropertyDescriptor(proto, 'transform')
    expect(desc?.set).toBeTypeOf('function')
    if (desc?.set) {
      Object.defineProperty(style, 'transform', { configurable: true, get: () => desc.get?.call(style), set: (v: string) => { writes++; desc.set?.call(style, v) } })
      r.render(a.scene, cam)
      expect(writes).toBe(0)
      a.groups[0].position.x += 1
      a.scene.updateMatrixWorld()
      r.render(a.scene, cam)
      expect(writes).toBe(1)
    }
  })
})
