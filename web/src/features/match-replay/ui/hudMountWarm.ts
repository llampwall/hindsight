// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * hudMountWarm.ts — THE IN-PLAY HUD, MOUNTED DURING THE LOAD AND KEPT MOUNTED THROUGH READY.
 *
 * The HUD (`ReplayHud3d`) used to mount at ready, so every canvas it owns (reticle and its light,
 * damage ring, shield bar, slot backdrop, wires, scope) was built and first painted in play, each
 * first paint holding the view 0.4 to 1.5 s while the GPU process built its raster pipelines. The
 * view now mounts it once, from the warm-up on, in its real slot under the pre-game page (drawn just
 * short of opaque, so what is under it rasters), and it stays mounted at ready: nothing is rebuilt.
 *
 * While the load runs, the HUD must not act on anything else. `guardHudScene` hands it a scene whose
 * `hudLight` and `hudLightSurface` are held (the latest call per slot kept) and replayed at ready, so
 * no HUD light reaches the 3D scene during the load. The HUD itself plays no sound, writes no
 * preference or storage, and never seeks the film or changes the follow; it only reads the film
 * frame, which during the load is `hudWarmFrame` (the follow's first living frame) and never moves it.
 *
 * `warmHudMount` paints, inside the load's `hud-mount-warm` step, the states the mounted HUD's opening
 * frame does not show: the hip reticle's hit tick, kill marker, sprint and bloom, its enemy ink tint
 * for every reticle the film carries, the damage ring at one step, and every scope (`warmSightScreens`).
 */
import type { RefObject } from 'react'
import { resolveToken } from '@/lib/accessibility/resolveToken'
import { trackWindow } from '@/lib/replay/replayLogic'
import type { ReplayDocumentReady, ReplayTrackReady } from '@/lib/replay/replayNormalize'
import { gameReticleAt, gameReticleScale, inkArgb } from '../model/aimHud'
import type { DamageArc } from '../model/damageArcs'
import { paintReticleScreen } from '../model/reticleScreens'
import { ensureReticleImages, reticleImage } from './reticleImages'
import { DAMAGE_ARC_URL, paintDamageArcs } from './damageArcPaint'
import { warmSightScreens } from './hudWarm'
import { weaponCornerV2On } from './WeaponCorner3d'
import { warmWeaponCorner } from './weaponCornerWarm'
import { ensurePingGlyph } from '../model/pingFeedLine'
import { decodeImages } from '../scene3d/hudWarmStage3d'

/** The scene methods the guard holds during the load: the HUD's light into the 3D scene. */
export const HELD_SCENE_CALLS = ['hudLight', 'hudLightSurface'] as const

/** The part of the scene the guard needs: the held calls, keyed by their first argument (the slot). */
type HudLightScene = { [K in (typeof HELD_SCENE_CALLS)[number]]?: (slot: string, ...rest: never[]) => unknown }

export interface HudSceneGuard<S extends object> {
  /** The ref the HUD reads: the same scene object, its HUD light held while the load runs. */
  readonly ref: RefObject<S | null>
  /** Whether the HUD light is still held. */
  readonly holding: () => boolean
  /** Ends the hold and replays the latest held call of each slot on the real scene. */
  readonly release: () => void
}

/**
 * guardHudScene wraps `sceneRef` for the HUD: while held, `hudLight(slot, ...)` and
 * `hudLightSurface(slot, ...)` do nothing but record their latest arguments per slot; `release`
 * replays those on the scene of that moment and lets every later call through. The wrapper is one
 * object per scene (the HUD's paint effects key on the scene's identity, so ready reruns nothing).
 */
export function guardHudScene<S extends object>(sceneRef: RefObject<S | null>, held = true): HudSceneGuard<S> {
  let holding = held
  const pending = new Map<string, { call: (typeof HELD_SCENE_CALLS)[number]; args: unknown[] }>()
  const wrapped = new WeakMap<S, S>()
  const wrap = (scene: S): S => {
    let proxy = wrapped.get(scene)
    if (proxy) return proxy
    proxy = new Proxy(scene, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target) as unknown
        if (typeof value !== 'function') return value
        const call = HELD_SCENE_CALLS.find((name) => name === prop)
        if (call) {
          return (...args: unknown[]) => {
            if (!holding) return (value as (...a: unknown[]) => unknown).apply(target, args)
            pending.set(`${call}|${String(args[0])}`, { call, args })
            return undefined
          }
        }
        return (value as (...a: unknown[]) => unknown).bind(target)
      },
    })
    wrapped.set(scene, proxy)
    return proxy
  }
  const ref = {
    get current(): S | null {
      const scene = sceneRef.current
      return scene ? wrap(scene) : null
    },
  } as RefObject<S | null>
  return {
    ref,
    holding: () => holding,
    release: () => {
      if (!holding) return
      holding = false
      const scene = sceneRef.current as (S & HudLightScene) | null
      for (const { call, args } of pending.values()) {
        const fn = scene?.[call] as ((...a: unknown[]) => unknown) | undefined
        fn?.apply(scene, args)
      }
      pending.clear()
    },
  }
}

