// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import type { ReplayDocumentReady, ReplayTrackReady } from '@/lib/replay/replayNormalize'
import { PICKUP_PROMPT_RADIUS, pickupPromptAt } from './pickupPrompt'

const LIFE = { slot: 1, xuid: 'A', startFrame: 0, endFrame: 100, points: [{ t: 0, x: 0, y: 0, z: 0 }, { t: 100, x: 10, y: 0, z: 0 }] } as unknown as ReplayTrackReady

function doc(extra: Record<string, unknown>): ReplayDocumentReady {
  const d: Record<string, unknown> = {
    groundWeapons: [],
    weaponPads: [],
    weaponLabels: { w1: { key: 'hinf_br75', img: '/jeu/contour-01.png' }, w2: { key: 'hinf_bandit' } },
    ...extra,
  }
  return d as unknown as ReplayDocumentReady
}

const ground = (w: string, x: number, t0 = 0, t1 = 100, t1max = 100) => ({ w, x, y: 0, z: 0, t0, t1, t1max, dropper: 0, picker: 0, end: 'seen', origin: 'drop' })
const pad = (weapon: string, x: number, presence = [{ t0: 0, tLow: 100, tHigh: 100 }]) => ({ weapon, x, y: 0, z: 0, presence, spawns: [] })

