// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { WeaponIcon } from '@/components/ui/WeaponIcon'
import { resolveToken } from '@/lib/accessibility/resolveToken'
import { cancelFrame, requestFrame } from '@/lib/frameClock'
import { tokenCssVar } from '@/lib/accessibility/semantic-tokens'
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'
import { REPLAY_TEXT, type ReplayLocale } from '../i18n/i18n'
import { catalogText } from '../i18n/catalogLabel'
import type { ReplayKill } from '../model/killFeedLogic'
import { hudClock, roundClockMsAt, readComboScore, readHud, readKillFeed, readKillPopups, readScoreHud, prepareHudLive, type HudLiveState, HUD_CORNER, HUD_CORNER_BOX, HUD_EM_CSS, HUD_RULE_ALPHA, NAME_TAG, NAME_TAG_EM, NAME_TAG_PAD_X, NAME_TAG_PAD_Y, WEAPON_SLOT_ICON, weaponArtSize, type IconPx, ABILITY_SLOT, cornerEm, GRENADE_MARKER, type GrenadeMarker } from '../model/hud3d_logic'
import { ammoText } from '../model/batteryGauge'
import { magsForWeapon } from '../model/scopeLogic'
import { gameReticleScale, inkArgb, memoGameReticle, memoGameScope } from '../model/aimHud'
import { linearLight, paintReticleScreen, reticleScreenOf, type LightStats, type LinearLight } from '../model/reticleScreens'
import { ensureReticleImages, reticleImage, reticleImagesGen } from './reticleImages'
import { aimHudAt, heldModelKey } from '../model/aimHud'
import { displayClockMs, type ReplayWindowBounds } from '../model/replayWindow'
import { ReplayHudFeed3d } from './ReplayHudFeed3d'
import { ReplayKillPopup3d } from './ReplayKillPopup3d'
import { ShieldHud3d } from './ShieldBar3d'
import { arcLayerStale, DAMAGE_ARC_URL, paintDamageArcs } from './damageArcPaint'
import { ScoreBar3d, scoreBarSides, type ScoreBarSide } from './ScoreBar3d'
import { scoreBarObjectivesAt, type ScoreBarObjective } from '../model/scoreBarObjectives'
import { AMMO_SHADOW_INK, ensureHudColors, WEAPON_BODY_INK, WEAPON_FILL_INK, WEAPON_LINE_INK } from './hudColors'
import { paintSlotBackdrops, servedSlotLayers } from './slotBackdropPaint'
import { hudWiresCanvas, prepareHudWires } from './hudWiresPaint'
import { ensureHudFonts, GAME_TEXT, gameTextCss, HUD_FONT_FAMILY } from './hudFonts'
import { shieldFlash } from '../model/shieldHud'
import { frameToMs, formatClock, msToFrames } from '@/lib/replay/replayLogic'
import { ZONE_GAUGE_HOLD_MS } from '../layers/zoneStatesLayer'
import { HUD_ICON_BODY_OPACITY, HUD_ICON_FILL_OPACITY, MIRROR_STYLE, weaponFullIcon, weaponLineIcon, type FullWeaponIcon, type HudWeaponIcon } from '../model/weaponFullIcon'
import { hudGlyphCrops, hudGlyphFile, hudGlyphFrame, slotAltFit, slotGlyphFit, type GlyphCrop, type GlyphPlace } from '../model/slotGlyphFit'
import { PICKUP_PROMPT_LAYOUT } from '../model/pickupPrompt'
import { damageGlyphCornerUrl, damageGlyphUrl, damageTypeForIconUrl, DAMAGE_TYPE_COLOR, fetchDamageTypeIndex, fetchWeapIconUrls, iconIndexFromUrl, promptIconOf } from '../model/damageTypeGlyph'
import type { ReplayScene3d } from '../scene3d/replayScene3d'
import type { HeldWeapon } from '../scene3d/redReticle3d'
import type { HudLevel } from '../model/hudLevel'
import { buildLivesByXuid } from '../model/livesPosition'
import { padPresenceRefiner } from '../model/padPresenceRefine'
import { CALLOUT_LABEL, calloutName, calloutOfLivesAt, type PreparedCallouts } from '../model/mapCallouts'
import { pingsOf, readPingFeed, seenPings } from '../model/replayPings'
import { hudOpacityAlpha } from '../model/hudOpacity'
import { reticleOutlineValues } from '../model/reticleOutline'
import { useReplay3dReticleOutline } from '../settings/useReplay3dReticleOutline'
import { useReplay3dFov } from '../settings/useReplay3dFov'
import { useObserverState } from '../settings/observerColors'
import { useReplay3dHudOpacity } from '../settings/useReplay3dHudOpacity'
import { useKillFeedShown, useScoreBarShown } from '../settings/useReplayOverlays'
import { FollowedNameplate3d } from './FollowedNameplate3d'
import { frameColumn, frameRecorder, hudPaintEnd, hudPaintStart } from '../scene3d/frameRecord3d'
import { hudHoldOn, scopeHoldOn, scopeLinearOn } from '../scene3d/perfToggles3d'
import { EQUIPMENT_SPRITE_BITMAP, type CornerHudReading, type CornerStateInputs } from '../model/weaponCornerState'
import { WeaponCorner3d, weaponCornerV2On } from './WeaponCorner3d'

// The scope paint's light layer steps in the frame record (docs/FRAME-RATE.md, Round 5), summed per frame.
const RECORD_SCOPE_READ = frameColumn('scopeReadMs')
const RECORD_SCOPE_ENCODE = frameColumn('scopeEncodeMs')
const RECORD_SCOPE_PUT = frameColumn('scopePutMs')
const RECORD_SCOPE_DRAW = frameColumn('scopeDrawMs')
const RECORD_SCOPE_BOX = frameColumn('scopeBoxPx')


// The game's HUD faces (Normative Pro by default), registered once; until they load, and on
// a set built before them, the fallback face draws. `fontsIn` repaints the reticle and scope
// canvases (which skip unchanged paints) once the faces are in, as their texts draw in them.
let fontsIn = false
void ensureHudFonts().then(() => { fontsIn = true })
// The game's HUD inks (its CUI color tables), set on the document's tokens once served.
void ensureHudColors()
// The game's reticle screens (`reticleScreens`) and their bitmaps, fetched once from the HUD set.
void ensureReticleImages()
/** The hand-made shield bar's place (before the game's quad loads), clear of the player's top strip. */
const SHIELD_LEGACY_STYLE: CSSProperties = { position: 'absolute', top: 'max(8%, calc(var(--bc-chrome-top, 0px) + 6px))', left: '50%', width: 'min(39cqh, 90%)', minWidth: 160, transform: 'translateX(-50%)' }
const HUD_STYLE = { color: tokenCssVar('replay-hud-on-dark'), fontFamily: HUD_FONT_FAMILY, fontSize: HUD_EM_CSS, textShadow: '0 1px 2px var(--replay-hud-shadow)' }

/** The ammo row's thin rules (`HUD_RULE_ALPHA`): the weapon ink, partly see-through. */
const RULE = `max(1px, ${HUD_CORNER_BOX.ruleEm}em) solid color-mix(in srgb, currentColor ${HUD_RULE_ALPHA * 100}%, transparent)`
/** The grenade and equipment slots together. Each slot's frame is its screen's (`slotBackdrop.ts`). */
const SLOTS_STYLE = { display: 'flex', height: `${HUD_CORNER.slotHeight}em`, boxSizing: 'border-box' } as const
/**
 * One slot inside them: its icon and count centered together. The slot's backdrop and frame (the
 * fill, the frame, the dark center and the bottom light of the slot screen, `slotBackdrop.ts`) are
 * not CSS: they are laid on the scene by the 3D view's HUD pass in linear light
 * (`hudLight('corner')`), under this box.
 */
