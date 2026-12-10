// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * textureRelease3d.ts — RELEASING A TEXTURE FOR GOOD: its GPU copy (`dispose`) and the decoded
 * picture the page keeps for it. A GLB's images arrive as `ImageBitmap`s (three's GLTFLoader decodes
 * them with `createImageBitmap`); `Texture.dispose` frees only the GPU copy, and the bitmap's pixels
 * stay held until something closes it or every reference is gone. A map, a layer or a library that
 * is let go closes the bitmaps of its textures with this, so its pixels leave with it.
 *
 * Only the owner of every texture sharing a picture may call it: a texture's clones share its
 * `source`, and a closed bitmap draws nothing.
 */
import * as THREE from 'three'

/** releaseTexture frees `texture` on the GPU and closes the bitmap its picture is, if it is one. */
export function releaseTexture(texture: THREE.Texture): void {
  texture.dispose()
  const picture: unknown = texture.source?.data ?? texture.image
  if (typeof ImageBitmap !== 'undefined' && picture instanceof ImageBitmap) picture.close()
}
