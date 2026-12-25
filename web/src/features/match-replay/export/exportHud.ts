// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { resolveToken } from '@/lib/accessibility/resolveToken'
import { formatClock, frameToMs, msToFrames } from '@/lib/replay/replayLogic'
import { scoreBarObjectivesAt } from '../model/scoreBarObjectives'
import { locationNameOf, pingFeedText, pingsOf, readPingFeed, seenPings } from '../model/replayPings'
import { FEED_EDGE_MARK, ensurePingGlyph, pingLineLook, pingPlateInk } from '../model/pingFeedLine'
import { displayPlayerName } from '@/lib/players/displayName'
import { ZONE_GAUGE_HOLD_MS } from '../layers/zoneStatesLayer'
import { paintScoreBarScreen, paintScoreObjectivesScreen, prepareScoreObjectives, scoreBarSides, scoreObjectivePaints, scoreSideOf } from '../ui/ScoreBar3d'
import { paintWarpedCpu } from '../ui/hudWarpPaint'
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'
import type { ReplayLocale } from '../i18n/i18n'
import { paintMedalFeed } from './exportMedalFeed'
import { hudClock, roundClockMsAt, readComboScore, readHud, readKillFeed, readKillPopups, readScoreHud, prepareHud, exportHudEm, HUD_CORNER, HUD_CORNER_BOX, hudCornerRows, HUD_RULE_ALPHA, KILL_FEED_ROW, killFeedRowHeight, killFeedRowTop, NAME_TAG, NAME_TAG_EM, NAME_TAG_PAD_X, NAME_TAG_PAD_Y, WEAPON_SLOT_ICON, weaponArtSize, type IconPx, ABILITY_SLOT, cornerEm, GRENADE_MARKER } from '../model/hud3d_logic'
import { ammoText } from '../model/batteryGauge'
import { FEED_PLATE_GRAY_LINEAR, feedPlateAlpha, feedPlateShown } from '../model/feedBackground'
import { hudOpacityContext, quadBoostFilter } from '../model/hudOpacity'
import { readFeedBackground } from '../settings/useReplay3dFeedBackground'
import { currentGameFov } from '../settings/useReplay3dFov'
import { readUiBloom } from '../settings/useReplay3dUiBloom'
import { getObserverState } from '../settings/observerColors'
import { AMMO_SHADOW_INK, cuiInk, WEAPON_BODY_INK, WEAPON_FILL_INK } from '../ui/hudColors'
import { SHIELD_CHASE_INK, SHIELD_CHASE_URL, SHIELD_QUAD_URL, shieldFlash } from '../model/shieldHud'
import { shieldBloomIntensity } from '../model/shieldBloom'
import { teamEmblemUrl } from '../model/teamEmblem'
import { SHIELD_BAR_H, SHIELD_BAR_W, SHIELD_CENTER } from '../ui/shieldBarGeometry'
import type { ReplayKill } from '../model/killFeedLogic'
import { displayClockMs, type ReplayWindowBounds } from '../model/replayWindow'
import { HUD_ICON_BODY_OPACITY, HUD_ICON_FILL_OPACITY, weaponFullIcon, weaponLineIcon } from '../model/weaponFullIcon'
import { hudGlyphCrops, hudGlyphFile, slotAltFit, slotGlyphFit, type GlyphCrop } from '../model/slotGlyphFit'
import { compositeSlotBackdrop } from '../ui/slotBackdropPaint'
import { PICKUP_PROMPT_LAYOUT } from '../model/pickupPrompt'
import { damageGlyphCornerUrl, damageGlyphUrl, damageTypeForIconUrl, DAMAGE_TYPE_COLOR, fetchDamageTypeIndex } from '../model/damageTypeGlyph'
import { tintedIconCanvas } from '../layers/replayDraw'
import { REPLAY_TEXT } from '../i18n/i18n'
import { catalogText } from '../i18n/catalogLabel'
import type { FilmAllegiance } from '@/lib/replay/filmAllegiance'
import { gameReticleAt, gameReticleScale, gameScopeAt, inkArgb } from '../model/aimHud'
import { paintReticleScreen, reticleScreenOf } from '../model/reticleScreens'
import { ensureReticleImages, reticleImage } from '../ui/reticleImages'
import { aimHudAt } from '../model/aimHud'
import { buildLivesByXuid } from '../model/livesPosition'
import { CALLOUT_LABEL, calloutName, calloutOfLivesAt, type PreparedCallouts } from '../model/mapCallouts'
import type { HeldWeapon } from '../scene3d/redReticle3d'
import { DAMAGE_ARC_URL, paintDamageArcs } from '../ui/damageArcPaint'
import { tintedChase } from '../ui/shieldChaseArt'
import { HEALTH_BAR_URL, SHIELD_BURST_URL, SHIELD_GLOW_URL } from '../model/shieldAlert'
import { alertArtOf, type ShieldAlertArt } from '../ui/shieldAlertPaint'
import { ensureHudFonts, GAME_TEXT, gameTextCanvas, HUD_CANVAS_ROWS, HUD_FONT_FAMILY } from '../ui/hudFonts'
import { drawRecorder, killIdsOf, ledgerId } from '../scene3d/drawRecorder3d'
import { isReticleOutlineOpacity, isReticleOutlineThickness, RETICLE_OUTLINE_OPACITY_DEFAULT, RETICLE_OUTLINE_OPACITY_KEY, RETICLE_OUTLINE_THICKNESS_DEFAULT, RETICLE_OUTLINE_THICKNESS_KEY, reticleOutlineValues } from '../model/reticleOutline'
import { readStoredFlag, readStoredNumber } from '../settings/replayPreferences'
import { KILL_FEED_KEY, NAMEPLATE_KEY, NAMEPLATE_TOP_KEY, SCORE_BAR_KEY } from '../settings/useReplayOverlays'
import { loadNameplates, nameplateFor, paintNameplate } from '../model/nameplates'
import { exportShieldScreen } from './exportShieldScreen'

