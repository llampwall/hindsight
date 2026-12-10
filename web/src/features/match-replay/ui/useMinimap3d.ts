// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * useMinimap3d — the corner minimap over the 3D view (`topDownMinimap3d`): shown or hidden with the
 * `N` key, the choice remembered in the replay preferences (`usePersistedFlag`), on by default.
 *
 * `allowed` false (the host draws its own 2D view, `SceneHost.minimap`): never drawn, and the `N` key does
 * nothing, whatever the preference.
 *
 * `N`, not `M`: `M` is the player's sound key (`useReplayShortcuts`). The key is not taken from a
 * text field, nor with a modifier, as every player shortcut.
 */
import { useEffect, type RefObject } from 'react'

import { isTypingTarget } from '../hooks/useReplayShortcuts'
import type { ReplayScene3d } from '../scene3d/replayScene3d'
import { usePersistedFlag } from '../settings/useReplaySettings'

/** The preference "corner minimap shown" (this browser). */
export const MINIMAP_KEY = 'replay-3d-minimap'
/** The keys that show or hide it, Caps Lock included. */
const MINIMAP_KEYS = new Set(['n', 'N'])

/**
 * `suppressed`: hidden whatever the preference, which stays as it was (the broadcast control
 * window's overview is on screen: the corner one would repeat it in the output picture).
 */
export function useMinimap3d(sceneRef: RefObject<ReplayScene3d | null>, ready: boolean, suppressed = false, allowed = true): void {
  const [pref, toggle] = usePersistedFlag(MINIMAP_KEY, true)
  const on = pref && !suppressed && allowed
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!allowed || !MINIMAP_KEYS.has(e.key) || e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return
      e.preventDefault()
      toggle()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [toggle, allowed])
  useEffect(() => {
    if (!ready) return
    sceneRef.current?.setMinimap(on)
    // A paused, settled picture is not redrawn (`IdleDraw`): wake it, so the switch shows at once
    // whatever flipped it (the drawer, the N key, a tool).
    window.__it3dWake?.()
  }, [ready, on, sceneRef])
}