/**
 * hudWarmFrame: the frame the HUD reads while the load runs: `frame` when the follow is alive there,
 * else the start of his next life, else of his first; `frame` without lives. A read only: the film's
 * own frame never moves.
 */
export function hudWarmFrame(lives: readonly ReplayTrackReady[] | undefined, frame: number): number {
  if (!lives || lives.length === 0) return frame
  const windows = lives.map(trackWindow).sort((a, b) => a.start - b.start)
  if (windows.some((w) => frame >= w.start && frame <= w.end)) return frame
  return (windows.find((w) => w.start > frame) ?? windows[0]).start
}

/** The enemy ink the red reticle paints with (`ReplayHud3d`'s `team-enemy` token). */
export type HudInk = ReturnType<typeof inkArgb>

/** The damage ring's one warm step: one arc per quarter, mid-reveal, mid-pulse. */
export const WARM_ARCS: readonly DamageArc[] = [0, 90, 180, 270].map((bearingDeg, by) => ({ bearingDeg, ageMs: 200, by, meter: 0.6, pulseMs: 100 }))

export interface HudMountWarmInput {
  /** The weapon families the film carries (`doc.weaponLabels`' keys): their reticles and scopes. */
  readonly keys: Iterable<string>
  /** The view's box, in device pixels. */
  readonly width: number
  readonly height: number
  /** The enemy ink (`team-enemy`), or null when the token is not served. */
  readonly enemyInk: HudInk | null
  /** The game's damage-arc bitmap, or null while it loads (the ring is then not warmed). */
  readonly arcImage: HTMLImageElement | ImageBitmap | null
}

/**
 * warmHudMount paints each warm state once into view-sized canvases (with the reticle's light
 * layer) and hands them to the GPU; resolves with the number of paints. Reads nothing from the
 * scene and writes nothing outside its own canvases.
 */
