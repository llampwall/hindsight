// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * actionInputsWire.ts — THE ACTION'S INPUTS, SENT TO THE DRAW THREAD.
 *
 * Most of `Action3dInputs` is data and is copied. Its few functions (a player's color, name and side,
 * a slot's, a team's inks) answer from small sets, so the page asks each one for every answer it can
 * give and sends the tables; the draw thread answers from them. A slot's owner at a frame comes from
 * the document there, by the page's own rule (`buildSlotOwnership`).
 */
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'
import { buildPlayers, buildSlotOwnership } from '@/lib/replay/rosterLogic'

import type { Action3dInputs } from '../action3dInputs'

type Allegiance = ReturnType<Action3dInputs['allegiance']['ofXuid']>
type Inks = Action3dInputs['inks']
type FunctionKeys<T> = { [K in keyof T]: T[K] extends (...a: never[]) => unknown ? K : never }[keyof T]
type InkFunctions = FunctionKeys<Inks>
type FunctionInput = 'allegiance' | 'pageAllegiance' | 'inks' | 'colorOfSlot' | 'colorOfXuid' | 'nameOfSlot' | 'nameOfXuid' | 'seatedOfXuid'

export interface ActionInputsWire {
  data: Omit<Action3dInputs, FunctionInput>
  inks: Omit<Inks, InkFunctions>
  /** Each side function of the inks: its answer for an ally, then for an enemy. */
  inkSides: [InkFunctions, unknown, unknown][]
  /** xuid, color, name, side, side for the page's player. */
  players: [string, string | null, string | null, Allegiance, Allegiance][]
  /** team designator, side; the last row is the answer for no team. */
  teams: [number | null, Allegiance][]
}

/** The xuids an input can be asked about: the film's players and the roster's own entries. */
function xuidsOf(doc: ReplayDocumentReady): string[] {
  const out = new Set(buildPlayers(doc, []).map((p) => p.xuid))
  for (const r of doc.roster) if (r.xuid) out.add(r.xuid)
  return [...out]
}

/** The team designators a film writes: none (-1) and the game's eight. */
const TEAMS = [-1, 0, 1, 2, 3, 4, 5, 6, 7]

const enemyLists = new WeakMap<object, string[]>()

/** enemiesOf: the players on the other side of `allegiance`, as the red reticle takes its sides across the thread (`redReticle`). */
export function enemiesOf(doc: ReplayDocumentReady, allegiance: Pick<Action3dInputs['allegiance'], 'ofXuid'>): string[] {
  let list = enemyLists.get(allegiance)
  if (!list) enemyLists.set(allegiance, (list = xuidsOf(doc).filter((x) => allegiance.ofXuid(x) === false)))
  return list
}

export function packActionInputs(inputs: Action3dInputs, doc: ReplayDocumentReady): ActionInputsWire {
  const { allegiance, pageAllegiance, inks, colorOfSlot: _c, colorOfXuid, nameOfSlot: _n, nameOfXuid, seatedOfXuid: _s, ...data } = inputs
  const plain: Record<string, unknown> = {}
  const inkSides: ActionInputsWire['inkSides'] = []
  for (const [k, v] of Object.entries(inks)) {
    if (typeof v === 'function') inkSides.push([k as InkFunctions, (v as (ally: boolean) => unknown)(true), (v as (ally: boolean) => unknown)(false)])
    else plain[k] = v
  }
  return {
    data,
    inks: plain as unknown as ActionInputsWire['inks'],
    inkSides,
    players: xuidsOf(doc).map((x) => [x, colorOfXuid(x), nameOfXuid(x), allegiance.ofXuid(x), pageAllegiance.ofXuid(x)]),
    teams: [...TEAMS, null].map((t) => [t, allegiance.ofTeam(t)]),
  }
}

export function unpackActionInputs(wire: ActionInputsWire, doc: ReplayDocumentReady): Action3dInputs {
  const ownership = buildSlotOwnership(buildPlayers(doc, []))
  const players = new Map(wire.players.map((p) => [p[0], p]))
  const teams = new Map(wire.teams)
  const inks: Record<string, unknown> = { ...wire.inks }
  for (const [k, ally, enemy] of wire.inkSides) inks[k] = (isAlly: boolean) => isAlly ? ally : enemy
  const of = (xuid: string | null | undefined) => xuid ? players.get(xuid) : undefined
  const ownerOf = (slot: number, frame: number) => of(ownership.ownerAtFrame(slot, frame)?.xuid)
  return {
    ...wire.data,
    inks: inks as unknown as Inks,
    allegiance: { ofTeam: (t) => teams.get(t ?? null) ?? null, ofXuid: (x) => of(x)?.[3] ?? null },
    pageAllegiance: { ofXuid: (x) => of(x)?.[4] ?? null },
    colorOfSlot: (slot, frame) => ownerOf(slot, frame)?.[1] ?? null,
    colorOfXuid: (x) => of(x)?.[1] ?? null,
    nameOfSlot: (slot, frame) => ownerOf(slot, frame)?.[2] ?? null,
    nameOfXuid: (x) => of(x)?.[2] ?? null,
    seatedOfXuid: () => true,
  }
}
