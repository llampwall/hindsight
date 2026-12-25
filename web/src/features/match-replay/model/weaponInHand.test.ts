// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * Tests: the objective object a carrier holds in hand (skull, CTF flag), and the identifier of the
 * flag's model.
 */
import { describe, expect, it } from 'vitest'

import type { ReplayDocument } from '@/lib/api/types'

import { heldWeaponAt } from '../scene3d/heldWeapon3d'
import { CARRIED_OBJECT_CLASS } from '../scene3d/weaponClass3d'
import { testReplayDoc } from '../test/testDoc'
import { weaponInHand, carriedObjectAt, flagObjectIdOf, flagTeamInHand, handObject, settledDrawnWeapons, skullObjectIdOf, stateFrame, CANCELLED_SWAP_MAX_FRAMES } from './weaponInHand'

const FLAG = '2a392328'

function track(slot: number, xuid: string, start: number, end: number) {
  return { slot, team: 0, xuid, startFrame: start, endFrame: end, points: [{ t: start, x: 0, y: 0, z: 0 }, { t: end, x: 4, y: 0, z: 0 }] }
}

/** A carries team 1's flag over frames 20-40 (dated), then 60-80 (end not dated); B never does. */
function ctfDoc(over: Partial<ReplayDocument> = {}) {
  return testReplayDoc({
    tracks: [track(512, 'A', 0, 100), track(513, 'B', 0, 100)],
    loadouts: [{ t: 10, slot: 512, w: ['0xAAAA', '0xBBBB'] }],
    inventory: [{ t: 10, slot: 512, d: 0 }],
    flagCarries: [{
      team: 1,
      spans: [
        { state: 'home', t0: 0, t1: 19, x: 1, y: 1, xuid: null },
        { state: 'carried', t0: 20, t1: 40, x: 1, y: 1, xuid: 'A' },
        { state: 'dropped', t0: 41, t1: 59, x: 3, y: 3, xuid: null },
        { state: 'carried_open', t0: 60, t1: 80, x: 3, y: 3, xuid: 'A' },
      ],
    }],
    weaponChanges: [{ t: 22, slot: 512, kind: 'taken', w: FLAG, k: 2 }],
    ...over,
  })
}

describe('carriedObjectAt', () => {
  it('names the flag over the carried spans of its carrier only', () => {
    const doc = ctfDoc()
    expect(carriedObjectAt(doc, 'A', 30)).toBe('flag')
    expect(carriedObjectAt(doc, 'A', 70)).toBe('flag')
    expect(carriedObjectAt(doc, 'A', 50)).toBeNull()
    expect(carriedObjectAt(doc, 'A', 10)).toBeNull()
    expect(carriedObjectAt(doc, 'B', 30)).toBeNull()
    expect(carriedObjectAt(doc, undefined, 30)).toBeNull()
  })

  it('names the skull over its carry periods', () => {
    const doc = ctfDoc({ flagCarries: [], skullCarries: [{ xuid: 'B', t0: 5, t1: 9, closed: true }] })
    expect(carriedObjectAt(doc, 'B', 7)).toBe('skull')
    expect(carriedObjectAt(doc, 'B', 10)).toBeNull()
  })

  it('gives the animation class the weap tag declares', () => {
    expect(CARRIED_OBJECT_CLASS.flag).toBe('hammer')
    expect(CARRIED_OBJECT_CLASS.skull).toBe('ball')
  })
})

describe('weaponInHand asked again', () => {
  it('keeps one answer per player and document for the film frame, and reads a new frame anew', () => {
    const doc = ctfDoc()
    const other = ctfDoc({ loadouts: [{ t: 10, slot: 512, w: ['0xCCCC', '0xBBBB'] }] })
    const first = weaponInHand(doc, 512, 15)
    expect(first?.id).toBe('0xAAAA')
    expect(weaponInHand(doc, 513, 15)).toBeNull()
    expect(weaponInHand(doc, 512, 15.7)).toBe(first)
    expect(weaponInHand(other, 512, 15)?.id).toBe('0xCCCC')
    expect(weaponInHand(doc, 512, 30)).toBeNull()
    expect(weaponInHand(doc, 512, 15)?.id).toBe('0xAAAA')
  })
})

