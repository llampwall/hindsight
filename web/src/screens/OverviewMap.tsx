// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * OverviewMap — the whole map from above, north up as the minimap, for the place the picture leaves
 * when it is shown in a window of its own. Every living player is on it live: a disc in his team's
 * color with his facing, his name beside it, the followed player ringed white. A click on a player
 * asks for his view.
 *
 * It fills whatever box it is in (the nearest positioned ancestor), at any size.
 *
 * It is no second 3D view: the map is the minimap's own cached image (`overviewSource`), read again
 * only when it changes, and the players are the poses the picture drew last. The canvas is painted
 * only when something on it moved.
 */
import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react'

import { MINIMAP_SPAN_U } from '../features/match-replay/scene3d/minimapLogic'
import { dirOf } from '../features/match-replay/scene3d/playerMarkers3d_logic'
import { markOverviewShown, type OverviewImage, type OverviewSource } from '../features/match-replay/ui/overviewSource'
import { cancelFrame, requestFrame } from '../lib/frameClock'

/** The box height (px) the sizes below are drawn for; `overviewScale` fits them to the real box. */
const DESIGN_H = 1080
/** Room kept around the walked area. */
const MARGIN = 28
const DISC = 13
const NAME_PX = 24
const NAME_GAP = 8
/** The height a name takes, and the step between two rows of names. */
const NAME_H = 26
const NAME_ROW = 28
/** How far outside the disc a click still takes it. */
const PICK_SLOP = 10
const BACKGROUND = '#05080d'
const OUTLINE = 'rgba(5, 8, 13, 0.92)'
/** A player on no team. */
const NO_TEAM = '#cfd6dd'

/** The size of the discs and names in a w x h box: smaller in a small one, but still readable. */
export function overviewScale(w: number, h: number): number {
  return Math.min(1.6, Math.max(0.55, Math.min(w, h) / DESIGN_H))
}

/** Where the image's walked area sits in the box: its crop of the image (px) and the box square. */
export interface OverviewFrame {
  crop: { x: number; y: number; side: number }
  box: { x: number; y: number; side: number }
  /** The walked area's center (scene X/Z) and side (u). */
  center: [number, number]
  span: number
}

/**
 * overviewFrame — the walked area of `image` (the image less the room it keeps for the minimap's
 * turned square, `MINIMAP_SPAN_U * sqrt 2`) fitted in a w x h box, centered.
 */
export function overviewFrame(image: Pick<OverviewImage, 'px' | 'center' | 'side'>, w: number, h: number): OverviewFrame {
  const span = Math.max(1, image.side - MINIMAP_SPAN_U * Math.SQRT2)
  const cropSide = (span / image.side) * image.px
  const boxSide = Math.max(1, Math.min(w, h) - 2 * MARGIN * overviewScale(w, h))
  return {
    crop: { x: (image.px - cropSide) / 2, y: (image.px - cropSide) / 2, side: cropSide },
    box: { x: (w - boxSide) / 2, y: (h - boxSide) / 2, side: boxSide },
    center: image.center,
    span,
  }
}

/** overviewPoint — a scene X/Z point in the box (px): north (scene -Z) up, east (+X) right. */
export function overviewPoint(f: OverviewFrame, x: number, z: number): [number, number] {
  const k = f.box.side / f.span
  return [f.box.x + f.box.side / 2 + (x - f.center[0]) * k, f.box.y + f.box.side / 2 + (z - f.center[1]) * k]
}

/** A player as drawn (box px): the disc's center, and the name's left edge, middle and width. */
export interface OverviewMark {
  xuid: string
  x: number
  y: number
  nameX: number
  nameY: number
  nameW: number
}

/** nameLeft — a name's left edge: right of its disc, or left of it where the box would cut it. */
export function nameLeft(x: number, nameW: number, w: number, scale: number): number {
  const off = (DISC + NAME_GAP) * scale
  const left = x - off - nameW
  return x + off + nameW > w && left >= 0 ? left : x + off
}

/** The places a name may take beside its disc, the best first: right or left of it, then a row up, a row down, and on. */
const NAME_SPOTS = [0, ...Array.from({ length: 8 }, (_, i) => [-1 - i, 1 + i]).flat()].flatMap((row) => [{ row, left: false }, { row, left: true }])

/**
 * placeNames — where each name goes so that none covers another: the first free place beside its
 * disc, clear of the names already placed, of the other discs and of the box's edge. Earlier in the
 * list chooses first. With no place free of discs, a name may cross one (names are drawn over the
 * discs). `was` is each player's last place: he keeps it while his first choice is only just free,
 * so names do not jump from side to side as two players walk together.
 */