const SLOT_STYLE = { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.15em', height: '100%', boxSizing: 'border-box', padding: '0 0.2em' } as const
/**
 * A slot's count (`HUD_CORNER.countEm`), raised above the slot's middle (`HUD_CORNER.countLift`). The
 * slot screen's count (bd9fbb75 #ed0a027e) sets `prop_drop_shadow_enabled` 0: no shadow.
 */
const COUNT_STYLE = { fontSize: `${HUD_CORNER.countEm}em`, fontWeight: 700, fontVariantNumeric: 'tabular-nums', position: 'relative', top: `${-HUD_CORNER.countLift / HUD_CORNER.countEm}em`, textShadow: 'none' } as const
/** A length in the HUD's canvas units (3840 x 2160, fit to the view's height). */
const hudUnits = (n: number) => `calc(${n} * 100cqh / 2160)`
/** The ammo counts' drop shadow (`AMMO_SHADOW_INK`): offset (2, 2) and radius 2 canvas units. */
const AMMO_SHADOW = `${hudUnits(2)} ${hudUnits(2)} ${hudUnits(2)} ${AMMO_SHADOW_INK}`
/** An item's name, written in its slot when its icon is missing: centered, unlike the count. */
const NAME_STYLE = { fontSize: `${HUD_CORNER.countEm}em`, fontWeight: 700 } as const
const em = ([w, h]: readonly [number, number]) => ({ width: `${w}em`, height: `${h}em` })

/** The game's damage-arc bitmap, loaded once; the canvas layer below paints with it when it is ready. */
const damageArcImage = new Image()
damageArcImage.src = DAMAGE_ARC_URL

/**
 * ScoreBanner — the match score and clock, bottom center: drawn at every HUD level (`hudLevel`),
 * the 2D view's 'score' level keeps it alone.
 */
/**
 * useRepaintOnResize repaints a full-view canvas (`paint`, which reads the canvas's own size) whenever
 * its element changes size: a paused frame renders nothing new, so without it a window resize left
 * the old bitmap stretched over the new view. `mounted` re-attaches when the canvas mounts.
 */
/**
 * prepareLight: a reticle screen's light canvas (`paintReticleScreen`'s `light`, an offscreen
 * canvas the 3D view adds over the scene in linear light, `ReplayScene3d.hudLight`) sized as its main
 * canvas, cleared, in CSS pixels. Made on first use.
 */
function prepareLight(ref: { current: HTMLCanvasElement | null }, bw: number, bh: number, dpr: number): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null
  const canvas = ref.current ?? (ref.current = document.createElement('canvas'))
  if (canvas.width !== bw) canvas.width = bw
  if (canvas.height !== bh) canvas.height = bh
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, bw, bh)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  return ctx
}

function useRepaintOnResize(ref: RefObject<HTMLElement | null>, paint: RefObject<() => void>, mounted: boolean): void {
  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => paint.current())
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref, paint, mounted])
}

/**
 * cachedClientSize: `el`'s CSS size held in a box a ResizeObserver refreshes (one observer per
 * element, `replayScene3d`'s `cssHeight` pattern), so a paint that reads the size never forces a
 * layout after the page's DOM writes. The observer's first answer is not a box change (it reports
 * the current size on observe), so it never repaints; a mount mid-size with no later resize keeps
 * the direct read the observer never fires for. -1 until the first answer (the reader falls back
 * to the direct read there).
 */
export function cachedClientSize(el: HTMLElement): { w: number; h: number } {
  return sizeBox(el)
}
/** The observer each element's cached size is refreshed by, made with it. */
const sizeObservers = new WeakMap<HTMLElement, ResizeObserver>()
const sizeCache = new WeakMap<HTMLElement, { w: number; h: number }>()

function sizeBox(el: HTMLElement): { w: number; h: number } {
  let box = sizeCache.get(el)
  if (!box) { box = { w: -1, h: -1 }; sizeCache.set(el, box) }
  if (!sizeObservers.has(el) && typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => { box.w = el.clientWidth; box.h = el.clientHeight })
    sizeObservers.set(el, ro)
    ro.observe(el)
  }
  return box.w < 0 || box.h < 0 ? { w: el.clientWidth, h: el.clientHeight } : box
}

function ScoreBanner({locale, frame, doc, playWindow, timeLimitMs, leftSide, rightSide, objectives }: { locale: ReplayLocale; frame: number; doc: ReplayDocumentReady; playWindow: ReplayWindowBounds | null; timeLimitMs: number | null; leftSide: ScoreBarSide | null; rightSide: ScoreBarSide | null; objectives: readonly ScoreBarObjective[] }) {
  // The game's score bar screen, warped (`ScoreBar3d`); its box carries `data-map-inset` (the 2D view's map fits over it).
  // The film's own round clock (`roundClock`, schema 159) wins when the document has it; older
  // documents and films without the component keep the computed clock unchanged.
  const clockMs = roundClockMsAt(doc.roundClock, frame) ?? hudClock(timeLimitMs, displayClockMs(frameToMs(frame, doc), playWindow))
  return <ScoreBar3d left={leftSide} right={rightSide} clock={formatClock(clockMs)} label={REPLAY_TEXT[locale].scoreBannerLabel} clockLabel={REPLAY_TEXT[locale].scoreBannerClock} objectives={objectives} />
}