describe('the flag in hand', () => {
  it('replaces the weapon while it is carried, and gives it back after', () => {
    const doc = ctfDoc()
    expect(weaponInHand(doc, 512, 30)).toBeNull()
    expect(handObject(doc, 512, 30)).toEqual({ id: '0x2A392328', weaponSlot: 2 })
    expect(heldWeaponAt(doc, 512, 30, 'en')?.id).toBe('0x2A392328')
    expect(heldWeaponAt(doc, 512, 50, 'en')?.id).toBe('0xAAAA')
    expect(handObject(doc, 512, 50)).toBeNull()
  })

  it('takes the identifier of any carry of the match when his own has no pickup', () => {
    const flagCarries = [...ctfDoc().flagCarries, { team: 0, spans: [{ state: 'carried', t0: 88, t1: 95, x: 1, y: 1, xuid: 'B' }] }] as ReplayDocument['flagCarries']
    const doc = ctfDoc({ flagCarries, weaponChanges: [{ t: 90, slot: 513, kind: 'taken', w: FLAG, k: 2 }] })
    expect(handObject(doc, 512, 30)?.id).toBe('0x2A392328')
  })

  it('carries the team of the flag held (its banner), and no team with a weapon in hand', () => {
    const doc = ctfDoc()
    expect(flagTeamInHand(doc, 512, 30)).toBe(1)
    expect(flagTeamInHand(doc, 512, 50)).toBeNull()
    expect(flagTeamInHand(doc, 513, 30)).toBeNull()
    expect(heldWeaponAt(doc, 512, 30, 'en')?.flagTeam).toBe(1)
    expect(heldWeaponAt(doc, 512, 50, 'en')).not.toHaveProperty('flagTeam')
  })

  it('holds nothing when no object pickup names the object', () => {
    const doc = ctfDoc({ weaponChanges: [] })
    expect(handObject(doc, 512, 30)).toBeNull()
    expect(heldWeaponAt(doc, 512, 30, 'en')).toBeNull()
  })
})

describe('the spawn hand', () => {
  /** A life over frames 0-100 read only from its birth loadout (no keyframe, no inventory read). */
  function spawnDoc(over: Partial<ReplayDocument> = {}) {
    return testReplayDoc({
      tracks: [track(512, 'A', 0, 100)],
      loadouts: [{ t: 0, slot: 512, w: ['0xAAAA', '0xBBBB'], src: 'birth', k: [0, 1] }],
      ...over,
    })
  }

  it('holds the weapon of emplacement 0 from birth until the first selector flip', () => {
    const doc = spawnDoc({ drawnWeapons: [{ t: 50, slot: 512, d: 1 }] })
    expect(weaponInHand(doc, 512, 20)).toEqual({ id: '0xAAAA', weaponSlot: 0 })
    expect(weaponInHand(doc, 512, 60)).toEqual({ id: '0xBBBB', weaponSlot: 1 })
  })

  it('holds the weapon of emplacement 0 for a whole life no read ever locates', () => {
    expect(weaponInHand(spawnDoc(), 512, 90)).toEqual({ id: '0xAAAA', weaponSlot: 0 })
  })

  it('does not claim the spawn weapon once a weapon change is dated since birth', () => {
    const doc = spawnDoc({ weaponChanges: [{ t: 10, slot: 512, kind: 'swapped', w: 'cccccccc', from: 'aaaa', k: 0 }] })
    expect(weaponInHand(doc, 512, 20)?.id).not.toBe('0xAAAA')
  })

  it('keeps the old rule for a keyframe row: two weapons and no read leave the hand empty', () => {
    const doc = spawnDoc({ loadouts: [{ t: 0, slot: 512, w: ['0xAAAA', '0xBBBB'] }] })
    expect(weaponInHand(doc, 512, 20)).toBeNull()
  })
})

