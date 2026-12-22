// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * useReplay3dResolution — the drawer's Resolution setting for the 3D view: Native (default,
 * today's behavior), 1440p or 1080p, which cap the drawing buffer's height
 * (`resolutionPixelRatio` in `scene3d/settledResize3d.ts`). Persisted like the other display
 * settings and shared by key: the drawer's control and the view read the same choice.
 */
import { useCallback, useEffect, useState } from 'react'

import { RESOLUTION_3D_CHOICES, type Resolution3d } from '../scene3d/settledResize3d'
import { persistPreference, readStoredChoice, subscribePreference } from './replayPreferences'

export const RESOLUTION_3D_KEY = 'replay-3d-resolution'
const RESOLUTION_3D_DEFAULT: Resolution3d = 'native'

/** The Resolution setting in use now: the stored one, else Native. */
export const currentResolution3d = (): Resolution3d =>
  readStoredChoice(RESOLUTION_3D_KEY, RESOLUTION_3D_DEFAULT, RESOLUTION_3D_CHOICES)

export function useReplay3dResolution(): [Resolution3d, (next: Resolution3d) => void] {
  const [value, setValue] = useState<Resolution3d>(currentResolution3d)
  // The subscription makes the key shareable, same as the other drawer settings.
  useEffect(() => subscribePreference(RESOLUTION_3D_KEY, (raw) => {
    if ((RESOLUTION_3D_CHOICES as readonly string[]).includes(raw)) setValue(raw as Resolution3d)
  }), [])
  const setResolution = useCallback((next: Resolution3d) => {
    setValue(next)
    persistPreference(RESOLUTION_3D_KEY, next)
  }, [])
  return [value, setResolution]
}