export function ReplayHud3d({ doc, xuid, frameRef, locale, kills, nameOfXuid, playWindow, timeLimitMs, sceneRef, hud = 'full', callouts = null, warmShield = false }: { doc: ReplayDocumentReady; xuid: string; frameRef: RefObject<number>; locale: ReplayLocale; kills: readonly ReplayKill[]; nameOfXuid?: (xuid: string) => string | null; playWindow: ReplayWindowBounds | null; timeLimitMs: number | null; sceneRef?: RefObject<ReplayScene3d | null>; hud?: HudLevel; callouts?: PreparedCallouts | null; warmShield?: boolean }) {
  const [frame, setFrame] = useState(0)
  const [onEnemy, setOnEnemy] = useState(false)
  // The game's HUD Opacity setting (`hudOpacity`): every HUD screen binds it to its root's opacity,
  // the weapon sight screens excepted. The covered layers sit in one group at that opacity; the
  // medal feed takes it on each leaf (its additive band must blend with the scene, not the group).
  const hudOpacity = useReplay3dHudOpacity().hudOpacity
  const hudAlpha = hudOpacityAlpha(hudOpacity)
  // The weapon corner drawn from the game's layout record (`WeaponCorner3d`) in place of the DOM
  // corner: `localStorage['it3d.weaponCornerV2'] = '1'`, read once at mount. Never both.
  const [cornerV2] = useState(weaponCornerV2On)
  // The drawer's overlay switches (`useReplayOverlays`): a broadcast turns off what its own graphics cover.
  const scoreBarShown = useScoreBarShown()
  const killFeedShown = useKillFeedShown()
  // The game's Reticle Outline settings (`reticleOutline`): the outline under the game reticle.
  const reticleOutline = useReplay3dReticleOutline()
  const outline = reticleOutlineValues(reticleOutline.thickness, reticleOutline.opacity)
  const hudGroup: CSSProperties = { position: 'absolute', inset: 0, opacity: hudAlpha }
  // The held weapon and its zoom level, read by the frame loop below (its range decides the red reticle).
  const heldRef = useRef<HeldWeapon | null>(null)
  // The damage-arc canvas: a full-size layer under the reticle, repainted each frame.
  const damageArcCanvasRef = useRef<HTMLCanvasElement | null>(null)
  // Repaint once the bitmap has loaded (a paused frame would otherwise stay without its arcs).
  const [damageArcReady, setDamageArcReady] = useState(() => damageArcImage.complete && damageArcImage.naturalWidth > 0)
  useEffect(() => {
    if (damageArcReady) return
    const onLoad = () => setDamageArcReady(true)
    damageArcImage.addEventListener('load', onLoad)
    return () => damageArcImage.removeEventListener('load', onLoad)
  }, [damageArcReady])
  // The pads' refined presence is kept between live updates (`padPresenceRefiner`, same answer).
  const padRefiner = useMemo(() => padPresenceRefiner(), [])
  // A live update reads only the appended damages and ammo reads (`prepareHudLive`, same answer).
  const hudLive = useRef<HudLiveState | null>(null)
  const source = useMemo(() => (hudLive.current = prepareHudLive(hudLive.current, doc, xuid, kills, padRefiner)).source, [doc, xuid, kills, padRefiner])
  // Keyed on the exact fields read, never on `doc` (a live update keeps untouched arrays, `liveDelta.ts`).
  const tracks = doc.tracks
  const lives = useMemo(() => buildLivesByXuid(tracks), [tracks])
  const docPings = (doc as { pings?: unknown }).pings
  const pings = useMemo(() => pingsOf(doc), [docPings, doc.roster, doc.frameIntervalMs]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let raf = 0
    const tick = () => {
      const raw = frameRef.current ?? 0
      // At 'full' the aim fade and reticle need the fractional frame; at every other level the
      // HUD is a function of the whole doc frame, so flooring it makes React bail out on the
      // ticks in between (the doc runs ~30 fps, the screen 60 Hz).
      const shown = hud === 'full' ? raw : Math.floor(raw)
      setFrame(shown)
      setOnEnemy(hud === 'full' && (sceneRef?.current?.redReticle(raw, source.allegiance, heldRef.current) ?? false))
      raf = requestFrame(tick)
    }
    raf = requestFrame(tick)
    return () => cancelFrame(raf)
  }, [frameRef, sceneRef, source, hud])
  const ath = readHud(source, frame, locale)
  const fil = readKillFeed(source, frame)
  const pingFeed = readPingFeed(seenPings(pings, source.allegiance.ofXuid), frameToMs(frame, doc))
  const popups = readKillPopups(source, frame)
  const combo = readComboScore(source, frame)
  // The bar's sides come from the rule that picks the team colors.
  const { leftTeam } = useObserverState()
  const score = readScoreHud(source, frame, leftTeam)
  // Dead or not yet spawned (`ath` null), the player keeps the score, clock and feed: only
  // the shield, reticle and weapon corner belong to a life.
  // The bar's sides (`scoreBarSides`, shared with the video export).
  const { left: leftSide, right: rightSide } = scoreBarSides(score)
  // The objective icons above the bar (CTF flags, zone letters), from the film's own flag and zone states.
  const objectives = score ? scoreBarObjectivesAt(doc, Math.floor(frame), source.allegiance.ofTeam, score.allyOnLeft, msToFrames(ZONE_GAUGE_HOLD_MS, doc)) : []
  const weaponKey = heldModelKey(ath?.weaponId)
  // The aim (reticle, scope masks, the red reticle's range) is drawn only at the 'full' level: below
  // it the zoom is not read at all, every frame of a third-person or free view.
  const aimShown = hud === 'full'
  // The reticle's cones project through the field the camera draws (the drawer's setting).
  const { fov: gameFov } = useReplay3dFov()
  // The magnification per level and the zoom timing come from the weapon index (the weapon's sight,
  // `west`); the hand table gives only the kind and the style. A weapon the index has no zoom for
  // does not zoom.
  const mags = aimShown ? magsForWeapon(weaponKey, sceneRef?.current?.magnifications(weaponKey ?? '') ?? null) : null
  // The zoom and the weapon's own sight screen, the only ADS overlay (`aimHud`, shared with the video
  // export).
  const aimState = aimShown ? aimHudAt(doc, xuid, frame, ath?.label?.key, mags, sceneRef?.current?.scopeTiming(weaponKey ?? '') ?? null, ath?.weaponId, gameFov) : null
  const zoomLevel = aimState?.zoom.level ?? 0
  const weaponId = ath?.weaponId ?? null
  useEffect(() => {
    heldRef.current = weaponId ? { weaponId, zoomLevel } : null
  }, [weaponId, zoomLevel])
  // The game's own reticle (`gameReticleAt`: the weapon's CUI screen, its hit tick and kill marker),
  // drawn on its canvas layer, the only hip reticle there is; a weapon whose data names no screen
  // draws the template's hit tick and kill marker alone. The same object
  // while its inputs are the same (`memoGameReticle`), so the paint effect below runs only when what it
  // draws changes, not at every render (it painted at every frame before, about 1 ms of main thread).
  const [gameReticleAt] = useState(memoGameReticle)
  const [gameScopeAt] = useState(memoGameScope)
  // What else reaches the reticle and scope canvases' pixels: the bitmaps and faces as loaded, and the
  // 3D view that takes their light.
  const hudAssets = `${reticleImagesGen()}|${fontsIn}`
  const scene = sceneRef?.current ?? null
  const gameReticle = hud === 'full' && ath && aimState?.reticleShown
    ? gameReticleAt(ath.label?.key, ath.hitTick, ath.killMark, ath.weaponId && onEnemy ? inkArgb(resolveToken('team-enemy')) : undefined, outline, aimState.sprint, aimState.bloom, aimState.alt, aimState.vfovRad, aimState.coneZoom, { canShoot: aimState.canShoot, drawn: aimState.drawn, charge: aimState.charge })
    : null
  const reticleCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const reticleLightRef = useRef<HTMLCanvasElement | null>(null)
  const reticlePaint = useRef<() => void>(() => {})
  useRepaintOnResize(reticleCanvasRef, reticlePaint, !!gameReticle)
  // The frame record times each paint (`frameRecord3d`, outside the frame loop's script time); the
  // `hudHold` diagnostic keeps the last paint and skips new ones (FRAME-RATE.md, Round 1).
  const reticleHeld = useRef(false)
  useEffect(() => {
    const paintReticle = () => {
    const canvas = reticleCanvasRef.current
    if (!canvas) { sceneRef?.current?.hudLight('reticle', null, null, 0); return }
    const dpr = window.devicePixelRatio || 1
    // The view's box from the observer's cache, not a forced layout at every render (`cachedClientSize`).
    const { w, h } = cachedClientSize(canvas)
    if (w === 0 || h === 0) return
    const bw = Math.round(w * dpr)
    const bh = Math.round(h * dpr)
    if (canvas.width !== bw) canvas.width = bw
    if (canvas.height !== bh) canvas.height = bh
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    const light = prepareLight(reticleLightRef, bw, bh, dpr)
    const lit = gameReticle ? paintReticleScreen(ctx, gameReticle.prims, w / 2, h / 2, gameReticleScale(h), reticleImage, light) : false
    // The reticle's added light goes to the 3D view (`hudLight3d`), at the HUD Opacity.
    sceneRef?.current?.hudLight('reticle', lit ? reticleLightRef.current : null, canvas, hudAlpha)
    reticleHeld.current = true
    }
    reticlePaint.current = () => {
      if (reticleHeld.current && hudHoldOn()) return
      const t0 = hudPaintStart()
      try { paintReticle() } finally { hudPaintEnd('reticle', t0) }
    }
    reticlePaint.current()
  }, [gameReticle, hudAlpha, sceneRef, hudAssets, scene])
  useEffect(() => () => sceneRef?.current?.hudLight('reticle', null, null, 0), [sceneRef])
  // The weapon's own sight screen (`gameScopeAt`), the ADS overlay, on its own canvas layer.
  const gameScope = aimState?.gameScope && ath ? gameScopeAt(ath.label?.key, aimState.zoom, ath.ammo?.mag) : null
  const scopeCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const scopeLightRef = useRef<HTMLCanvasElement | null>(null)
  // The scope's own float16 light layer (the `scopeLinear` knob), made at its first use.
  const scopeLinearRef = useRef<LinearLight | null>(null)
  const scopePaint = useRef<() => void>(() => {})
  useRepaintOnResize(scopeCanvasRef, scopePaint, !!gameScope)
  const scopeHeld = useRef(false)
  // Whether the last completed scope paint drew a sight screen (the `scopeHold` diagnostic, Round 5:
  // a screen coming up paints once, one going away clears at once, one staying up is not repainted).
  const scopeShownRef = useRef(false)
  useEffect(() => {
    const paintScope = () => {
    const canvas = scopeCanvasRef.current
    if (!canvas) { sceneRef?.current?.hudLight('scope', null, null, 0); return }
    const dpr = window.devicePixelRatio || 1
    // The view's box from the observer's cache, not a forced layout at every render (`cachedClientSize`).
    const { w, h } = cachedClientSize(canvas)
    if (w === 0 || h === 0) return
    const bw = Math.round(w * dpr)
    const bh = Math.round(h * dpr)
    if (canvas.width !== bw) canvas.width = bw
    if (canvas.height !== bh) canvas.height = bh
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    const light = prepareLight(scopeLightRef, bw, bh, dpr)
    // The frame record times the light layer's steps (`LightStats`) only while it records.
    const stats: LightStats | undefined = frameRecorder.active ? { readMs: 0, encodeMs: 0, putMs: 0, drawMs: 0, boxPx: 0 } : undefined
    // The `scopeLinear` knob (Round 5 step 1 prototype): the light stays in the scope's own float16
    // layer and reaches the 3D pass as a half-float texture, with no readback.
    const linear = gameScope && scopeLinearOn() ? (scopeLinearRef.current ??= linearLight()) : undefined
    if (gameScope) paintReticleScreen(ctx, gameScope, w / 2, h / 2, gameReticleScale(h), reticleImage, light, true, stats, linear)
    if (stats) {
      frameRecorder.add(RECORD_SCOPE_READ, stats.readMs)
      frameRecorder.add(RECORD_SCOPE_ENCODE, stats.encodeMs)
      frameRecorder.add(RECORD_SCOPE_PUT, stats.putMs)
      frameRecorder.add(RECORD_SCOPE_DRAW, stats.drawMs)
      frameRecorder.add(RECORD_SCOPE_BOX, stats.boxPx)
    }
    // The whole screen is composited in the 3D pass as the game's UI surface, in its draw order: this
    // canvas (hidden) is its covering layer, laid under the light there, so it never paints over light
    // already added. The scope screen keeps its full opacity under the HUD Opacity setting, as in the game.
    const own = linear?.box && linear.layer ? linear.layer.c : null
    if (own && linear?.box) sceneRef?.current?.hudLight('scope', own, canvas, 1, canvas, { x: linear.box.x, y: linear.box.y, viewW: canvas.width, viewH: canvas.height })
    else sceneRef?.current?.hudLight('scope', gameScope ? scopeLightRef.current : null, canvas, 1, gameScope ? canvas : null)
    scopeHeld.current = true
    scopeShownRef.current = !!gameScope
    }
    scopePaint.current = () => {
      if (scopeHeld.current && hudHoldOn()) return
      if (scopeShownRef.current && gameScope && scopeHoldOn()) return
      const t0 = hudPaintStart()
      try { paintScope() } finally { hudPaintEnd('scope', t0) }
    }
    scopePaint.current()
  }, [gameScope, sceneRef, hudAssets, scene])
  useEffect(() => () => sceneRef?.current?.hudLight('scope', null, null, 0), [sceneRef])
  // The weapon corner's slot backdrop (`slotBackdrop.ts`, the grenade slot screen's fill, dark center
  // and bottom light), laid on the scene in linear light by the 3D view's HUD pass under the slots'
  // box, at the HUD Opacity: two offscreen canvases (its covering layer and its light), repainted when
  // the slots' box or the view changes size, and once the HUD set's slot screen and bitmaps are in.
  const cornerShown = hud !== 'score' && hud !== 'spectator' && !!ath
  const slotsRef = useRef<HTMLDivElement | null>(null)
  const hudRootRef = useRef<HTMLDivElement | null>(null)
  const slotCoverRef = useRef<HTMLCanvasElement | null>(null)
  const slotLightRef = useRef<HTMLCanvasElement | null>(null)
  const slotPaint = useRef<() => void>(() => {})
  useRepaintOnResize(slotsRef, slotPaint, cornerShown)
  useRepaintOnResize(hudRootRef, slotPaint, cornerShown)
  // The corner column hangs from its bottom edge: the in-hand row growing (its icon arriving, a
  // weapon swap, the reserve count's width) moves the slots up without resizing them, and the
  // backdrop stayed where they were, a row low over the in-hand icon (Jordan's Streets frames,
  // 2026-12-03). The column's own size change repaints it at their new place.
  const cornerRef = useRef<HTMLDivElement | null>(null)
  useRepaintOnResize(cornerRef, slotPaint, cornerShown)
  useEffect(() => {
    let retry: ReturnType<typeof setTimeout> | null = null
    slotPaint.current = () => {
      if (retry) { clearTimeout(retry); retry = null }
      // The record's corner lays its own backdrop in this slot (`WeaponCorner3d`).
      if (cornerV2) return
      const el = slotsRef.current
      if (!el || typeof document === 'undefined') { sceneRef?.current?.hudLight('corner', null, null, 0); return }
      const layers = servedSlotLayers()
      // Not served yet (a HUD set before format 7, or its bitmaps still loading): nothing drawn; look again shortly.
      if (!layers) { sceneRef?.current?.hudLight('corner', null, null, 0); retry = setTimeout(() => slotPaint.current(), 1000); return }
      const dpr = window.devicePixelRatio || 1
      const box = el.getBoundingClientRect()
      const slots = Array.from(el.querySelectorAll('[data-hud-grenade],[data-hud-equipment]'), (s) => {
        const r = s.getBoundingClientRect()
        // A slot holding nothing is drawn in its state 0, under the other (`SLOT_EMPTY_STATE`).
        const empty = s.getAttribute('data-hud-grenade') === 'none' || s.getAttribute('data-hud-equipment') === 'none'
        return { x: (r.left - box.left) * dpr, y: (r.top - box.top) * dpr, w: r.width * dpr, h: r.height * dpr, empty }
      })
      const cover = slotCoverRef.current ?? (slotCoverRef.current = document.createElement('canvas'))
      const light = slotLightRef.current ?? (slotLightRef.current = document.createElement('canvas'))
      const drawn = paintSlotBackdrops(cover, light, Math.round(box.width * dpr), Math.round(box.height * dpr), slots, layers)
      sceneRef?.current?.hudLight('corner', drawn ? light : null, el, hudAlpha, drawn ? cover : null)
    }
    slotPaint.current()
    return () => { if (retry) clearTimeout(retry) }
  }, [cornerShown, cornerV2, hudAlpha, sceneRef])
  // The record's corner's inputs: the equipment glyph's frame on its atlas from the HUD set's index
  // (hud.go `hudSources`, `index` and `source_tag`), fetched once.
  const [glyphCrops, setGlyphCrops] = useState<ReadonlyMap<string, GlyphCrop> | null>(null)
  useEffect(() => {
    if (!cornerV2) return
    const url = Object.values(doc.abilityLabels ?? {}).map((l) => l?.img).find((u): u is string => !!u && !!hudGlyphFile(u))
    const dir = url ? hudGlyphFile(url)?.dir : undefined
    if (!dir) return
    let gone = false
    void hudGlyphCrops(dir).then((m) => { if (!gone) setGlyphCrops(m) })
    return () => { gone = true }
  }, [cornerV2, doc])
  const cornerInputs = useMemo((): CornerStateInputs => ({
    spriteOf: (id) => iconIndexFromUrl(doc.weaponLabels?.[id]?.img),
    magazineSize: null,
    hudOpacity,
    equipmentSprite: (rank) => (glyphCrops ? hudGlyphFrame(glyphCrops, doc.abilityLabels?.[String(rank)]?.img, EQUIPMENT_SPRITE_BITMAP) : null),
  }), [doc, hudOpacity, glyphCrops])
  useEffect(() => () => sceneRef?.current?.hudLight('corner', null, null, 0), [sceneRef])
  // The visor wires (`hudWires.ts`, screen 7f222033 under the shield holder): static light painted
  // once, laid over the HUD's whole box at the HUD Opacity while the player's own HUD shows.
  const wiresPaint = useRef<() => void>(() => {})
  useRepaintOnResize(hudRootRef, wiresPaint, cornerShown)
  useEffect(() => {
    let retry: ReturnType<typeof setTimeout> | null = null
    let gone = false
    wiresPaint.current = () => {
      if (retry) { clearTimeout(retry); retry = null }
      const el = hudRootRef.current
      if (!cornerShown || !el || gone) { sceneRef?.current?.hudLight('wires', null, null, 0); return }
      // Warped as the shield bar is (`hudWiresPaint`), over the HUD's box: built at load for the
      // view's box (`prepareHudWires`, the load's `hud-wires` step), so the first show takes it.
      const box = el.getBoundingClientRect()
      const dpr = window.devicePixelRatio || 1
      const canvas = hudWiresCanvas(box.width, box.height, dpr)
      if (canvas) { sceneRef?.current?.hudLight('wires', canvas, el, hudAlpha); return }
      // A size the load did not build (a resize, or the load's wait ran out): built off the frame in
      // slices, the canvas already laid staying until it is in. Not served (a HUD set before format 9,
      // or its meshes and bitmaps still loading): look again shortly.
      void prepareHudWires(box.width, box.height, dpr).then((built) => {
        if (gone) return
        if (built) { wiresPaint.current(); return }
        sceneRef?.current?.hudLight('wires', null, null, 0)
        retry = setTimeout(() => wiresPaint.current(), 1000)
      })
    }
    wiresPaint.current()
    return () => { gone = true; if (retry) clearTimeout(retry) }
  }, [cornerShown, hudAlpha, sceneRef])
  useEffect(() => () => sceneRef?.current?.hudLight('wires', null, null, 0), [sceneRef])
  // Repaint the damage-arc ring when the frame moves (the arcs derive from it), and leave the layer alone while it
  // is empty and stays empty (`arcLayerStale`). The canvas is only mounted under the shield bar's condition, so the
  // ref is null otherwise and this no-ops.
  const damageArcs = ath?.damageArcs ?? []
  const damageArcPaint = useRef<() => void>(() => {})
  const damageArcShown = useRef(false)
  useRepaintOnResize(damageArcCanvasRef, damageArcPaint, !!ath?.shieldState)
  useEffect(() => {
    damageArcPaint.current = () => {
      const canvas = damageArcCanvasRef.current
      if (!canvas) return
      const dpr = window.devicePixelRatio || 1
      // The view's box from the observer's cache, not a forced layout at every render (`cachedClientSize`).
      const { w, h } = cachedClientSize(canvas)
      if (w === 0 || h === 0) return
      const bw = Math.round(w * dpr)
      const bh = Math.round(h * dpr)
      if (!arcLayerStale(damageArcs.length, damageArcShown.current, canvas.width !== bw || canvas.height !== bh)) return
      if (canvas.width !== bw) canvas.width = bw
      if (canvas.height !== bh) canvas.height = bh
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      damageArcShown.current = damageArcs.length > 0
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, w, h)
      paintDamageArcs(ctx, damageArcs, { x: w / 2, y: h / 2 }, h, damageArcReady ? damageArcImage : null)
    }
    damageArcPaint.current()
  }, [frame, damageArcs, damageArcReady])
  const icon = ath?.label?.img ? weaponLineIcon(ath.label.img) : null
  // The away weapon (small, dimmed, left of the upper row) and the selected grenade's label.
  const away = ath?.away ?? null
  const awayIcon = away?.label?.img ? weaponFullIcon(away.label.img) : null
  const grenadeLabel = ath ? doc.grenadeLabels?.[ath.grenade.rank] : undefined
  const banner = scoreBarShown && ((score && leftSide && rightSide) || !source.score) ? <ScoreBanner locale={locale} frame={frame} doc={doc} playWindow={playWindow} timeLimitMs={timeLimitMs} leftSide={leftSide} rightSide={rightSide} objectives={objectives} /> : null
  // The levels (`hudLevel`): 2D keeps the score strip, free view adds the kill feed, third person
  // is the full HUD without the aim (reticle, scope masks, Bandit frame), first person is all of it.
  if (hud === 'score') return <div className="pointer-events-none absolute inset-0" style={HUD_STYLE}><div style={hudGroup}>{banner}</div></div>
  const feed = killFeedShown ? <ReplayHudFeed3d fil={fil} pings={pingFeed} callouts={callouts} locale={locale} nameOfXuid={nameOfXuid} followedXuid={xuid} /> : null
  if (hud === 'spectator') return <div className="pointer-events-none absolute inset-0" style={HUD_STYLE}><div style={hudGroup}>{feed}{banner}</div></div>
  // The place name under the game's motion tracker (mapCallouts): bottom left, under the kill feed.
  const place = calloutName(calloutOfLivesAt(callouts, lives.get(xuid), frame), locale)
  // What the record's corner reads of the HUD reading (the DOM corner's own fields).
  const cornerReading: CornerHudReading | null = ath ? { weaponId: ath.weaponId, ammo: ath.ammo, grenade: ath.grenade, equipment: ath.equipment, away: ath.away, heldSlot: ath.heldSlot, nameTag: ath.nameTag } : null
  // The shield-break flood is drawn by the 3D renderer (`replayScene3d` showShieldFlood, `shieldFlood`).
  return <div ref={hudRootRef} className="pointer-events-none absolute inset-0" style={HUD_STYLE}>
    {/* The HUD screens, at the HUD Opacity setting (`hudGroup`). Paint order is kept: the sight
        screens (not dimmed) still lie over the feed, score and shield, under the reticle. */}
    <div style={hudGroup}>
      {feed}
      {banner}
      {/* The shield never sits under the player's top strip (its safe inset, `usePlayerChromeInsets`). */}
      {ath?.shieldState && <ShieldHud3d legacyStyle={SHIELD_LEGACY_STYLE} fraction={ath.shieldState.fraction} state={ath.shieldState.state} flash={shieldFlash(frameToMs(ath.shieldState.since, doc), frameToMs(frame, doc))} chase={ath.shieldState.chase} label={REPLAY_TEXT[locale].shieldLabel} health={ath.health} stateAgeMs={frameToMs(frame, doc) - frameToMs(ath.shieldState.since, doc)} sceneRef={sceneRef} hudAlpha={hudAlpha} warm={warmShield} />}
    </div>
    {gameScope && <canvas ref={scopeCanvasRef} data-hud-scope="game" aria-hidden="true" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', visibility: 'hidden' }} />}
    <div style={hudGroup}>
    {/* The directional damage ring (damageArcs): a full-size canvas under the reticle, shown
        with the shield bar. */}
    {ath?.shieldState && <canvas ref={damageArcCanvasRef} aria-hidden="true" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }} />}
    {gameReticle && <canvas ref={reticleCanvasRef} data-hud-reticle="game" aria-hidden="true" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }} />}
    </div>
    <ReplayKillPopup3d popups={popups} combo={combo} locale={locale} hudAlpha={hudAlpha} />
    <div style={hudGroup}>
    {ath?.prompt && <PickupPrompt3d prompt={ath.prompt} verb={REPLAY_TEXT[locale].pickupPromptVerb} />}
    {/* The location text widget sets no tint: white (cusc b1c58b9e). */}
    {place && <div data-hud-callout style={{ position: 'absolute', left: `${CALLOUT_LABEL.left * 100}%`, bottom: `${CALLOUT_LABEL.bottom * 100}%`, lineHeight: 1, color: '#fff', ...gameTextCss(GAME_TEXT.place) }}>{place}</div>}
    {/* The followed player's Halo nameplate, bottom left above the place label (`NAMEPLATE_LAYOUT`). */}
    <FollowedNameplate3d matchId={doc.matchId} xuid={xuid} gamertag={doc.roster.find((p) => p.xuid === xuid)?.name} />
    {/* The game's bottom-right corner: the away weapon (small, dimmed), the one grenade box and
        the equipment on the upper row; mag | reserve and the in-hand weapon below; the in-hand
        weapon's name under it, only right after a swap, fading as the game fades it. The name tag
        hangs out of the column's flow (absolute, below the box) so the corner never shifts when
        the tag appears or fades away. */}
    {ath && !cornerV2 && <div ref={cornerRef} style={{ position: 'absolute', right: `${HUD_CORNER_BOX.right * 100}%`, bottom: `${HUD_CORNER_BOX.bottom * 100}%`, display: 'flex', flexDirection: 'column', alignItems: 'end', gap: `${HUD_CORNER_BOX.rowGap}em`, lineHeight: 1, color: tokenCssVar('replay-hud-weapon') }}>
      <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
        {/* The away weapon hangs out of the row's flow: its right edge is the weapon slot's offset
            from the corner's right edge (`awayWeaponLayout`), centered on the slot row. */}
        {awayIcon && away && <AwayWeapon3d icon={awayIcon} tinted={away.label?.tinted} label={catalogText(away.label, locale) ?? ''} />}
        <div ref={slotsRef} style={SLOTS_STYLE}>
          {/* The grenade slot. No grenade carried, the slot stays empty: the game writes no 0 and
              draws no icon. */}
          <span data-hud-grenade={ath.grenade.count > 0 ? ath.grenade.rank : 'none'} style={{ ...SLOT_STYLE, position: 'relative', minWidth: `${HUD_CORNER.grenadeSlotWidth}em`, marginRight: `${HUD_CORNER.slotGutter}em` }}>{ath.grenade.count > 0 && <>{grenadeLabel?.img ? <SlotGlyph url={grenadeLabel.img} tinted={grenadeLabel.tinted} label={ath.grenade.name} size={HUD_CORNER.grenadeIcon} /> : <span style={NAME_STYLE}>{ath.grenade.name}</span>}<span style={COUNT_STYLE}>{ath.grenade.count}</span></>}<GrenadeMarkers3d markers={ath.grenade.markers ?? []} /></span>
          {ath.equipment
            ? <EquipmentHud3d doc={doc} rank={ath.equipment.rank} uses={ath.equipment.uses} locale={locale} />
            : <span aria-hidden="true" data-hud-equipment="none" style={{ ...SLOT_STYLE, width: `${HUD_CORNER.equipmentSlotWidth}em` }} />}
        </div>
      </div>
      {/* The ammo and weapon row between the game's two rules, the magazine count and the reserve
          parted by its upright rule (`HUD_RULE_ALPHA`). */}
      <div style={{ display: 'flex', alignItems: 'center', gap: `${HUD_CORNER_BOX.ammoGap}em`, padding: `${HUD_CORNER_BOX.ammoPadY}em 0 ${HUD_CORNER_BOX.ammoPadY}em ${HUD_CORNER_BOX.ammoPadLeft}em`, borderTop: RULE, borderBottom: RULE }}>
        {/* Both counts draw in hud_wires, as the game's corner measures (`WEAPON_LINE_INK`), with the
            screen's drop shadow (`AMMO_SHADOW`); their two 0.1-opacity hud_wires glow copies are not drawn. */}
        <span style={{ fontSize: `${HUD_CORNER.magEm}em`, fontWeight: HUD_CORNER.magWeight, fontVariantNumeric: 'tabular-nums', color: tokenCssVar('replay-hud-weapon-mag'), textShadow: AMMO_SHADOW }}>{ammoText(ath.ammo)}</span>
        {ath.ammo?.res != null && <>
          {ath.ammo?.mag != null && <span aria-hidden="true" style={{ alignSelf: 'stretch', width: 0, margin: `${HUD_CORNER_BOX.dividerInset}em 0`, borderLeft: RULE }} />}
          <span style={{ fontSize: `${HUD_CORNER.reserveEm}em`, fontVariantNumeric: 'tabular-nums', color: tokenCssVar('replay-hud-weapon-reserve'), textShadow: AMMO_SHADOW }}>{ath.ammo.res}</span>
        </>}
        {icon && <HudWeaponArt icon={icon} tinted={ath.label?.tinted} label={catalogText(ath.label, locale) ?? ''} size={HUD_CORNER.weaponIcon} artScale={WEAPON_SLOT_ICON.activeScale} lineInk={WEAPON_LINE_INK} bodyInk={WEAPON_BODY_INK} fillInk={WEAPON_FILL_INK} style={{ marginLeft: `${HUD_CORNER.weaponGap}em`, marginTop: `${-HUD_CORNER.weaponIconOverhang}em`, marginBottom: `${-HUD_CORNER.weaponIconOverhang}em` }} />}
      </div>
      {ath.nameTag && <NameTag3d text={ath.nameTag.text} opacity={ath.nameTag.opacity} iconUrl={ath.label?.img} />}
    </div>}
    </div>
    {/* The record's corner, outside the opacity group: the HUD Opacity is its painter's alpha. */}
    {cornerV2 && <WeaponCorner3d reading={cornerReading} inputs={{ ...cornerInputs, magazineSize: reticleScreenOf(ath?.label?.key)?.weapon.magazine ?? null }} hudAlpha={hudAlpha} sceneRef={sceneRef} />}
  </div>
}