export function placeNames(players: readonly { xuid: string; x: number; y: number; nameW: number }[], w: number, h: number, scale: number, was?: ReadonlyMap<string, number>): Map<string, { x: number; y: number; spot: number }> {
  const off = (DISC + NAME_GAP) * scale
  const half = (NAME_H * scale) / 2
  const out = new Map<string, { x: number; y: number; spot: number }>()
  const taken: { x: number; y: number; w: number }[] = []
  for (const p of players) {
    const at = (spot: number) => {
      const { row, left } = NAME_SPOTS[spot]!
      return { x: left ? p.x - off - p.nameW : p.x + off, y: p.y + row * NAME_ROW * scale }
    }
    const free = (spot: number, discs: boolean, room = 0) => {
      const { x, y } = at(spot)
      const right = x + p.nameW
      if (x < 0 || right > w || y - half < 0 || y + half > h) return false
      if (taken.some((t) => x < t.x + t.w + room && right > t.x - room && Math.abs(y - t.y) < 2 * half + room)) return false
      return !discs || !players.some((o) => o !== p && Math.hypot(o.x - Math.max(x, Math.min(right, o.x)), o.y - Math.max(y - half, Math.min(y + half, o.y))) < DISC * scale + room)
    }
    const last = was?.get(p.xuid) ?? 0
    const all = NAME_SPOTS.map((_, i) => i)
    const spot = last !== 0 && free(last, true) && !free(0, true, NAME_GAP * scale) ? last
      : all.find((i) => free(i, true)) ?? all.find((i) => free(i, false)) ?? -1
    const place = spot < 0 ? { x: nameLeft(p.x, p.nameW, w, scale), y: p.y } : at(spot)
    out.set(p.xuid, { ...place, spot: Math.max(0, spot) })
    taken.push({ ...place, w: p.nameW })
  }
  return out
}

/** pickPlayer — the player under a point: on his name, else on his disc and a little around it, the nearest. */
export function pickPlayer(marks: readonly OverviewMark[], x: number, y: number, scale = 1): string | null {
  let best: string | null = null
  let bestD = Infinity
  for (const m of marks) {
    const onName = x >= m.nameX - 4 && x <= m.nameX + m.nameW + 4
    const row = Math.abs(y - m.nameY)
    // On the letters: that player, whoever's disc is near.
    if (x >= m.nameX && x <= m.nameX + m.nameW && row <= (NAME_H / 2) * scale) return m.xuid
    const d = Math.hypot(x - m.x, y - m.y)
    if ((d <= (DISC + PICK_SLOP) * scale || (onName && row <= 16 * scale)) && d < bestD) { best = m.xuid; bestD = d }
  }
  return best
}

export interface OverviewMapProps {
  /** The loaded scene (`useOverviewSource`), null before a map is up. */
  source: OverviewSource | null
  /** The player's team color, null for none. */
  colorOf: (xuid: string) => string | null
  nameOf: (xuid: string) => string
  followed: string | null
  /** A click on a player. */
  onPick?: (xuid: string) => void
}

interface ReadMap { source: OverviewSource; version: number; image: OverviewImage; canvas: HTMLCanvasElement }

function readMap(source: OverviewSource): ReadMap | null {
  const image = source.overviewImage()
  if (!image) return null
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = image.px
  canvas.getContext('2d')?.putImageData(new ImageData(image.pixels, image.px, image.px), 0, 0)
  return { source, version: image.version, image, canvas }
}

