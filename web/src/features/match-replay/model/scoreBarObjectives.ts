// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * scoreBarObjectives.ts — the objective icons above the score bar (bottom center): one flag per
 * team in CTF, the zone letters A/B/C in the lettered zone modes (Strongholds). Pure: what to show
 * at a frame, read from the film's own flag carries and zone states, as the 3D waypoints read them.
 *
 * ART AND COLOR: the same served glyphs as the objective waypoints (`objective-navpoint.json`, Go
 * `weaponicons/objective_navpoint.go`): a zone is the `mp_control_area` navpoint's stack for its
 * ownership state (ally circle, enemy diamond, neutral) with its letter glyph; a flag is the
 * `mp_deliver_object` flag glyph in its team's side ink (the score bar's own `team-ally` /
 * `team-enemy` tokens).
 *
 * LAYOUT, INFERRED from the reference frames (Library `references/web/hud/scoreboard-objective-
 * markers/`: strongholds-zone-markers-abc.png and ctf-flag-marker-and-waypoint.png); the game's
 * CUI screen for these icons was not found in the Library (`know` "score bar objective"): the
 * icons sit in one row centered on the clock, `SCORE_OBJECTIVE_PITCH` apart, their centers
 * `SCORE_OBJECTIVE_LIFT` above the meter's middle, each stack `SCORE_OBJECTIVE_SIZE` tall (HUD
 * canvas units, 2160 rows). Both frames measure about 118 to 132 between icons, 69 to 76 of lift
 * and 52 to 54 of size. In CTF each flag stands over its own team's side.
 *
 * NOT SHOWN: a flag's state as a different shape (taken, dropped). The reference frames show the
 * same glyph for a carried and a home flag, and no screen naming per-state art was found; the
 * state is carried (`flagState`) for when it is.
 */
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'

import { flagSpanAt } from '../layers/flagCarriesLayer'
import { gaugeRampAt, zoneGaugeAt, zoneLetterOf } from '../layers/zoneStatesLayer'
import { covers } from './replaySpans'

/**
 * The distance between two icons' centers (canvas units). CONFIRMED for the Strongholds zones by
 * their area list screen (cusc 56410710: items 100 wide, gutter 20; `ui/scoreZoneIcon.ts` draws them
 * from it); still INFERRED for the CTF flags.
 */
export const SCORE_OBJECTIVE_PITCH = 120
/** How far above the meter's middle the icons' centers stand (canvas units). INFERRED. */
export const SCORE_OBJECTIVE_LIFT = 72
/** The height of an icon's stack (its tallest image) (canvas units). INFERRED. */
export const SCORE_OBJECTIVE_SIZE = 54

/** An ownership state of the objective navpoints (`ObjectiveOwnership`). */
export type ScoreObjectiveOwnership = 'neutral' | 'enemy' | 'friendly'

/** One icon above the bar. */
export interface ScoreBarObjective {
  kind: 'flag' | 'zone'
  /** The zone's control point glyph ("a".."c"), "flag" for a flag. */
  glyph: string
  /** The ownership the viewpoint sees: the zone's owner side, the flag's team side. */
  ownership: ScoreObjectiveOwnership
  /** Its center's offset from the clock (canvas units, + right). */
  dx: number
  /** The flag's published state at the frame ("home", "carried", "dropped"...), null when unknown or a zone. */
  flagState: string | null
  /** A zone's capture meter fill (0..1) while its gauge runs; null or absent at rest and for a flag. */
  progress?: number | null
  /** The side pushing the zone's meter as the viewpoint sees it (neutral: the film names none). */
  capturer?: ScoreObjectiveOwnership
}

const sideOf = (ally: boolean | null): ScoreObjectiveOwnership => (ally === null ? 'neutral' : ally ? 'friendly' : 'enemy')

/**
 * scoreBarObjectivesAt: the icons above the bar at `frame`. Flags first (a film with flag carries),
 * else the lettered zones that have a state at the frame. `ofTeam` places a team on the viewpoint's
 * side; `allyOnLeft` is the bar's own arrangement (`readScoreHud`).
 */
export function scoreBarObjectivesAt(
  doc: Pick<ReplayDocumentReady, 'flagCarries' | 'zoneStates'> & Partial<Pick<ReplayDocumentReady, 'mapObjectives'>>,
  frame: number,
  ofTeam: (team: number) => boolean | null,
  allyOnLeft: boolean,
  gaugeHoldFrames = 0,
): ScoreBarObjective[] {
  const flags = doc.flagCarries ?? []
  if (flags.length > 0) {
    const out: ScoreBarObjective[] = []
    for (const f of flags) {
      const ownership = sideOf(ofTeam(f.team))
      if (ownership === 'neutral') continue
      const left = (ownership === 'friendly') === allyOnLeft
      out.push({ kind: 'flag', glyph: 'flag', ownership, dx: left ? -SCORE_OBJECTIVE_PITCH : SCORE_OBJECTIVE_PITCH, flagState: flagSpanAt(f, frame)?.state ?? null })
    }
    return out
  }
  const zones: { glyph: string; ownership: ScoreObjectiveOwnership; progress: number | null; capturer: ScoreObjectiveOwnership }[] = []
  // Strongholds, as the film's own zones declare it (role `strongholds_zone`): every zone stands from
  // the start, so one with no state yet (before its first capture) shows neutral. Before, B on Live
  // Fire 19628ee2 stayed off the bar until its first capture at 47 s (2026-12-07). Other zone modes
  // (a hill that moves) keep skipping a zone without a state.
  const allStanding = (doc.mapObjectives?.zones ?? []).some((z) => z.role === 'strongholds_zone')
  for (const z of doc.zoneStates ?? []) {
    const letter = zoneLetterOf(z.letterRank)
    if (!letter) continue
    const now = z.spans.find((s) => covers(s, frame))
    if (!now) {
      if (allStanding) zones.push({ glyph: letter.toLowerCase(), ownership: 'neutral', progress: null, capturer: 'neutral' })
      continue
    }
    const owner = now.owner ?? null
    // The capture meter, read as the zone waypoint reads it (`objectives3d.zoneMarks`).
    const g = zoneGaugeAt(z.gauge ?? [], frame, gaugeHoldFrames)
    const ramp = gaugeRampAt(z.gaugeRamps ?? [], frame, gaugeHoldFrames)
    const pusher = ramp?.draining ? owner : (ramp?.capturingTeam ?? null)
    zones.push({
      glyph: letter.toLowerCase(),
      ownership: owner === null ? 'neutral' : sideOf(ofTeam(owner)),
      progress: g !== null && g > 0 ? g : null,
      capturer: pusher === null ? 'neutral' : sideOf(ofTeam(pusher)),
    })
  }
  zones.sort((a, b) => a.glyph.localeCompare(b.glyph))
  return zones.map((z, i) => ({ kind: 'zone', glyph: z.glyph, ownership: z.ownership, dx: (i - (zones.length - 1) / 2) * SCORE_OBJECTIVE_PITCH, flagState: null, progress: z.progress, capturer: z.capturer }))
}
