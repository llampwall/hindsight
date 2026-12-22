// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/** exportWire.ts — one exported video frame between the page's export and the draw thread's scene. Types and the draw thread's half. */
import type { ExportCamera3d, ExportExposure3d, ExportNavMark3d, ExportTag3d } from '../../export/replay3dExportStore'
import type { SoundListener } from '../../sound/soundSpatial'
import type { ReplayScene3d } from '../replayScene3d'

/** A scene method and its arguments, run before a pose (a camera script's time). */
export type SceneOrder = [method: string, args: unknown[]]

export interface SubframeWire { frame: number; render: boolean; center: boolean; before: SceneOrder[] }
export interface ExportFrameWire { frame: number; subframes: SubframeWire[] | null }

/** The frame drawn, with everything the export reads of it. */
export interface ExportedFrame {
  image: ImageBitmap
  tags: ExportTag3d[]
  marks: ExportNavMark3d[]
  camera: ExportCamera3d | null
  exposure: ExportExposure3d | null
  /** Something the frame shows is still loading: `exportWait`, then the frame again. */
  pending: boolean
}

const play = (scene: ReplayScene3d, orders: readonly SceneOrder[]) => {
  for (const [method, args] of orders) (scene as unknown as Record<string, (...a: unknown[]) => unknown>)[method]!(...args)
}
const before = (scene: ReplayScene3d, orders: readonly SceneOrder[]) => orders.length > 0 ? { before: () => play(scene, orders) } : {}

/** What the last exported frame still waits for. */
let waiting: Promise<boolean> | null = null

export async function exportFrame(scene: ReplayScene3d, wire: ExportFrameWire): Promise<ExportedFrame> {
  const image = scene.exportFrame(wire.frame, wire.subframes?.map((s) => ({ frame: s.frame, render: s.render, center: s.center, ...before(scene, s.before) })))
  // Read in the frame's own task: the next frame may be posed while the copy is made.
  const tags = [...scene.exportTags()]
  const marks = [...scene.exportNavMarks()]
  const camera = scene.exportCamera() ?? null
  const exposure = scene.exportExposure() ?? null
  waiting = scene.exportPendingLoads()
  return { tags, marks, camera, exposure, pending: waiting !== null, image: await createImageBitmap(image) }
}

/** exportWait: what the last frame waits for has settled; true when it gave up. */
export function exportWait(): Promise<boolean> {
  return waiting ?? Promise.resolve(false)
}

export function exportListeners(scene: ReplayScene3d, steps: readonly { frame: number; before: SceneOrder[] }[]): SoundListener[] {
  return scene.exportListeners(steps.map((s) => ({ frame: s.frame, ...before(scene, s.before) })))
}