/**
 * The in-hand weapon icon (`weaponLineIcon`): its body under its line art, the aligned masks stacked
 * in one box of `size` (width and height in ems), in the inherited ink unless `lineInk` and `bodyInk`
 * name their own (the in-hand row's, `WEAPON_LINE_INK` and `WEAPON_BODY_INK`). With `fillInk` (the
 * in-hand row's `WEAPON_FILL_INK`), the whole shape goes under the body at `HUD_ICON_FILL_OPACITY`.
 */
function HudWeaponArt({ icon, tinted, label, size, artScale, style, lineInk, bodyInk, fillInk }: { icon: HudWeaponIcon; tinted?: boolean; label: string; size: readonly [number, number]; artScale?: number; style?: CSSProperties; lineInk?: string; bodyInk?: string; fillInk?: string }) {
  const layer: CSSProperties = { position: 'absolute', inset: 0 }
  // With `artScale` (the weapon slot's icon box), an atlas icon draws at its own size
  // (`weaponArtSize`), right-aligned in the box and centered on it; otherwise it fits the box.
  const px = useIconPx(artScale != null && icon.mirrored ? icon.url : null)
  const art = artScale != null ? weaponArtSize(px, artScale) : null
  const place: CSSProperties = art
    ? { position: 'absolute', right: 0, top: '50%', width: `${art[0]}em`, height: `${art[1]}em`, marginTop: `${-art[1] / 2}em` }
    : layer
  return <span style={{ position: 'relative', display: 'inline-block', flex: 'none', ...em(size), ...style }}>
    <span style={{ ...place, ...(icon.mirrored ? {} : MIRROR_STYLE) }}>
      {icon.fill && fillInk && <WeaponIcon imageUrl={icon.fill} tinted={tinted} label="" width="100%" height="100%" style={{ ...layer, opacity: HUD_ICON_FILL_OPACITY, color: fillInk }} />}
      {icon.body && <WeaponIcon imageUrl={icon.body} tinted={tinted} label="" width="100%" height="100%" style={{ ...layer, opacity: HUD_ICON_BODY_OPACITY, ...(bodyInk ? { color: bodyInk } : {}) }} />}
      <WeaponIcon imageUrl={icon.url} tinted={tinted} label={label} width="100%" height="100%" style={{ ...layer, ...(lineInk ? { color: lineInk } : {}) }} />
    </span>
  </span>
}

