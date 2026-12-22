// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * drawCameraHost.ts — THE DRAW THREAD'S CAMERA, lent to the page (`CameraScriptHost`).
 *
 * What the film and the last drawn frame can answer is answered here at once: the camera, a point on
 * the picture, a player's life and feet. What needs the map or the drawn bodies (a clear sight, a
 * shot's flight, a weapon in a hand, a script's path) is asked of the scene and waited for (`answered`).
 */
import * as THREE from 'three'

import { frameToMs } from '@/lib/replay/replayLogic'
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'

import type { LookProbe, LookScreenPoint } from '../cameraLook3d'
import type { SceneObject, ScriptVec3 } from '../cameraScript3d'
import type { BlockedMove } from '../../camera-script/pathCheck'
import type { CameraScriptHost, EventShot } from '../cameraScriptStore'
import { buildTracks3d, toThree, type Tracks3d } from '../tracks3d'
import type { DrawnFrame } from './protocol'

/** What the host needs of the draw thread's page end (`DrawClient`). */
export interface DrawnScene {
  readonly frame: DrawnFrame | null
  readonly canvas: { clientWidth: number; clientHeight: number }
  /** A question waited for: throws `NotYet` until it is answered. */
  ask<T>(method: string, ...args: unknown[]): T
  /** The same, asked anew each time. */
  askOnce<T>(method: string, ...args: unknown[]): T
  call<T = unknown>(method: string, ...args: unknown[]): Promise<T>
  /** An order: the picture changes, so earlier answers no longer hold. */
  tell(method: string, ...args: unknown[]): void
}

/** projectDrawn: GAME points on the picture a frame drew (`ReplayScene3d.lookProject`'s answer). */
export function projectDrawn(frame: DrawnFrame, points: readonly ScriptVec3[], width: number, height: number): { points: LookScreenPoint[]; width: number; height: number; vfov: number; aspect: number } {
  const camera = new THREE.Matrix4().fromArray(frame.camera, 0).invert()
  const projection = new THREE.Matrix4().fromArray(frame.camera, 16)
  const v = new THREE.Vector3()
  return {
    points: points.map((p) => {
      v.set(...toThree(p[0], p[1], p[2])).applyMatrix4(camera).applyMatrix4(projection)
      return {
        x: ((v.x + 1) / 2) * width, y: ((1 - v.y) / 2) * height,
        inFrustum: v.z >= -1 && v.z <= 1 && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1,
      }
    }),
    width, height, vfov: frame.fov, aspect: projection.elements[5]! / projection.elements[0]!,
  }
}

const game = (p: ArrayLike<number>, at = 0): ScriptVec3 => [p[at]!, -p[at + 2]!, p[at + 1]!]

/** drawCameraHost lends `scene`'s camera. The players' lives are read from the film at the first ask. */
export function drawCameraHost(scene: DrawnScene, doc: ReplayDocumentReady): CameraScriptHost {
  let built: Tracks3d | null = null
  const tracks = () => (built ??= buildTracks3d(doc))
  let lens: number | null = null
  const drop = () => scene.frame?.feetDrop ?? 0
  return {
    setScript: (script) => scene.tell('setCameraScript', script),
    setScriptTime: (sMs) => scene.tell('setCameraScriptTime', sMs),
    capture: () => {
      const f = scene.frame
      if (!f) return { position: [0, 0, 0], target: [0, 0, 0], verticalFov: 78 }
      return { position: game(f.camera, 12), target: game(f.target), verticalFov: f.fov }
    },
    subjectAt: (xuid, frame) => {
      const t = tracks()
      const s = t.sample(xuid, frame) ?? t.lastLifeBefore(xuid, frame) ?? t.firstLifeAfter(xuid, frame)
      return s ? { x: s.x, y: s.y, z: s.z - drop(), h: s.h } : null
    },
    lifeAt: (xuid, frame) => {
      const life = tracks().lifeAt(xuid, frame)
      if (life.alive || !life.deathPos) return life
      const [x, y, z] = life.deathPos
      return { ...life, deathPos: [x, y, z - drop()] }
    },
    players: () => tracks().players.map((p) => p.xuid),
    withSightCast: () => null,
    checkPath: (script) => scene.call<(BlockedMove | null)[] | null>('checkPath', script),
    eventShot: () => scene.askOnce<EventShot | null>('eventShot'),
    frameEvent: (x, y, z, event) => scene.tell('frameEvent', x, y, z, event),
    setFreePose: (pos, target) => scene.tell('setFreePose', pos, target),
    lookProbe: (cam, target, points, vfovDeg, above) => scene.ask<LookProbe>('lookProbe', cam, target, points, vfovDeg, above),
    cutAbove: (z) => scene.tell('cutAbove', z),
    lookProject: (points) => scene.frame
      ? projectDrawn(scene.frame, points, scene.canvas.clientWidth, scene.canvas.clientHeight)
      : { points: [], width: 0, height: 0, vfov: 78, aspect: 16 / 9 },
    lookShot: (index) => scene.ask<{ from: ScriptVec3; to: ScriptVec3 } | null>('lookShot', index),
    setLens: (deg) => {
      lens = deg
      scene.tell('setLens', deg)
      return deg ?? scene.frame?.fov ?? 78
    },
    lens: () => lens,
    lookObject: (object: SceneObject) => scene.ask<ScriptVec3 | null>('lookObject', object),
    lookWeapon: (xuid) => scene.ask<ScriptVec3[] | null>('lookWeapon', xuid),
    frameMs: frameToMs(1, doc),
  }
}
