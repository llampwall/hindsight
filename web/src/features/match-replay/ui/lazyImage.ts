// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * lazyImage.ts — A GAME BITMAP LOADED ONCE, ON FIRST USE.
 *
 * The HUD draws a few of the game's bitmaps (served under the server base) from components that
 * outlive a render. They are not loaded when the module is: the server base is set by the host
 * page after its code is imported, and an address made at import time would miss it.
 */

/** lazyImage: a getter of the one `Image` of `url()`, created (and its load started) on first call. */
export function lazyImage(url: () => string): () => HTMLImageElement {
  let image: HTMLImageElement | null = null
  return () => {
    if (!image) {
      image = new Image()
      image.src = url()
    }
    return image
  }
}
