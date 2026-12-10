// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * hdrOutputLut3d.ts — the game's HDR Output LUT (`bitm ad580ea4`, rasterizer globals `rasg 0000005c`
 * +0xa0 element 0, +0x3c), a 33^3 cube the SDR grade bake samples after the DWS grade lerp, in PQ
 * code (psLutParameters[4], Library livefire-look-audit.md section 1 row 6, CONFIRMED there): a toe
 * below about 92 nits and a shoulder to 0.752. The Reference Rendering Transform before it
 * (`fb095bd9`, psLutParameters[2]) is the identity and is not drawn.
 *
 * It is one global asset, the same on every map: the server reads it from the user's install at the
 * first request (`GET /api/display-lut/hdr-output`, RGBA float32, edge size in `X-Lut-Size`). Loaded
 * once per session; null when the install has none (the game grade then draws without the stage).
 */
import { serverUrl } from '@/lib/api/client'
import * as THREE from 'three'

import { sharedResource } from './sharedResources3d'

/** The route that serves the cube (cmd/infinite-theater-3d serve_display_lut.go). */
export const hdrOutputLutRoute = (): string => serverUrl('/api/display-lut/hdr-output')

/** The session's cube: the load in flight or done. Released with the session, the texture disposed. */
const session = sharedResource(() => ({
  load: null as Promise<THREE.Data3DTexture | null> | null,
  dispose(): void {
    const load = this.load
    this.load = null
    void load?.then((tex) => tex?.dispose())
  },
}))

/**
 * hdrOutputLutTexture builds the cube's texture from the served RGBA float32 texels (storage order:
 * R on X, G on Y, B on Z), as half floats (filterable in WebGL2 without an extension), trilinear,
 * clamped. Null when the data is not a whole n^3 RGBA cube.
 */
export function hdrOutputLutTexture(texels: Float32Array, size: number): THREE.Data3DTexture | null {
  if (!Number.isInteger(size) || size < 2 || texels.length !== size * size * size * 4) return null
  const half = new Uint16Array(texels.length)
  for (let i = 0; i < texels.length; i++) half[i] = THREE.DataUtils.toHalfFloat(texels[i])
  const tex = new THREE.Data3DTexture(half, size, size, size)
  tex.format = THREE.RGBAFormat
  tex.type = THREE.HalfFloatType
  tex.colorSpace = THREE.NoColorSpace
  tex.minFilter = THREE.LinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.ClampToEdgeWrapping
  tex.generateMipmaps = false
  tex.unpackAlignment = 1
  tex.needsUpdate = true
  return tex
}

/** loadHdrOutputLut fetches the cube once per session; a failure resolves null and the next call tries again. */
export function loadHdrOutputLut(): Promise<THREE.Data3DTexture | null> {
  const held = session()
  held.load ??= (async () => {
    let tex: THREE.Data3DTexture | null = null
    try {
      const res = await fetch(hdrOutputLutRoute())
      if (res.ok) tex = hdrOutputLutTexture(new Float32Array(await res.arrayBuffer()), Number(res.headers.get('X-Lut-Size')))
    } catch {
      tex = null
    }
    if (!tex && held.load) held.load = null
    return tex
  })()
  return held.load
}