describe('one frame time for the HUD and the 3D view (stateFrame)', () => {
  it('a switch read between two frames belongs to the frame it falls in, for the hand, the 3D view and the carry', () => {
    // A per-shot magazine read of emplacement 1 dated half way through frame 50: read raw, the hand
    // switched at 50.5 while the 3D view (floored) still showed emplacement 0.
    const doc = testReplayDoc({
      frameIntervalMs: 20,
      tracks: [track(512, 'A', 0, 100)],
      loadouts: [{ t: 0, slot: 512, w: ['0xAAAA', '0xBBBB'], src: 'birth', k: [0, 1] }],
      ammoReads: [{ t: 50, ms: 50.5 * 20, slot: 512, w: 1, mag: 3, src: 'delta' }],
      skullCarries: [{ xuid: 'A', t0: 70, t1: 80, closed: true }],
    })
    expect(stateFrame(50.7)).toBe(50)
    expect(weaponInHand(doc, 512, 50)?.id).toBe('0xAAAA')
    expect(weaponInHand(doc, 512, 51)?.id).toBe('0xBBBB')
    expect(weaponInHand(doc, 512, 50.7)).toEqual(weaponInHand(doc, 512, 50))
    expect(heldWeaponAt(doc, 512, 50.7, 'en')?.id).toBe(weaponInHand(doc, 512, 50.7)?.id)
    // The carry's last frame, fractional, is still the carry: no weapon in hand.
    expect(weaponInHand(doc, 512, 80.5)).toBeNull()
    expect(weaponInHand(doc, 512, 81)?.id).toBe('0xBBBB')
  })
})

describe('the spawn hand dated one frame before the life', () => {
  /**
   * A life over frames 401-700 read from a keyframe row; the spawn draw lands at `drawnT` before
   * the first flip (frame 613), and a keyframe inventory of emplacement 0 lands at frame 525.
   * The frame duration is the document's own (33 ms per frame).
   */
  function earlyDrawDoc(drawnT: number, over: Partial<ReplayDocument> = {}) {
    return testReplayDoc({
      frameIntervalMs: 33,
      tracks: [track(512, 'A', 401, 700)],
      loadouts: [{ t: 525, slot: 512, w: ['0xAAAA', '0xBBBB'] }],
      inventory: [{ t: 525, slot: 512, d: 0 }],
      drawnWeapons: [{ t: drawnT, slot: 512, d: 0 }, { t: 613, slot: 512, d: 1 }],
      ...over,
    })
  }

  it('holds the spawn weapon from birth when its draw is one frame before the life', () => {
    const doc = earlyDrawDoc(400)
    for (let f = 401; f < 613; f++) expect(weaponInHand(doc, 512, f)).toEqual({ id: '0xAAAA', weaponSlot: 0 })
    expect(weaponInHand(doc, 512, 613)).toEqual({ id: '0xBBBB', weaponSlot: 1 })
  })

  it('ignores a draw two or more frames before the life', () => {
    const doc = earlyDrawDoc(398)
    // The early draw is not the life's initial state: at the life's first frame the hand borrows
    // the future flip (the Sidekick), it does not hold the drawn MA40.
    expect(weaponInHand(doc, 512, 401)).toEqual({ id: '0xBBBB', weaponSlot: 1 })
  })
})

