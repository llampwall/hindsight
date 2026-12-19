// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from 'three-mesh-bvh'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree
THREE.Mesh.prototype.raycast = acceleratedRaycast

// The bakery's pose reader reads the film; the gate does not, so it stands in empty.
vi.mock('./motion3d', () => ({ Motion3d: class {} }))

import { spartanSkeleton } from '../test/spartanSkeleton'
import type { ActionContext } from './actionScene3d'
import { RagdollBakery } from './ragdollBakery3d'
import { WorkerBaker, type WorkerInMessage, type WorkerOutMessage } from './ragdollWorkerBaker3d'

/** A flat floor at height `y`, its own geometry (and so its own arrays and tree). */
function floorMesh(y = 0): THREE.Mesh {
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute([-5, y, -5, 5, y, 5, 5, y, -5, -5, y, 5], 3))
  geo.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 0, 3, 1]), 1))
  const m = new THREE.Mesh(geo)
  m.updateMatrixWorld(true)
  return m
}

/** A worker that runs the real `WorkerBaker` in this thread, answering on a later task like a real one. */
function fakeWorker(): { worker: Worker; received: WorkerInMessage[] } {
  const received: WorkerInMessage[] = []
  const worker = { onmessage: null, onerror: null, onmessageerror: null, terminate() {} } as unknown as Worker
  const baker = new WorkerBaker((msg: WorkerOutMessage) => {
    setTimeout(() => worker.onmessage?.({ data: msg } as MessageEvent), 0)
  })
  worker.postMessage = ((msg: WorkerInMessage) => {
    received.push(msg)
    baker.onMessage(structuredClone(msg))
  }) as Worker['postMessage']
  return { worker, received }
}

function ctxOf(surfaces: THREE.Object3D[]): ActionContext {
  const source = spartanSkeleton()
  return {
    doc: {},
    inputs: () => ({ locale: 'en', framesPerSecond: 30 }),
    spartanModel: () => source,
    ground: { version: 0, surfaces: () => surfaces },
  } as unknown as ActionContext
}

describe('RagdollBakery gate', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('opens once the worker confirms the whole world, sending many messages per slice', async () => {
    const floors = Array.from({ length: 40 }, (_, i) => floorMesh(i * 0.01))
    const { worker, received } = fakeWorker()
    const bakery = new RagdollBakery(ctxOf(floors), () => worker)
    bakery.setDeaths([])
    bakery.pump(0, 1, performance.now() + 3)
    expect(bakery.queueState().surfaces).toBe(40)
    // 40 arrays of positions, 40 of indices, 40 trees, 40 meshes: 160 messages.
    await vi.runAllTimersAsync()
    expect(received.filter((m) => m.type === 'worldMesh')).toHaveLength(40)
    expect(window.__it3dRagdoll?.worldReady).toBe(true)
    expect(window.__it3dRagdoll?.worldSent).toBe(160)
    expect(window.__it3dRagdoll?.worldTotal).toBe(160)
    expect(bakery.queueState().gate).toBe('empty')
    bakery.dispose()
  })

  it('does not hold the bakes on a world with no surface (the worker would never confirm it)', async () => {
    const { worker, received } = fakeWorker()
    const bakery = new RagdollBakery(ctxOf([]), () => worker)
    bakery.setDeaths([])
    bakery.pump(0, 1, performance.now() + 3)
    await vi.runAllTimersAsync()
    expect(received).toHaveLength(0)
    expect(bakery.queueState().gate).toBe('empty')
    bakery.dispose()
  })

  it('reads the gate as worldSending until the confirmation arrives', () => {
    const { worker } = fakeWorker()
    const bakery = new RagdollBakery(ctxOf([floorMesh()]), () => worker)
    bakery.setDeaths([])
    bakery.pump(0, 1, performance.now() + 3)
    // Every message posted in the first slice, but the confirmation is answered on a later task.
    expect(bakery.queueState().gate).toBe('worldSending')
    bakery.dispose()
  })

  it('names the worker error and bakes on the main thread after it', () => {
    const { worker } = fakeWorker()
    const bakery = new RagdollBakery(ctxOf([floorMesh()]), () => worker)
    bakery.setDeaths([])
    bakery.pump(0, 1, performance.now() + 3)
    worker.onerror?.({ message: 'boom' } as ErrorEvent)
    expect(window.__it3dRagdoll?.workerError).toBe('error: boom')
    expect(window.__it3dRagdoll?.worker).toBe(false)
    expect(bakery.queueState().gate).toBe('empty')
    bakery.dispose()
  })

  it('answers the debug hook with the counters, the queue and the deaths', async () => {
    const { worker } = fakeWorker()
    const bakery = new RagdollBakery(ctxOf([floorMesh()]), () => worker)
    bakery.setDeaths([])
    bakery.pump(0, 1, performance.now() + 3)
    await vi.runAllTimersAsync()
    const r = window.__it3dCorpseDebug?.()
    expect(r?.ragdoll?.worldReady).toBe(true)
    expect(r?.queue).toMatchObject({ gate: 'empty', queued: 0, head: null })
    expect(r?.deaths).toEqual([])
    bakery.dispose()
  })
})