export function OverviewMap(props: OverviewMapProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const propsRef = useRef(props)
  propsRef.current = props
  /** What was last drawn, for clicks: the players, and the box they were drawn in. */
  const drawnRef = useRef<{ marks: OverviewMark[]; w: number; h: number }>({ marks: [], w: 0, h: 0 })

  const playerAt = (e: ReactPointerEvent<HTMLCanvasElement>): string | null => {
    const { marks, w, h } = drawnRef.current
    const rect = e.currentTarget.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    return pickPlayer(marks, ((e.clientX - rect.left) / rect.width) * w, ((e.clientY - rect.top) / rect.height) * h, overviewScale(w, h))
  }
  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const xuid = e.button === 0 && props.onPick ? playerAt(e) : null
    if (!xuid) return
    e.preventDefault()
    props.onPick?.(xuid)
  }
  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.style.cursor = props.onPick && playerAt(e) ? 'pointer' : ''
  }

  // While this is on screen the picture's corner minimap is hidden (`useOverviewShown`).
  useEffect(() => markOverviewShown(), [])

  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    let w = canvas.clientWidth
    let h = canvas.clientHeight
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => { w = canvas.clientWidth; h = canvas.clientHeight })
    observer?.observe(canvas)

    let map: ReadMap | null = null
    /** The map at the box's own size, so a frame copies it instead of scaling the large image. */
    const ground = document.createElement('canvas')
    let groundOf = ''
    let last = ''
    /** Each player's name place, last time drawn (`placeNames`). */
    let spots = new Map<string, number>()
    let live = true
    let raf = 0
    // Names drawn before the page's face loaded are drawn again in it.
    void document.fonts?.ready.then(() => { if (live) last = '' })

    const draw = () => {
      raf = requestFrame(draw)
      if (w <= 0 || h <= 0) return
      const { source, colorOf, nameOf, followed } = propsRef.current
      const dpr = window.devicePixelRatio || 1
      if (map && map.source !== source) map = null
      if (source) {
        // The version is read every frame, before the image: with the draw thread, reading it is
        // what asks for the image. The last image stays up until the next one is in.
        const version = source.overviewVersion
        if (!map || map.version !== version) map = readMap(source) ?? map
      }
      // The followed player last, over the others.
      const players = map && source ? [...source.overviewPlayers()].sort((a, b) => Number(a.xuid === followed) - Number(b.xuid === followed)) : []
      const shown = players.map((p) => ({ ...p, color: colorOf(p.xuid) ?? NO_TEAM, name: nameOf(p.xuid), mine: p.xuid === followed }))
      const size = `${w}x${h}@${dpr}`
      const mapKey = map ? `${size} ${map.version}` : ''
      const now = JSON.stringify([size, mapKey, shown])
      if (now === last && groundOf === mapKey) return
      last = now

      const pxW = Math.max(1, Math.round(w * dpr))
      const pxH = Math.max(1, Math.round(h * dpr))
      if (canvas.width !== pxW || canvas.height !== pxH) { canvas.width = pxW; canvas.height = pxH }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.fillStyle = BACKGROUND
      ctx.fillRect(0, 0, w, h)
      const marks: OverviewMark[] = []
      drawnRef.current = { marks, w, h }
      if (!map) { groundOf = ''; return }

      const frame = overviewFrame(map.image, w, h)
      const { crop, box } = frame
      if (groundOf !== mapKey) {
        ground.width = ground.height = Math.max(1, Math.round(box.side * dpr))
        const g = ground.getContext('2d')
        if (g) {
          g.imageSmoothingQuality = 'high'
          g.drawImage(map.canvas, crop.x, crop.y, crop.side, crop.side, 0, 0, ground.width, ground.height)
        }
        groundOf = mapKey
      }
      ctx.drawImage(ground, box.x, box.y, box.side, box.side)

      const scale = overviewScale(w, h)
      const r = DISC * scale
      ctx.font = `700 condensed ${NAME_PX * scale}px ${getComputedStyle(canvas).fontFamily || 'sans-serif'}`
      ctx.textBaseline = 'middle'
      ctx.lineJoin = 'round'
      const placed = shown.map((p) => { const [x, y] = overviewPoint(frame, p.x, p.z); return { ...p, x, y, nameW: ctx.measureText(p.name).width } })
      // The followed player's name chooses first, then the others in an order that does not change.
      const names = placeNames([...placed].sort((a, b) => Number(b.mine) - Number(a.mine) || (a.xuid < b.xuid ? -1 : 1)), w, h, scale, spots)
      spots = new Map([...names].map(([xuid, n]) => [xuid, n.spot]))
      for (const p of placed) {
        const { x, y } = p
        // Facing: a wedge out of the disc, then the disc over its base.
        const [dx, dy] = dirOf(p.heading)
        ctx.beginPath()
        ctx.moveTo(x + dx * r * 2, y + dy * r * 2)
        ctx.lineTo(x - dy * r * 0.75, y + dx * r * 0.75)
        ctx.lineTo(x + dy * r * 0.75, y - dx * r * 0.75)
        ctx.closePath()
        ctx.fillStyle = p.mine ? '#ffffff' : p.color
        ctx.fill()
        ctx.beginPath()
        ctx.arc(x, y, r, 0, Math.PI * 2)
        ctx.fillStyle = p.color
        ctx.fill()
        ctx.lineWidth = (p.mine ? 5 : 2.5) * scale
        ctx.strokeStyle = p.mine ? '#ffffff' : OUTLINE
        ctx.stroke()
      }
      // The names over every disc, each in a place of its own.
      for (const p of placed) {
        const { x: nameX, y: nameY } = names.get(p.xuid)!
        ctx.lineWidth = 5 * scale
        ctx.strokeStyle = OUTLINE
        ctx.strokeText(p.name, nameX, nameY)
        ctx.fillStyle = '#ffffff'
        ctx.fillText(p.name, nameX, nameY)
        marks.push({ xuid: p.xuid, x: p.x, y: p.y, nameX, nameY, nameW: p.nameW })
      }
    }
    raf = requestFrame(draw)
    return () => {
      live = false
      cancelFrame(raf)
      observer?.disconnect()
    }
  }, [])

  return (
    <canvas ref={canvasRef} role="img" aria-label="Map overview" data-testid="overview-map" onPointerDown={onPointerDown} onPointerMove={onPointerMove}
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'block', background: BACKGROUND, fontFamily: 'var(--display)' }} />
  )
}