describe('a cancelled swap', () => {
  /** A life over frames 0-300 read from its birth loadout, holding emplacement 1 from frame 20. */
  function swapDoc(over: Partial<ReplayDocument> = {}) {
    return testReplayDoc({
      tracks: [track(512, 'A', 0, 300)],
      loadouts: [{ t: 0, slot: 512, w: ['0xAAAA', '0xBBBB'], src: 'birth', k: [0, 1] }],
      ...over,
    })
  }

  it('never shows the other weapon for the frames between a flip and its quick flip back', () => {
    // demo-9: the Shock Rifle (emplacement 1) became the Bandit for frames 7690-7692.
    const doc = swapDoc({ drawnWeapons: [{ t: 20, slot: 512, d: 1 }, { t: 100, slot: 512, d: 0 }, { t: 103, slot: 512, d: 1 }] })
    for (let f = 20; f < 200; f++) expect(weaponInHand(doc, 512, f)?.id).toBe('0xBBBB')
    expect(settledDrawnWeapons(doc)).toEqual([{ t: 20, slot: 512, d: 1 }])
  })

  it('keeps a flip and back that lasts longer than the window: a real swap', () => {
    const back = 100 + CANCELLED_SWAP_MAX_FRAMES + 1
    const doc = swapDoc({ drawnWeapons: [{ t: 20, slot: 512, d: 1 }, { t: 100, slot: 512, d: 0 }, { t: back, slot: 512, d: 1 }] })
    expect(weaponInHand(doc, 512, 101)?.id).toBe('0xAAAA')
    expect(weaponInHand(doc, 512, back)?.id).toBe('0xBBBB')
  })

  it('keeps a short flip when the player fires the other weapon inside it', () => {
    const doc = swapDoc({
      drawnWeapons: [{ t: 20, slot: 512, d: 1 }, { t: 100, slot: 512, d: 0 }, { t: 104, slot: 512, d: 1 }],
      ammoReads: [{ t: 102, ms: 102 * 33, slot: 512, w: 0, mag: 4, src: 'delta' }],
    })
    expect(weaponInHand(doc, 512, 103)?.id).toBe('0xAAAA')
  })

  it('never lets the hand change and revert within the window, whatever the flip pattern', () => {
    // Every pattern of flips over a short stretch: no run of a different weapon inside the
    // window survives unless a shot of that weapon dates it.
    for (let mask = 0; mask < 1 << 8; mask++) {
      const drawn = [{ t: 20, slot: 512, d: 1 }]
      for (let i = 0; i < 8; i++) drawn.push({ t: 100 + i * 2, slot: 512, d: (mask >> i) & 1 })
      const doc = swapDoc({ drawnWeapons: drawn })
      const ids: (string | undefined)[] = []
      for (let f = 20; f < 160; f++) ids.push(weaponInHand(doc, 512, f)?.id)
      for (let i = 1; i < ids.length; i++) {
        if (ids[i] === ids[i - 1]) continue
        let j = i
        while (j < ids.length && ids[j] === ids[i]) j++
        if (j < ids.length && ids[j] === ids[i - 1]) expect(j - i, `mask ${mask}: run at ${20 + i}`).toBeGreaterThan(CANCELLED_SWAP_MAX_FRAMES)
      }
    }
  })
})

describe('a pickup that the next keyframe row leaves unnamed', () => {
  // The Streets case (ee234787, slot 516): a pickup into emplacement 1 at 30, the selector flips
  // to it at 30, and every later keyframe row (read at 40) still names only the spawn weapon.
  function pickupDoc(over: Partial<ReplayDocument> = {}) {
    return testReplayDoc({
      tracks: [track(512, 'A', 0, 100)],
      loadouts: [{ t: 40, slot: 512, w: ['0xAAAA'] }],
      weaponChanges: [{ t: 30, slot: 512, kind: 'taken', w: 'adb78225', k: 1 }],
      drawnWeapons: [{ t: 30, slot: 512, d: 1 }],
      ...over,
    })
  }

  it('holds the picked weapon after the row is read', () => {
    expect(weaponInHand(pickupDoc(), 512, 60)).toEqual({ id: '0xADB78225', weaponSlot: 1 })
  })

  it('holds it between the pickup and the row read too', () => {
    expect(weaponInHand(pickupDoc(), 512, 35)).toEqual({ id: '0xADB78225', weaponSlot: 1 })
  })

  it('never borrows a pickup from an earlier life', () => {
    const doc = pickupDoc({
      tracks: [track(512, 'A', 0, 20), track(512, 'A', 25, 100)],
      weaponChanges: [{ t: 10, slot: 512, kind: 'taken', w: 'adb78225', k: 1 }],
    })
    expect(weaponInHand(doc, 512, 60)).toBeNull()
  })
})