/**
 * The away weapon, out of the slot row's flow: an atlas icon at its own size at the away scale
 * (`weaponArtSize`, 0.48), else fitted to `HUD_CORNER.awayIcon`; its right edge the weapon slot's
 * offset from the corner's right edge (`awayWeaponLayout`), centered on the slot row.
 */
function AwayWeapon3d({ icon, tinted, label }: { icon: FullWeaponIcon; tinted?: boolean; label: string }) {
  const px = useIconPx(icon.mirrored ? icon.url : null)
  const [w, h] = weaponArtSize(px, WEAPON_SLOT_ICON.awayScale) ?? HUD_CORNER.awayIcon
  return <WeaponIcon imageUrl={icon.url} tinted={tinted} label={label} width={`${w}em`} height={`${h}em`} style={{ ...(icon.mirrored ? {} : MIRROR_STYLE), position: 'absolute', right: `${HUD_CORNER.awayRight}em`, top: '50%', marginTop: `${-h / 2}em` }} />
}

/** useIconPx: a served icon's natural pixel size once it has loaded (null before, or with no url). */
function useIconPx(url: string | null): IconPx | null {
  const [px, setPx] = useState<{ url: string; size: IconPx } | null>(null)
  useEffect(() => {
    if (!url || typeof Image === 'undefined') return
    let live = true
    const img = new Image()
    img.onload = () => { if (live && img.naturalWidth > 0 && img.naturalHeight > 0) setPx({ url, size: { w: img.naturalWidth, h: img.naturalHeight } }) }
    img.src = url
    return () => { live = false }
  }, [url])
  return px && px.url === url ? px.size : null
}

