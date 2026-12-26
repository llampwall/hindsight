// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'

interface Dot {
  halo: THREE.Mesh
  disc: THREE.Mesh
  wedge: THREE.Mesh
  material: THREE.MeshBasicMaterial
}

/**
 * The corner map has an identity camera and every marker has the same depth. Three draws by
 * renderOrder then object id: all halos, then each player's disc and wedge in creation order.
 * One instance per shape keeps that order even when translucent markers overlap. The circle's
 * triangle fan (1,2,0), (2,3,0), ... becomes a wedge by collapsing all but its first triangle.
 */
export function minimapDots(disc: THREE.CircleGeometry, wedge: THREE.BufferGeometry, players = 32) {
  const max = players * 3
  const geometry = disc.clone()
  const count = geometry.attributes.position.count
  const point = new THREE.BufferAttribute(new Float32Array(count * 3), 3)
  for (let i = 0; i < count; i++) point.copyAt(i, wedge.attributes.position as THREE.BufferAttribute, i === 0 ? 2 : i === 1 ? 0 : 1)
  const colors = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage)
  const shapes = new THREE.InstancedBufferAttribute(new Float32Array(max), 1).setUsage(THREE.DynamicDrawUsage)
  geometry.setAttribute('wedgePosition', point)
  geometry.setAttribute('color', colors)
  geometry.setAttribute('isWedge', shapes)
  const material = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthTest: false, depthWrite: false })
  material.onBeforeCompile = shader => {
    shader.vertexShader = 'attribute vec3 wedgePosition; attribute float isWedge;\n' +
      shader.vertexShader.replace('#include <begin_vertex>', 'vec3 transformed = isWedge > 0.5 ? wedgePosition : position;')
  }
  const mesh = new THREE.InstancedMesh(geometry, material, max)
  mesh.name = 'minimap-dots'
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  mesh.frustumCulled = false
  mesh.visible = false
  mesh.count = 0
  const place = (shape: THREE.Mesh, which: number) => {
    const m = shape.material as THREE.MeshBasicMaterial
    const i = mesh.count++
    shape.updateMatrix()
    mesh.setMatrixAt(i, shape.matrix)
    colors.setXYZW(i, m.color.r, m.color.g, m.color.b, m.opacity)
    shapes.setX(i, which)
    shape.visible = false
  }
  return {
    mesh,
    /** placeDots has just set visibility for this frame. On overflow leave all of it as given. */
    update(dots: ReadonlyMap<string, Dot>, on: boolean) {
      mesh.visible = false
      mesh.count = 0
      if (!on || dots.size > players) return
      for (const dot of dots.values()) if (dot.halo.visible) place(dot.halo, 0)
      for (const dot of dots.values()) {
        if (dot.disc.visible) place(dot.disc, 0)
        if (dot.wedge.visible) place(dot.wedge, 1)
      }
      if (!mesh.count) return
      mesh.instanceMatrix.needsUpdate = colors.needsUpdate = shapes.needsUpdate = true
      mesh.visible = true
    },
    dispose() {
      mesh.dispose()
      material.dispose()
      geometry.dispose()
    },
  }
}