describe('a keyframe row that names one weapon while the inventory points elsewhere', () => {
  // The player carries a single weapon (emplacement 0) and the film fires it; a keyframe
  // inventory read designates the other slot (`d` off by one) with no magazine of its own, and no
  // selector flip has landed. The hand holds the one weapon the row names.
  function singleDoc(over: Partial<ReplayDocument> = {}) {
    return testReplayDoc({
      tracks: [track(512, 'A', 0, 100)],
      loadouts: [{ t: 81, slot: 512, w: ['0xAAAA'] }],
      inventory: [{ t: 81, slot: 512, d: 1 }],
      ...over,
    })
  }

  it('holds the single named weapon even when the inventory designates the other slot', () => {
    expect(weaponInHand(singleDoc(), 512, 90)).toEqual({ id: '0xAAAA', weaponSlot: 0 })
  })

  it('does not claim it once a weapon change is dated since birth', () => {
    const doc = singleDoc({ weaponChanges: [{ t: 50, slot: 512, kind: 'dropped', w: 'aaaaaa', k: 0 }] })
    expect(weaponInHand(doc, 512, 90)).toBeNull()
  })
})

describe('a keyframe row that names a weapon the life never picked up', () => {
  // The row (read at 1089) names two weapons; the second was picked up at 802, so the first was
  // carried from the birth at 668, until the first dated read of the life.
  function derivedSpawnDoc(over: Partial<ReplayDocument> = {}) {
    return testReplayDoc({
      tracks: [track(512, 'A', 668, 1199)],
      loadouts: [{ t: 1089, slot: 512, w: ['0xAAAA', '0xBBBB'] }],
      weaponChanges: [{ t: 802, slot: 512, kind: 'taken', w: 'bbbbbb', k: 1 }],
      drawnWeapons: [{ t: 802, slot: 512, d: 1 }],
      ...over,
    })
  }

  it('holds the unpicked weapon of the row from the birth to the first read', () => {
    expect(weaponInHand(derivedSpawnDoc(), 512, 700)).toEqual({ id: '0xAAAA', weaponSlot: 0 })
  })

  it('hands over to the picked weapon once the selector flip lands', () => {
    expect(weaponInHand(derivedSpawnDoc(), 512, 850)).toEqual({ id: '0xBBBB', weaponSlot: 1 })
  })

  it('leaves the hand empty when a drop of the spawn weapon is dated before the frame', () => {
    const doc = derivedSpawnDoc({
      weaponChanges: [
        { t: 802, slot: 512, kind: 'taken', w: 'bbbbbb', k: 1 },
        { t: 700, slot: 512, kind: 'dropped', k: 0 },
      ],
    })
    expect(weaponInHand(doc, 512, 750)).toBeNull()
  })

  it('derives no spawn weapon when every weapon of the row was picked up', () => {
    const doc = derivedSpawnDoc({
      weaponChanges: [
        { t: 700, slot: 512, kind: 'taken', w: 'aaaaaa', k: 0 },
        { t: 802, slot: 512, kind: 'taken', w: 'bbbbbb', k: 1 },
      ],
    })
    expect(weaponInHand(doc, 512, 750)).toBeNull()
  })
})

describe('a read that designates an emplacement nothing names', () => {
  // The selector flips to emplacement 1 at 30; the row never names that emplacement and no
  // pickup lands in it, but the player fires the C weapon from it, so the hand holds it.
  function unnamedDoc(over: Partial<ReplayDocument> = {}) {
    return testReplayDoc({
      tracks: [track(512, 'A', 0, 100)],
      loadouts: [{ t: 40, slot: 512, w: ['0xAAAA'] }],
      drawnWeapons: [{ t: 30, slot: 512, d: 1 }],
      shots: [{ t: 50, slot: 512, x: 0, y: 0, w: '0xCCCCCCCC42C9679F' }],
      ...over,
    })
  }

  it('names the weapon of the designated emplacement by its shots', () => {
    expect(weaponInHand(unnamedDoc(), 512, 60)).toEqual({ id: '0xCCCCCCCC', weaponSlot: 1 })
  })

  it('keeps the row weapon of the emplacement the hand designates', () => {
    const doc = unnamedDoc({ drawnWeapons: [{ t: 30, slot: 512, d: 1 }, { t: 55, slot: 512, d: 0 }] })
    expect(weaponInHand(doc, 512, 60)).toEqual({ id: '0xAAAA', weaponSlot: 0 })
  })

  it('ignores a shot earlier than a drop of the emplacement', () => {
    const doc = unnamedDoc({ weaponChanges: [{ t: 55, slot: 512, kind: 'dropped', k: 1 }] })
    expect(weaponInHand(doc, 512, 60)).toBeNull()
  })
})

