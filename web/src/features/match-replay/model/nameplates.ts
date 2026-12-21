// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * nameplates — the players' Halo Infinite nameplates (`GET /api/matches/{id}/nameplates`): the
 * card (the game's own nameplate background, about 5.33:1), the square emblem, the gamertag's
 * text color and the service tag. Fetched once per match and kept for the page's life
 * (`loadNameplates`), its images decoded before the promise resolves, so the live overlay
 * (`FollowedNameplate3d`) and the video export (`exportHud`) draw a whole card or none: never a
 * card whose image arrives on screen.
 *
 * A player whose card image is "" has no nameplate: nothing is drawn for him (no stand-in card).
 *
 * The layout follows the game's nameplate: the emblem in the card's left square, the gamertag large
 * in `textColor` right of it, the service tag smaller under it (`NAMEPLATE_LAYOUT`).
 */

/** One player's nameplate, as the server serves it. */
export interface Nameplate {
  gamertag: string
  xuid?: string
  team?: number
  theme?: string
  palette?: string
  serviceTag?: string
  /** The gamertag's color, "#rrggbb". */
  textColor?: string
  /** The card PNG's URL, or "" (no nameplate). */
  image: string
  /** The square emblem PNG's URL, or "". */
  emblem?: string
}

/** The match's nameplates that have a card, by xuid and by gamertag (lowercase). */
export interface NameplateIndex {
  byXuid: ReadonlyMap<string, Nameplate>
  byTag: ReadonlyMap<string, Nameplate>
}

export const EMPTY_NAMEPLATES: NameplateIndex = { byXuid: new Map(), byTag: new Map() }

export function nameplatesUrl(matchId: string): string {
  return `/api/matches/${encodeURIComponent(matchId)}/nameplates`
}

/** indexNameplates — keeps the entries with a card image, keyed by xuid and lowercase gamertag. */
export function indexNameplates(list: unknown): NameplateIndex {
  const byXuid = new Map<string, Nameplate>()
  const byTag = new Map<string, Nameplate>()
  if (!Array.isArray(list)) return EMPTY_NAMEPLATES
  for (const raw of list as Partial<Nameplate>[]) {
    if (!raw || typeof raw.gamertag !== 'string' || typeof raw.image !== 'string' || raw.image === '') continue
    const plate = raw as Nameplate
    if (plate.xuid) byXuid.set(String(plate.xuid), plate)
    if (plate.gamertag) byTag.set(plate.gamertag.toLowerCase(), plate)
  }
  return { byXuid, byTag }
}

/**
 * nameplateFor — the followed player's nameplate: by xuid, else by his roster gamertag. Null when no
 * player is followed or he has no card.
 */
export function nameplateFor(index: NameplateIndex | null | undefined, xuid: string | null | undefined, gamertag?: string | null): Nameplate | null {
  if (!index || !xuid) return null
  return index.byXuid.get(xuid) ?? (gamertag ? index.byTag.get(gamertag.toLowerCase()) : undefined) ?? null
}

/** A decoded image by URL, once `loadNameplates` has resolved (null: not loaded, or failed). */
const decoded = new Map<string, HTMLImageElement>()

export function nameplateImage(url: string | null | undefined): HTMLImageElement | null {
  return url ? decoded.get(url) ?? null : null
}

const PRELOAD_TIMEOUT_MS = 10_000

function preload(url: string): Promise<void> {
  if (!url || decoded.has(url) || typeof Image === 'undefined') return Promise.resolve()
  return new Promise<void>((resolve) => {
    const img = new Image()
    img.decoding = 'async'
    // An image that never answers does not hold the export's first frame: it is simply not drawn.
    const timer = setTimeout(resolve, PRELOAD_TIMEOUT_MS)
    const done = () => {
      clearTimeout(timer)
      if (img.naturalWidth > 0) decoded.set(url, img)
      resolve()
    }
    img.onload = () => { if (typeof img.decode === 'function') img.decode().then(done, done); else done() }
    img.onerror = () => { clearTimeout(timer); resolve() }
    img.src = url
  })
}

const loads = new Map<string, Promise<NameplateIndex>>()

/**
 * loadNameplates — the match's nameplates, fetched once per match (a failed fetch is not kept, so a
 * later call tries again), resolved after every card and emblem image has decoded. Never rejects:
 * offline, no route, or not JSON is no nameplate.
 */
export function loadNameplates(matchId: string | null | undefined, fetchImpl: typeof fetch = (...args) => fetch(...args)): Promise<NameplateIndex> {
  if (!matchId) return Promise.resolve(EMPTY_NAMEPLATES)
  const known = loads.get(matchId)
  if (known) return known
  const load = (async () => {
    let index = EMPTY_NAMEPLATES
    try {
      const res = await fetchImpl(nameplatesUrl(matchId))
      if (!res.ok) throw new Error(`nameplates ${res.status}`)
      index = indexNameplates(await res.json())
    } catch {
      loads.delete(matchId)
      return EMPTY_NAMEPLATES
    }
    const urls = new Set<string>()
    for (const plate of index.byTag.values()) { urls.add(plate.image); if (plate.emblem) urls.add(plate.emblem) }
    for (const plate of index.byXuid.values()) { urls.add(plate.image); if (plate.emblem) urls.add(plate.emblem) }
    await Promise.all([...urls].map(preload))
    return index
  })()
  loads.set(matchId, load)
  return load
}

/** Tests only: forget every fetched match and decoded image. */
export function resetNameplatesForTest(): void {
  loads.clear()
  decoded.clear()
}

/**
 * NAMEPLATE_LAYOUT — the card on screen and its parts, shared by the live overlay and the export.
 *
 * PLACE, bottom left (INFERRED, not a game screen: the game's spectator HUD has no followed-player
 * card): the HUD's free slot. Top left holds the camera selector, top right the minimap, bottom
 * center the score bar, bottom right the weapon corner, and the kill feed hangs from 52.4% down
 * the left side; the place label sits at the bottom left (`CALLOUT_LABEL`, bottom 6%). The card
 * stands on the place label's line, at the kill feed's left inset (3%), below the feed's rows.
 *
 * PARTS, in shares of the card's height: the emblem in the left square (inset `emblemInset`), the
 * gamertag (`tagEm`) and the service tag (`serviceEm`) stacked right of it from `textLeft`.
 */
export const NAMEPLATE_LAYOUT = {
  /** Left inset, as a share of the view's width (the kill feed's and place label's). */
  left: 0.03,
  /** Bottom of the card, as a share of the view's height (above the place label at 0.06). */
  bottom: 0.1,
  /** Top of the card when the drawer puts it top left, as a share of the view's height. */
  top: 0.04,
  /** The card's height, as a share of the view's height. */
  height: 0.065,
  /** The card's width over its height when its image has not said (Halo's 1280x240). */
  aspect: 1280 / 240,
  emblemInset: 0.08,
  textLeft: 1.12,
  tagEm: 0.36,
  serviceEm: 0.24,
  /** The service tag's opacity under the gamertag: the game's nameplate screen (cusc 1980a5f8) sets
   *  none on the service tag text or its parents, so it draws whole, like the gamertag. */
  serviceAlpha: 1,
  /** The panel the game draws under the card, the card's full size (cusc 1980a5f8 element @b7b0db:
   *  the white 1x1 bitm ddcfa2a6 tinted argb(1, 0.169, 0.188, 0.224), sRGB like every CUI ink). It
   *  shows wherever the card image is transparent. */
  backing: '#2b3039',
} as const

/** The card's box in a view `w` x `h` (CSS or frame pixels), for the card image `card` when loaded,
 *  bottom left or, with `atTop`, top left. */
export function nameplateBox(w: number, h: number, card?: { naturalWidth: number; naturalHeight: number } | null, atTop = false): { x: number; y: number; width: number; height: number } {
  const L = NAMEPLATE_LAYOUT
  const height = h * L.height
  const aspect = card && card.naturalWidth > 0 && card.naturalHeight > 0 ? card.naturalWidth / card.naturalHeight : L.aspect
  return { x: w * L.left, y: atTop ? h * L.top : h * (1 - L.bottom) - height, width: height * aspect, height }
}

/**
 * paintNameplate — the card on a 2D canvas (the export), the same parts as `FollowedNameplate3d`:
 * card, emblem in its left square, gamertag in `textColor`, service tag under it. Draws nothing and
 * returns false when the card image is not loaded.
 */
export function paintNameplate(ctx: CanvasRenderingContext2D, plate: Nameplate, w: number, h: number, fontFamily: string, atTop = false): boolean {
  const card = nameplateImage(plate.image)
  if (!card) return false
  const L = NAMEPLATE_LAYOUT
  const box = nameplateBox(w, h, card, atTop)
  ctx.save()
  ctx.shadowBlur = 0
  ctx.shadowColor = 'transparent'
  ctx.globalAlpha = 1
  ctx.fillStyle = L.backing
  ctx.fillRect(box.x, box.y, box.width, box.height)
  ctx.drawImage(card, box.x, box.y, box.width, box.height)
  const emblem = nameplateImage(plate.emblem)
  if (emblem) {
    const inset = box.height * L.emblemInset, side = box.height - 2 * inset
    ctx.drawImage(emblem, box.x + inset, box.y + inset, side, side)
  }
  const tx = box.x + box.height * L.textLeft
  const tagPx = box.height * L.tagEm, servicePx = box.height * L.serviceEm
  const service = plate.serviceTag?.trim() ?? ''
  const block = service ? tagPx + servicePx * 1.15 : tagPx
  const top = box.y + (box.height - block) / 2
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  ctx.fillStyle = plate.textColor || '#ffffff'
  ctx.font = `600 ${tagPx}px ${fontFamily}`
  ctx.fillText(plate.gamertag, tx, top, box.x + box.width - tx - box.height * 0.1)
  if (service) {
    ctx.globalAlpha = L.serviceAlpha
    ctx.font = `500 ${servicePx}px ${fontFamily}`
    ctx.fillText(service.toUpperCase(), tx, top + tagPx * 1.15)
  }
  ctx.restore()
  return true
}
