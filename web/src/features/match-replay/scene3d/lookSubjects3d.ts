// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * lookSubjects3d.ts — the pure parts of `window.__it3dPlayer.look`'s newer subjects
 * (`theater.mjs look`): a two-shot (`a+b`), a stretch of a player's path (`path:<player>@t1-t2`),
 * a name plate (`plate:<player>`) and the weapon in a player's hand (`weapon:<player>`).
 *
 * The page resolves each into a `LookResolved` (`cameraLook3d`) that `runLook` frames, then judges
 * the posed frame again with the one look verdict (`poseVerdictDetail`, `shotVerdict`): a two-shot
 * per subject, a path stretch at every sampled time. `followUpReasons` is that second judgement.
 * GAME coordinates (z up) throughout.
 */
import { headingOf, lookBodyPoints, lookObjectsOf, pointReasons, poseVerdictDetail, shotVerdict, subjectFrame, type LookProbeFn, type LookResolved, type LookVec3, type LookVerdictOpts, type LookView } from './cameraLook3d'
import { TAG_HEIGHT } from './body3d'
import { NAME_TAG_FULL_U } from './nameTags3d'

/** A look subject as the tool sends it (`lookLib.parseLookSubject`), the newer kinds beside `cameraLook3d.LookSubject`'s. */
export type LookToolSubject =
  | { event: unknown }
  | { player: string }
  | { point: LookVec3 }
  | { points: LookVec3[] }
  | { object: string; index?: number }
  | { plate: string }
  | { weapon: string }
  | { path: string; from: number; to: number }
  | { all: LookToolSubject[] }

/** lookPlateAnchor: a player's name plate anchor from his drawn feet: TAG_HEIGHT up less `drop` (a lowered head's), where `nameTags3d.placeTag` puts the tag. */
export function lookPlateAnchor(feet: readonly number[], drop = 0): LookVec3 {
  return [feet[0], feet[1], feet[2] + TAG_HEIGHT - drop]
}

/** The longest a plate look may stand from the plate (u): past it the tag fades (`nameTags3d` NAME_TAG_FULL_U). */
export const LOOK_PLATE_MAX_DIST = NAME_TAG_FULL_U

/** One placed object a look can name (`object:<kind>#<index>`), as `lookObjectRows` lists it. */
export interface LookObjectRow { kind: string; index: number; pos: LookVec3; heading: number | null; holds?: string }

/**
 * lookObjectRows: every placed object `look` can name (`lookObjectsOf`, the same kinds and the same
 * indexes `object:<kind>#<n>` resolves), with its place (its first point), its heading and, for a
 * weapon pad, what it holds (the weapon's key from `doc.weaponLabels`, else its label, else its id).
 * A pure read of the document: it works the same whether the scene draws on the page or its draw thread.
 */
export function lookObjectRows(doc: {
  weaponPads?: readonly { x: number; y: number; z?: number; weapon?: string }[] | null
  mapWeaponPads?: Parameters<typeof lookObjectsOf>[0]['mapWeaponPads']
  weaponLabels?: Readonly<Record<string, { key?: string; en?: string } | undefined>> | null
}): LookObjectRow[] {
  // lookObjectsOf leaves out a pad without a z: the same filter keeps each row's index its subject's.
  const pads = (doc.weaponPads ?? []).filter((p) => typeof p.z === 'number')
  const rows: LookObjectRow[] = []
  for (const [kind, list] of Object.entries(lookObjectsOf(doc))) {
    list.forEach((o, index) => {
      const row: LookObjectRow = { kind, index, pos: o.points[0], heading: o.heading }
      const w = kind === 'weaponPad' ? pads[index]?.weapon : undefined
      if (w) row.holds = doc.weaponLabels?.[w]?.key ?? doc.weaponLabels?.[w]?.en ?? w
      rows.push(row)
    })
  }
  return rows
}

/**
 * lookFlagPick: the flag `object:flag[#team]` names in a whole match (`doc.flagCarries`, one life
 * per team): `#n` is the flag's team (its owner, whose stand it starts on), absent the first flag
 * the document lists. A string says why there is none. Where the flag is at the look's frame (on
 * its stand, carried, on the ground) is the scene's (`lookObject`, `objectAt`), on the page or its
 * draw thread alike.
 */
export function lookFlagPick<F extends { team: number }>(carries: readonly F[], team?: number): F | string {
  if (carries.length === 0) return 'this match has no flags (its document carries no flag lives: not a Capture the Flag match)'
  if (team === undefined) return carries[0]
  return carries.find((c) => c.team === team) ?? `no flag of team ${team}; this match's flags: ${carries.map((c) => `object:flag#${c.team}`).join(', ')}`
}

/** lookFlagNote: what a flag look framed, from the flag's state at that frame (`flagSpanAt`: home, carried, carried_open, dropped) and its carrier's name. */
export function lookFlagNote(team: number, state: string | null, carrier: string | null): string {
  const where = state === 'home' ? 'on its stand'
    : state === 'carried' || state === 'carried_open' ? `carried${carrier ? ` by ${carrier}` : ''}`
    : state === 'dropped' ? 'on the ground'
    : 'its state at this frame is not in the document'
  return `team ${team}'s flag, ${where}`
}

/** lookPathFrames: the document frames a path stretch from `t1` to `t2` (s) is sampled at: both ends and evenly between, about every `step` s, at most `max`. */
export function lookPathFrames(t1: number, t2: number, fps: number, step = 0.5, max = 13): number[] {
  const a = Math.min(t1, t2)
  const b = Math.max(t1, t2)
  const n = Math.min(max - 1, Math.max(1, Math.ceil((b - a) / step - 1e-9)))
  const out: number[] = []
  for (let i = 0; i <= n; i++) {
    const f = Math.round((a + ((b - a) * i) / n) * fps)
    if (out[out.length - 1] !== f) out.push(f)
  }
  return out
}

