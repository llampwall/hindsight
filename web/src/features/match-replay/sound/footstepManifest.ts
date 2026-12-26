// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * footstepManifest.ts — THE EXTRACTED FOOT AND MOVEMENT SOUNDS, as the viewer reads them.
 *
 * `build-sounds` (and the server's sound job) extract the Spartan's foot and movement sounds from
 * the user's game install into the data directory and write `footsteps.json` next to the takes
 * (`internal/footstepsounds`). Nothing of it is bundled: on a machine where nothing was extracted
 * the manifest is a 404 and the footsteps stay silent, without an error.
 *
 * THE MANIFEST IS KEYED BY SURFACE ("default", "dirt", "sand", …), then by the FOOT ACTION the
 * game plays for it ("walk", "run", "sprint", "shuffle", "slide", "land", "landhard" — grasstall
 * and rock have no slide). The MOVEMENT sounds ("land", "landhard", "slide_into", "slide_outof",
 * "jumpup") are a flat map alongside. Each entry is a set of takes, one of which the viewer draws.
 */

import type { ChainPositioning } from './panLaw'
import type { ProjectileLoopEntry } from './projectileLoops'
import { falloffFrom, type RawFalloff, type SoundFalloff } from './soundSpatial'

/** The surfaces the extraction knows. */
export type FootstepSurface =
  | 'default'
  | 'dirt'
  | 'sand'
  | 'grass'
  | 'grasstall'
  | 'gravel'
  | 'rock'
  | 'wood'
  | 'metal'
  | 'metalgrate'
  | 'mud'
  | 'snow'
  | 'energy'
  | 'waterdeep'
  | 'watershallow'

/** The foot actions a surface can carry (grasstall and rock have no slide). */
export type FootstepAction = 'walk' | 'run' | 'sprint' | 'shuffle' | 'slide' | 'land' | 'landhard'

/** The movement sounds. */
export type FootstepMovement = 'land' | 'landhard' | 'slide_into' | 'slide_outof' | 'jumpup'

/** One extracted media, as the manifest writes it. */
export interface FootstepTake {
  file: string
  media: number
  durationMs: number
  /** The volume the game's mix hierarchy authors for it, in dB (version 3). */
  gainDb?: number
  /** The key in `falloffs` of the distance falloff it plays with (version 3). */
  falloff?: string
  /** Its game-defined reverb send, in dB against its own level (version 5, `zoneReverb.reverbSendOf`). */
  reverbDb?: number
  /** What its path to the master bus adds to gainDb, in dB (version 11, `masterBus.busPathDb`). */
  busDb?: number
  /** Its output bus id (version 19): where the game's Audio settings walk its bus chain (`gameAudioSettings.ts`). */
  bus?: string
  /** Its own start after its layer's, in ms: its node chain's initial delays (version 13). */
  delayMs?: number
  /** The key in `positionings` of its chain's positioning (version 25). */
  pos?: string
}

/** The set of takes one sound draws from. */
export interface FootstepEntry {
  takes: ReadonlyArray<FootstepTake>
  /**
   * What the game plays together (version 3): one take of every layer sounds at once, each layer
   * a list of indexes into `takes`. Absent: one layer of every take.
   */
  layers?: ReadonlyArray<ReadonlyArray<number>>
  /**
   * The game's own cap on this sound's hearing distance, in world units (the sound tag's `snd!`
   * +0x1c): beyond it the sound is not heard at all, whatever the falloff says. Absent for a
   * looping sound (`lsnd`) or when the game sets no cap (version 10).
   */
  maxRadius?: number
  /**
   * Each layer's start after the event, in ms, parallel to `layers`: the delay of the game's Play
   * action that reaches it (the slide scrape's layers start 250 ms in). Absent: all at once
   * (version 13).
   */
  delays?: ReadonlyArray<number>
  /**
   * A HELD BEAM's own layers (the Sentinel Beam's `shots` entry, version 16,
   * `internal/footstepsounds/shots_loop.go`'s `splitHeldLoop`): every layer's own Wwise container
   * loops infinitely. `gameShotSound.ts`'s `withGameShots` starts one take per layer looping
   * (WebAudio `loop = true`) for a fire burst's `holdMs` instead of drawing one take per shot.
   * Absent (false) for every other entry, including an automatic rifle's per-shot grain layers.
   */
  loop?: boolean
  /**
   * Parallel to `layers` (version 17): for a layer that is a Wwise switch on
   * `acoustic_space_type` (every weapon's first-person shot tail), its branches by switch value;
   * null for every other layer. The game draws such a layer's take from the branch of the
   * acoustic zone it plays in only (`acousticSpace.ts`'s `withSpace`), never from the whole layer.
   */
  spaces?: ReadonlyArray<FootstepSpaceLayer | null>
  /**
   * Parallel to `layers` (version 18): each first-person layer's Wwise RTPC curves, its node's and
   * its ancestors' (`wwise.Bank.RTPCChain`), and (version 27) each foot and movement sound's world
   * layer's (the team_allegiance, Occlusion and height_above_listener gates, `footstepSound.ts`);
   * null or empty for a layer without one.
   */
  rtpcs?: ReadonlyArray<ReadonlyArray<FootstepRTPC> | null>
}

/** One RTPC curve as the bank stores it (`wwise.CurveRTPC`). */
export interface FootstepRTPC {
  /** The game parameter's name when the extraction knows it (`weapon_clipcount`). */
  rtpc?: string
  rtpcId: string
  /** volume, lfe, pitch_cents, lpf, hpf or param_<n>. */
  param: string
  /** Wwise curve scaling: 2 for a volume curve read as linear gain minus one. */
  scaling: number
  on: string
  /** [x, y, AkCurveInterpolation] */
  points: ReadonlyArray<readonly [number, number, number]>
}

/** One acoustic_space_type switch layer: its default value and its branches (values 8 hex digits). */
export interface FootstepSpaceLayer {
  default: string
  branches: ReadonlyArray<{ values: ReadonlyArray<string>; takes: ReadonlyArray<number> }>
}

/** The manifest `build-sounds` writes (`internal/footstepsounds/manifest.go`). */
export interface FootstepManifest {
  version: number
  feet: Readonly<Record<string, Readonly<Partial<Record<string, FootstepEntry>>>>>
  movement: Readonly<Record<string, FootstepEntry>>
  /**
   * `feet` and `movement` as the camera's own player hears them: the sound tag's first-person
   * event, heard in 2D (no falloff), keyed the same way: the slide scrape and slide_into (version
   * 13), the steps and landings (version 26); an absent entry plays the third-person one.
   */
  feetFirstPerson?: Readonly<Record<string, Readonly<Partial<Record<string, FootstepEntry>>>>>
  movementFirstPerson?: Readonly<Record<string, FootstepEntry>>
  /**
   * The game's own shot of a weapon, by weapon key ("hinf_bandit"): its layers (near, mid, far),
   * each a draw of takes with its volume and falloff (version 3, `internal/footstepsounds/shots.go`).
   * A weapon absent keeps the shipped sound.
   */
  shots?: Readonly<Record<string, FootstepEntry>>
  /**
   * The same shots as their shooter hears them: the first-person event, heard in 2D (no
   * falloff), stereo, with the low thump the third-person layers lack (version 4).
   */
  shotsFirstPerson?: Readonly<Record<string, FootstepEntry>>
  /**
   * `shots` and `shotsFirstPerson` for a weapon's charged or alternate fire (fire mode 1 of
   * its tag's fire sounds table, version 14, `internal/footstepsounds/shots.go`): keyed the same
   * way, absent for a weapon whose fire sounds table has no second mode, or whose mode-1 sound
   * does not read as a shot. A charged shot of a weapon absent here plays the normal shot sound.
   */
  shotsCharged?: Readonly<Record<string, FootstepEntry>>
  /** The charged shots as their shooter hears them (version 14). */
  shotsChargedFirstPerson?: Readonly<Record<string, FootstepEntry>>
  /**
   * An automatic weapon's long "last round" tail, by weapon key: read apart from its per-shot
   * grain takes in `shots`, from the looping fire sound's own node tree (version 15,
   * `internal/footstepsounds/shots.go`'s `loopFireSplit`). Played once at a fire burst's end
   * (`fireBurstSound.ts`'s tail marker, `gameShotSound.ts`'s `withGameShotTails`), never per
   * shot. Absent for a weapon whose fire is not a grain/tail-split looping sound.
   */
  shotsTail?: Readonly<Record<string, FootstepEntry>>
  /**
   * A weapon's fire sound's Sound Tails (version 22, `internal/footstepsounds/shots_stai.go`): stai
   * entry index ("0".."9", the listener's weapon environment) to a key of `staiTails`.
   * `shotsChargedStai` is the same for the charged fire. Played by `gameShotSound.ts`.
   */
  shotsStai?: Readonly<Record<string, Readonly<Record<string, string>>>>
  shotsChargedStai?: Readonly<Record<string, Readonly<Record<string, string>>>>
  /** The tail sounds (version 22), by snd! id, as other players hear them; `staiTailsFirstPerson`
   * as the shooter hears the tail of their own shot (absent: no first-person event). */
  staiTails?: Readonly<Record<string, FootstepEntry>>
  staiTailsFirstPerson?: Readonly<Record<string, FootstepEntry>>
  /** The tails whose first-person event plays nothing (version 28): the shooter's own shot plays
   *  no tail for them (the BR75's, `libtool sound -event e33301cc`: no actions). */
  staiTailsFirstPersonEmpty?: readonly string[]
  /** The sound a weapon makes while its trigger charges, by weapon key (version 30, `chargeSound.ts`). */
  charges?: Readonly<Record<string, ChargeEntry>>
  /**
   * The sound a weapon's projectile makes passing near the listener, by weapon key: its flyby
   * tag's enter sound, with volumes and falloffs (version 8, `internal/footstepsounds/flybys.go`,
   * played by `flybySound.ts`).
   */
  flybys?: Readonly<Record<string, FootstepEntry>>
  /**
   * The sound a weapon's projectile makes leaving the listener's vicinity, by weapon key: its
   * flyby tag's exit sound, with volumes and falloffs (version 9,
   * `internal/footstepsounds/flybys.go`, played by `flybySound.ts`). Absent for a weapon whose
   * flyby holds no exit sound.
   */
  flybyExits?: Readonly<Record<string, FootstepEntry>>
  /**
   * A weapon's projectile initial velocity in world units a second, by weapon key (version 9,
   * `internal/footstepsounds/flybys.go`): the round's travel time to a point is the distance over
   * this speed. Absent when the projectile's speed is not readable.
   */
  flybySpeeds?: Readonly<Record<string, number>>
  /** The looping sounds each weapon's or grenade type's projectile attaches for its flight (version 31, `projectileLoops.ts`). */
  projectileLoops?: Record<string, ProjectileLoopEntry[]>
  /** The whole multiplayer theme the intro plays the rise of, ringing out on its own (version 5, `introSound.ts`). */
  intro?: FootstepTake
  /** The distance falloffs the takes name, by attenuation id (version 3). */
  falloffs?: Readonly<Record<string, RawFalloff>>
  /** The chains' positionings the takes name, by deciding node id (version 25, `panLaw.ChainPositioning`). */
  positionings?: Readonly<Record<string, ChainPositioning>>
}

/**
 * One weapon's charge sound (`internal/footstepsounds/charges.go`): what starts with the charge and what
 * plays when it ends, as the world and as the holder hear them. `held` marks the `start` layers that
 * repeat until the end (absent: none does), `heldFirstPerson` those of `startFirstPerson`.
 */
export interface ChargeEntry {
  start: FootstepEntry
  stop: FootstepEntry
  startFirstPerson?: FootstepEntry
  stopFirstPerson?: FootstepEntry
  held?: readonly boolean[]
  heldFirstPerson?: readonly boolean[]
}

/**
 * One layer of a sound: the takes it draws one of, each with its stem and its start after the
 * event in ms (`startMs`: its layer's delay plus its own).
 */
export type FootstepLayer = ReadonlyArray<FootstepTake & { stem: string; startMs: number }>

/** layersOf — the layers of an entry, each take with its stem and start; `null` when the entry is empty. */
export function layersOf(entry: FootstepEntry | undefined): FootstepLayer[] | null {
  if (!entry) return null
  // One answer per manifest entry: a match asks it once per step (tens of thousands), and every
  // update of a live match asks it again for the steps it re-reads. The layers are read-only.
  const known = layersCache.get(entry)
  if (known !== undefined) return known
  const layers = buildLayers(entry)
  layersCache.set(entry, layers)
  return layers
}

const layersCache = new WeakMap<FootstepEntry, FootstepLayer[] | null>()

function buildLayers(entry: FootstepEntry): FootstepLayer[] | null {
  const takes = entry.takes
  if (!takes || takes.length === 0) return null
  const withStem = (layerDelay: number) => (t: FootstepTake) => ({ ...t, stem: footTakeStem(t.file), startMs: layerDelay + (t.delayMs ?? 0) })
  const layers = (entry.layers ?? [])
    .map((l, li) => l.filter((i) => i >= 0 && i < takes.length).map((i) => withStem(entry.delays?.[li] ?? 0)(takes[i])))
    .filter((l) => l.length > 0)
  return layers.length > 0 ? layers : [takes.map(withStem(0))]
}

/**
 * layerRtpcsOf — each layer's RTPC curves, parallel to `layersOf(entry)` (the same empty layers
 * left out); null for a layer without any.
 */
export function layerRtpcsOf(entry: FootstepEntry | undefined): ReadonlyArray<ReadonlyArray<FootstepRTPC> | null> {
  const takes = entry?.takes
  if (!entry?.rtpcs || !takes || takes.length === 0) return []
  const out: (ReadonlyArray<FootstepRTPC> | null)[] = []
  ;(entry.layers ?? []).forEach((l, li) => {
    if (l.some((i) => i >= 0 && i < takes.length)) out.push(entry.rtpcs?.[li] ?? null)
  })
  return out
}

/** falloffOf — the falloff a take names, if the manifest has it. */
export function falloffOf(manifest: FootstepManifest, take: FootstepTake): SoundFalloff | undefined {
  return take.falloff ? falloffFrom(manifest.falloffs?.[take.falloff]) : undefined
}

/** Where the sound route serves the manifest. */
export const FOOTSTEP_MANIFEST_URL = '/static/sounds/halo_infinite/footsteps.json'

/** The oldest manifest version this viewer reads. */
const FOOTSTEP_MANIFEST_VERSION = 1

const isTake = (t: unknown): t is FootstepTake =>
  !!t && typeof t === 'object' && typeof (t as FootstepTake).file === 'string' && typeof (t as FootstepTake).durationMs === 'number'

const isEntry = (e: unknown): e is FootstepEntry => !!e && typeof e === 'object' && Array.isArray((e as FootstepEntry).takes) && (e as FootstepEntry).takes.every(isTake)

/** parseFootstepManifest checks the manifest's shape; anything else reads as nothing extracted. */
export function parseFootstepManifest(raw: unknown): FootstepManifest | null {
  if (!raw || typeof raw !== 'object') return null
  const m = raw as Partial<FootstepManifest>
  if (typeof m.version !== 'number' || m.version < FOOTSTEP_MANIFEST_VERSION) return null
  if (!m.feet || typeof m.feet !== 'object' || !m.movement || typeof m.movement !== 'object') return null
  for (const actions of Object.values(m.feet)) {
    if (!actions || typeof actions !== 'object') return null
    for (const entry of Object.values(actions)) if (entry && !isEntry(entry)) return null
  }
  for (const entry of Object.values(m.movement)) if (entry && !isEntry(entry)) return null
  return m as FootstepManifest
}

/** loadFootstepManifest reads the manifest from the sound route; `null` when nothing was extracted. */
export async function loadFootstepManifest(fetchFn: typeof fetch | undefined = globalThis.fetch): Promise<FootstepManifest | null> {
  if (typeof fetchFn !== 'function') return null
  try {
    const res = await fetchFn(FOOTSTEP_MANIFEST_URL)
    if (!res.ok) return null
    return parseFootstepManifest(await res.json())
  } catch {
    return null
  }
}

/** footTakeStem is the sound stem of a take file: the file name without its `.ogg`. */
export function footTakeStem(file: string): string {
  return file.replace(/\.ogg$/, '')
}

/** The playable stems of the foot takes for a surface and action, or `null` when none were extracted. */
export function footStems(manifest: FootstepManifest, surface: string, action: string): string[] | null {
  const takes = manifest.feet[surface]?.[action]?.takes
  if (!takes || takes.length === 0) return null
  return takes.map((t) => footTakeStem(t.file))
}

/** The playable stems of a movement sound, or `null` when none was extracted. */
export function movementStems(manifest: FootstepManifest, name: string): string[] | null {
  const takes = manifest.movement[name]?.takes
  if (!takes || takes.length === 0) return null
  return takes.map((t) => footTakeStem(t.file))
}
