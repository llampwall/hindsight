// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * hudWarmStage3d.ts — THE HUD MARKERS' LOOKS, DRAWN ONCE UNDER THE PRE-GAME PAGE DURING THE LOAD.
 *
 * The page draws on the GPU too: the first raster of a new kind of draw (a sprite under a color
 * matrix filter, a mask filled with an ink, a faded layer) has the GPU process build a pipeline
 * (Skia Graphite, a Dawn worker), and every draw waits behind it, WebGL included. Markers made
 * mid-film drew their first look then: the hill's waypoint at 0:22.7 (0.3 to 0.5 s) and the first
 * enemy pings at 0:32 (1.5 s), Recharge 335fae24, 2026-12-09.
 *
 * Each marker layer hands its looks over as unplaced elements (`ActionLayer3d.hudWarmSamples`, built
 * by the layer's own element code, their images decoded); `mountHudWarmStage` lays them out across a
 * view-sized size container (their `cqh` units resolve as on the HUD) under the pre-game page, which
 * is drawn just short of opaque so what is under it rasters (`.bc-over-viewer`). The stage is taken
 * down at ready, before the page lifts.
 */

/** decodeImages: every image at `urls` loaded and decoded (failures ignored), so a sample's first raster draws its bitmap. */
export async function decodeImages(urls: Iterable<string>): Promise<void> {
  await Promise.all(
    [...new Set(urls)].map(async (url) => {
      const img = new Image()
      img.src = url
      await img.decode().catch(() => undefined)
    }),
  )
}

/**
 * mountHudWarmStage puts `samples` on a fixed, view-sized stage just under the pre-game page and
 * over the viewer, each in its own cell; returns the function that takes the stage down. Nothing to
 * mount (or no document): a no-op remover.
 */
export function mountHudWarmStage(samples: readonly HTMLElement[]): () => void {
  if (samples.length === 0 || typeof document === 'undefined') return () => {}
  const stage = document.createElement('div')
  stage.dataset.it3dHudWarm = ''
  stage.setAttribute('aria-hidden', 'true')
  // Just under `.bc-over` (z-index 50) and over the viewer (its opaque canvas would cull the stage);
  // takes no input; a size container so `cqh` is the view's.
  stage.style.cssText = 'position:fixed;inset:0;z-index:49;pointer-events:none;overflow:hidden;container-type:size;'
  const columns = Math.max(1, Math.ceil(Math.sqrt(samples.length)))
  samples.forEach((sample, i) => {
    const cell = document.createElement('div')
    const x = ((i % columns) + 0.5) / columns
    const y = (Math.floor(i / columns) + 0.5) / Math.ceil(samples.length / columns)
    cell.style.cssText = `position:absolute;left:${(x * 100).toFixed(2)}%;top:${(y * 100).toFixed(2)}%;width:0;height:0;`
    cell.appendChild(sample)
    stage.appendChild(cell)
  })
  document.body.appendChild(stage)
  return () => stage.remove()
}