export async function warmHudMount(input: HudMountWarmInput): Promise<number> {
  const { width, height } = input
  const keys = [...new Set(input.keys)]
  await ensureReticleImages()
  if (typeof document === 'undefined' || width <= 0 || height <= 0) return 0
  const canvas = document.createElement('canvas')
  const light = document.createElement('canvas')
  canvas.width = light.width = width
  canvas.height = light.height = height
  const ctx = canvas.getContext('2d')
  const lightCtx = light.getContext('2d')
  if (!ctx || !lightCtx) return 0
  let painted = 0
  const k = gameReticleScale(height)
  // The hip reticle's states: at rest, hit tick (each kind), kill marker, sprint on and off, bloom, the
  // alternate mode on and off, half charged, fully charged (a weapon without the state draws its rest again);
  // each also in the enemy ink, which builds its tinted bitmaps now (`tintedImage`, a readback).
  const inks = input.enemyInk ? [undefined, input.enemyInk] : [undefined]
  for (const key of keys.length > 0 ? keys : [undefined as string | undefined]) {
    for (const tint of inks) {
      const states: Parameters<typeof gameReticleAt>[] = [
        [key, null, null, tint],
        [key, { ageMs: 50, kind: 'other' }, null, tint],
        [key, { ageMs: 50, kind: 'headshot' }, null, tint],
        [key, null, { ageMs: 50 }, tint],
        [key, null, null, tint, undefined, { on: true, ageMs: 100, priorMs: 1000 }],
        [key, null, null, tint, undefined, { on: false, ageMs: 100, priorMs: 1000 }],
        [key, null, null, tint, undefined, undefined, 0.02],
        [key, null, null, tint, undefined, undefined, 0, { on: true, ageMs: 1000, priorMs: 1000 }],
        [key, null, null, tint, undefined, undefined, 0, { on: false, ageMs: 1000, priorMs: 1000 }],
        [key, null, null, tint, undefined, undefined, 0, undefined, undefined, undefined, { charge: { fraction: 0.5 } }],
        [key, null, null, tint, undefined, undefined, 0, undefined, undefined, undefined, { charge: { fraction: 1, fullMs: 100 } }],
      ]
      for (const state of states) {
        const reticle = gameReticleAt(...state)
        if (!reticle) continue
        ctx.clearRect(0, 0, width, height)
        lightCtx.clearRect(0, 0, width, height)
        paintReticleScreen(ctx, reticle.prims, width / 2, height / 2, k, reticleImage, lightCtx)
        painted++
      }
    }
  }
  // The damage ring at one step.
  if (input.arcImage) {
    ctx.clearRect(0, 0, width, height)
    paintDamageArcs(ctx, WARM_ARCS, { x: width / 2, y: height / 2 }, height, input.arcImage)
    painted++
  }
  if (painted > 0 && typeof createImageBitmap === 'function') {
    const bitmaps = await Promise.all([createImageBitmap(canvas), createImageBitmap(light)])
    for (const b of bitmaps) b.close()
  }
  canvas.width = canvas.height = light.width = light.height = 0
  // Every scope the film's weapons can show, and the HUD warp's programs.
  painted += await warmSightScreens(keys, width, height)
  return painted
}

/** warmHudFor: `warmHudMount` for a match's own weapons, at the page's size and in the page's enemy ink. */
export async function warmHudFor(doc: Pick<ReplayDocumentReady, 'weaponLabels'> & Partial<Pick<ReplayDocumentReady, 'abilityLabels'>>): Promise<number> {
  const keys = Object.values(doc.weaponLabels ?? {}).map((l) => l.key).filter((k): k is string => !!k)
  const dpr = window.devicePixelRatio || 1
  const enemyHex = resolveToken('team-enemy')
  const arcImage = new Image()
  arcImage.src = DAMAGE_ARC_URL
  await arcImage.decode().catch(() => undefined)
  // The ping lines' glyph (`model/pingFeedLine`): its URL read and its bitmap decoded before ready,
  // on this page path too (the draw thread's page runs no `hudPaintSamples`).
  const pingGlyph = await ensurePingGlyph().catch(() => null)
  if (pingGlyph) await decodeImages([pingGlyph]).catch(() => undefined)
  const painted = await warmHudMount({
    keys, width: Math.round(window.innerWidth * dpr), height: Math.round(window.innerHeight * dpr),
    enemyInk: enemyHex ? inkArgb(enemyHex) : null, arcImage: arcImage.naturalWidth > 0 ? arcImage : null,
  })
  // The record's weapon corner (switch on only): every image the match's items can show decoded,
  // each layer painted once through the warp (`weaponCornerWarm`).
  if (weaponCornerV2On()) await warmWeaponCorner(doc, window.innerWidth, window.innerHeight, dpr)
  return painted
}