/**
 * twoShotOf: several resolved subjects as one look: every point, aimed at the middle of their aims
 * (each one's aim, else its points' center), and headed along the line from the first to the last
 * so the default side view sees them side by side. `groups` keeps each subject's points for the
 * per-subject verdict.
 */
export function twoShotOf(parts: readonly LookResolved[]): LookResolved & { groups: LookVec3[][] } {
  const aims = parts.map((p) => p.aim ?? subjectFrame(p.points).center)
  const aim: LookVec3 = [0, 1, 2].map((i) => aims.reduce((s, a) => s + a[i], 0) / Math.max(1, aims.length)) as LookVec3
  const heading = aims.length >= 2 ? headingOf(aims[0], aims[aims.length - 1]) : parts[0]?.heading ?? null
  return { points: parts.flatMap((p) => p.points), heading, aim, groups: parts.map((p) => p.points) }
}

/** pathOf: a path stretch's samples (each sample's body points) as one look, headed from its first feet to its last (a side view of the run). */
export function pathOf(samples: readonly LookVec3[][]): LookResolved & { samples: LookVec3[][] } {
  const first = samples[0]?.[0]
  const last = samples[samples.length - 1]?.[0]
  return { points: samples.flat(), heading: first && last ? headingOf(first, last) : null, samples: samples.map((s) => [...s]) }
}

/**
 * followUpReasons: the posed frame judged again by the one look verdict: a two-shot by
 * `poseVerdictDetail` per subject (fit and probe), a path stretch by `shotVerdict` at every
 * sample (probe only: the stretch as a whole was fitted by `runLook`), a plate by its distance
 * (LOOK_PLATE_MAX_DIST). `opts` are the verdict's own inputs (safe rectangle, other bodies, the
 * floor extent). Empty: the frame holds.
 */
export function followUpReasons(
  kind: { groups?: LookVec3[][]; samples?: LookVec3[][]; plate?: LookVec3 },
  cam: LookVec3,
  aim: LookVec3,
  view: LookView,
  probe?: LookProbeFn,
  opts: LookVerdictOpts = {},
): string[] {
  return followUp(kind, cam, aim, view, probe, opts).reasons
}

/**
 * followUp: `followUpReasons` plus the per-point lines of the one verdict (`poseVerdictDetail`,
 * `pointReasons`) over `kind.points` (any subject without a flight) or the two-shot's groups:
 * which point's sight is blocked, and by what. `look`'s exit 7 prints them.
 */
export function followUp(
  kind: { groups?: LookVec3[][]; samples?: LookVec3[][]; plate?: LookVec3; points?: LookVec3[] },
  cam: LookVec3,
  aim: LookVec3,
  view: LookView,
  probe?: LookProbeFn,
  opts: LookVerdictOpts = {},
): { reasons: string[]; points: string[] } {
  const out: string[] = []
  let points: string[] = []
  const subjects = kind.groups && kind.groups.length > 1 ? kind.groups : kind.points && kind.points.length > 0 ? [kind.points] : null
  if (subjects) {
    const d = poseVerdictDetail(cam, aim, subjects, view, probe, opts)
    out.push(...d.reasons)
    points = pointReasons(subjects.flat(), d.blocked, d.bodies)
  }
  if (kind.samples && kind.samples.length > 0) {
    const held = shotVerdict(kind.samples.map((s) => ({ cam, aim, subjects: [s] })), view, probe, { ...opts, fit: false })
    if (held.at !== null) for (const r of held.reasons) out.push(`path sample ${held.at + 1} of ${kind.samples.length}: ${r}`)
  }
  if (kind.plate) {
    const d = Math.hypot(kind.plate[0] - cam[0], kind.plate[1] - cam[1], kind.plate[2] - cam[2])
    if (d > LOOK_PLATE_MAX_DIST) out.push(`the camera is ${d.toFixed(1)} u from the plate (> ${LOOK_PLATE_MAX_DIST} u: the tag fades)`)
  }
  return { reasons: out, points }
}

/**
 * otherBodies: the body points (`lookBodyPoints`) of every player alive at `frame` but the
 * subject's own (`skip`): what a look's sight must clear (`clearOf`). `feetAt` and `aliveAt` are
 * the host's reads (`subjectAt`, `lifeAt`).
 */
export function otherBodies(
  players: readonly string[],
  skip: ReadonlySet<string>,
  frame: number,
  feetAt: (xuid: string, frame: number) => { x: number; y: number; z: number } | null,
  aliveAt: ((xuid: string, frame: number) => { alive: boolean } | null) | undefined,
): LookVec3[][] {
  const out: LookVec3[][] = []
  for (const x of players) {
    if (skip.has(x)) continue
    if (aliveAt && aliveAt(x, frame)?.alive !== true) continue
    const f = feetAt(x, frame)
    if (f) out.push(lookBodyPoints([f.x, f.y, f.z]))
  }
  return out
}


/** lensReason: why a look asked through `lens` (vertical deg) is not proven when the view draws at `drawnVfov`; null when they agree within half a degree. */
export function lensReason(lens: number | undefined, drawnVfov: number): string | null {
  if (lens === undefined || Math.abs(lens - drawnVfov) <= 0.5) return null
  return `the view draws at ${drawnVfov.toFixed(1)} deg, not the asked lens ${lens.toFixed(1)} deg (the free camera has no lens setter)`
}
