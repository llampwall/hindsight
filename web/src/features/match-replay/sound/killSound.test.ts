// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import type { ReplayDocument } from '@/lib/api/types'
import { normalizeReplayDocument } from '@/lib/replay/replayNormalize'
import type { ReplayKill } from '../model/killFeedLogic'
import { KNOCKBACK_SOUND_STEM } from './knockbackSound'
import { buildSoundTimeline, SOUND_CATEGORIES_DEFAULT, WEAPON_SOUND_STEMS } from './replaySound'

const SNIPER = '0x0A1992BC42C9679F'
const doc = normalizeReplayDocument({
  matchId: 'm', frameCount: 100, frameIntervalMs: 33,
  roster: ['a', 'b', 'c'].map((xuid, i) => ({ xuid, seat: i, filmIndex: i, name: xuid })),
  weaponLabels: { [SNIPER]: { key: 'hinf_s7_sniper', en: 'S7 Sniper' } },
  tracks: ['a', 'b', 'c'].map((xuid, i) => ({ xuid, slot: 10 + i, team: i % 2, startFrame: 0, endFrame: 99, points: [{ t: 0, x: i * 20, y: 0, z: 0 }, { t: 99, x: i * 20, y: 0, z: 0 }] })),
  shots: [{ t: 10, slot: 10, x: 0, y: 0, w: SNIPER }],
} as unknown as ReplayDocument)

/** What sounds when `a` kills `b` at frame 10, heard by `followed` (null: the free camera). */
function heard(followed: string | null, kill: { weaponKey?: string; sprite: string }) {
  const kills = [{ xuid: 'a', victimXuid: 'b', replayMs: 330, medals: [], weaponKey: kill.weaponKey, weaponImageUrl: `/static/weapons-assets/halo_infinite/jeu/${kill.sprite}.png` }]
  return buildSoundTimeline(doc, kills as unknown as ReplayKill[], SOUND_CATEGORIES_DEFAULT, undefined, null, { locale: 'en', followed, medals: [] })
}

describe('what a kill sounds', () => {
  it("a gun's kill is heard once, as its shot, and only the shooter hears it without a place", () => {
    const sniped = (followed: string | null) => heard(followed, { weaponKey: 'hinf_s7_sniper', sprite: 'killfeed-10' }).filter((e) => e.stem === WEAPON_SOUND_STEMS.hinf_s7_sniper).map((e) => e.at)
    expect(sniped(null)).toEqual([{ x: 0, y: 0 }])
    expect(sniped('b')).toEqual([{ x: 0, y: 0 }])
    expect(sniped('a')).toEqual([undefined])
  })

  it("a coil sounds at its victim, a repulsor at the player who used it unless that is the listener", () => {
    const coil = (followed: string | null) => heard(followed, { sprite: 'killfeed-44' }).filter((e) => e.stem.startsWith('coil_')).map((e) => e.at)
    expect(coil(null)).toEqual([{ x: 20, y: 0 }])
    expect(coil('a')).toEqual([{ x: 20, y: 0 }])
    const pulse = (followed: string | null) => heard(followed, { sprite: 'killfeed-56' }).filter((e) => e.stem.startsWith(KNOCKBACK_SOUND_STEM)).map((e) => [e.stem, e.at])
    expect(pulse(null)).toEqual([[`${KNOCKBACK_SOUND_STEM}_world`, { x: 0, y: 0 }]])
    expect(pulse('c')).toEqual([[`${KNOCKBACK_SOUND_STEM}_world`, { x: 0, y: 0 }]])
    expect(pulse('a')).toEqual([[KNOCKBACK_SOUND_STEM, undefined]])
  })
})
