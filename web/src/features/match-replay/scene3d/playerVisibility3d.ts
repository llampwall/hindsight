// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * playerVisibility3d.ts — WHO THE SCENE SHOWS: the host's "solo" and "hide" lists, in ONE place.
 *
 * The host (`SceneHost.solo`, `hidden`) names players by KEY: the xuid, or `bot:<name>` for a bot,
 * which has no xuid (`botKey`, the key the film's roster and tracks already share: see
 * `rosterEntryKey`). Every layer that draws content
 * which belongs to a player asks this module, and nothing else, whether to draw it:
 *
 *  - `xuidShown(filter, xuid)` for content of ONE player named by xuid (a body, a name tag);
 *  - `slotShown(ctx, slot, frame)` for content of ONE player named by biped slot (a shot, a
 *    grenade, a grapple, a held weapon's effects): the slot is resolved to its player at that frame;
 *  - `xuidsShown` and `slotsShown` for an element that NAMES SEVERAL players (below).
 *
 * The rules:
 *  - `hidden` hides its players; `solo`, when it names anyone, hides every other player. A player
 *    in both is hidden. An empty `solo` is no solo.
 *  - What belongs to no player (a pad, a ground weapon, an objective on the floor, a vehicle
 *    nobody drives, an event with no author) is always shown. A bot is a player like the others,
 *    named by its `bot:<name>` key: a hide list hides it, a solo hides every bot it does not name.
 *    A life with neither xuid nor bot name (anonymous) cannot be named: a solo hides it, a hide
 *    list cannot reach it.
 *  - THE CONTRACT FOR AN ELEMENT THAT NAMES SEVERAL PLAYERS (a kill: killer and victim; a
 *    knockback: pushed and author; a vehicle: its occupants; a kill-feed line): it is drawn as
 *    soon as ONE of its players is shown, not only when all are. An element whose players cannot
 *    be read (no killer, no occupant, an unknown slot) stays shown: nothing is guessed. Only the
 *    body of a player (its model, tag, outline, weapon, corpse) follows that player alone. This is
 *    the rule of the host's 2D replay, kept identical here.
 *  - The module knows nothing of presence: a player who has not left is shown, frozen or not, as
 *    far as the lists go. Whether a frozen player is still on the roster is the host's rule.
 *
 * Pure: no three.js, no DOM.
 */
import { botKey } from '@/lib/replay/rosterLogic'
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'

/** The host's lists, as sets (built once per change by `playerFilterOf`). */
export interface PlayerFilter3d {
  /** True when any list is set: `false` is the fast path of the standalone app. */
  readonly active: boolean
  /** The only players shown; null: no solo. */
  readonly solo: ReadonlySet<string> | null
  readonly hidden: ReadonlySet<string>
  /** The players drawn with the stronger outline. */
  readonly highlighted: ReadonlySet<string>
}

/** No list: every player is shown, none highlighted. */
export const NO_PLAYER_FILTER: PlayerFilter3d = { active: false, solo: null, hidden: new Set(), highlighted: new Set() }

/** playerFilterOf builds the filter of the host's lists; an absent or empty list is no list. */
export function playerFilterOf(lists: { solo?: readonly string[]; hidden?: readonly string[]; highlighted?: readonly string[] }): PlayerFilter3d {
  const solo = lists.solo && lists.solo.length > 0 ? new Set(lists.solo) : null
  const hidden = new Set(lists.hidden ?? [])
  const highlighted = new Set(lists.highlighted ?? [])
  if (!solo && hidden.size === 0 && highlighted.size === 0) return NO_PLAYER_FILTER
  return { active: solo !== null || hidden.size > 0, solo, hidden, highlighted }
}

/** True when the filter hides or isolates someone (highlighting alone hides nothing). */
export function filterHides(filter: PlayerFilter3d | undefined): filter is PlayerFilter3d {
  return filter !== undefined && filter.active
}

/** xuidShown: is the player `xuid` drawn? An absent xuid names no player: shown. */
export function xuidShown(filter: PlayerFilter3d | undefined, xuid: string | null | undefined): boolean {
  if (!filterHides(filter) || !xuid) return true
  if (filter.hidden.has(xuid)) return false
  return filter.solo === null || filter.solo.has(xuid)
}

/** xuidHighlighted: is the player `xuid` drawn with the stronger outline? */
export function xuidHighlighted(filter: PlayerFilter3d | undefined, xuid: string | null | undefined): boolean {
  return !!filter && !!xuid && filter.highlighted.has(xuid)
}

/** Every life published for a slot: who lived it (its key; null: nobody that can be named) and when. */
interface SlotLife {
  xuid: string | null
  start: number
  end: number
}

const LIVES = new WeakMap<object, Map<number, SlotLife[]>>()

function livesBySlot(doc: Pick<ReplayDocumentReady, 'tracks'>): Map<number, SlotLife[]> {
  let by = LIVES.get(doc.tracks)
  if (by) return by
  by = new Map()
  for (const tr of doc.tracks) {
    const first = tr.points[0]?.t ?? 0
    const last = tr.points[tr.points.length - 1]?.t ?? first
    const list = by.get(tr.slot) ?? []
    list.push({ xuid: tr.xuid || (tr.bot ? botKey(tr.bot) : null), start: tr.startFrame ?? first, end: tr.endFrame ?? last })
    by.set(tr.slot, list)
  }
  LIVES.set(doc.tracks, by)
  return by
}

/**
 * slotOwnerAt: the player of biped `slot` at `frame`. `undefined`: no such slot in the film (no
 * player). The key is the xuid, or `bot:<name>` for a bot; `null`: an anonymous life. A slot serves one life at a time, so the life covering the frame
 * answers; between two lives, the nearest one.
 */
export function slotOwnerAt(doc: Pick<ReplayDocumentReady, 'tracks'>, slot: number, frame: number): string | null | undefined {
  const lives = livesBySlot(doc).get(slot)
  if (!lives) return undefined
  let best = lives[0]
  let gap = Infinity
  for (const l of lives) {
    const d = frame < l.start ? l.start - frame : frame > l.end ? frame - l.end : 0
    if (d < gap) {
      gap = d
      best = l
    }
  }
  return best.xuid
}

/**
 * xuidsShown: is an element that names these players drawn? Yes when one of them is shown; yes
 * when it names none that can be read (an empty or absent xuid is skipped).
 */
export function xuidsShown(filter: PlayerFilter3d | undefined, xuids: readonly (string | null | undefined)[]): boolean {
  if (!filterHides(filter)) return true
  let read = false
  for (const x of xuids) {
    if (!x) continue
    read = true
    if (xuidShown(filter, x)) return true
  }
  return !read
}

/**
 * killsShown: the kills whose feed line is drawn. A line names two players (killer and victim) and stays
 * while either is shown (`xuidsShown`); without a hiding list the array is returned as it is.
 */
export function killsShown<K extends { xuid?: string | null; victimXuid?: string | null }>(kills: readonly K[], filter: PlayerFilter3d | undefined): readonly K[] {
  return filterHides(filter) ? kills.filter((k) => xuidsShown(filter, [k.xuid, k.victimXuid])) : kills
}

/** What `slotShown` reads of a layer's context. */
export interface VisibilityContext {
  readonly doc: Pick<ReplayDocumentReady, 'tracks'>
  inputs(): { readonly players?: PlayerFilter3d }
}

/** slotParty: is the player of `slot` at `frame` shown? `undefined` when the slot names no player that can be read. */
function slotParty(ctx: VisibilityContext, filter: PlayerFilter3d, slot: number | null | undefined, frame: number): boolean | undefined {
  if (slot === null || slot === undefined || slot < 0) return undefined
  const owner = slotOwnerAt(ctx.doc, slot, frame)
  if (owner === undefined) return undefined
  return owner === null ? filter.solo === null : xuidShown(filter, owner)
}

/** slotShown: is the player of biped `slot` at `frame` drawn? An unknown slot (or -1) names no player: shown. */
export function slotShown(ctx: VisibilityContext, slot: number | null | undefined, frame: number): boolean {
  return slotsShown(ctx, [slot], frame)
}

/**
 * slotsShown: is an element that names these biped slots drawn at `frame`? Yes when one of its
 * players is shown, or when none of the slots names a player that can be read.
 */
export function slotsShown(ctx: VisibilityContext, slots: readonly (number | null | undefined)[], frame: number): boolean {
  const filter = ctx.inputs().players
  if (!filterHides(filter)) return true
  let read = false
  for (const slot of slots) {
    const shown = slotParty(ctx, filter, slot, frame)
    if (shown === undefined) continue
    read = true
    if (shown) return true
  }
  return !read
}

/** xuidsShownIn: `xuidsShown` for a layer's context. */
export function xuidsShownIn(ctx: Pick<VisibilityContext, 'inputs'>, xuids: readonly (string | null | undefined)[]): boolean {
  return xuidsShown(ctx.inputs().players, xuids)
}

/** xuidShownIn: `xuidShown` for a layer's context. */
export function xuidShownIn(ctx: Pick<VisibilityContext, 'inputs'>, xuid: string | null | undefined): boolean {
  return xuidShown(ctx.inputs().players, xuid)
}
