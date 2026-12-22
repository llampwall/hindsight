// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * useMinimapClick — a click on the 3D view's corner minimap. Heard in the capture phase, so the click
 * never starts a camera drag; over the square the cursor is a pointer.
 */
import { useEffect, useRef, type RefObject } from 'react'

/** A press that moves farther than this (CSS px) is a drag, not a click. */
const MINIMAP_DRAG_PX = 4

/** The drawn picture: its box on the page, and whether a point of it is on the minimap. */
export interface MinimapTarget {
  readonly canvas: Element
  minimapHit(x: number, y: number): boolean
}

export function useMinimapClick(hostRef: RefObject<HTMLElement | null>, target: () => MinimapTarget | null, enabled: boolean, onClick: (() => void) | undefined): void {
  const latest = useRef({ target, onClick })
  latest.current = { target, onClick }
  useEffect(() => {
    if (!enabled) return
    const host = hostRef.current
    const scene = latest.current.target()
    if (!host || !scene) return
    let down: { id: number; x: number; y: number } | null = null
    const canvasPoint = (e: PointerEvent): [number, number] => {
      const box = scene.canvas.getBoundingClientRect()
      return [e.clientX - box.left, e.clientY - box.top]
    }
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return
      const [x, y] = canvasPoint(e)
      if (!scene.minimapHit(x, y)) return
      down = { id: e.pointerId, x, y }
      e.stopPropagation()
    }
    const onMove = (e: PointerEvent) => {
      const [x, y] = canvasPoint(e)
      host.style.cursor = scene.minimapHit(x, y) ? 'pointer' : ''
      if (down && down.id === e.pointerId && Math.hypot(x - down.x, y - down.y) > MINIMAP_DRAG_PX) down = null
    }
    const onUp = (e: PointerEvent) => {
      if (!down || down.id !== e.pointerId) return
      down = null
      e.stopPropagation()
      latest.current.onClick?.()
    }
    const onCancel = (e: PointerEvent) => {
      if (down && down.id === e.pointerId) down = null
    }
    host.addEventListener('pointerdown', onDown, true)
    host.addEventListener('pointermove', onMove, true)
    host.addEventListener('pointerup', onUp, true)
    host.addEventListener('pointercancel', onCancel, true)
    return () => {
      host.style.cursor = ''
      host.removeEventListener('pointerdown', onDown, true)
      host.removeEventListener('pointermove', onMove, true)
      host.removeEventListener('pointerup', onUp, true)
      host.removeEventListener('pointercancel', onCancel, true)
    }
  }, [enabled, hostRef])
}