/**
 * The grenade slot markers (`GRENADE_MARKER`, bd9fbb75's marker list): one bar per grenade type
 * carried, centered under the slot's box, the shown type's bright and the others dim, each over its
 * dark outline, in the slot's ink. Sizes are the slot's units at its 0.9 scale, in corner ems.
 */
function GrenadeMarkers3d({ markers }: { markers: readonly GrenadeMarker[] }) {
  if (markers.length === 0) return null
  const m = GRENADE_MARKER, k = ABILITY_SLOT.scale
  const w = cornerEm(m.width * m.shape * k), h = cornerEm(m.height * m.shape * k), pitch = cornerEm(m.pitch * k), o = cornerEm(m.outline * k)
  // The bar's top inside its 30 x 4 box (the inscribed polygon is centered in it).
  const dy = cornerEm(m.height * (1 - m.shape) * k) / 2
  return <span aria-hidden="true" data-hud-grenade-markers={markers.length} style={{ position: 'absolute', top: `calc(100% + ${cornerEm(m.top * k)}em)`, left: '50%', width: `${pitch * markers.length}em`, height: `${h}em`, transform: 'translateX(-50%)', pointerEvents: 'none' }}>
    {markers.map((mk, i) => {
      const look = mk.selected ? m.selected : m.other
      const left = i * pitch + (pitch - w) / 2
      return <span key={mk.rank}>
        <span style={{ position: 'absolute', left: `${left - o}em`, top: `${dy - o}em`, width: `${w + 2 * o}em`, height: `${h + 2 * o}em`, boxSizing: 'border-box', border: `${o}em solid #000`, borderRadius: `${o + h / 2}em`, opacity: m.outlineOpacity }} />
        <span style={{ position: 'absolute', left: `${left}em`, top: `${dy}em`, width: `${w}em`, height: `${h}em`, borderRadius: `${h / 2}em`, background: 'currentColor', filter: look.tint < 1 ? `brightness(${look.tint})` : undefined, opacity: look.opacity }} />
      </span>
    })}
  </span>
}
/**
 * A grenade or equipment glyph in its slot, in one box of `size` ems: the slot's alt sprite (the
 * grenades' solid silhouette, `slotAltFit`) under the line art, each placed by its own crop. A slot
 * whose set names no alt sprite (equipment, or a set built before them) draws the glyph alone.
 */
