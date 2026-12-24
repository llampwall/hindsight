// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * slotGlyphFit.ts — where a grenade or equipment glyph draws inside its slot's icon box.
 *
 * CONFIRMED (`libtool cui 26dfe4da`): the slot's icon quad (bd9fbb75 #e6a7160c in the grenade slot,
 * 75 x 75; #746711ed in the equipment slot, 90 x 90) sets `prop_scale_to_bounds` 1 and
 * `prop_preserve_aspect_ratio` 1, and its sprite frame picks one image of the atlas (grenades
 * `a2dcd69e`, 128 x 128 images; equipment `c6b7ad41`, 100 x 100). So the WHOLE image, margins
 * included, is fitted to the box, and the glyph is only the part of it its alpha covers.
 *
 * The served glyph (`/halo_infinite/hud/<Name>.png`) is that alpha's crop, scaled to fill 96 px, so
 * fitting it to the box drew it as large as the box (Jordan's frame 181: the game's frag about 52%
 * of the slot's height, ours 74%). The set's index.json names each crop's box in its source image
 * (`crop_x`, `crop_y`, `crop_w`, `crop_h` of `source_w` x `source_h`, internal/weaponicons/hud.go),
 * and `slotGlyphFit` places the crop where the game's fitted image puts it. INFERRED: the sprite
 * frame is the atlas image of the same index (LevelUp's pins, hud.go `hudSources`).
 */

/** A crop in its source atlas image, pixels. */
export interface CropBox { sourceW: number; sourceH: number; cropX: number; cropY: number; cropW: number; cropH: number }

/**
 * One glyph's crop in its source atlas image, and the slot's alt sprite when it draws one: the
 * grenades' solid silhouette (index.json `alt`: its file beside the glyph's and its own crop in the
 * same record of bitm baf9c258, CONFIRMED `libtool cui af8a25b4`: quad #d6043e15 under the line art,
 * same frame, same 75 x 75 box). An alt is placed by `slotGlyphFit` with its own crop.
 */
export interface GlyphCrop extends CropBox { alt?: CropBox & { file: string }; index?: number; sourceTag?: string }

/** The served glyph image's drawn size and its center's offset from the box's center, in the box's units. */
export interface GlyphPlace { w: number; h: number; dx: number; dy: number }

/**
 * slotGlyphFit: where the served glyph image draws when its whole source image is fitted
 * (preserving its aspect, centered) to a `box` (width, height); null for a crop that is not usable.
 *
 * The served PNG is square (`hudIconSize`, 96): the crop scaled until its longer side fills it,
 * centered, so a tall glyph (the Frag, 71 x 114) has empty columns either side. The place is that
 * square, the crop's longer side on each axis: a place the crop's own shape had the square image
 * fitted into it a second time (CSS mask `contain`), drawing the Frag at 71/114 (62%) of its size.
 */
export function slotGlyphFit(c: CropBox, box: readonly [number, number]): GlyphPlace | null {
  if (!(c.sourceW > 0 && c.sourceH > 0 && c.cropW > 0 && c.cropH > 0)) return null
  const s = Math.min(box[0] / c.sourceW, box[1] / c.sourceH)
  const side = Math.max(c.cropW, c.cropH) * s
  return {
    w: side,
    h: side,
    dx: (c.cropX + c.cropW / 2 - c.sourceW / 2) * s,
    dy: (c.cropY + c.cropH / 2 - c.sourceH / 2) * s,
  }
}

/**
 * slotAltFit: the slot's alt sprite (its served URL in the set's folder `dir`, and its place in a
 * `box`, by its own crop); null when the glyph's slot draws none or its crop is not usable.
 */
export function slotAltFit(dir: string, c: GlyphCrop | undefined, box: readonly [number, number]): { url: string; place: GlyphPlace } | null {
  const a = c?.alt
  const place = a ? slotGlyphFit(a, box) : null
  return a && place ? { url: `${dir}${a.file}`, place } : null
}

/** The HUD set's folder in a glyph URL, and the glyph's file name. */
const HUD_FILE = /^(.*\/halo_infinite\/hud\/)([^/?#]+\.png)(?:[?#].*)?$/

/** hudGlyphFile: the HUD set's folder URL and file name of a served glyph URL; null for any other URL. */
export function hudGlyphFile(url: string): { dir: string; file: string } | null {
  const m = HUD_FILE.exec(url)
  return m ? { dir: m[1], file: m[2] } : null
}

/** cropBoxOf: an index record's crop box; null when any field is missing (a set built before it). */
function cropBoxOf(e: Record<string, unknown> | null | undefined): CropBox | null {
  const n = (k: string) => (typeof e?.[k] === 'number' ? (e[k] as number) : NaN)
  const c: CropBox = { sourceW: n('source_w'), sourceH: n('source_h'), cropX: n('crop_x'), cropY: n('crop_y'), cropW: n('crop_w'), cropH: n('crop_h') }
  return Object.values(c).every((v) => Number.isFinite(v)) ? c : null
}

/**
 * parseHudIndex: the crops index.json names, by file; entries without a crop (a set built before it)
 * are left out. An entry's `alt` (file and crop) rides along when it is whole; a set built before the
 * alt sprites carries none, and its slots draw no silhouette.
 */
export function parseHudIndex(json: unknown): Map<string, GlyphCrop> {
  const out = new Map<string, GlyphCrop>()
  if (!Array.isArray(json)) return out
  for (const e of json as Record<string, unknown>[]) {
    const c = cropBoxOf(e)
    if (typeof e?.file !== 'string' || !c) continue
    const a = e.alt as Record<string, unknown> | undefined
    const altBox = a && typeof a === 'object' ? cropBoxOf(a) : null
    const g: GlyphCrop = altBox && typeof a?.file === 'string' ? { ...c, alt: { ...altBox, file: a.file } } : c
    // The atlas record the glyph was cut from (hud.go `hudSources`: `index` in `source_tag`).
    if (typeof e.index === 'number' && typeof e.source_tag === 'string') { g.index = e.index; g.sourceTag = e.source_tag }
    out.set(e.file, g)
  }
  return out
}

/**
 * hudGlyphFrame: the atlas frame a served glyph URL was cut from, when the HUD set's index names
 * it in `atlas` (the equipment atlas c6b7ad41 for an equipment glyph); null otherwise.
 */
export function hudGlyphFrame(crops: ReadonlyMap<string, GlyphCrop>, url: string | null | undefined, atlas: string): number | null {
  const f = url ? hudGlyphFile(url) : null
  const c = f ? crops.get(f.file) : undefined
  return c && c.sourceTag === atlas && typeof c.index === 'number' ? c.index : null
}

const loads = new Map<string, Promise<Map<string, GlyphCrop>>>()

/** hudGlyphCrops: the crops of the HUD set at `dir` (its index.json), fetched once; empty when unreadable. */
export function hudGlyphCrops(dir: string): Promise<Map<string, GlyphCrop>> {
  let p = loads.get(dir)
  if (!p) {
    p = typeof fetch === 'function'
      ? fetch(`${dir}index.json`).then((r) => (r.ok ? r.json() : null)).then(parseHudIndex, () => new Map<string, GlyphCrop>())
      : Promise.resolve(new Map<string, GlyphCrop>())
    loads.set(dir, p)
  }
  return p
}
