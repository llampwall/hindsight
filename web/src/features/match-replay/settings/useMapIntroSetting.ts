// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * useMapIntroSetting — "Play map intro when a match opens" (default on): whether a stored match
 * plays the map's intro flythrough (`intro/useMapIntro`) once it is ready. Persisted like the
 * viewer's other switches (`replayPreferences`).
 */
import { useCallback, useEffect, useState } from 'react'

import { persistPreference, readStoredFlag, subscribePreference } from './replayPreferences'

export const MAP_INTRO_KEY = 'replay-3d-map-intro'
export const MAP_INTRO_DEFAULT = true

/** readMapIntro: the current setting, for readers outside React. */
export function readMapIntro(): boolean {
  return readStoredFlag(MAP_INTRO_KEY, MAP_INTRO_DEFAULT)
}

export function useMapIntroSetting(): [boolean, () => void] {
  const [on, setOn] = useState(readMapIntro)
  useEffect(() => subscribePreference(MAP_INTRO_KEY, (raw) => setOn(raw === 'true')), [])
  const toggle = useCallback(() => {
    setOn((prev) => {
      persistPreference(MAP_INTRO_KEY, String(!prev))
      return !prev
    })
  }, [])
  return [on, toggle]
}