describe('pickupPromptAt', () => {
  it('prompts for a ground weapon or a full pad within reach, the nearest first', () => {
    // At frame 50 the player stands at x = 5.
    expect(pickupPromptAt(doc({ groundWeapons: [ground('w1', 5.2)] }), LIFE, 50, [])).toEqual({ weaponId: 'w1', source: 'ground', kind: 'weapon' })
    expect(pickupPromptAt(doc({ weaponPads: [pad('w1', 5.1)] }), LIFE, 50, [])).toEqual({ weaponId: 'w1', source: 'pad', kind: 'weapon' })
    expect(pickupPromptAt(doc({ groundWeapons: [ground('w1', 5.3)], weaponPads: [pad('w2', 5.05)] }), LIFE, 50, [])?.weaponId).toBe('w2')
  })

  it('is silent out of reach, for a carried weapon, an unlabeled item, a vanishing or empty one', () => {
    expect(pickupPromptAt(doc({ groundWeapons: [ground('w1', 5 + PICKUP_PROMPT_RADIUS + 0.01)] }), LIFE, 50, [])).toBeNull()
    expect(pickupPromptAt(doc({ groundWeapons: [ground('w1', 5)] }), LIFE, 50, ['w1'])).toBeNull()
    expect(pickupPromptAt(doc({ groundWeapons: [ground('w9', 5)] }), LIFE, 50, [])).toBeNull()
    // Past its last proof of presence (t1 = 40), fading toward t1max: not proven there.
    expect(pickupPromptAt(doc({ groundWeapons: [ground('w1', 5, 0, 40, 80)] }), LIFE, 50, [])).toBeNull()
    expect(pickupPromptAt(doc({ weaponPads: [pad('w1', 5, [{ t0: 0, tLow: 10, tHigh: 20 }])] }), LIFE, 50, [])).toBeNull()
    // Outside the life.
    expect(pickupPromptAt(doc({ groundWeapons: [ground('w1', 5)] }), LIFE, 150, [])).toBeNull()
  })

  it('prompts at a pad whose item is drawn, uncertain included', () => {
    // Uncertain from frame 40 (the refined doubt starts at the first approach): the item is drawn.
    const uncertain = pad('w1', 5, [{ t0: 0, tLow: 40, tHigh: 90 }])
    expect(pickupPromptAt(doc({ weaponPads: [uncertain] }), LIFE, 50, [])).toEqual({ weaponId: 'w1', source: 'pad', kind: 'weapon' })
    // The pads passed in (the 3D layer's) are the ones read, not the document's raw ones.
    expect(pickupPromptAt(doc({ weaponPads: [] }), LIFE, 50, [], [uncertain] as never)?.weaponId).toBe('w1')
  })

  it('prompts at the place a moving ground weapon is at, not its resting place', () => {
    // Rests at x = 10; its recorded motion runs x 0 -> 10 over frames 40 -> 60. The player walks
    // x = frame / 10, so at frame 50 both are at x = 5.
    const moving = { ...ground('w1', 10), path: { t: [40, 60], x: [0, 10], y: [0, 0], z: [0, 0] } }
    expect(pickupPromptAt(doc({ groundWeapons: [moving] }), LIFE, 50, [])).toEqual({ weaponId: 'w1', source: 'ground', kind: 'weapon' })
    // During the motion, out of reach (frame 45: weapon x = 2.5, player x = 4.5).
    expect(pickupPromptAt(doc({ groundWeapons: [moving] }), LIFE, 45, [])).toBeNull()
    // Before the motion it is at its first sample (x = 0; the player at frame 2 is at x = 0.2).
    expect(pickupPromptAt(doc({ groundWeapons: [moving] }), LIFE, 2, [])?.source).toBe('ground')
    // After the motion it is at rest (x = 10), out of reach of the player at x = 7.
    expect(pickupPromptAt(doc({ groundWeapons: [moving] }), LIFE, 70, [])).toBeNull()
    // The same weapon without a path is judged at its resting place only.
    expect(pickupPromptAt(doc({ groundWeapons: [ground('w1', 10)] }), LIFE, 50, [])).toBeNull()
  })

  it('compares weapon ids in their canonical form', () => {
    // A ground weapon's `w` is bare lowercase hex; the labels and loadouts are 0x-prefixed.
    const labels = { '0x3E070217': { en: 'Vestige Carbine', fr: 'Vestige Carbine', key: 'hinf_vestige_carbine' } }
    const d = doc({ weaponLabels: labels, groundWeapons: [ground('3e070217', 5)] })
    expect(pickupPromptAt(d, LIFE, 50, [])).toEqual({ weaponId: '0x3E070217', source: 'ground', kind: 'weapon' })
    expect(pickupPromptAt(d, LIFE, 50, ['0x3E070217'])).toBeNull()
  })

  it('prompts for equipment on a pad only while the slot holds another family', () => {
    const abilityLabels = { 6: { en: 'Repulsor', fr: 'repulseur', family: 'repulsor' }, 11: { en: 'Quantum Translocator', fr: 'translocateur quantique', family: 'translocator_beacon' } }
    const d = doc({ abilityLabels, weaponPads: [pad('repulsor', 5.1), pad('powerup_camo', 5)] })
    expect(pickupPromptAt(d, LIFE, 50, [], d.weaponPads, 'translocator_beacon')).toEqual({ weaponId: 'repulsor', source: 'pad', kind: 'equipment' })
    // An empty slot takes it at once; the same family is not drawn; a power-up never prompts.
    expect(pickupPromptAt(d, LIFE, 50, [], d.weaponPads, null)).toBeNull()
    expect(pickupPromptAt(d, LIFE, 50, [], d.weaponPads, 'repulsor')).toBeNull()
  })
})