function SlotGlyph({ url, tinted, label, size }: { url: string; tinted?: boolean; label: string; size: readonly [number, number] }) {
  // The game fits the glyph's whole atlas image (margins included) to the box (`slotGlyphFit`):
  // the served crop draws where it sits in that image; until the set's crops are known, it fills the box.
  const [crop, setCrop] = useState<{ url: string; dir: string; crop: GlyphCrop } | null>(null)
  useEffect(() => {
    let live = true
    const at = hudGlyphFile(url)
    if (at) void hudGlyphCrops(at.dir).then((m) => { const c = m.get(at.file); if (live && c) setCrop({ url, dir: at.dir, crop: c }) })
    return () => { live = false }
  }, [url])
  const known = crop && crop.url === url ? crop : null
  const place = known ? slotGlyphFit(known.crop, size) : null
  const alt = known ? slotAltFit(known.dir, known.crop, size) : null
  const layerAt = (p: GlyphPlace | null): CSSProperties => p
    ? { position: 'absolute', left: `${size[0] / 2 + p.dx - p.w / 2}em`, top: `${size[1] / 2 + p.dy - p.h / 2}em`, width: `${p.w}em`, height: `${p.h}em` }
    : { position: 'absolute', inset: 0 }
  // The silhouette quad (#d6043e15) draws in the slot's ink times its `prop_tint_color` 0.639 grey
  // at opacity 0.4 (`HUD_CORNER.slotAlt`). The tint multiplies the packed 8-bit color, which the
  // screen shows as is (`cuiInk`), so CSS `brightness()` on the ink is that product, the way the
  // grenade markers apply their 0.631 tint above.
  return <span style={{ position: 'relative', display: 'inline-block', flex: 'none', ...em(size) }}>
    {alt && <WeaponIcon imageUrl={alt.url} tinted label="" width="100%" height="100%" style={{ ...layerAt(alt.place), opacity: HUD_CORNER.slotAlt.opacity, filter: `brightness(${HUD_CORNER.slotAlt.tint})` }} />}
    <WeaponIcon imageUrl={url} tinted={tinted} label={label} width="100%" height="100%" style={layerAt(place)} />
  </span>
}

