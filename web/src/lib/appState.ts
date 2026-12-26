// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * appState.ts — where the page is, published for tools as `window.__it3dState`.
 *
 * A tool driving the app over CDP (tools/open-match.mjs) reads this one object instead of guessing
 * from the page's text: which route is up, whether setup is running, and how far an opened match
 * has got (document, map check, map build, scene load, countdown, ready), with the error when one
 * stops it. Every publish stamps `at` (ms since epoch), so a reader can tell a stage that is still
 * moving from one that has stalled.
 */
import type { LookOpts, LookVec3, LookVerdict } from '../features/match-replay/scene3d/cameraLook3d'

export type MatchStage =
  | { stage: 'document' }
  | { stage: 'map-check' }
  /** The map is being built (or waits for it); `build` is useMeshBuild's phase name. */
  | { stage: 'map-build'; build: string; progress?: number }
  /** Built at no texture quality yet: the page waits for a pick (the quality choice). */
  | { stage: 'quality-choice' }
  | { stage: 'scene'; fraction: number; phase: string }
  | { stage: 'countdown' }
  | { stage: 'ready' }
  | { stage: 'error'; message: string }

export interface AppState {
  route: 'home' | 'list' | 'match' | 'lab'
  matchId?: string
  setup?: string
  match?: MatchStage
  /** The map quality this open uses: the address's or the saved one, then any switch made in the viewer. */
  quality?: 'standard' | 'high'
  /** The map intro flythrough (`intro/useMapIntro`): 'playing' while it plays, else null. */
  intro?: 'playing' | null
  /** When anything in this state last changed (ms since epoch). */
  at: number
}

/** One event of the match's ledger (its JSON from `GET /api/matches/{id}/ledger`). */
export interface LedgerEventRef {
  ms: number
  kind: string
  [key: string]: unknown
}

/** The open match's player, for tools (MatchViewScreen's ReplayViewer). */
export interface It3dPlayer {
  /** Seeks to doc seconds (the ledger's `ms` / 1000). */
  seek: (seconds: number) => void
  play: (on: boolean) => void
  speed: (x: number) => void
  now: () => { seconds: number; frame: number; playing: boolean; speed: number }
  /** Follows a player by xuid (null: the free camera), as picking them in the viewer does. */
  follow: (xuid: string | null) => void
  /**
   * Jumps the free camera (GAME coordinates, z up): `theater.mjs goto`. With `opts.look`, `pos`
   * is the camera's own place, looking at `opts.look`; without it, `pos` is the TARGET to frame
   * from `opts.dist` away (default 4). Returns the camera's resulting place and look target, or
   * `error` when the open build cannot (no 3D scene to lend a free camera).
   */
  goto: (
    pos: [number, number, number],
    opts?: { look?: [number, number, number]; dist?: number },
  ) => { position: [number, number, number]; target: [number, number, number] } | { error: string }
  /**
   * Frames one of the match's ledger events: the lead seek (2 s before it) and, in the 3D view,
   * the orbit camera on its object (always, whatever the Event follow checkbox says, which it
   * leaves alone). Says what it reached, or why not.
   */
  frameLedgerEvent: (event: LedgerEventRef) => string
  /**
   * Points the free camera at a subject and proves it is in the frame (`theater.mjs look`,
   * `cameraLook3d.runLook`): seeks to `opts.at` (or the event's time) paused, chooses a clear pose,
   * draws it, and answers the verdict. An `event` subject is the ledger's own JSON. The newer
   * subjects (`lookSubjects3d`): `plate`, `weapon`, `path` (a player between two doc times, s) and
   * `all` (a two-shot); `opts.lens` (vertical deg) is the lens the pose is probed with; `opts.lenses`
   * (a ladder, vertical deg) tries every pose at each lens (`searchPose`), sets the chosen one on
   * the camera (`setLens`'s path) and names it in the answer's `lens`; the caller restores it
   * (`setLens(null)`). `opts.pose` judges that exact camera instead of searching one
   * (`theater.mjs goto --subject`). A look `from: 'above'` with no clear pose is tried again with the
   * map hidden over the subject (`cutAbove` in the answer, GAME z), until `uncut`.
   */
  look: (
    subject:
      | { event: LedgerEventRef } | { player: string } | { point: LookVec3 } | { points: LookVec3[] } | { object: string; index?: number }
      | { plate: string } | { weapon: string } | { path: string; from: number; to: number } | { all: unknown[] },
    opts?: LookOpts & { lens?: number; pose?: { position: LookVec3; target: LookVec3 } },
  ) => Promise<(LookVerdict & { cutAbove?: number }) | { error: string }>
  /** Shows the whole map again after a look that hid what is over its subject. */
  uncut?: () => void
  /**
   * Whether a picture of the view now shows what a look proved: `hand` is true on the free camera
   * with no camera script playing, and `why` then says why the view is not the last proven one (null: it is).
   */
  viewProof?: () => { hand: boolean; why: string | null }
  /**
   * The free camera's lens for a tool (`theater.mjs look --lens`, vertical degrees) set through
   * the FOV setting's path (`ReplayScene3d.setLens`); null restores the setting's field. Answers the
   * drawn vertical field read back from the camera.
   */
  setLens?: (verticalDeg: number | null) => { vfov: number } | { error: string }
  /** The tool's lens now (vertical deg), null when the FOV setting's field draws. */
  lensNow?: () => number | null
  /** The subject kinds `look` resolves (subject keys); absent on older builds. */
  lookSubjects?: readonly string[]
  /**
   * The placed objects `look` can name (`object:<kind>#<index>`, `lookSubjects3d.lookObjectRows`):
   * kind, index, place (GAME), heading and, for a weapon pad, what it holds. A pure read of the
   * match document (`theater.mjs look --objects`); absent on older builds.
   */
  lookObjects?: () => { kind: string; index: number; pos: LookVec3; heading: number | null; holds?: string }[]
  /**
   * Whether a player (xuid or gamertag) is alive at document time `docMs` (`Tracks3d.lifeAt`), a
   * pure read: nothing seeks or moves. Between lives: when he died and respawns (doc ms; `diedMs`
   * null before his first spawn, `respawnMs` null after his last life) and his death spot's feet in
   * GAME coordinates. `theater.mjs look player:` refuses a dead player with it. An `error` when the
   * view has no 3D scene or no such player.
   */
  lifeAt?: (xuid: string, docMs: number) =>
    | { name: string; alive: true }
    | { name: string; alive: false; diedMs: number | null; respawnMs: number | null; deathPos: LookVec3 | null }
    | { error: string }
}