describe('pickupPromptAt, the CTF flag', () => {
  // The player (team 0) walks x = frame / 10; at frame 50 they stand at x = 5.
  const life = { ...LIFE, team: 0 } as unknown as ReplayTrackReady
  const FLAG = '0x2A392328'
  const labels = { [FLAG]: { key: 'flag' } }
  const flag = (team: number, state: string, x: number, xuid: string | null = null) => ({ team, spans: [{ t0: 0, t1: 100, state, x, y: 0, xuid, returnProgress: [] }] })

  it('prompts for another team\'s flag on its stand or dropped, within reach', () => {
    expect(pickupPromptAt(doc({ weaponLabels: labels, flagCarries: [flag(1, 'home', 5.5)] }), life, 50, [], [], null, FLAG)).toEqual({ weaponId: FLAG, source: 'ground', kind: 'flag', team: 1 })
    expect(pickupPromptAt(doc({ weaponLabels: labels, flagCarries: [flag(1, 'dropped', 4.5)] }), life, 50, [], [], null, FLAG)?.kind).toBe('flag')
  })

  it('is silent for the own team\'s flag, a carried flag, out of reach, or without the flag id', () => {
    expect(pickupPromptAt(doc({ weaponLabels: labels, flagCarries: [flag(0, 'dropped', 5)] }), life, 50, [], [], null, FLAG)).toBeNull()
    expect(pickupPromptAt(doc({ weaponLabels: labels, flagCarries: [flag(1, 'carried', 5, 'B')] }), life, 50, [], [], null, FLAG)).toBeNull()
    expect(pickupPromptAt(doc({ weaponLabels: labels, flagCarries: [flag(1, 'home', 5 + PICKUP_PROMPT_RADIUS + 0.01)] }), life, 50, [], [], null, FLAG)).toBeNull()
    expect(pickupPromptAt(doc({ weaponLabels: labels, flagCarries: [flag(1, 'home', 5)] }), life, 50, [], [], null, null)).toBeNull()
  })

  it('yields to a nearer weapon', () => {
    const d = doc({ weaponLabels: { ...labels, w1: { key: 'hinf_br75' } }, groundWeapons: [ground('w1', 5.1)], flagCarries: [flag(1, 'home', 5.5)] })
    expect(pickupPromptAt(d, life, 50, [], [], null, FLAG)?.weaponId).toBe('w1')
  })
})
describe('pickupPromptAt, match 491c8ccc (Empyrean CTF), the first take of team 1\'s flag', () => {
  // The document's real shape: weaponLabels carry the weapons only (no 0x2A392328), the flag of
  // team 1 is home at (-19.018555, -41.914185) for frames 0-1351 and carried from 1352 by a team 0
  // player, whose points 1347-1352 are copied from the document. Frame 1330 is NOT the document's:
  // a point 0.31 u from the stand, to show the label rule apart from the reach.
  const labels = { '0x0A1992BC': { key: 'hinf_bandit_evo' }, '0x71AB0A2C': { key: 'hinf_m41_spnkr' } }
  const flags = [{ team: 1, spans: [
    { t0: 0, t1: 1351, state: 'home', x: -19.018555, y: -41.914185, xuid: null, returnProgress: [] },
    { t0: 1352, t1: 1419, state: 'carried', x: -19.09, y: -41.25, xuid: '2535000000001015', returnProgress: [] },
  ] }]
  const taker = { slot: 517, team: 0, xuid: '2535000000001015', startFrame: 2, endFrame: 3135, points: [
    { t: 1330, x: -19.02, y: -41.6, z: 140.36 },
    { t: 1347, x: -19.22, y: -40.74, z: 140.36 },
    { t: 1350, x: -19.19, y: -40.97, z: 140.36 },
    { t: 1351, x: -19.16, y: -41.07, z: 140.36 },
    { t: 1352, x: -19.13, y: -41.17, z: 140.36 },
  ] } as unknown as ReplayTrackReady
  const d = doc({ weaponLabels: labels, flagCarries: flags })

  it('prompts though the document has no label for the flag', () => {
    expect(pickupPromptAt(d, taker, 1330, [], [], null, '0x2A392328')).toEqual({ weaponId: '0x2A392328', source: 'ground', kind: 'flag', team: 1 })
  })

  it('is silent at the real frame before the take: the player stands 0.856 u from the stand, past the 0.75 u reach', () => {
    expect(pickupPromptAt(d, taker, 1351, [], [], null, '0x2A392328')).toBeNull()
  })

  it('is silent once the flag is carried', () => {
    expect(pickupPromptAt(d, taker, 1352, [], [], null, '0x2A392328')).toBeNull()
  })
})