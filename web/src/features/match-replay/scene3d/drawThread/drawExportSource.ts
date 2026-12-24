// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * drawExportSource.ts — THE DRAW THREAD'S SCENE, lent to the video export (`Replay3DExportSource`).
 *
 * The export asks for a frame and reads it at once. Here the question goes to the draw thread and
 * throws `NotYet` until the frame is back with everything read of it (`ExportedFrame`), so the same
 * composing step runs again and finds it (`answered`, in `renderComplete`).
 */
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'

import type { Replay3DExportSource } from '../../export/replay3dExportStore'
import type { SoundListener } from '../../sound/soundSpatial'
import { buildTracks3d } from '../tracks3d'
import { enemiesOf } from './actionInputsWire'
import { AnswerMemory, NotYet } from './answered'
import type { ExportedFrame, ExportFrameWire, SceneOrder } from './exportWire'

/** What the source needs of the draw thread's page end (`DrawClient`). */
export interface ExportScene {
  call<T = unknown>(method: string, ...args: unknown[]): Promise<T>
  ask<T>(method: string, ...args: unknown[]): T
  tell(method: string, ...args: unknown[]): void
  /** The orders `run` gives the scene, kept instead of sent. */
  record(run: () => void): SceneOrder[]
  /** Counts the orders sent: a frame asked again after one is another picture. */
  readonly orders: number
}

export function drawExportSource(scene: ExportScene, doc: ReplayDocumentReady): Replay3DExportSource {
  const own = new AnswerMemory((method, args) => scene.call(method, ...args))
  let players: { xuid: string; name: string }[] | null = null
  let last: { key: string; frame: ExportedFrame } | null = null
  let failed: { key: string; error: Error } | null = null
  let asking: { key: string; answer: Promise<void> } | null = null
  let again = 0
  const drop = () => {
    last?.frame.image.close()
    last = failed = asking = null
  }
  const orders = (before?: () => void) => before ? scene.record(before) : []
  return {
    get players() { return (players ??= buildTracks3d(doc).players.map((p) => ({ xuid: p.xuid, name: p.name }))) },
    beginExport: (setup) => { own.forget(); drop(); scene.tell('beginExport', setup) },
    exportPicture: (picture) => scene.tell('exportPicture', picture),
    exportAids: (clean, scriptAids) => scene.tell('exportAids', clean, scriptAids),
    exportFrame: (frame, subframes) => {
      const wire: ExportFrameWire = { frame, subframes: subframes?.map((s) => ({ frame: s.frame, render: s.render, center: s.center, before: orders(s.before) })) ?? null }
      const key = `${scene.orders}|${again}|${JSON.stringify(wire)}`
      if (last?.key === key) return last.frame.image as unknown as HTMLCanvasElement
      if (failed?.key === key) throw failed.error
      if (asking?.key !== key) {
        const answer = scene.call<ExportedFrame>('exportFrame', wire).then(
          (f) => {
            if (asking?.key !== key) { f.image.close(); return }
            last?.frame.image.close()
            last = { key, frame: f }
          },
          (e: unknown) => { failed = { key, error: e instanceof Error ? e : new Error(String(e)) } },
        )
        asking = { key, answer }
      }
      throw new NotYet(asking.answer)
    },
    exportTags: () => last?.frame.tags ?? [],
    exportNavMarks: () => last?.frame.marks ?? [],
    exportNavMarkFiles: () => own.ask<string[]>('exportNavMarkFiles'),
    exportPendingLoads: () => {
      if (!last?.frame.pending) return null
      // The frame is asked for again once the wait is over.
      return scene.call<boolean>('exportWait').finally(() => { again++ })
    },
    endExport: () => { drop(); scene.tell('endExport') },
    redReticle: (frame, allegiance, held) => scene.ask<boolean>('redReticle', frame, held, enemiesOf(doc, allegiance)),
    exportCamera: () => last!.frame.camera!,
    exportExposure: () => last?.frame.exposure ?? null,
    exportListeners: (steps) => own.ask<SoundListener[]>('exportListeners', steps.map((s) => ({ frame: s.frame, before: orders(s.before) }))),
  }
}
