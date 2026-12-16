// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import type { CameraScript } from '../scene3d/cameraScript3d'
import { scriptHudAt, scriptHudPlayers, scriptSubjectAt } from './scriptHud'

const script: CameraScript = {
  version: 1, matchId: 'm', name: 'cut', keys: [],
  povs: [
    { from: 100, to: 200, xuid: 'a', mode: 'fp' },
    { from: 300, to: 400, xuid: 'b', mode: 'tp' },
    { from: 500, to: 600, xuid: 'a', mode: 'fp' },
  ],
}

/** A free stretch that looks at player 'c' at t=1000, then at a world point at t=2000. */
const freeScript: CameraScript = {
  version: 2, matchId: 'm', name: 'free',
  keys: [
    { t: 1000, pos: { at: 'world', point: [0, 0, 0] }, look: { at: 'player', xuid: 'c' } },
    { t: 2000, pos: { at: 'world', point: [1, 0, 0] }, look: { at: 'world', point: [1, 0, 0] }, ease: 'cut' },
  ],
}

describe('script HUD selection', () => {
  it('follows the POV and falls back to the nearest appropriate player in free stretches', () => {
    expect(scriptHudAt(script, 100)).toEqual({ xuid: 'a', aim: true })
    expect(scriptHudAt(script, 300)).toEqual({ xuid: 'b', aim: false })
    expect(scriptHudAt(script, 200)).toEqual({ xuid: 'a', aim: false })
    expect(scriptHudAt(script, 0)).toEqual({ xuid: 'a', aim: false })
    // At the script's own end the last segment ends the script, so the camera holds it there
    // (scriptPovAt's inclusive end) and the HUD names it with its aim.
    expect(scriptHudAt(script, 600)).toEqual({ xuid: 'a', aim: true })
    expect(scriptHudAt({ ...script, povs: [] }, 0)).toBeNull()
  })

  it('lists each player and aim pair once', () => {
    expect(scriptHudPlayers(script)).toEqual([
      { xuid: 'a', aim: true }, { xuid: 'a', aim: false }, { xuid: 'b', aim: false },
    ])
    expect(scriptHudPlayers({ ...script, povs: [] })).toEqual([])
  })

  it('scriptSubjectAt: the POV player inside a segment', () => {
    expect(scriptSubjectAt(script, 100)).toBe('a')
    expect(scriptSubjectAt(script, 350)).toBe('b')
  })

  it('scriptSubjectAt: a free shot looking at a player, and null on a world point', () => {
    expect(scriptSubjectAt(freeScript, 1000)).toBe('c')
    expect(scriptSubjectAt(freeScript, 1500)).toBe('c') // the in-force key still looks at c
    expect(scriptSubjectAt(freeScript, 2500)).toBeNull() // the in-force key looks at a world point
  })

  it('scriptSubjectAt: before the first key, the first key holds', () => {
    expect(scriptSubjectAt(freeScript, 0)).toBe('c') // key 0 looks at c and holds before t=1000
  })

  it('scriptHudAt follows a free shot player-relative look before falling back to a POV', () => {
    // No POV nearby for a free shot at c: the look's player is the HUD.
    const s: CameraScript = { ...freeScript, povs: [{ from: 5000, to: 6000, xuid: 'z', mode: 'tp' }] }
    expect(scriptHudAt(s, 1000)).toEqual({ xuid: 'c', aim: false })
    // A free shot at a world point falls back to the previous/next POV rule (here, none).
    const noPov: CameraScript = { ...freeScript }
    expect(scriptHudAt(noPov, 2500)).toBeNull()
  })

  it('scriptHudPlayers includes a free shot look player', () => {
    expect(scriptHudPlayers(freeScript)).toEqual([{ xuid: 'c', aim: false }])
  })
})
