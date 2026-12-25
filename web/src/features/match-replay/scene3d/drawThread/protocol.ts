// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/** protocol.ts — WHAT THE PAGE AND THE DRAW THREAD SAY TO EACH OTHER (`DrawClient`, `drawWorker`). Types only. */
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'
import type { ReplaySpartans } from '@/lib/replay/spartanArmor'

import type { ServedHudWarp } from '../../model/hudWarp'
import type { LoadState } from '../../model/loading3d_logic'
import type { HudLightSource } from '../hudLightSources3d'
import type { Look3d } from '../look3d'
import type { CameraMode3d, PovStatus } from '../replayScene3d'
import type { SceneView3d } from '../topDownLogic'
import type { ActionInputsWire } from './actionInputsWire'
import type { MirrorOp, MirrorSize } from './mirrorDom'
import type { PageState, WireInput } from './workerPage'

/** What the view shows, as the page's controls set it; each change is sent whole. */
export interface ViewState {
  pov: string | null
  mode: CameraMode3d
  view: SceneView3d
  look: Look3d
  fov: number
  /** The Resolution setting's cap on the drawing buffer's height; null for none. */
  resolutionCap: number | null
  width: number
  height: number
  matchStartMs: number | null
}

export interface MatchSource {
  meshPath: string
  variantPath: string | null
  weaponsPath: string | null
  piecesPath: string | null
  spartans: ReplaySpartans | null
  doc: ReplayDocumentReady
  mapEffects: boolean
  killEffects: boolean
}

/** One HUD light: its canvas's pixels, where it lies on the view (UV) and its gain (`HudLightPass.setBitmap`). */
export interface HudLightWire {
  source: HudLightSource
  light: ImageBitmap | null
  cover: ImageBitmap | null
  rect: [number, number, number, number] | null
  gain: number
}

export type ToWorker =
  /** `canvas`: with the session's first match only. `number`: which match this is, on everything said of it. */
  | { type: 'open'; number: number; canvas: OffscreenCanvas | null; page: PageState; match: MatchSource; view: ViewState; inputs: ActionInputsWire; film: number }
  /** The film's frame at `at` (ms since the epoch: the two threads' own clocks start apart). */
  | { type: 'film'; film: number; at: number }
  | { type: 'view'; view: ViewState }
  | { type: 'inputs'; inputs: ActionInputsWire }
  /** A later document of the open match. */
  | { type: 'document'; doc: ReplayDocumentReady; inputs: ActionInputsWire }
  | { type: 'page'; page: Partial<PageState> }
  | { type: 'input'; input: WireInput }
  | { type: 'light'; light: HudLightWire }
  /** The HUD warps the page was served (reticle-screens.json `warps`, `setServedHudWarps`); null for none. */
  | { type: 'hudWarps'; warps: Readonly<Record<string, ServedHudWarp>> | null }
  | { type: 'call'; id: number; method: string; args: unknown[] }
  | { type: 'global'; name: string; value: unknown }
  /** The laid-out sizes the labels asked for. */
  | { type: 'sizes'; sizes: MirrorSize[] }
  | { type: 'close' }
  /** The lock the thread holds while it lives (`threadLock`). */
  | { type: 'hold'; lock: string }

/** A drawn frame, as the page needs it: the labels' changes, the camera it was drawn from and where the players stood. */
export interface DrawnFrame {
  /** The film frame drawn (`FilmClock`), and when the page last sent one (`ToWorker` film `at`, ms since the epoch). */
  film: number
  askedAt: number
  /** When the draw thread began and ended this frame (ms since the epoch). */
  began: number
  ended: number
  dom: MirrorOp[]
  /** The camera: world matrix, then projection (32 numbers). */
  camera: Float32Array
  /** The orbit's center, and the camera's own vertical field of view (degrees). */
  target: [number, number, number]
  fov: number
  /** How far a body's film point stands above its drawn feet. */
  feetDrop: number
  /** Each drawn player's feet, three numbers a player, in `players`' order. */
  feet: Float32Array
  players: string[]
  status: PovStatus
  /** This frame's costs (ms): the whole call, the players, the effects, the draw, the GPU (null unmeasured). */
  cost: { script: number; players: number; effects: number; draw: number; gpu: number | null }
  size: [number, number]
  /** The corner minimap's square while it is drawn (CSS px of the picture), and the overview image's version (-1 without). */
  minimap: { left: number; top: number; side: number } | null
  overview: number
}

export type FromWorker = { match: number } & (
  | { type: 'load'; state: LoadState }
  | { type: 'ready' }
  | { type: 'frame'; frame: DrawnFrame }
  | { type: 'answer'; id: number; value?: unknown; error?: string }
  /** Map textures that did not load. */
  | { type: 'missing'; textures: number }
  /** The labels' changes outside a frame: the warm-up's samples (`warm`), the last ones as a match closed. */
  | { type: 'labels'; dom: MirrorOp[]; warm?: boolean }
  /** The GPU context was lost, or came back. */
  | { type: 'context'; event: 'webglcontextlost' | 'webglcontextrestored' }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; text: string }
)
