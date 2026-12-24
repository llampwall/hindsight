// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { dispositionEntry, observerTeamEntry, type DispositionEntry } from './dispositionPalette'
import { getObserverState, observerPair, resetObserverStateForTests } from './observerColors'
import { applyHaloDefaults, clearHaloDefaults } from './replayPreferences'
import { OBSERVER_TEAM_COLOR_KEYS, leftTeamOf, teamColorsByTeam, useObserverTeamColors, usePublishTeamColors, usesObserverColors, type TeamColorInput } from './teamColorRule'

const FRIENDLY = dispositionEntry('friendly', 'light_blue')
const ENEMY = dispositionEntry('enemy', 'light_red')
const OBS1 = observerTeamEntry('purple')!
const OBS2 = observerTeamEntry('yellow')!

const EAGLE = 0
const COBRA = 1

afterEach(() => {
  resetObserverStateForTests()
  clearHaloDefaults()
  localStorage.clear()
})

function rule(over: Partial<TeamColorInput>): Map<number, DispositionEntry> | null {
  return teamColorsByTeam({ camps: [EAGLE, COBRA], ownTeam: null, freeCamera: false, friendly: FRIENDLY, enemy: ENEMY, observer: [OBS1, OBS2], ...over })
}

/** What each film team draws in when the picture calls `allyTeam` ally: its slot's shown color. */
function drawn(byTeam: Map<number, DispositionEntry> | null, allyTeam: number): Record<number, string> {
  const pair = observerPair(FRIENDLY, ENEMY, { byTeam, allyTeam })
  const other = allyTeam === EAGLE ? COBRA : EAGLE
  return { [allyTeam]: pair.ally.name, [other]: pair.enemy.name }
}

describe('teamColorsByTeam', () => {
  it('in his own match, following his own team: his team friendly, the other enemy', () => {
    const byTeam = rule({ ownTeam: COBRA })
    expect(drawn(byTeam, COBRA)).toEqual({ [COBRA]: 'light_blue', [EAGLE]: 'light_red' })
  })

  it('in his own match, following the other team: the same colors on the same teams', () => {
    const byTeam = rule({ ownTeam: COBRA })
    expect(drawn(byTeam, EAGLE)).toEqual({ [COBRA]: 'light_blue', [EAGLE]: 'light_red' })
  })

  it('in his own match, free camera: still his team friendly and the other enemy, as Theater draws his own film', () => {
    const byTeam = rule({ ownTeam: COBRA, freeCamera: true })
    expect(byTeam).toEqual(new Map([[EAGLE, ENEMY], [COBRA, FRIENDLY]]))
    expect(drawn(byTeam, COBRA)).toEqual({ [COBRA]: 'light_blue', [EAGLE]: 'light_red' })
  })

  it('not in the match: the observer pair, following either team or free camera', () => {
    for (const freeCamera of [false, true]) {
      const byTeam = rule({ ownTeam: null, freeCamera })
      expect(drawn(byTeam, EAGLE)).toEqual({ [EAGLE]: 'purple', [COBRA]: 'yellow' })
      expect(drawn(byTeam, COBRA)).toEqual({ [EAGLE]: 'purple', [COBRA]: 'yellow' })
    }
  })

  it('treats a team the match does not have as not in the match', () => {
    expect(rule({ ownTeam: 5 })).toEqual(new Map([[EAGLE, OBS1], [COBRA, OBS2]]))
  })

  it('gives Team 1 the lower designator whatever order the camps come in', () => {
    expect(rule({ camps: [3, 2] })).toEqual(new Map([[2, OBS1], [3, OBS2]]))
  })

  it('leaves a match without two camps to the personal pair', () => {
    expect(rule({ camps: [] })).toBeNull()
    expect(rule({ camps: [EAGLE] })).toBeNull()
  })
})

describe('usesObserverColors', () => {
  it('is friend and enemy colors in his own match on either team, observer colors in any other', () => {
    const mode = (ownTeam: number | null, camps = [EAGLE, COBRA]) => usesObserverColors({ camps, ownTeam })
    expect([mode(EAGLE), mode(COBRA)]).toEqual([false, false])
    expect([mode(null), mode(5)]).toEqual([true, true])
    // No two camps, no team colors: the personal pair.
    expect([mode(null, []), mode(null, [EAGLE])]).toEqual([false, false])
  })
})

describe('leftTeamOf', () => {
  it('is his own team in his own match, the lower team id in any other', () => {
    const left = (ownTeam: number | null, camps = [COBRA, EAGLE]) => leftTeamOf({ camps, ownTeam })
    expect([left(EAGLE), left(COBRA)]).toEqual([EAGLE, COBRA])
    expect([left(null), left(5)]).toEqual([EAGLE, EAGLE])
    expect([left(null, []), left(EAGLE, [EAGLE])]).toEqual([null, null])
  })
})

describe('the Observer Team colors', () => {
  it("are the game's defaults without settings, and the Halo settings' once they arrive", () => {
    const { result } = renderHook(() => useObserverTeamColors())
    expect(result.current.map((e) => e.name)).toEqual(['purple', 'yellow'])
    act(() => applyHaloDefaults(new Map([[OBSERVER_TEAM_COLOR_KEYS[0], 'mint'], [OBSERVER_TEAM_COLOR_KEYS[1], 'orange']])))
    expect(result.current.map((e) => e.name)).toEqual(['mint', 'orange'])
  })
})

describe('usePublishTeamColors', () => {
  it('publishes the teams and the ally team while mounted, and clears them on unmount', () => {
    const { unmount } = renderHook(() => usePublishTeamColors({ camps: [EAGLE, COBRA], ownTeam: null, freeCamera: true, allyTeam: COBRA }))
    expect(getObserverState().allyTeam).toBe(COBRA)
    expect(getObserverState().byTeam).toEqual(new Map([[EAGLE, OBS1], [COBRA, OBS2]]))
    expect(getObserverState().leftTeam).toBe(EAGLE)
    unmount()
    expect(getObserverState()).toEqual({ byTeam: null, allyTeam: null, leftTeam: null })
  })

  it('publishes the left team again when the user turns out to be in the match', () => {
    const { rerender } = renderHook(({ ownTeam }: { ownTeam: number | null }) => usePublishTeamColors({ camps: [EAGLE, COBRA], ownTeam, freeCamera: false, allyTeam: COBRA }), { initialProps: { ownTeam: null as number | null } })
    expect(getObserverState().leftTeam).toBe(EAGLE)
    rerender({ ownTeam: COBRA })
    expect(getObserverState().leftTeam).toBe(COBRA)
  })
})