declare global {
  interface Window {
    __it3dState?: AppState
    __it3dPlayer?: It3dPlayer
  }
}

const heard = new Set<(state: AppState) => void>()

/** onAppState: told of every publish (the draw thread's copy, `stateWire`); returns the unsubscribe. */
export function onAppState(hear: (state: AppState) => void): () => void {
  heard.add(hear)
  return () => { heard.delete(hear) }
}

/** publishAppState merges `part` into `window.__it3dState`; `match` is dropped when the route leaves a match. */
export function publishAppState(part: Partial<Omit<AppState, 'at'>>): void {
  if (typeof window === 'undefined') return
  const prev: AppState = window.__it3dState ?? { route: 'home', at: 0 }
  const next: AppState = { ...prev, ...part, at: Date.now() }
  if (next.route !== 'match') {
    delete next.matchId
    delete next.match
    delete next.quality
  }
  window.__it3dState = next
  for (const hear of heard) hear(next)
}

/** matchStageOf: the opened match's stage from the pre-game screen's own state. */
export function matchStageOf(s: {
  doc: 'document' | 'mesh' | 'build' | 'ready' | 'missing' | 'error'
  docError?: string
  build?: { phase: string; progress?: number; error?: string }
  qualityChoice: boolean
  scene: { kind: 'loading'; fraction: number; phase: string } | { kind: 'ready' } | { kind: 'error' } | null
  live: boolean
}): MatchStage {
  if (s.live) return { stage: 'ready' }
  if (s.doc === 'missing') return { stage: 'error', message: 'match not stored' }
  if (s.doc === 'error') return { stage: 'error', message: s.docError ?? 'document failed' }
  if (s.build?.phase === 'failed') return { stage: 'error', message: s.build.error ?? 'map build failed' }
  if (s.scene?.kind === 'error') return { stage: 'error', message: 'scene load failed' }
  if (s.scene?.kind === 'ready') return { stage: 'countdown' }
  if (s.scene?.kind === 'loading') return { stage: 'scene', fraction: s.scene.fraction, phase: s.scene.phase }
  if (s.doc === 'document') return { stage: 'document' }
  if (s.doc === 'mesh') return { stage: 'map-check' }
  if (s.qualityChoice) return { stage: 'quality-choice' }
  if (s.doc === 'build' || s.build) return { stage: 'map-build', build: s.build?.phase ?? 'checking', progress: s.build?.progress }
  return { stage: 'scene', fraction: 0, phase: 'mounting' }
}
