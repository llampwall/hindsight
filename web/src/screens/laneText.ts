// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * laneText — what the timeline's Teams view and the kill feed panel share: fitting text to its place in
 * the display face, following an element's width, and the washes of a team's color.
 */
import { useEffect, useLayoutEffect, useState, type RefObject } from 'react'

const FONT = "'Barlow Condensed', 'Bahnschrift', 'DIN Alternate', 'Arial Narrow', sans-serif"

// ---------------------------------------------------------------------------------------------
// Text fitting: the display face, letter-spacing included.

let measureCtx: CanvasRenderingContext2D | null = null
function measure(text: string, weight: number, size: number, ls: number): number {
  measureCtx ??= document.createElement('canvas').getContext('2d')
  let w = text.length * size * 0.56
  if (measureCtx) {
    measureCtx.font = `${weight} condensed ${size}px ${FONT}`
    w = measureCtx.measureText(text).width
  }
  return w + text.length * size * ls
}
/** The largest size up to `base` at which `text` fits `avail` px on one line. */
export function fit(text: string, weight: number, base: number, avail: number, ls: number): number {
  const w = measure(text, weight, base, ls) + 2
  return w > avail ? Math.max(9, Math.floor((base * avail / w) * 10) / 10) : base
}
/** A team name on the narrow plate: whole words, three lines at most, at one of `sizes`. */
export function wrapFit(text: string, avail: number, sizes: readonly number[]): number {
  const words = text.toUpperCase().split(/\s+/).filter(Boolean)
  for (const fs of sizes) {
    const sp = measure(' ', 800, fs, 0.04)
    let lines = 1, cur = 0, ok = true
    for (const word of words) {
      const ww = measure(word, 800, fs, 0.04) + 2
      if (ww > avail) { ok = false; break }
      if (cur && cur + sp + ww > avail) { lines++; cur = ww } else cur += (cur ? sp : 0) + ww
    }
    if (ok && lines <= 3) return fs
  }
  return sizes[sizes.length - 1]
}
/** Re-renders once the faces are loaded, so every fit is measured in them. */
export function useFontsReady(): boolean {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let live = true
    const loads = ['600', '700', '800'].map((w) => document.fonts?.load(`${w} 20px 'Barlow Condensed'`))
    Promise.all([...loads, document.fonts?.load("600 12px 'Chakra Petch'")]).catch(() => {}).finally(() => { if (live) setReady(true) })
    return () => { live = false }
  }, [])
  return ready
}

/** The element's width, followed as it resizes; initial until it is measured. */
export function useWidth(ref: RefObject<HTMLElement | null>, initial: number): number {
  const [width, setWidth] = useState(initial)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const take = (w: number) => { if (w > 0) setWidth(Math.floor(w)) }
    take(el.getBoundingClientRect().width)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => take(entry.contentRect.width))
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
  return width
}

/** A wash of a team's color over near-black. */
export const mix = (c: string, pct: number) => `color-mix(in srgb, ${c} ${pct}%, #080808)`
// Plates and lanes are a wash of the team's color, the name in it: no solid team fills.
export const PLATE_PCT = 26
export const LANE_PCT = 13
/** A team's color as ink on a dark ground. */
export const bright = (c: string) => `color-mix(in srgb, ${c} 55%, #ffffff)`
