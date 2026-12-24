// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * weaponCornerWarm.ts — the record's weapon corner (`WeaponCorner3d`) made ready during the load:
 * every image it can draw for the match's own weapons, grenades and equipment decoded, and each
 * layer painted once off screen through the warp, so the first real paint decodes nothing.
 *
 * What it enumerates: every weapon the film names (`doc.weaponLabels`, its UI sprite from the built
 * `hudline-NN` icon, `iconIndexFromUrl`) held and stowed, every grenade frame (`GRENADE_SPRITE_FRAMES`)
 * and every equipment the film names (`doc.abilityLabels`, its frame from the HUD set's index,
 * `hudGlyphFrame`); for each, `cornerArtNeeded` names the image keys (digit sheets included). No new
 * WebGL program: `paintWeaponCorner` warps with the HUD warp program `warmSightScreens` warms.
 */
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'
import { iconIndexFromUrl } from '../model/damageTypeGlyph'
import { servedHudWarp } from '../model/hudWarp'
import { servedCornerLayout } from '../model/reticleScreens'
import { hudGlyphCrops, hudGlyphFile, hudGlyphFrame } from '../model/slotGlyphFit'
import type { CornerLayout } from '../model/weaponCornerLayout'
import { cornerArtNeeded, cornerBound, EQUIPMENT_SPRITE_BITMAP, GRENADE_SPRITE_FRAMES, type WeaponCornerState } from '../model/weaponCornerState'
import { ensureReticleImages, reticleImage } from './reticleImages'
import { CORNER_ART } from './WeaponCorner3d'
import { paintWeaponCorner } from './weaponCornerPaint'

/** One warm state: `sprite` held and stowed (B stowed), a grenade and an equipment frame. */
export function cornerWarmState(sprite: number | null, grenade: number | null, equipment: number | null): WeaponCornerState {
  const s: Omit<WeaponCornerState, 'bound'> = {
    held: { sprite }, stowed: { sprite }, slot: 'a+b', ammo: { magazine: '15', reserve: '45' }, padding: 2,
    slots: { grenade: { filled: grenade !== null, sprite: grenade, count: grenade !== null ? 2 : null }, equipment: { filled: equipment !== null, sprite: equipment, count: equipment !== null ? 1 : null } },
    nameTag: null, hudOpacity: 100,
  }
  return { ...s, bound: cornerBound(s) }
}

/** cornerWarmStates: the states that between them draw every image the match's items can show. */
export function cornerWarmStates(sprites: readonly (number | null)[], equipment: readonly number[]): WeaponCornerState[] {
  const grenades = Object.values(GRENADE_SPRITE_FRAMES)
  const ws = sprites.length > 0 ? sprites : [null]
  const n = Math.max(ws.length, grenades.length, equipment.length)
  const out: WeaponCornerState[] = []
  for (let i = 0; i < n; i++) out.push(cornerWarmState(ws[i % ws.length], grenades[i % grenades.length], equipment.length > 0 ? equipment[i % equipment.length] : null))
  return out
}

/** cornerWarmKeys: every image key the states can draw. */
export function cornerWarmKeys(layout: CornerLayout, states: readonly WeaponCornerState[]): string[] {
  const keys = new Set<string>()
  for (const s of states) for (const k of cornerArtNeeded(layout, s)) keys.add(k)
  return [...keys].sort()
}

/**
 * warmWeaponCorner: decode every image the match's corner can draw and paint each warm state's
 * layers once into an off-screen canvas the size of the view (`width` x `height` CSS px at `dpr`);
 * resolves with the number of images decoded. Never rejects; nothing without a served record.
 */
export async function warmWeaponCorner(doc: Pick<ReplayDocumentReady, 'weaponLabels' | 'abilityLabels'>, width: number, height: number, dpr: number): Promise<number> {
  try {
    await ensureReticleImages()
    const layout = servedCornerLayout()
    if (!layout || typeof document === 'undefined' || width <= 0 || height <= 0) return 0
    const sprites = [...new Set(Object.values(doc.weaponLabels ?? {}).map((l) => iconIndexFromUrl(l?.img)).filter((v): v is number => v !== null))]
    const abilityUrls = Object.values(doc.abilityLabels ?? {}).map((l) => l?.img).filter((u): u is string => !!u && !!hudGlyphFile(u))
    const dir = abilityUrls.length > 0 ? hudGlyphFile(abilityUrls[0])?.dir : undefined
    const crops = dir ? await hudGlyphCrops(dir) : null
    const equipment = crops ? [...new Set(abilityUrls.map((u) => hudGlyphFrame(crops, u, EQUIPMENT_SPRITE_BITMAP)).filter((v): v is number => v !== null))] : []
    const states = cornerWarmStates(sprites, equipment)
    const keys = cornerWarmKeys(layout, states)
    await Promise.all(keys.map((k) => reticleImage(k)?.decode().catch(() => undefined)))
    const warp = servedHudWarp(layout.warp, width, height)
    if (warp) {
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
      const ctx = canvas.getContext('2d')
      if (ctx) {
        for (const s of states) paintWeaponCorner(ctx, layout, s, CORNER_ART, warp, width, height, dpr, { layers: ['static'] })
        if (states[0]) paintWeaponCorner(ctx, layout, states[0], CORNER_ART, warp, width, height, dpr, { layers: ['live'] })
        if (typeof createImageBitmap === 'function') (await createImageBitmap(canvas)).close()
      }
      canvas.width = canvas.height = 0
    }
    return keys.length
  } catch {
    return 0
  }
}
