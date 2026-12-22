// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * ownedTexture3d.ts — a render target handed on as its texture alone.
 *
 * three frees a render target only through the target: `texture.dispose()` on a target's texture
 * does nothing (r170 `WebGLTextures.deallocateTexture` returns, a target's texture has no
 * `__webglInit`), silently. Every map's reflection probes were kept that way after each match,
 * about 130 MB an open on Streets (2026-12-21).
 */
import type * as THREE from 'three'

/** ownedTexture: `target`'s texture, which from now on frees the target when it is disposed. */
export function ownedTexture(target: THREE.WebGLRenderTarget): THREE.Texture {
  const { texture } = target
  const gone = () => {
    texture.removeEventListener('dispose', gone)
    target.dispose()
  }
  texture.addEventListener('dispose', gone)
  return texture
}