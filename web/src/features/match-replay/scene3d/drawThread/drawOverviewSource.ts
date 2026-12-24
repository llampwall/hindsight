// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/** drawOverviewSource.ts — the draw thread's map image and players for the control window's overview (`overviewSource`). */
import type { OverviewImage, OverviewPlayer, OverviewSource } from '../../ui/overviewSource'
import type { DrawnFrame } from './protocol'

export interface OverviewScene {
  readonly frame: DrawnFrame | null
  call<T = unknown>(method: string, ...args: unknown[]): Promise<T>
}

/** The image and the players last answered, asked for again as they are read; nothing crosses while nobody reads. */
export function drawOverviewSource(scene: OverviewScene): OverviewSource {
  let image: OverviewImage | null = null
  let players: readonly OverviewPlayer[] = []
  let asked: DrawnFrame | null = null
  let readingImage = false
  return {
    get overviewVersion() {
      const now = scene.frame?.overview ?? -1
      if (now !== (image?.version ?? -1) && now >= 0 && !readingImage) {
        readingImage = true
        void scene.call<OverviewImage | null>('overviewImage').then((v) => { image = v }, () => undefined).finally(() => { readingImage = false })
      }
      return image?.version ?? -1
    },
    overviewImage: () => image,
    overviewPlayers: () => {
      if (scene.frame !== asked) {
        asked = scene.frame
        void scene.call<OverviewPlayer[]>('overviewPlayers').then((v) => { players = v }, () => undefined)
      }
      return players
    },
  }
}