describe('a life without any loadout reading', () => {
  /** A life over frames 0-100, flipped to emplacement 1 at 30, that fires the C weapon at 60. */
  function bareDoc(over: Partial<ReplayDocument> = {}) {
    return testReplayDoc({
      tracks: [track(512, 'A', 0, 100)],
      drawnWeapons: [{ t: 30, slot: 512, d: 1 }],
      shots: [{ t: 60, slot: 512, x: 0, y: 0, w: '0xCCCCCCCC42C9679F' }],
      ...over,
    })
  }

  it('names the weapon of the emplacement in hand by the shots fired from it', () => {
    expect(weaponInHand(bareDoc(), 512, 40)).toEqual({ id: '0xCCCCCCCC', weaponSlot: 1 })
    expect(weaponInHand(bareDoc(), 512, 90)).toEqual({ id: '0xCCCCCCCC', weaponSlot: 1 })
  })

  it('leaves the other emplacement unnamed: before the flip the hand holds emplacement 0', () => {
    expect(weaponInHand(bareDoc(), 512, 20)).toBeNull()
  })

  it('ignores a shot fired from a vehicle, and a shot past a weapon change of that emplacement', () => {
    expect(weaponInHand(bareDoc({ shots: [{ t: 60, slot: 512, x: 0, y: 0, v: 3, w: '0xCCCCCCCC42C9679F' }] }), 512, 40)).toBeNull()
    const changed = bareDoc({ weaponChanges: [{ t: 70, slot: 512, kind: 'swapped', w: 'dddddddd', from: 'cccccccc', k: 1 }] })
    expect(weaponInHand(changed, 512, 80)).toBeNull()
  })
})

describe('flagObjectIdOf', () => {
  it('is what a carrier takes during his carry, whatever emplacement it lands in', () => {
    const taken = { t: 22, slot: 512, kind: 'taken' as const, w: FLAG }
    expect(flagObjectIdOf(ctfDoc({ weaponChanges: [{ ...taken, k: 1 }] }))).toBe('0x2A392328')
  })

  it('is never another weapon that landed in the object emplacement', () => {
    const taken = { t: 22, slot: 512, kind: 'taken' as const, w: FLAG }
    expect(flagObjectIdOf(ctfDoc({ weaponChanges: [{ t: 0, slot: 513, kind: 'taken', w: 'e9e7ff79', k: 2 }, { ...taken, k: 2 }] }))).toBe('0x2A392328')
  })
  it('is the object the first located carrier holds', () => {
    expect(flagObjectIdOf(ctfDoc())).toBe('0x2A392328')
  })

  it('is null without a carry or without an object pickup', () => {
    expect(flagObjectIdOf(ctfDoc({ flagCarries: [] }))).toBeNull()
    expect(flagObjectIdOf(ctfDoc({ weaponChanges: [] }))).toBeNull()
  })
})

describe('skullObjectIdOf', () => {
  /** B carries the ball over frames 5-9, picking up the Oddball weap 0017592c at frame 5. */
  const oddballDoc = (over: Partial<ReplayDocument> = {}) => ctfDoc({
    flagCarries: [],
    skullCarries: [{ xuid: 'B', t0: 5, t1: 9, closed: true }],
    weaponChanges: [{ t: 5, slot: 513, kind: 'taken', w: '0017592c', k: 2 }],
    ...over,
  })

  it('is the object the first located carrier holds', () => {
    expect(skullObjectIdOf(oddballDoc())).toBe('0x0017592C')
  })

  it('is null without a carry or without an object pickup', () => {
    expect(skullObjectIdOf(oddballDoc({ skullCarries: [] }))).toBeNull()
    expect(skullObjectIdOf(oddballDoc({ weaponChanges: [] }))).toBeNull()
  })
})