/**
 * The in-hand weapon's name tag right after a swap (`NAME_TAG`, the weapon screen f79ae875): the
 * weapon's damage-type glyph on a chip in its damage color, then the name on a dark plate, both the
 * same height and touching, right-aligned under the in-hand row. A weapon with no damage type (or a
 * set built before them) shows the plate alone.
 */
function NameTag3d({ text, opacity, iconUrl }: { text: string; opacity: number; iconUrl?: string | null }) {
  const [byIndex, setByIndex] = useState<ReadonlyMap<number, number>>(() => new Map())
  useEffect(() => { fetchDamageTypeIndex().then(setByIndex) }, [])
  const damageType = damageTypeForIconUrl(iconUrl, byIndex)
  const damageColor = damageType === null ? null : DAMAGE_TYPE_COLOR[damageType] ?? null
  const textColor = damageColor ? `color-mix(in srgb, ${damageColor} ${NAME_TAG.textTint * 100}%, white)` : '#fff'
  return <div data-hud-name-tag style={{ position: 'absolute', top: '100%', right: 0, marginTop: `${HUD_CORNER_BOX.nameTagGap}em`, display: 'flex', alignItems: 'stretch', fontSize: `${NAME_TAG_EM}em`, lineHeight: 1, opacity }}>
    {damageColor && damageType !== null && <span data-hud-name-chip style={{ position: 'relative', width: `${1 + 2 * NAME_TAG_PAD_Y}em`, height: `${1 + 2 * NAME_TAG_PAD_Y}em`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <span aria-hidden="true" style={{ position: 'absolute', inset: 0, background: `color-mix(in srgb, ${damageColor} ${NAME_TAG.chipShade * 100}%, black)`, opacity: NAME_TAG.chipOpacity }} />
      <WeaponIcon imageUrl={damageGlyphCornerUrl(damageType)} tinted label="" width={`${NAME_TAG.glyphShare * 100}%`} height={`${NAME_TAG.glyphShare * 100}%`} style={{ position: 'relative', color: damageColor }} />
    </span>}
    <span style={{ position: 'relative', padding: `${NAME_TAG_PAD_Y}em ${NAME_TAG_PAD_X}em`, fontWeight: 500, letterSpacing: `${NAME_TAG.tracking}em` }}>
      <span aria-hidden="true" style={{ position: 'absolute', inset: 0, background: '#000', opacity: NAME_TAG.plateOpacity }} />
      <span style={{ position: 'relative', color: textColor, opacity: NAME_TAG.textOpacity }}>{text}</span>
    </span>
  </div>
}

/** The prompt's layout (`PICKUP_PROMPT_LAYOUT`, from the weapon prompt screen d6f43a04). */
const PICKUP_PROMPT = PICKUP_PROMPT_LAYOUT

/**
 * The pickup prompt: the weapon's HUD line art over "(X) PICK UP NAME".
 *
 * STAND-INS, INFERRED (docs/TODO.md): the button glyph is drawn as an X-ring, not the game's
 * own art — hud-pickup-prompt.md's 2026-11-27 addendum CONFIRMS neither prompt screen holds a
 * bitmap for it (195169f5 and 0afb6816 are the damage-type glyph atlases, not the button); the
 * addendum's own finding is that the button is rendered through the text/icon-font pipeline
 * (`"Baksheesh"`), which onyx does not have, so the X-ring stand-in stays. The reach is
 * INFERRED too (`PICKUP_PROMPT_RADIUS`). The damage-type glyph itself is drawn, from the built
 * icon set's own per-weapon `damage_type` (damageTypeGlyph.ts).
 */
function PickupPrompt3d({ prompt, verb }: { prompt: NonNullable<ReturnType<typeof readHud>>['prompt'] & object; verb: string }) {
  const [byIndex, setByIndex] = useState<ReadonlyMap<number, number>>(() => new Map())
  const [byWeap, setByWeap] = useState<ReadonlyMap<string, string>>(() => new Map())
  useEffect(() => { fetchDamageTypeIndex().then(setByIndex); fetchWeapIconUrls().then(setByWeap) }, [])
  // The label's icon, or (the CTF flag, unlabeled) its weap tag's own icon from the built set.
  const art = promptIconOf(prompt.label, prompt.weaponId, byWeap)
  const icon = art ? weaponLineIcon(art.img) : null
  const damageType = damageTypeForIconUrl(art?.img, byIndex)
  const damageColor = damageType === null ? null : DAMAGE_TYPE_COLOR[damageType]
  return <div data-hud-pickup={prompt.weaponId} style={{ position: 'absolute', left: '50%', top: `${PICKUP_PROMPT.top * 100}%`, transform: 'translate(-50%, -50%)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.35em', lineHeight: 1, whiteSpace: 'nowrap' }}>
    {icon && <HudWeaponArt icon={icon} tinted={art?.tinted} label={prompt.name} size={PICKUP_PROMPT.iconEm} style={{ color: tokenCssVar(prompt.kind === 'flag' ? 'team-enemy' : 'replay-hud-weapon'), opacity: 0.85 }} />}
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.45em', fontSize: `${PICKUP_PROMPT.em}em`, letterSpacing: `${PICKUP_PROMPT.trackingEm}em`, textTransform: 'uppercase', fontWeight: 600 }}>
      <svg viewBox="0 0 24 24" aria-hidden="true" style={{ width: '1.6em', height: '1.6em', overflow: 'visible' }}>
        <circle cx="12" cy="12" r="11" fill="none" stroke={PICKUP_PROMPT.tint} strokeWidth="1.5" opacity="0.9" />
        <circle cx="12" cy="12" r="7.5" fill="rgba(0, 0, 0, 0.55)" stroke="#fff" strokeWidth="1.2" />
        <path d="M9 9 L15 15 M15 9 L9 15" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
      {damageColor && <WeaponIcon imageUrl={damageGlyphUrl(damageType as number)} tinted label="" width="1.4em" height="1.4em" style={{ flex: 'none', color: damageColor }} />}
      <span style={{ color: '#fff' }}>{verb}</span>
      <span style={{ color: PICKUP_PROMPT.tint }}>{prompt.name}</span>
    </div>
  </div>
}

/**
 * The game's equipment slot, rightmost of the upper row (right of the grenade box): the carried
 * equipment's icon and its uses left (`equipmentSlotHud`); spent down to zero uses, the icon dims
 * until the equipment is gone.
 */
function EquipmentHud3d({ doc, rank, uses, locale }: { doc: ReplayDocumentReady; rank: number; uses: number | null; locale: ReplayLocale }) {
  const label = doc.abilityLabels?.[String(rank)]
  const name = catalogText(label, locale) ?? `rank ${rank}`
  return <span role="img" aria-label={uses === null ? name : `${name} ${uses}`} data-hud-equipment={label?.family ?? rank} style={{ ...SLOT_STYLE, minWidth: `${HUD_CORNER.equipmentSlotWidth}em`, opacity: uses === 0 ? 0.45 : 1 }}>
    {label?.img ? <SlotGlyph url={label.img} tinted={label.tinted} label={name} size={HUD_CORNER.equipmentIcon} /> : <span style={NAME_STYLE}>{name}</span>}
    {uses !== null && <span style={COUNT_STYLE}>{uses}</span>}
  </span>
}