/** `color-mix(in srgb, color, #000 65%)` in hex: darken `hex` toward black by `amount` (0..1). */
function mixSrgb(hex: string, amount: number): string {
  const h = hex.replace(/^#/, '')
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
  const r = parseInt(full.slice(0, 2), 16), g = parseInt(full.slice(2, 4), 16), b = parseInt(full.slice(4, 6), 16)
  const mix = (c: number) => Math.round(c * amount)
  return `#${[mix(r), mix(g), mix(b)].map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

/** `color-mix(in srgb, tint share, base)` in hex: `base` moved toward `tint` by `share` (0..1). */
function mixToward(tint: string, base: string, share: number): string {
  const rgb = (hex: string) => { const h = hex.replace(/^#/, ''); const f = h.length === 3 ? h.split('').map((c) => c + c).join('') : h; return [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16)) }
  const a = rgb(tint), b = rgb(base)
  return `#${b.map((v, i) => Math.round(v + (a[i] - v) * share).toString(16).padStart(2, '0')).join('')}`
}

// THE WATCHED PLAYER'S NAME, TOP LEFT (script exports): same left inset as the kill feed
// (w * 0.03), near the top of the frame, clear of the kill feed's first row (which hangs from
// KILL_FEED_TOP_SHARE). The size is the kill feed's name size (size * 0.48) at 1.5x, the team
// color of the score bar / kill feed, and the HUD's dark shadow for legibility.
export const WATCHED_NAME_EM = 0.48 * 1.5 // 1.5x the kill feed's name size
export const WATCHED_NAME_TOP_SHARE = 0.03 // top inset, as a share of the frame's height

/** The kill feed's text in a frame `frameHeight` pixels tall: the live feed's `GAME_TEXT.killFeed` on the 2160-row canvas. */
export function killFeedText(frameHeight: number) {
  return gameTextCanvas(GAME_TEXT.killFeed, frameHeight / HUD_CANVAS_ROWS)
}

/** The place label's text in a frame `frameHeight` pixels tall: the live label's `GAME_TEXT.place` on the 2160-row canvas. */
export function placeText(frameHeight: number) {
  return gameTextCanvas(GAME_TEXT.place, frameHeight / HUD_CANVAS_ROWS)
}

/** What the export HUD draws beyond the followed player's own state. */
export interface ExportHudOptions {
  /**
   * First person (`hudLevel` 'full'): the aim, i.e. the hip reticle and the ADS overlays. Third
   * person draws the rest of the HUD without it, as the screen does.
   */
  aim?: boolean
  /** The map's named areas the view already loaded: the place label, bottom left. */
  callouts?: PreparedCallouts | null
  /** The scene's red-reticle test at the frame just rendered (`ReplayScene3d.redReticle`). */
  redReticle?: (frame: number, allegiance: Pick<FilmAllegiance, 'ofXuid'>, held: HeldWeapon | null) => boolean
  /**
   * Paint the HUD player's gamertag top left (script exports: the watched player's name). Off by
   * default; toggled per frame by the fourth `showName` argument of the returned paint function.
   */
  watchedName?: boolean
  /**
   * The live 3D view's height in CSS pixels when the export began (`Replay3DExportEntry.viewHeight`):
   * the HUD's em takes the same share of the frame's height as it does of that view (`exportHudEm`).
   * Absent, the frame's own height stands for the view.
   */
  liveViewHeight?: number | null
}

export async function createExportHud(doc: ReplayDocumentReady, xuid: string, kills: readonly ReplayKill[], playWindow: ReplayWindowBounds | null, timeLimitMs: number | null, locale: ReplayLocale, options: ExportHudOptions = {}) {
  const source = prepareHud(doc, xuid, kills)
  // The kills' ledger ids, for an export's draw records (drawRecorder3d).
  const killIds = killIdsOf(kills)
  const names = new Map(doc.roster.map((p) => [p.xuid, p.name || p.xuid]))
  const lives = buildLivesByXuid(doc.tracks)
  const white = '#eaf2f5'
  const weaponInk = resolveToken('replay-hud-weapon')
  const magInk = resolveToken('replay-hud-weapon-mag')
  const reserveInk = resolveToken('replay-hud-weapon-reserve')
  const aimOn = options.aim === true
  // The game's reticle screens, served by the HUD set, before the first frame is painted.
  if (aimOn) await ensureReticleImages()
  const urls = new Set<string>()
  for (const label of Object.values(doc.weaponLabels ?? {})) if (label.img) { urls.add(weaponFullIcon(label.img).url); const line = weaponLineIcon(label.img); urls.add(line.url); if (line.body) urls.add(line.body); if (line.fill) urls.add(line.fill) }
  for (const label of Object.values(doc.grenadeLabels ?? {})) if (label.img) urls.add(label.img)
  // The ping lines' glyph (`ReplayHudFeed3d`), for a film with pings.
  const pings = pingsOf(doc)
  const pingGlyph = pings.length > 0 ? await ensurePingGlyph().catch(() => null) : null
  if (pingGlyph) urls.add(pingGlyph)
  for (const label of Object.values(doc.abilityLabels ?? {})) if (label.img) urls.add(label.img)
  for (const kill of kills) if (kill.weaponImageUrl) urls.add(weaponFullIcon(kill.weaponImageUrl).url)
  // The personal feed's medal icons (`exportMedalFeed`), loaded before the first frame.
  for (const kill of kills) for (const medal of kill.medals ?? []) if (medal.imageUrl) urls.add(medal.imageUrl)
  // The game's shield bar quad, awaited with the icons so the first exported frame has it: the
  // bar masks to the quad's alpha whenever the player's life carries shield samples (damage
  // events are not involved, so this is not gated on them, as the chase bitmap below is).
  urls.add(SHIELD_QUAD_URL)
  // The game's empty-shield glow, break burst and health strip (`model/shieldAlert`): shown with
  // the bar whenever the shield empties or drops, so they preload with every build (as the quad does).
  urls.add(SHIELD_GLOW_URL)
  urls.add(SHIELD_BURST_URL)
  urls.add(HEALTH_BAR_URL)
  // The game's team emblems (the score bar's outer ends, `ScoreBar3d`): one per camp the document's score
  // timeline names, so a document without a score layer preloads none.
  for (const team of doc.scoreTimeline?.teams ?? []) {
    const emblem = teamEmblemUrl(team.teamId)
    if (emblem) urls.add(emblem)
  }
  // The game's damage-arc bitmap, awaited with the icons so the first exported frame has it
  // (only when the match has damage events: without them no arc is ever drawn).
  if (doc.damages?.length) {
    urls.add(DAMAGE_ARC_URL)
    // The game's chase-band bitmap too: the band only ever shows right after a hit.
    urls.add(SHIELD_CHASE_URL)
  }
  // The pickup prompt's damage-type glyph (damageTypeGlyph.ts): every frame preloaded so the
  // first exported frame to show a prompt already has its glyph, whichever damage type it is.
  for (let frame = 1; frame <= 6; frame++) { urls.add(damageGlyphUrl(frame)); urls.add(damageGlyphCornerUrl(frame)) }
  // The built icon set's own per-weapon damage type (same fetch PickupPrompt3d uses), awaited
  // here so the synchronous per-frame draw below can read it without a round trip.
  const damageTypeByIndex = await fetchDamageTypeIndex()
  // The HUD player's Halo nameplate (`model/nameplates`): the match's cards fetched and decoded before the first frame.
  const nameplate = nameplateFor(await loadNameplates(doc.matchId), xuid, names.get(xuid))
  const images = new Map<string, HTMLImageElement>()
  // The game's HUD faces, loaded before the first frame (a canvas draws with whatever face is
  // loaded at paint time, so a late font would change the text mid-video).
  const fontsReady = ensureHudFonts()
  // The score bar's objective icons (CTF flags, zone letters): the bar's own style and images,
  // decoded before the first frame, for a film with flags or zones only.
  const objectivesReady = (doc.flagCarries?.length ?? 0) > 0 || (doc.zoneStates?.length ?? 0) > 0 ? prepareScoreObjectives() : Promise.resolve(false)
  // The slot glyphs' crops in their atlas images (`slotGlyphFit`), read before the first frame.
  const glyphCrops = new Map<string, GlyphCrop>()
  const glyphDirs = new Set<string>()
  for (const label of [...Object.values(doc.grenadeLabels ?? {}), ...Object.values(doc.abilityLabels ?? {})]) {
    const at = label.img ? hudGlyphFile(label.img) : null
    if (at) glyphDirs.add(at.dir)
  }
  const loadImage = (url: string) => new Promise<void>((resolve) => {
    const img = new Image()
    img.onload = () => { images.set(url, img); resolve() }
    img.onerror = () => resolve()
    img.src = url
  })
  // With each set's crops, its slots' alt sprites (the grenades' silhouettes, `slotAltFit`) are
  // loaded before the first frame too; a set built before them names none.
  const cropsReady = Promise.all([...glyphDirs].map((dir) => hudGlyphCrops(dir).then((m) => {
    const alts: Promise<void>[] = []
    for (const [file, c] of m) {
      glyphCrops.set(`${dir}${file}`, c)
      if (c.alt) alts.push(loadImage(`${dir}${c.alt.file}`))
    }
    return Promise.all(alts)
  })))
  const glyphCropOf = (url: string | undefined) => {
    const at = url ? hudGlyphFile(url) : null
    return at ? { dir: at.dir, crop: glyphCrops.get(`${at.dir}${at.file}`) } : null
  }
  const glyphPlace = (url: string | undefined, box: readonly [number, number]) => {
    const c = glyphCropOf(url)?.crop
    return c ? slotGlyphFit(c, box) : null
  }
  const altPlace = (url: string | undefined, box: readonly [number, number]) => {
    const at = glyphCropOf(url)
    return at ? slotAltFit(at.dir, at.crop, box) : null
  }
  const [, scoreObjectives] = await Promise.all([fontsReady, objectivesReady, cropsReady, ...[...urls].map(loadImage)])
  // The alert's bitmaps recolored once (the shield screen's drawn alert art).
  let alertArt: ShieldAlertArt | null = null
  const alertArtNow = () => (alertArt ??= alertArtOf(images.get(SHIELD_GLOW_URL), images.get(SHIELD_BURST_URL), images.get(HEALTH_BAR_URL)))
  const painted = new Map<string, HTMLCanvasElement>()
  /** A loaded icon's natural pixel size (the served crop's), null when it did not load. */
  const iconPx = (url: string): IconPx | null => { const img = images.get(url); return img && img.naturalWidth > 0 && img.naturalHeight > 0 ? { w: img.naturalWidth, h: img.naturalHeight } : null }
  function icon(ctx: CanvasRenderingContext2D, url: string | undefined, color: string, tinted: boolean, mirror: boolean, x: number, y: number, w: number, h: number): boolean {
    const img = url ? images.get(url) : undefined
    if (!img || !url) return false
    const key = `${url}|${color}|${tinted}|${mirror}`
    let canvas = painted.get(key)
    if (!canvas) { canvas = tintedIconCanvas(img, color, { tinted, mirrored: mirror }); painted.set(key, canvas) }
    const scale = Math.min(w / canvas.width, h / canvas.height)
    const width = canvas.width * scale, height = canvas.height * scale
    ctx.drawImage(canvas, x + (w - width) / 2, y + (h - height) / 2, width, height)
    return true
  }
  return (ctx: CanvasRenderingContext2D, view: { width: number; height: number }, frame: number, showName?: boolean) => {
    // LIVE READ AT PAINT TIME: the team colors are a user preference that can change after the
    // HUD was built; resolving them here (not once above) keeps the export on the current colors.
    const ally = resolveToken('team-ally')
    const enemy = resolveToken('team-enemy')
    const { width: w, height: h } = view
    // The live HUD's em (`HUD_EM`, the `ReplayHud3d` font size the weapon corner, its slots, the
    // name tag and the pickup prompt are laid out in), as the same share of the frame's height it
    // takes of the live view: the export's own `7.7 + h * 0.0287` on the frame's height drew the
    // corner about 15% larger than a view taller than 1090 CSS px, where the live em stops at 39 px.
    const size = exportHudEm(h, options.liveViewHeight)
    const ath = readHud(source, frame, locale)
    const score = readScoreHud(source, frame, getObserverState().leftTeam)
    // The shield-break flood is in the 3D frame already (the scene's post chain, `shieldFlood`).
    ctx.save()
    ctx.fillStyle = white
    ctx.strokeStyle = white
    ctx.lineWidth = 1.5
    ctx.font = `700 ${size}px ${HUD_FONT_FAMILY}`
    ctx.textBaseline = 'middle'
    ctx.shadowColor = 'rgba(0,0,0,.8)'
    ctx.shadowBlur = 3
    // THE ADS OVERLAY FIRST, under every other HUD layer, as the live HUD stacks it: the app lays the
    // weapon's sight screen into the 3D image in its HUD pass (`hudLight('scope', ...)`, its canvas
    // hidden), whose order is reticle, scope, killBand, shield, corner (`HUD_LIGHT_SOURCES`), and the
    // score bar, clock and feeds are page layers over that image. So the scope's shade darkens the
    // 3D view only, never the shield, the clock or the feeds (the export painted it after them and
    // dimmed them nearly out while scoped: t67 frames 57.6 to 59.5).
    // The magnifications are the weapon's sight's own (the HUD set), the ones the 3D view zooms by, so
    // the scope's readout and the reticle's cones read the zoomed field as the live HUD's do.
    const aim = aimOn && ath ? aimHudAt(doc, xuid, frame, ath.label?.key, reticleScreenOf(ath.label?.key)?.weapon.mags ?? null, null, ath.weaponId, currentGameFov()) : null
    const scope = aim?.gameScope && ath ? gameScopeAt(ath.label?.key, aim.zoom, ath.ammo?.mag) : null
    if (scope) {
      ctx.save()
      ctx.shadowBlur = 0
      ctx.shadowColor = 'transparent'
      paintReticleScreen(ctx, scope, w / 2, h / 2, gameReticleScale(h), reticleImage)
      ctx.restore()
    }
    // The match clock, bottom center: drawn with or without the score bars, as the live HUD's
    // banner is (`ReplayHud3d`: shown when the bars are, or when the document has no score layer).
    // The viewer's Score bar and Kill feed switches (`useReplayOverlays`), read at paint time: the
    // export follows them as the live HUD does.
    const scoreBarShown = readStoredFlag(SCORE_BAR_KEY, true)
    const killFeedShown = readStoredFlag(KILL_FEED_KEY, true)
    if (scoreBarShown && (score || !source.score)) {
      // THE GAME'S SCORE BAR SCREEN, the live HUD's own paint (`ScoreBar3d`: `scoreBarSides`,
      // `scoreSideOf`, `paintScoreBarScreen`): meters, scores, emblems and the clock painted flat
      // and bent through the mode warp, here on the CPU reference path. Its objective icons
      // (`scoreBarObjectivesAt`) go over it through the same warp.
      const sides = scoreBarSides(score)
      const dpr = ctx.getTransform?.()?.a || 1
      ctx.save()
      ctx.shadowBlur = 0
      ctx.shadowColor = 'transparent'
      ctx.globalAlpha = 1
      const image = (url: string) => images.get(url) ?? null
      // The film's own round clock (`roundClock`, schema 159) wins when the document has it; older
      // documents and films without the component keep the computed clock unchanged.
      const clockMs = roundClockMsAt(doc.roundClock, frame) ?? hudClock(timeLimitMs, displayClockMs(frameToMs(frame, doc), playWindow))
      paintScoreBarScreen(ctx, scoreSideOf(sides.left, image), scoreSideOf(sides.right, image), formatClock(clockMs), w, h, dpr, paintWarpedCpu)
      if (drawRecorder.on) for (const side of [sides.left, sides.right]) if (side) drawRecorder.mark(ledgerId.score(side.teamId, side.score), 'exportHud/score')
      if (score && scoreObjectives) {
        const objectives = scoreBarObjectivesAt(doc, Math.floor(frame), source.allegiance.ofTeam, score.allyOnLeft, msToFrames(ZONE_GAUGE_HOLD_MS, doc))
        paintScoreObjectivesScreen(ctx, scoreObjectivePaints(objectives), w, h, dpr, paintWarpedCpu)
      }
      ctx.restore()
    }
    if (ath) {
      if (ath.shieldState) {
        // The shield bar, the same bar as `ShieldBar3d`: when the game's own quad bitmap is
        // loaded, the bar is painted in the quad's 940x80 unit box and masked to the quad's
        // alpha; before that it is the hand-made bar in its 1000x74 unit box. Both are scaled
        // and centered where the export already put the old bar.
        const bw = Math.min(h * 0.5, w * 0.9)
        const ox = (w - bw) / 2, oy = h * 0.08
        const state = ath.shieldState.state
        const low = state === 'low'
        const alert = low || state === 'broken'
        const flash = shieldFlash(frameToMs(ath.shieldState.since, doc), frameToMs(frame, doc))
        const alertInk = resolveToken('replay-hud-shield-alert')
        const mainInk = low ? alertInk : resolveToken('replay-hud-shield')
        const deepInk = low ? mixSrgb(alertInk, 0.65) : resolveToken('replay-hud-shield-deep')
        const trackInk = resolveToken('replay-hud-shield-track')
        const rimInk = resolveToken('replay-hud-shield-rim')
        const quadBitmap = images.get(SHIELD_QUAD_URL)
        if (quadBitmap) {
          // THE GAME'S SHIELD SCREEN, the same paint as the live HUD's `ShieldScreen3d`
          // (`paintShieldScreen`, bent by its served warp, its light by `paintShieldLight`),
          // composited into the frame as the 3D view's HUD pass composites it (`exportShieldScreen`).
          const stateAgeMs = frameToMs(frame, doc) - frameToMs(ath.shieldState.since, doc)
          exportShieldScreen(ctx, { w, h }, {
            fraction: ath.shieldState.fraction, chase: ath.shieldState.chase, state, flash, stateAgeMs, health: ath.health ?? null,
            bloom: readUiBloom() ? shieldBloomIntensity(state, stateAgeMs) : 0,
          }, { quad: quadBitmap, chase: images.get(SHIELD_CHASE_URL), alert: alertArtNow() })        } else {
          // LEGACY: the hand-made glass bar as `ShieldBar3d` draws it before the quad loads.
          const bh = bw * SHIELD_BAR_H / SHIELD_BAR_W
          const s = bw / SHIELD_BAR_W
          const pulse = alert ? 0.35 + 0.65 * flash : 1
          const half = SHIELD_CENTER * Math.max(0, Math.min(1, ath.shieldState.fraction))
          const toX = (u: number) => ox + u * s
          const toY = (v: number) => oy + v * s
          // The bar's glass: track fill under the bar outline.
          const barPath = () => {
            ctx.beginPath()
            ctx.moveTo(toX(20), toY(6)); ctx.quadraticCurveTo(toX(500), toY(34), toX(980), toY(6))
            ctx.lineTo(toX(1000), toY(40)); ctx.lineTo(toX(988), toY(56))
            ctx.quadraticCurveTo(toX(500), toY(86), toX(12), toY(56))
            ctx.lineTo(toX(0), toY(40)); ctx.closePath()
          }
          barPath()
          ctx.fillStyle = trackInk; ctx.fill()
          if (state === 'broken') { ctx.fillStyle = alertInk; ctx.globalAlpha = 0.18 * flash; ctx.fill(); ctx.globalAlpha = 1 }
          if (half > 0) {
            // The fill: the center band, clipped to the bar, with the gradient bright at the center.
            const grad = ctx.createLinearGradient(toX(0), 0, toX(1000), 0)
            grad.addColorStop(0, deepInk); grad.addColorStop(0.5, mainInk); grad.addColorStop(1, deepInk)
            ctx.save()
            ctx.clip()
            ctx.globalAlpha = low ? 0.45 + 0.45 * flash : 0.82
            ctx.fillStyle = grad
            ctx.fillRect(toX(SHIELD_CENTER - half), oy, 2 * half * s, bh)
            ctx.globalAlpha = 1
            // The glass light: a gloss line under the top edge and two faint streaks.
            ctx.beginPath()
            ctx.moveTo(toX(24), toY(11)); ctx.quadraticCurveTo(toX(500), toY(39), toX(976), toY(11))
            ctx.strokeStyle = '#fff'; ctx.globalAlpha = 0.45; ctx.lineWidth = 6 * s; ctx.stroke()
            ctx.globalAlpha = 0.1; ctx.lineWidth = 3 * s
            ctx.beginPath()
            ctx.moveTo(toX(0), toY(30)); ctx.quadraticCurveTo(toX(500), toY(58), toX(1000), toY(30))
            ctx.moveTo(toX(0), toY(44)); ctx.quadraticCurveTo(toX(500), toY(72), toX(1000), toY(44))
            ctx.stroke()
            ctx.globalAlpha = 1
            // `recharging`: the fill's growing edges, marked with the rim color.
            if (state === 'recharging' && half < SHIELD_CENTER) {
              ctx.globalAlpha = 0.9
              ctx.strokeStyle = rimInk; ctx.lineWidth = 2
              ctx.beginPath(); ctx.moveTo(toX(SHIELD_CENTER - half), toY(0)); ctx.lineTo(toX(SHIELD_CENTER - half), toY(SHIELD_BAR_H))
              ctx.moveTo(toX(SHIELD_CENTER + half), toY(0)); ctx.lineTo(toX(SHIELD_CENTER + half), toY(SHIELD_BAR_H))
              ctx.stroke()
              ctx.globalAlpha = 1
            }
            ctx.restore()
          }
          // The chase band: the shield just lost, from the live fill out to the lagging chase
          // (`shieldHud.chase`), additive over the fill, the game's `shield_chase` quad. Outside the
          // fill's branch: a hit that empties the shield (fill 0) still shows the band it took off.
          const chaseHalf = SHIELD_CENTER * Math.max(0, Math.min(1, ath.shieldState.chase))
          if (chaseHalf > half) {
            ctx.save()
            barPath()
            ctx.clip()
            ctx.globalCompositeOperation = 'lighter'
            const chaseBitmap = images.get(SHIELD_CHASE_URL)
            if (chaseBitmap) {
              // The game's bitmap stretched to the bar's box, revealed by clipping to the band's
              // two x ranges: INFERRED the clip equals the game's B-threshold reveal (the ramp is
              // linear in x, 128 at the center) to within a few pixels.
              ctx.beginPath()
              ctx.rect(toX(SHIELD_CENTER - chaseHalf), oy, (chaseHalf - half) * s, bh)
              ctx.rect(toX(SHIELD_CENTER + half), oy, (chaseHalf - half) * s, bh)
              ctx.clip()
              ctx.drawImage(tintedChase(chaseBitmap), ox, oy, bw, bh)
            } else {
              // The bitmap not loaded: the flat tinted band it replaces.
              ctx.fillStyle = SHIELD_CHASE_INK
              ctx.fillRect(toX(SHIELD_CENTER - chaseHalf), oy, (chaseHalf - half) * s, bh)
              ctx.fillRect(toX(SHIELD_CENTER + half), oy, (chaseHalf - half) * s, bh)
            }
            ctx.restore()
          }
          // The rim: the bar outline, pale blue at rest, pulsing red when low or broken.
          ctx.beginPath()
          ctx.moveTo(toX(20), toY(6)); ctx.quadraticCurveTo(toX(500), toY(34), toX(980), toY(6))
          ctx.lineTo(toX(1000), toY(40)); ctx.lineTo(toX(988), toY(56))
          ctx.quadraticCurveTo(toX(500), toY(86), toX(12), toY(56))
          ctx.lineTo(toX(0), toY(40)); ctx.closePath()
          ctx.strokeStyle = alert ? alertInk : rimInk; ctx.lineWidth = 1.25; ctx.lineJoin = 'round'; ctx.globalAlpha = alert ? pulse : 0.9; ctx.stroke()
          ctx.globalAlpha = 1
        }
      }
      // The directional damage ring (`damageArcs`): the game's DamageArc bitmap, the same
      // layer as the live HUD (under the reticle, over the rest of the HUD).
      if (ath.shieldState) paintDamageArcs(ctx, ath.damageArcs ?? [], { x: w / 2, y: h / 2 }, h, images.get(DAMAGE_ARC_URL))
    }
    if (killFeedShown) paintFeed()
    // The hip reticle, over the rest (the ADS overlay was painted first, under everything).
    if (aim && ath) {
      const onEnemy = !!ath.weaponId && !!options.redReticle?.(frame, source.allegiance, { weaponId: ath.weaponId, zoomLevel: aim.zoom.level })
      const game = aim.reticleShown ? gameReticleAt(ath.label?.key, ath.hitTick, ath.killMark, onEnemy ? inkArgb(resolveToken('team-enemy')) : undefined, exportReticleOutline(), aim.sprint, aim.bloom, aim.alt, aim.vfovRad, aim.coneZoom, { canShoot: aim.canShoot, drawn: aim.drawn, charge: aim.charge }) : null
      // The weapon's own hip screen is the only hip reticle (a weapon whose data names none: the
      // template's hit tick and kill marker alone).
      if (game) paintReticleScreen(ctx, game.prims, w / 2, h / 2, gameReticleScale(h), reticleImage)
    }
    // The personal feed (score, medals, "Killed <name>"), over the reticle as the live HUD stacks
    // `ReplayKillPopup3d`: the same reads of the film frame, the same layout (`exportMedalFeed`).
    paintMedalFeed(ctx, view, readKillPopups(source, frame), readComboScore(source, frame), locale, images)
    // The place name under the game's motion tracker (`mapCallouts`), bottom left.
    const place = calloutName(calloutOfLivesAt(options.callouts ?? null, lives.get(xuid), frame), locale)
    if (place) {
      // The live label's text (`GAME_TEXT.place`: Industry Demi 36 on the 2160-row canvas, tracking
      // 80, its black (2, 4) shadow with no blur), on the frame's height.
      const text = placeText(h)
      const dpr = ctx.getTransform?.()?.a || 1
      ctx.save()
      ctx.globalAlpha = 1
      // White, as the live HUD's place label (`ReplayHud3d`, `data-hud-callout`).
      ctx.fillStyle = '#fff'
      ctx.font = text.font
      ctx.letterSpacing = text.letterSpacing
      if (text.shadow) { ctx.shadowColor = '#000'; ctx.shadowBlur = 0; ctx.shadowOffsetX = text.shadow[0] * dpr; ctx.shadowOffsetY = text.shadow[1] * dpr }
      ctx.textAlign = 'left'
      ctx.textBaseline = 'bottom'
      ctx.fillText(place.toLocaleUpperCase(locale), w * CALLOUT_LABEL.left, h * (1 - CALLOUT_LABEL.bottom))
      ctx.restore()
    }
    if (ath) {
      // THE CORNER LAYOUT OF THE LIVE HUD (`ReplayHud3d`): the upper row, from the right edge
      // leftward = the equipment box, the one grenade box and the away weapon (small, dimmed);
      // the mag | reserve and the in-hand weapon below; the in-hand weapon's name under it, only
      // right after a swap, fading as the game fades it.
      const right = w * (1 - HUD_CORNER_BOX.right)
      // The corner's thin rules (slot outlines, the rows' rules, the mag | reserve divider).
      // The live corner's rows (`hudCornerRows`, `HUD_CORNER_BOX`): the column stands on 94% of the
      // height and stacks the ammo row (padding, rules, its tallest item) and the slot row above it;
      // a CSS pixel is the frame's share of the live view's (the rules' 1 px floor).
      const cssPx = options.liveViewHeight && options.liveViewHeight > 0 ? h / options.liveViewHeight : 1
      const rows = hudCornerRows(h, size, cssPx, { mag: ammoText(ath.ammo) != null, reserve: ath.ammo?.res != null, weapon: !!ath.label?.img })
      const rule = rows.rule
      // One bordered box of the upper row: an icon (or its name when the image is not loaded),
      // a trailing number; laid out from its right edge leftward, its center line at `cy`.
      // Returns its left edge so the next item sits to its left.
      // The slot's size and its icon box come from `HUD_CORNER`, shared with the live HUD: the
      // icon and the count are centered together in the slot, `gap` apart.
      const slotY = rows.slotCenter, slotHeight = size * HUD_CORNER.slotHeight
      const box = (right: number, cy: number, text: string, img: string | undefined, tinted: boolean, num: number | null, alpha: number, minWidth: number, iconBox: readonly [number, number]): number => {
        ctx.font = `700 ${size * HUD_CORNER.countEm}px ${HUD_FONT_FAMILY}`
        const count = num != null ? String(num) : '', countWidth = ctx.measureText(count).width
        const width = size * iconBox[0], iconHeight = size * iconBox[1]
        const gap = count ? size * 0.15 : 0
        const hasIcon = !!img && images.has(img)
        const labelWidth = hasIcon ? width : text ? ctx.measureText(text).width : 0
        const boxWidth = Math.max(size * minWidth, labelWidth + gap + countWidth + size * 0.4)
        // The slot's backdrop, as the live HUD's: the slot screen's fill, dark center and bottom
        // light (`slotBackdrop.ts`), laid on the frame's pixels in linear light (the live HUD hands it
        // to the 3D view's HUD pass, which the export's frames do not run).
        // A slot holding nothing is drawn in its state 0 (`SLOT_EMPTY_STATE`): dark, at 0.7.
        const empty = !img && !text && num == null
        compositeSlotBackdrop(ctx, [{ x: right - boxWidth, y: cy - slotHeight / 2, w: boxWidth, h: slotHeight, empty }], 1)
        // The slot screen's glyph and count set no drop shadow (bd9fbb75 #e6a7160c, #ed0a027e).
        ctx.save(); ctx.globalAlpha = alpha; ctx.textAlign = 'left'; ctx.shadowColor = 'transparent'
        const contentX = right - boxWidth / 2 - (labelWidth + gap + countWidth) / 2
        ctx.fillStyle = weaponInk
        // The glyph where the game's fitted atlas image puts it (`slotGlyphFit`), else the whole box.
        const place = glyphPlace(img, [width, iconHeight])
        const gx = place ? contentX + width / 2 + place.dx - place.w / 2 : contentX, gy = place ? cy + place.dy - place.h / 2 : cy - iconHeight / 2
        const gw = place ? place.w : width, gh = place ? place.h : iconHeight
        // The slot's alt sprite (the grenades' silhouette, quad #d6043e15) under it, placed by its own
        // crop, at `HUD_CORNER.slotAlt`: opacity 0.4, the ink times the quad's `prop_tint_color` 0.639
        // grey. The tint multiplies the packed 8-bit color the screen shows as is (`cuiInk`), so the
        // canvas filter `brightness()` on the inked silhouette is that product. None without one.
        const alt = hasIcon ? altPlace(img, [width, iconHeight]) : null
        if (alt && images.has(alt.url)) {
          ctx.globalAlpha = alpha * HUD_CORNER.slotAlt.opacity; ctx.filter = `brightness(${HUD_CORNER.slotAlt.tint})`
          icon(ctx, alt.url, weaponInk, true, false, contentX + width / 2 + alt.place.dx - alt.place.w / 2, cy + alt.place.dy - alt.place.h / 2, alt.place.w, alt.place.h)
          ctx.globalAlpha = alpha; ctx.filter = 'none'
        }
        if (!icon(ctx, img, weaponInk, tinted, false, gx, gy, gw, gh) && text) ctx.fillText(text, contentX, cy)
        // The count sits above the slot's middle (`HUD_CORNER.countLift`).
        ctx.fillText(count, contentX + labelWidth + gap, cy - size * HUD_CORNER.countLift)
        ctx.restore()
        return right - boxWidth
      }
      // The carried equipment, rightmost: the icon and its uses left, dimmed when spent; with
      // none carried, the game's empty slot.
      let left = right
      if (ath.equipment) {
        const label = doc.abilityLabels?.[String(ath.equipment.rank)]
        left = box(left, slotY, catalogText(label, locale) ?? `rank ${ath.equipment.rank}`, label?.img, !!label?.tinted, ath.equipment.uses, ath.equipment.uses === 0 ? 0.45 : 1, HUD_CORNER.equipmentSlotWidth, HUD_CORNER.equipmentIcon)
      } else {
        left = box(left, slotY, '', undefined, false, null, 1, HUD_CORNER.equipmentSlotWidth, HUD_CORNER.equipmentIcon)
      }
      // The one grenade box the game draws at a time (`ath.grenade`); with none carried, the
      // slot stays empty (no icon, no 0). It overlaps the equipment slot by the abilities row's
      // gutter (-20 units, `HUD_CORNER.slotGutter`), as the live HUD's row does.
      const grenadeLabel = doc.grenadeLabels?.[ath.grenade.rank]
      const grenadeRight = left - size * HUD_CORNER.slotGutter
      left = ath.grenade.count > 0
        ? box(grenadeRight, slotY, ath.grenade.name, grenadeLabel?.img, !!grenadeLabel?.tinted, ath.grenade.count, 1, HUD_CORNER.grenadeSlotWidth, HUD_CORNER.grenadeIcon)
        : box(grenadeRight, slotY, '', undefined, false, null, 1, HUD_CORNER.grenadeSlotWidth, HUD_CORNER.grenadeIcon)
      // The slot markers under the grenade box (`GRENADE_MARKER`), as the live HUD's
      // `GrenadeMarkers3d`: one bar per type carried, the shown type's bright, over a dark outline.
      const markers = ath.grenade.markers ?? []
      if (markers.length > 0) {
        const m = GRENADE_MARKER, k = ABILITY_SLOT.scale, em = (u: number) => size * cornerEm(u * k)
        const mw = em(m.width * m.shape), mh = em(m.height * m.shape), pitch = em(m.pitch), o = em(m.outline)
        const top = slotY + slotHeight / 2 + em(m.top) + em(m.height * (1 - m.shape)) / 2, x0 = (left + grenadeRight) / 2 - (pitch * markers.length) / 2
        ctx.save(); ctx.shadowColor = 'transparent'
        markers.forEach((mk, i) => {
          const x = x0 + i * pitch + (pitch - mw) / 2
          ctx.globalAlpha = m.outlineOpacity; ctx.strokeStyle = '#000'; ctx.lineWidth = o
          ctx.beginPath(); ctx.roundRect(x - o / 2, top - o / 2, mw + o, mh + o, mh / 2 + o / 2); ctx.stroke()
          const look = mk.selected ? m.selected : m.other
          ctx.globalAlpha = look.opacity; ctx.fillStyle = weaponInk; ctx.filter = look.tint < 1 ? `brightness(${look.tint})` : 'none'
          ctx.beginPath(); ctx.roundRect(x, top, mw, mh, mh / 2); ctx.fill()
          ctx.filter = 'none'
        })
        ctx.restore()
      }
      // Each slot's frame is its screen's (#a41cfe10), drawn with its backdrop in `box`.
      // The away weapon: dimmed, its solid silhouette (the game's away slot draws the filled shape,
      // not the in-hand icon's line art: Halopedia HINF-OSHUD.png and HINF-LaunchSiteMangler.png),
      // at 0.6 of the in-hand box, its right edge the weapon slot's offset from the corner's right
      // edge (`awayWeaponLayout`), as the live HUD lays it.
      const awayIcon = ath.away?.label?.img ? weaponFullIcon(ath.away.label.img) : null
      if (awayIcon) {
        // An atlas icon at its own size (`weaponArtSize`, the away scale), else fitted to the box.
        const awayArt = (awayIcon.mirrored ? weaponArtSize(iconPx(awayIcon.url), WEAPON_SLOT_ICON.awayScale) : null) ?? HUD_CORNER.awayIcon
        const awayWidth = size * awayArt[0], awayHeight = size * awayArt[1]
        const awayRight = right - size * HUD_CORNER.awayRight
        ctx.save(); ctx.textAlign = 'right' // drawn solid, as the game's tour shows it (2026-12-03)
        if (!icon(ctx, awayIcon.url, weaponInk, !!ath.away?.label?.tinted, !awayIcon.mirrored, awayRight - awayWidth, slotY - awayHeight / 2, awayWidth, awayHeight)) ctx.fillText(catalogText(ath.away?.label, locale) ?? '', awayRight, slotY)
        ctx.restore()
      }
      const rowY = rows.ammoCenter
      const weapon = ath.label?.img ? weaponLineIcon(ath.label.img) : null
      // The box holds the row's place (the ammo sits left of it); an atlas icon draws at its own
      // size (`weaponArtSize`, the in-hand scale), right-aligned and centered on the row, as live.
      const iconWidth = size * HUD_CORNER.weaponIcon[0]
      const art = (weapon?.mirrored ? weaponArtSize(iconPx(weapon.url), WEAPON_SLOT_ICON.activeScale) : null) ?? HUD_CORNER.weaponIcon
      const artWidth = size * art[0], iconHeight = size * art[1]
      // The in-hand icon: its fill and body (`weaponLineIcon`), then its line art in the same box, in
      // the weapon slot screen's inks (f79ae875: fill #f15a5ec0 0.29 grey, body #dd409a3e 0.831 grey,
      // line art #5ecff193 white; no tint above them), with no shadow.
      ctx.save(); ctx.shadowColor = 'transparent'
      // The whole shape under the body (#f15a5ec0: 0.29 grey at 0.3).
      if (weapon?.fill) {
        ctx.save(); ctx.globalAlpha *= HUD_ICON_FILL_OPACITY
        icon(ctx, weapon.fill, WEAPON_FILL_INK, !!ath.label?.tinted, !weapon.mirrored, right - artWidth, rowY - iconHeight / 2, artWidth, iconHeight)
        ctx.restore()
      }
      if (weapon?.body) {
        ctx.save(); ctx.globalAlpha *= HUD_ICON_BODY_OPACITY
        icon(ctx, weapon.body, WEAPON_BODY_INK, !!ath.label?.tinted, !weapon.mirrored, right - artWidth, rowY - iconHeight / 2, artWidth, iconHeight)
        ctx.restore()
      }
      const hasWeapon = weapon && icon(ctx, weapon.url, resolveToken('replay-hud-weapon'), !!ath.label?.tinted, !weapon.mirrored, right - artWidth, rowY - iconHeight / 2, artWidth, iconHeight)
      ctx.restore()
      ctx.textAlign = 'right'
      // "mag | reserve": both white, the magazine count left of the reserve and larger, the game's thin
      // upright rule between them; both with the screen's drop shadow (f79ae875 #edcb308a, #e4818e4c:
      // offset 2, 2 and radius 2 canvas units, linear 0.184 grey).
      // The icon's margin and the row's item gap before the reserve.
      const ammoGap = size * HUD_CORNER_BOX.ammoGap
      const ammoX = right - (hasWeapon ? iconWidth + size * HUD_CORNER.weaponGap + ammoGap : 0)
      const mag = ammoText(ath.ammo) ?? null
      const reserve = ath.ammo?.res != null ? String(ath.ammo.res) : ''
      const magFont = `${HUD_CORNER.magWeight} ${size * HUD_CORNER.magEm}px ${HUD_FONT_FAMILY}`
      ctx.font = `400 ${size * HUD_CORNER.reserveEm}px ${HUD_FONT_FAMILY}`
      const reserveWidth = reserve ? ctx.measureText(reserve).width : 0
      const dividerX = ammoX - reserveWidth - ammoGap - rule / 2
      const unit = h / 2160
      ctx.save(); ctx.shadowColor = AMMO_SHADOW_INK; ctx.shadowOffsetX = 2 * unit; ctx.shadowOffsetY = 2 * unit; ctx.shadowBlur = 2 * unit
      if (reserve) { ctx.fillStyle = reserveInk; ctx.fillText(reserve, ammoX, rowY) }
      const magRight = reserve && mag != null ? dividerX - rule / 2 - ammoGap : ammoX
      ctx.font = magFont
      if (mag != null) { ctx.fillStyle = magInk; ctx.fillText(mag, magRight, rowY) }
      ctx.restore()
      ctx.font = magFont
      const rowLeft = mag != null ? magRight - ctx.measureText(mag).width : ammoX - reserveWidth
      ctx.save(); ctx.globalAlpha = HUD_RULE_ALPHA; ctx.strokeStyle = weaponInk; ctx.lineWidth = rule
      ctx.beginPath()
      if (reserve && mag != null) { ctx.moveTo(dividerX, rowY - rows.dividerHalf); ctx.lineTo(dividerX, rowY + rows.dividerHalf) }
      // The game's rules above and below the ammo and weapon row, from just left of the count to
      // the weapon's right end.
      for (const y of [rows.upperRule, rows.lowerRule]) { ctx.moveTo(rowLeft - size * HUD_CORNER_BOX.ammoPadLeft, y); ctx.lineTo(right, y) }
      ctx.stroke(); ctx.restore()
      // The in-hand weapon's name tag, under the in-hand row, right-aligned, fading with the game:
      // a dark translucent plate behind the letters, the whole thing at the tag's opacity.
      if (ath.nameTag) {
        ctx.save(); ctx.globalAlpha = ath.nameTag.opacity
        // The live tag's box (`NAME_TAG_*`): text and padding in ems of the tag's text, the
        // box's right edge flush with the corner, the text right-aligned inside its padding.
        // As the live `NameTag3d` (`NAME_TAG`, the weapon screen f79ae875): the plate at 0.4 black,
        // the name tinted toward the weapon's damage color, and left of the plate a square chip in
        // that color at half strength with the damage-type glyph.
        // The tag hangs `nameTagGap` of its own em under the column's bottom edge.
        const tagSize = size * NAME_TAG_EM
        const padX = NAME_TAG_PAD_X * tagSize, boxH = (1 + 2 * NAME_TAG_PAD_Y) * tagSize
        const tagY = rows.bottom + HUD_CORNER_BOX.nameTagGap * tagSize + boxH / 2
        const tagAlpha = ath.nameTag.opacity
        ctx.font = `500 ${tagSize}px ${HUD_FONT_FAMILY}`
        ctx.letterSpacing = `${NAME_TAG.tracking * tagSize}px`
        ctx.textAlign = 'right'
        ctx.textBaseline = 'middle'
        const tagWidth = ctx.measureText(ath.nameTag.text).width
        const plateLeft = right - tagWidth - 2 * padX
        ctx.globalAlpha = tagAlpha * NAME_TAG.plateOpacity
        ctx.fillStyle = '#000'
        ctx.fillRect(plateLeft, tagY - boxH / 2, tagWidth + 2 * padX, boxH)
        const damageType = damageTypeForIconUrl(ath.label?.img, damageTypeByIndex)
        const damageColor = damageType === null ? null : DAMAGE_TYPE_COLOR[damageType] ?? null
        if (damageColor && damageType !== null) {
          ctx.globalAlpha = tagAlpha * NAME_TAG.chipOpacity
          ctx.fillStyle = mixSrgb(damageColor, NAME_TAG.chipShade)
          ctx.fillRect(plateLeft - boxH, tagY - boxH / 2, boxH, boxH)
          ctx.globalAlpha = tagAlpha
          const glyph = boxH * NAME_TAG.glyphShare
          icon(ctx, damageGlyphCornerUrl(damageType), damageColor, true, false, plateLeft - boxH / 2 - glyph / 2, tagY - glyph / 2, glyph, glyph)
        }
        ctx.globalAlpha = tagAlpha * NAME_TAG.textOpacity
        ctx.fillStyle = damageColor ? mixToward(damageColor, white, NAME_TAG.textTint) : white
        ctx.fillText(ath.nameTag.text, right - padX, tagY)
        ctx.restore()
      }
      // The pickup prompt (`pickupPrompt`), as the live HUD lays it out: the weapon's line art over
      // "(X) PICK UP NAME", centered; the button ring is the same drawn stand-in.
      if (ath.prompt) {
        const P = PICKUP_PROMPT_LAYOUT
        const textSize = size * P.em, lineY = h * P.top
        ctx.save()
        ctx.font = `600 ${textSize}px ${HUD_FONT_FAMILY}`
        ctx.letterSpacing = `${P.trackingEm * textSize}px`
        ctx.textBaseline = 'middle'
        ctx.textAlign = 'left'
        const verb = REPLAY_TEXT[locale].pickupPromptVerb.toLocaleUpperCase(locale)
        const gap = 0.45 * textSize, ring = 1.6 * textSize
        const verbW = ctx.measureText(verb).width, nameW = ctx.measureText(ath.prompt.name).width
        // The damage-type glyph (damageTypeGlyph.ts), between the button ring and the verb,
        // skipped for None/Melee (no color entry) or a weapon not in the built icon set's index.
        const damageType = damageTypeForIconUrl(ath.prompt.label.img, damageTypeByIndex)
        const damageColor = damageType === null ? null : DAMAGE_TYPE_COLOR[damageType]
        const glyph = damageColor ? 1.1 * textSize : 0
        const glyphSpan = damageColor ? glyph + gap : 0
        let x = w / 2 - (ring + gap + glyphSpan + verbW + gap + nameW) / 2
        const cx = x + ring / 2, k = ring / 24
        ctx.lineWidth = 1.5 * k; ctx.strokeStyle = P.tint; ctx.globalAlpha = 0.9
        ctx.beginPath(); ctx.arc(cx, lineY, 11 * k, 0, Math.PI * 2); ctx.stroke()
        ctx.globalAlpha = 1
        ctx.fillStyle = 'rgba(0,0,0,0.55)'; ctx.strokeStyle = white; ctx.lineWidth = 1.2 * k
        ctx.beginPath(); ctx.arc(cx, lineY, 7.5 * k, 0, Math.PI * 2); ctx.fill(); ctx.stroke()
        ctx.lineWidth = 1.8 * k; ctx.lineCap = 'round'
        ctx.beginPath(); ctx.moveTo(cx - 3 * k, lineY - 3 * k); ctx.lineTo(cx + 3 * k, lineY + 3 * k); ctx.moveTo(cx + 3 * k, lineY - 3 * k); ctx.lineTo(cx - 3 * k, lineY + 3 * k); ctx.stroke()
        x += ring + gap
        if (damageColor) {
          icon(ctx, damageGlyphUrl(damageType as number), damageColor, true, false, x, lineY - glyph / 2, glyph, glyph)
          x += glyphSpan
        }
        ctx.fillStyle = white; ctx.fillText(verb, x, lineY)
        ctx.fillStyle = P.tint; ctx.fillText(ath.prompt.name, x + verbW + gap, lineY)
        const art = ath.prompt.label.img ? weaponLineIcon(ath.prompt.label.img) : null
        if (art) {
          const iw = size * P.iconEm[0], ih = size * P.iconEm[1]
          ctx.globalAlpha = 0.85
          if (art.body) {
            ctx.save(); ctx.globalAlpha *= HUD_ICON_BODY_OPACITY
            icon(ctx, art.body, weaponInk, !!ath.prompt.label.tinted, !art.mirrored, w / 2 - iw / 2, lineY - textSize * 0.5 - size * 0.35 - ih, iw, ih)
            ctx.restore()
          }
          icon(ctx, art.url, weaponInk, !!ath.prompt.label.tinted, !art.mirrored, w / 2 - iw / 2, lineY - textSize * 0.5 - size * 0.35 - ih, iw, ih)
        }
        ctx.restore()
      }
    }
    ctx.restore()

    // THE HUD PLAYER'S NAMEPLATE's placement, resolved once for this frame: the nameplate draws at
    // all when the viewer's Nameplate switch is on and, for a script export, the frame has its
    // subject; it lands TOP LEFT with the Nameplate-at-top switch, else bottom left above the place
    // label. The plain watched name below stands down when the nameplate takes that corner, so the
    // two never draw the same name twice in the same spot.
    const nameplateShown = !!nameplate && readStoredFlag(NAMEPLATE_KEY, true) && (!options.watchedName || showName)
    const nameplateAtTop = nameplateShown && readStoredFlag(NAMEPLATE_TOP_KEY, false)

    // THE WATCHED PLAYER'S NAME, top left: the roster name, uppercase, in the player's team color
    // as the kill feed / score bar color that team, with the HUD's dark shadow, clear of the kill
    // feed. Only for a script export with a subject (a free shot looking at a player, or a POV).
    if (options.watchedName && showName && !nameplateAtTop) {
      const name = names.get(xuid) ?? xuid
      const align = source.allegiance.ofXuid(xuid)
      const color = align === true ? ally : align === false ? enemy : white
      ctx.save()
      ctx.font = `600 ${size * WATCHED_NAME_EM}px ${HUD_FONT_FAMILY}`
      ctx.textAlign = 'left'
      ctx.textBaseline = 'top'
      ctx.shadowColor = 'rgba(0,0,0,.8)'
      ctx.shadowBlur = 3
      ctx.fillStyle = color
      ctx.fillText(name.toLocaleUpperCase(locale), w * 0.03, h * WATCHED_NAME_TOP_SHARE)
      ctx.restore()
    }

    // THE HUD PLAYER'S NAMEPLATE, bottom left above the place label (`NAMEPLATE_LAYOUT`), as the live
    // `FollowedNameplate3d` draws it, at the viewer's Nameplate switch. A script export shows it only
    // while the frame has a subject (as its watched name); `nameplateAtTop` puts it top left instead.
    if (nameplateShown) {
      paintNameplate(ctx, nameplate, w, h, HUD_FONT_FAMILY, nameplateAtTop)
    }

    /** The kill feed, left, hanging from KILL_FEED_TOP_SHARE, newest row last; leaves the alpha at 1. */
    function paintFeed() {
      // The live feed's text (`GAME_TEXT.killFeed`, sized on the view's height) and its row layout
      // (`KILL_FEED_ROW`, `killFeedRowTop`), on the frame's height.
      const text = killFeedText(h)
      const em = text.px, row = KILL_FEED_ROW, rowHeight = killFeedRowHeight(em)
      ctx.save()
      ctx.fillStyle = white; ctx.font = text.font; ctx.letterSpacing = text.letterSpacing; ctx.textAlign = 'left'
      const dpr = ctx.getTransform?.()?.a || 1
      // The text's drop shadow only (CSS `text-shadow`), black with no blur; the icons cast none.
      const say = (s: string, x: number, y: number) => {
        ctx.save()
        if (text.shadow) { ctx.shadowColor = '#000'; ctx.shadowBlur = 0; ctx.shadowOffsetX = text.shadow[0] * dpr; ctx.shadowOffsetY = text.shadow[1] * dpr } else ctx.shadowColor = 'transparent'
        ctx.fillText(s, x, y)
        ctx.restore()
      }
      ctx.shadowColor = 'transparent'
      const feed = readKillFeed(source, frame)
      const background = readFeedBackground()
      // Kills and the viewpoint's team's pings in one list, the last four, oldest first, as the live
      // feed stacks them (`ReplayHudFeed3d`, `readPingFeed`).
      const pingRows = pings.length > 0 ? readPingFeed(seenPings(pings, source.allegiance.ofXuid), frameToMs(frame, doc)) : []
      const rows = [
        ...feed.map((row) => ({ ms: row.kill.replayMs, kill: row, ping: null })),
        ...pingRows.map((row) => ({ ms: row.ping.ms, kill: null, ping: row })),
      ].sort((a, b) => a.ms - b.ms).slice(-4)
      const gap = row.itemGap * em, left = w * row.left, textLeft = left + row.padX * em
      rows.forEach((r, i) => {
        // The row's items are centered in it (`alignItems: center`).
        const y = killFeedRowTop(h, em, i) + rowHeight / 2
        if (r.ping) {
          // The ping line: the pinger's name and the glyph in the ally color, then "Enemy" in the
          // enemy color and the place in white (`pingFeedText`).
          const { ping, opacity } = r.ping
          ctx.globalAlpha = opacity
          const text = pingFeedText(ping.enemies, locationNameOf(options.callouts ?? null, ping.location))
          const pinger = displayPlayerName(ping.xuid ? names.get(ping.xuid) ?? null : null, ping.xuid ?? '')
          // The followed player's own line (`pingLineLook`): the blue plate, the white edge mark, the
          // name and glyph in white, as the live feed draws it.
          const look = pingLineLook(ping.xuid, xuid, ally)
          const glyph = row.pingGlyph * em
          const glyphShown = !!pingGlyph && images.has(pingGlyph)
          if (feedPlateShown(background.mode, look.own) || look.edge) {
            const restText = `${text.enemy ?? ''}${text.enemy && text.rest ? ' ' : ''}${text.rest}`
            const contentWidth = ctx.measureText(pinger).width + (glyphShown ? gap + glyph : 0) + gap + ctx.measureText(restText).width
            if (feedPlateShown(background.mode, look.own)) {
              ctx.save(); ctx.globalAlpha = opacity * feedPlateAlpha(background.opacity, hudOpacityContext()); ctx.fillStyle = pingPlateInk(look)
              ctx.fillRect(left, y - rowHeight / 2, contentWidth + 2 * row.padX * em, rowHeight); ctx.restore()
            }
            if (look.edge) { ctx.save(); ctx.fillStyle = '#ffffff'; ctx.fillRect(left + FEED_EDGE_MARK.left * em, y - rowHeight / 2, FEED_EDGE_MARK.width * em, rowHeight); ctx.restore() }
          }
          let x = textLeft
          ctx.fillStyle = look.nameColor; say(pinger, x, y); x += ctx.measureText(pinger).width + gap
          if (glyphShown && pingGlyph && icon(ctx, pingGlyph, look.nameColor, true, false, x, y - glyph / 2, glyph, glyph)) x += glyph + gap
          if (text.enemy) { ctx.fillStyle = enemy; say(text.enemy, x, y); x += ctx.measureText(`${text.enemy}${text.rest ? ' ' : ''}`).width }
          if (text.rest) { ctx.fillStyle = white; say(text.rest, x, y) }
          return
        }
        if (!r.kill) return
        const { kill, opacity, mine, killer: killerSide, victim: victimSide } = r.kill
        ctx.globalAlpha = opacity
        const color = killerSide === true ? ally : killerSide === false ? enemy : white
        const killerName = names.get(kill.xuid) ?? kill.xuid
        const victimName = kill.victimGamertag ?? names.get(kill.victimXuid) ?? ''
        const width = row.weaponIcon[0] * em, height = row.weaponIcon[1] * em
        // The game's kill feed draws the FULL weapon pointing at the victim: the silhouette,
        // mirrored (the atlases point left).
        const feedIcon = kill.weaponImageUrl ? weaponFullIcon(kill.weaponImageUrl) : null
        const iconShown = !!feedIcon && images.has(feedIcon.url)
        const label = iconShown ? '' : (kill.weaponLabel || REPLAY_TEXT[locale].killFeedUnknownWeapon).split(/\s*\/\s*/)[0]
        const middleWidth = iconShown ? width : ctx.measureText(label).width
        if (feedPlateShown(background.mode, mine)) {
          // The line's plate, as the live feed draws it (`model/feedBackground`): the whole row box,
          // its padding included.
          const contentWidth = ctx.measureText(killerName).width + gap + middleWidth + (victimName ? gap + ctx.measureText(victimName).width : 0)
          // At the HUD Opacity factor above 1 as the live feed (`feedPlateAlpha`).
          ctx.save(); ctx.globalAlpha = opacity * feedPlateAlpha(background.opacity, hudOpacityContext()); ctx.fillStyle = cuiInk(FEED_PLATE_GRAY_LINEAR)
          ctx.fillRect(left, y - rowHeight / 2, contentWidth + 2 * row.padX * em, rowHeight); ctx.restore()
        }
        let x = textLeft
        ctx.fillStyle = color; say(killerName, x, y); x += ctx.measureText(killerName).width + gap
        if (iconShown && feedIcon) {
          // The icon quad brightened at the HUD Opacity factor above 1, as the live feed (`quadBoostFilter`).
          const boost = quadBoostFilter(hudOpacityContext())
          if (boost) { ctx.save(); ctx.filter = boost }
          icon(ctx, feedIcon.url, color, !!kill.weaponTinted, feedIcon.mirrored, x, y - height / 2, width, height)
          if (boost) ctx.restore()
        }
        else say(label, x, y)
        x += middleWidth + gap
        ctx.fillStyle = victimSide === true ? ally : victimSide === false ? enemy : white
        say(victimName, x, y)
        const id = drawRecorder.on && opacity > 0 ? killIds.get(kill) : undefined
        if (id) drawRecorder.mark(id, 'exportHud/killFeed')
      })
      ctx.restore()
      ctx.globalAlpha = 1
    }
  }
}

/** The viewer's Reticle Outline settings (`useReplay3dReticleOutline`), as stored, for the export's reticle. */
function exportReticleOutline(): { thickness: number; opacity: number } {
  return reticleOutlineValues(
    readStoredNumber(RETICLE_OUTLINE_THICKNESS_KEY, RETICLE_OUTLINE_THICKNESS_DEFAULT, isReticleOutlineThickness),
    readStoredNumber(RETICLE_OUTLINE_OPACITY_KEY, RETICLE_OUTLINE_OPACITY_DEFAULT, isReticleOutlineOpacity),
  )
}
