// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { vitalsOf } from './replayFullRate'
import { effectTag, fromPublishedDocument, type PublishedReplayDocument } from './publishedDocument'

// A minimal published document: two humans and a bot, one life each (the bot's second life starts later).
const base = {
  frameIntervalMs: 33,
  roster: [
    { filmIndex: 1, xuid: '1001', name: 'Alpha' },
    { filmIndex: 2, xuid: '', name: 'Bot One', bot: true },
  ],
  tracks: [
    { slot: 600, xuid: '1001', startFrame: 0, endFrame: 500, fullRate: { t: [0], x: [0], y: [0], z: [0] } },
    { slot: 610, bot: 'Bot One', startFrame: 100, endFrame: 400, fullRate: { t: [0], x: [0], y: [0], z: [0] } },
    { slot: 620, bot: 'Bot One', startFrame: 401, endFrame: 900 },
  ],
} as unknown as PublishedReplayDocument

describe('effectTag', () => {
  it('reads the eight hex digits back into the tag number, and nothing for an absent or zero effect', () => {
    expect(effectTag('677d514a')).toBe(1736266058)
    expect(effectTag('00000000')).toBeUndefined()
    expect(effectTag(undefined)).toBeUndefined()
  })
})

describe('fromPublishedDocument', () => {
  it('reads damage[] as damages: by is absent at 0, src comes from the effect', () => {
    const doc = fromPublishedDocument({
      ...base,
      damage: [
        { t: 10, slot: 610, by: 600, effect: '677d514a', category: 'Headshot' },
        { t: 11, slot: 600, by: 0, effect: '00000000' },
      ],
    })
    expect(doc.damages).toEqual([
      { t: 10, slot: 610, by: 600, src: 1736266058, category: 'Headshot' },
      { t: 11, slot: 600 },
    ])
  })

  it('reads gestures, reloads and jump commands as actions on the life the place holds at the frame', () => {
    const doc = fromPublishedDocument({
      ...base,
      damage: [],
      gestures: [
        { t: 150, ms: 4950, place: 2, kind: 'melee' },
        { t: 450, ms: 14850, place: 2, kind: 'throwStart' },
        { t: 20, ms: 660, place: 1, kind: 'throwStart' },
        { t: 5, ms: 165, place: 9, kind: 'melee' },
      ],
      reloads: [{ t: 30, ms: 990, place: 1 }],
      stances: [
        { slot: 600, kind: 'jumpCommand', t0: 40, t1: 41, ms0: 1300, ms1: 1340 },
        { slot: 600, kind: 'jumpDerived', t0: 60, t1: 62 },
      ],
    } as PublishedReplayDocument)
    expect(doc.actions).toEqual([
      { kind: 'throwStart', ms: 660, slot: 600, t: 20 },
      { kind: 'reload', ms: 990, slot: 600, t: 30 },
      { kind: 'jump', ms: 1300, slot: 600, t: 40 },
      { kind: 'melee', ms: 4950, slot: 610, t: 150 },
      { kind: 'throwStart', ms: 14850, slot: 620, t: 450 },
    ])
  })

  it('puts vitals[] back where vitalsOf reads them: a shield capped at full, health, the raw shield quantum', () => {
    const doc = fromPublishedDocument({
      ...base,
      damage: [],
      vitals: [
        { t: 3, ms: 100, slot: 600, sh: 1, hp: 1 },
        { t: 6, ms: 200, slot: 600, sh: 1.5, hp: 0.5 },
        { t: 9, ms: 330, slot: 610, sh: 0, hp: 1 },
      ],
    } as PublishedReplayDocument)
    const life = (doc.tracks ?? [])[0]
    expect(vitalsOf(life.fullRate, 33, [])).toEqual([
      { t: 3, sq: 64, sh: 1, hp: 1 },
      { t: 6, sq: 96, sh: 1, hp: 0.5 },
    ])
    expect(vitalsOf((doc.tracks ?? [])[1].fullRate, 33, [])).toEqual([{ t: 10, sq: 0, sh: 0, hp: 1 }])
  })

  it('gives each reading of a reused slot to the life covering its frame', () => {
    const twoLives = {
      ...base,
      damage: [],
      tracks: [
        { slot: 700, startFrame: 0, endFrame: 99, fullRate: { t: [0], x: [0], y: [0], z: [0] } },
        { slot: 700, startFrame: 100, endFrame: 200, fullRate: { t: [0], x: [0], y: [0], z: [0] } },
      ],
      vitals: [
        { t: 10, ms: 330, slot: 700, sh: 0.5, hp: 1 },
        { t: 150, ms: 4950, slot: 700, sh: 0.25, hp: 1 },
      ],
    } as unknown as PublishedReplayDocument
    const lives = fromPublishedDocument(twoLives).tracks ?? []
    expect(vitalsOf(lives[0].fullRate, 33, []).map((v) => v.sh)).toEqual([0.5])
    expect(vitalsOf(lives[1].fullRate, 33, []).map((v) => v.sh)).toEqual([0.25])
  })

  it('returns a document that already has the old names untouched', () => {
    const old = { ...base, damages: [{ t: 1, slot: 600 }], actions: [] } as unknown as PublishedReplayDocument
    expect(fromPublishedDocument(old)).toBe(old)
  })

  it('reads the held crouch command as the crouch stance, at the millisecond, on every build', () => {
    const doc = fromPublishedDocument({
      ...base,
      damage: [],
      stances: [
        { slot: 600, kind: 'crouchCommand', t0: 10, t1: 14, ms0: 330, ms1: 480 },
        { slot: 600, kind: 'sprint', t0: 20, t1: 30 },
        { slot: 600, kind: 'jumpDerived', t0: 60, t1: 62 },
      ],
    } as PublishedReplayDocument)
    expect(doc.stances).toEqual([
      { slot: 600, kind: 'crouch', t0: 10, t1: 14, ms0: 330, ms1: 480 },
      { slot: 600, kind: 'sprint', t0: 20, t1: 30 },
      { slot: 600, kind: 'jumpDerived', t0: 60, t1: 62 },
    ])
  })

  it('lets the crouch command replace the crouch component read on an older film, never both', () => {
    const doc = fromPublishedDocument({
      ...base,
      damage: [],
      stances: [
        { slot: 600, kind: 'crouch', t0: 1, t1: 5 },
        { slot: 600, kind: 'crouchCommand', t0: 10, t1: 14, ms0: 330, ms1: 480 },
      ],
    } as PublishedReplayDocument)
    expect(doc.stances?.map((s) => s.kind)).toEqual(['crouch'])
    expect(doc.stances?.[0].t0).toBe(10)
  })

  it('keeps the crouch component of a film that publishes no crouch command, and invents no slide', () => {
    const doc = fromPublishedDocument({
      ...base,
      damage: [],
      stances: [{ slot: 600, kind: 'crouch', t0: 1, t1: 5 }],
    } as PublishedReplayDocument)
    expect(doc.stances).toEqual([{ slot: 600, kind: 'crouch', t0: 1, t1: 5 }])
  })
})
