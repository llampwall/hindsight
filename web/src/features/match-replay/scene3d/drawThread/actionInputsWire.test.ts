// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { buildDocumentTeamIdentity } from '@/lib/replay/teamIdentityFromDocument'

import { testReplayDoc } from '../../test/testDoc'
import type { Action3dInputs } from '../action3dInputs'
import { packActionInputs, unpackActionInputs } from './actionInputsWire'

describe('actionInputsWire', () => {
  const doc = testReplayDoc({
    roster: [{ xuid: 'a', name: 'Ann', team: 0 }, { xuid: 'b', name: 'Bo', team: 1 }],
  } as never)
  const teamColorOf = (ally: boolean) => ally ? '#00f' : '#f00'
  const id = buildDocumentTeamIdentity(doc, 'a', teamColorOf, '#999')
  const inputs = {
    kills: [], shotFx: [], mapObjectives: [], show: { shots: true }, framesPerSecond: 60, locale: 'en', aids: {},
    allegiance: id.allegiance, pageAllegiance: id.allegiance,
    inks: { teamColorOf, teamOf: (ally: boolean) => ({ hud: ally }), teamWorldOf: teamColorOf, neutral: '#999' },
    colorOfSlot: id.colorOfSlot, colorOfXuid: id.colorOfXuid, nameOfSlot: id.nameOfSlot, nameOfXuid: id.nameOfXuid, seatedOfXuid: () => true,
  } as unknown as Action3dInputs
  // Through the clone `postMessage` makes: a function left in the message throws here.
  const got = unpackActionInputs(structuredClone(packActionInputs(inputs, doc)), doc)

  it('answers as the page does for every player and team', () => {
    for (const x of ['a', 'b', 'nobody']) {
      expect(got.colorOfXuid(x)).toBe(inputs.colorOfXuid(x))
      expect(got.nameOfXuid(x)).toBe(inputs.nameOfXuid(x))
      expect(got.allegiance.ofXuid(x)).toBe(inputs.allegiance.ofXuid(x))
      expect(got.pageAllegiance.ofXuid(x)).toBe(inputs.pageAllegiance.ofXuid(x))
    }
    for (const team of [-1, 0, 1, 2, null]) expect(got.allegiance.ofTeam(team)).toBe(inputs.allegiance.ofTeam(team))
    expect(got.colorOfXuid('a')).toBe('#00f')
    expect(got.colorOfXuid('b')).toBe('#f00')
  })

  it('keeps the inks and the plain inputs', () => {
    expect(got.inks.teamColorOf(false)).toBe('#f00')
    expect(got.inks.teamOf(true)).toEqual({ hud: true })
    expect(got.inks.neutral).toBe('#999')
    expect(got.framesPerSecond).toBe(60)
    expect(got.show).toEqual({ shots: true })
  })

  it('answers for a slot by its owner in the document', () => {
    for (const track of doc.tracks) for (const f of [0, 10, 1000]) {
      expect(got.colorOfSlot(track.slot, f)).toBe(inputs.colorOfSlot(track.slot, f))
      expect(got.nameOfSlot(track.slot, f)).toBe(inputs.nameOfSlot(track.slot, f))
    }
    expect(got.colorOfSlot(999, 0)).toBeNull()
  })
})
