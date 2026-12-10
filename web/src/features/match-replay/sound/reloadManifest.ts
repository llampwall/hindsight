// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * reloadManifest.ts — THE EXTRACTED RELOADS, as the viewer reads them.
 *
 * `build-sounds` (and the server's sound job) extract every weapon's reload from the user's game
 * install into the data directory and write `reloads.json` next to the takes
 * (`internal/reloadsounds`). Nothing of it is bundled: on a machine where nothing was extracted
 * the manifest is a 404 and every reload stays silent, without an error.
 *
 * THE MANIFEST IS KEYED BY THE WEAPON TAG, the first 8 hex digits of the film's 64-bit weapon id
 * (`0x2B1824D542C9679F` is tag `2b1824d5`, the BR75), then by the stance the game reads the
 * reload in ("combat" standing, "crouch"). A weapon with no entry has no reload animation in the
 * game: the melee weapons never reload, and the heat weapons (Stalker, Plasma Pistol, Pulse
 * Carbine, Ravager) vent instead — their vent clips are in the `vents` map since version 2,
 * keyed the same way (tag, then stance).
 */
import { serverUrl } from '@/lib/api/client'
import { busPathDb } from './masterBus'

/** The stances the game has a reload animation for. */
export type ReloadStance = 'combat' | 'crouch'

/** The manifest `build-sounds` writes (`internal/reloadsounds/manifest.go`). */
export interface ReloadManifest {
  version: number
  weapons: Readonly<Record<string, Readonly<Partial<Record<ReloadStance, ReloadManifestClip>>>>>
  /**
   * The heat weapons' vents (manifest v2), per weapon tag, per stance: the enter, loop and exit
   * clips. The loop posts no sound in the installed game, so it carries a length only.
   */
  vents?: Readonly<Record<string, Readonly<Partial<Record<ReloadStance, VentManifest>>>>>
  /**
   * The staged reloads' first-person clips (manifest v3), per weapon tag: the sounds the rig's enter,
   * round (full, empty magazine) and closing clips post that no other clip of its graph posts.
   */
  staged?: Readonly<Record<string, StagedManifest>>
  /**
   * The shooter's hit and kill sounds (manifest v4), per weapon tag: the takes of the hit tick, the
   * kill confirm and the headshot kill its damage names, since v5 the friendly hit and the shield
   * break too (`internal/reloadsounds/hits.go`), each with
   * its start delay. An empty case may be written `null` (a Go nil list).
   */
  hits?: Readonly<Record<string, HitsManifest>>
  /**
   * The Energy Sword's and the Gravity Hammer's swing (manifest v7), per weapon tag: the rig's
   * two `melee_strike_1`/`melee_strike_2` takes, each with the sounds its own weapon-tagged
   * events post (the generic hit and the shared armor foley are excluded at the extraction).
   */
  melee?: Readonly<Record<string, Readonly<Partial<Record<MeleeStrikeName, ReloadManifestClip>>>>>
  /**
   * The swing from each sound's first-person event (manifest v12), for the swinging player himself:
   * the game's player events play 11 to 12 dB under the world ones, and two of the sword's layers
   * have a player event only.
   */
  meleeFirstPerson?: Readonly<Record<string, Readonly<Partial<Record<MeleeStrikeName, ReloadManifestClip>>>>>
  /**
   * The first-person rig's plain reload clips (manifest v12), per weapon tag: every sound each posts
   * from its first-person event, at the rig's frames. The followed player hears these in place of
   * `weapons`' third-person reload. A staged weapon has none: `staged` is its first-person reload
   * (since v12 with every sound its clips post).
   */
  firstPerson?: Readonly<Record<string, Readonly<Partial<Record<FirstPersonReloadName, ReloadManifestClip>>>>>
}

/** The rig's two strike takes of a melee weapon's swing. */
export type MeleeStrikeName = 'melee_strike_1' | 'melee_strike_2'

/** The first-person rig's plain reload clips: rounds left in the magazine, and an empty one. */
export type FirstPersonReloadName = 'reload_full' | 'reload_empty'

/** One weapon's first-person reload as the track plays it; `empty` absent when the rig has none. */
export interface FirstPersonReloadClips {
  full?: ReloadClip
  empty?: ReloadClip
}

/** The first-person reloads by weapon tag. */
export type FirstPersonReloadLibrary = ReadonlyMap<string, FirstPersonReloadClips>

/** One take of a hit or kill sound in the manifest, with its start delay after the hit. */
export interface HitTakeManifest {
  file: string
  durationMs: number
  delayMs: number
  /** v8: its output bus id (the game's Hit detection slider walks its chain). */
  bus?: string
  /** v9: its zone reverb send, dB, present only when its chain uses the game-defined aux sends. */
  reverbDb?: number
}

/** One weapon's shooter sounds in the manifest. */
export interface HitsManifest {
  hit: readonly HitTakeManifest[] | null
  kill: readonly HitTakeManifest[] | null
  headshotKill: readonly HitTakeManifest[] | null
  /** v5: the shooter's hit on a teammate (desd "dealt friendly hit"); absent in an older manifest. */
  friendlyHit?: readonly HitTakeManifest[] | null
  /** v5: the shooter's hit that empties a shield (desd "dealt shield break"); absent in an older manifest. */
  shieldBreak?: readonly HitTakeManifest[] | null
}

/** One hit or kill sound as the track plays it: its takes and how long after the hit it starts. */
export interface HitSound {
  delayMs: number
  stems: readonly string[]
  /** The first take's output bus id (reloads.json 8), for the game's Audio settings. */
  bus?: string
  /** The first take's zone reverb send, dB (reloads.json 9, `zoneReverb.reverbSendOf`); absent = dry. */
  reverbDb?: number
}

/** One weapon's shooter sounds as the track plays them; a case the weapon has no sound for is absent. */
export interface WeaponHitSounds {
  hit?: HitSound
  kill?: HitSound
  headshotKill?: HitSound
  friendlyHit?: HitSound
  shieldBreak?: HitSound
}

/** The shooter sounds by weapon tag. */
export type HitLibrary = ReadonlyMap<string, WeaponHitSounds>

/** One staged reload's first-person clips in the manifest. */
export interface StagedManifest {
  enter: ReloadManifestClip
  round: ReloadManifestClip
  roundEmpty: ReloadManifestClip
  closing: ReloadManifestClip
}

/** One staged reload's first-person clips as the track plays them. */
export interface StagedClips {
  enter: ReloadClip
  round: ReloadClip
  roundEmpty: ReloadClip
  closing: ReloadClip
}

/** The staged reloads by weapon tag. */
export type StagedLibrary = ReadonlyMap<string, StagedClips>

export interface ReloadManifestClip {
  animation: string
  durationMs: number
  sounds: ReadonlyArray<{ atMs: number; takes: ReadonlyArray<ReloadTakeManifest> }>
}

/** One take of a reload, vent or staged sound in the manifest. */
export interface ReloadTakeManifest {
  file: string
  durationMs: number
  /** v6: the volume the game's mix hierarchy authors for it, in dB (its node chain's volumes). */
  gainDb?: number
  /** v6: what its path to the master bus adds to `gainDb`, in dB (`masterBus.busPathDb`). */
  busDb?: number
  /** v8: its output bus id (the game's Audio settings walk its chain). */
  bus?: string
  /** v9: its zone reverb send, dB, present only when its chain uses the game-defined aux sends; absent = dry. */
  reverbDb?: number
}

/** One heat weapon's vent in the manifest: its three phase clips. */
export interface VentManifest {
  enter: ReloadManifestClip
  loop: ReloadManifestClip
  exit: ReloadManifestClip
}

/** One reload animation as the track plays it: its length, and each sound's moment, stems and gain. */
export interface ReloadClip {
  durationMs: number
  sounds: ReadonlyArray<{ atMs: number; stems: readonly string[]; gainDb: number; bus?: string; reverbDb?: number }>
}

/** The reloads by weapon tag, then stance. */
export type ReloadLibrary = ReadonlyMap<string, Readonly<Partial<Record<ReloadStance, ReloadClip>>>>

/** One heat weapon's vent as the track plays it: each phase with its gain and sounds (the loop is silent). */
export interface VentClip {
  enter: ReloadClip
  loop: ReloadClip
  exit: ReloadClip
}

/** The vents by weapon tag, then stance. */
export type VentLibrary = ReadonlyMap<string, Readonly<Partial<Record<ReloadStance, VentClip>>>>

/** reverbOf -- a take's zone reverb send as an optional field: only a number is kept (absent = dry). */
function reverbOf(t: { reverbDb?: unknown } | undefined): { reverbDb?: number } {
  return typeof t?.reverbDb === 'number' ? { reverbDb: t.reverbDb } : {}
}

/** Where the sound route serves the manifest. */
export const reloadManifestUrl = (): string => serverUrl('/static/sounds/halo_infinite/reloads.json')

/** The oldest manifest version this viewer reads (v2 carries the vents). */
const RELOAD_MANIFEST_VERSION = 2

const STANCES: readonly ReloadStance[] = ['combat', 'crouch']

/**
 * weaponTagOf returns the weapon tag of a film weapon id, or null. The film writes a weapon both
 * ways: the 64-bit id of a shot (`0x2B1824D542C9679F`) and the tag alone in a loadout (`0x2B1824D5`).
 */
export function weaponTagOf(id: string): string | null {
  const m = /^0x([0-9a-f]{8})(?:[0-9a-f]{8})?$/i.exec(id)
  return m ? m[1].toLowerCase() : null
}

/** takeStem is the sound stem of a take file: the file name without its `.ogg`. */
export function takeStem(file: string): string {
  return file.replace(/\.ogg$/, '')
}

/**
 * The shape of one manifest clip: a length and a list of sounds. A clip that posts no sound may carry
 * `sounds: null`: the server's v2 manifests write a silent vent loop that way (a Go nil list), and
 * refusing it refused the whole manifest, every reload of every weapon silenced (fixed 2026-11-16).
 */
function isClip(clip: unknown): clip is ReloadManifestClip {
  if (!clip || typeof (clip as ReloadManifestClip).durationMs !== 'number') return false
  const sounds = (clip as { sounds?: unknown }).sounds
  return Array.isArray(sounds) || sounds === null
}

/** withSounds: the clip with a null `sounds` read as the empty list. */
function withSounds(clip: ReloadManifestClip): ReloadManifestClip {
  return clip.sounds === null ? { ...clip, sounds: [] } : clip
}

/** parseReloadManifest checks the manifest's shape; anything else reads as nothing extracted. */
export function parseReloadManifest(raw: unknown): ReloadManifest | null {
  if (!raw || typeof raw !== 'object') return null
  const m = raw as Partial<ReloadManifest>
  if (typeof m.version !== 'number' || m.version < RELOAD_MANIFEST_VERSION) return null
  if (!m.weapons || typeof m.weapons !== 'object') return null
  const weapons: Record<string, Partial<Record<ReloadStance, ReloadManifestClip>>> = {}
  for (const [tag, stances] of Object.entries(m.weapons)) {
    const out: Partial<Record<ReloadStance, ReloadManifestClip>> = {}
    for (const [stance, clip] of Object.entries(stances ?? {})) {
      if (!isClip(clip)) return null
      out[stance as ReloadStance] = withSounds(clip)
    }
    weapons[tag] = out
  }
  let vents: Record<string, Partial<Record<ReloadStance, VentManifest>>> | undefined
  if (m.vents) {
    vents = {}
    for (const [tag, stances] of Object.entries(m.vents)) {
      const out: Partial<Record<ReloadStance, VentManifest>> = {}
      for (const [stance, vent] of Object.entries(stances ?? {})) {
        if (!vent || !isClip(vent.enter) || !isClip(vent.loop) || !isClip(vent.exit)) return null
        out[stance as ReloadStance] = { enter: withSounds(vent.enter), loop: withSounds(vent.loop), exit: withSounds(vent.exit) }
      }
      vents[tag] = out
    }
  }
  let staged: Record<string, StagedManifest> | undefined
  if (m.staged) {
    staged = {}
    for (const [tag, s] of Object.entries(m.staged)) {
      if (!s || !isClip(s.enter) || !isClip(s.round) || !isClip(s.roundEmpty) || !isClip(s.closing)) return null
      staged[tag] = { enter: withSounds(s.enter), round: withSounds(s.round), roundEmpty: withSounds(s.roundEmpty), closing: withSounds(s.closing) }
    }
  }
  let hits: Record<string, HitsManifest> | undefined
  if (m.hits) {
    hits = {}
    for (const [tag, h] of Object.entries(m.hits)) {
      if (!h || typeof h !== 'object') return null
      const takes = (list: unknown): HitTakeManifest[] | null => {
        if (list === null || list === undefined) return []
        if (!Array.isArray(list)) return null
        const ok = list.every((t) => t && typeof t.file === 'string' && typeof t.delayMs === 'number')
        return ok ? (list as HitTakeManifest[]) : null
      }
      const hit = takes(h.hit), kill = takes(h.kill), headshotKill = takes(h.headshotKill)
      const friendlyHit = takes(h.friendlyHit), shieldBreak = takes(h.shieldBreak)
      if (!hit || !kill || !headshotKill || !friendlyHit || !shieldBreak) return null
      hits[tag] = { hit, kill, headshotKill, friendlyHit, shieldBreak }
    }
  }
  const melee = namedClips<MeleeStrikeName>(m.melee)
  const meleeFirstPerson = namedClips<MeleeStrikeName>(m.meleeFirstPerson)
  const firstPerson = namedClips<FirstPersonReloadName>(m.firstPerson)
  if (melee === null || meleeFirstPerson === null || firstPerson === null) return null
  return {
    ...(m as ReloadManifest), weapons,
    ...(vents ? { vents } : {}), ...(staged ? { staged } : {}), ...(hits ? { hits } : {}), ...(melee ? { melee } : {}),
    ...(meleeFirstPerson ? { meleeFirstPerson } : {}), ...(firstPerson ? { firstPerson } : {}),
  }
}

/** namedClips checks a map of weapon tag to named clips: undefined when absent, null when malformed. */
function namedClips<K extends string>(raw: unknown): Record<string, Partial<Record<K, ReloadManifestClip>>> | undefined | null {
  if (!raw) return undefined
  if (typeof raw !== 'object') return null
  const out: Record<string, Partial<Record<K, ReloadManifestClip>>> = {}
  for (const [tag, clips] of Object.entries(raw as Record<string, unknown>)) {
    const named: Partial<Record<K, ReloadManifestClip>> = {}
    for (const [name, clip] of Object.entries((clips ?? {}) as Record<string, unknown>)) {
      if (!isClip(clip)) return null
      named[name as K] = withSounds(clip)
    }
    out[tag] = named
  }
  return out
}

/** loadReloadManifest reads the manifest from the sound route; `null` when nothing was extracted. */
export async function loadReloadManifest(fetchFn: typeof fetch | undefined = globalThis.fetch): Promise<ReloadManifest | null> {
  if (typeof fetchFn !== 'function') return null
  try {
    const res = await fetchFn(reloadManifestUrl())
    if (!res.ok) return null
    return parseReloadManifest(await res.json())
  } catch {
    return null
  }
}

/** The take files of the given weapon tags' reloads and vents, each once. */
export function takeFilesOf(manifest: ReloadManifest, tags: Iterable<string>): string[] {
  const files = new Set<string>()
  const of = (clip: ReloadManifestClip | undefined) => {
    for (const s of clip?.sounds ?? []) for (const t of s.takes) files.add(t.file)
  }
  for (const tag of tags) {
    const w = manifest.weapons[tag]
    if (w) for (const stance of STANCES) of(w[stance])
    const st = manifest.staged?.[tag]
    if (st) for (const c of [st.enter, st.round, st.roundEmpty, st.closing]) of(c)
    const v = manifest.vents?.[tag]
    if (v) {
      for (const stance of STANCES) {
        const vent = v[stance]
        if (vent) {
          of(vent.enter)
          of(vent.loop)
          of(vent.exit)
        }
      }
    }
    for (const swing of [manifest.melee?.[tag], manifest.meleeFirstPerson?.[tag]]) {
      if (swing) {
        of(swing.melee_strike_1)
        of(swing.melee_strike_2)
      }
    }
    const fp = manifest.firstPerson?.[tag]
    if (fp) {
      of(fp.reload_full)
      of(fp.reload_empty)
    }
  }
  return [...files]
}

/** firstPersonReloadLibrary builds the track's first-person reloads for the given weapon tags, each sound at the game's level. */
export function firstPersonReloadLibrary(manifest: ReloadManifest, tags: Iterable<string>): FirstPersonReloadLibrary {
  const out = new Map<string, FirstPersonReloadClips>()
  for (const tag of tags) {
    const fp = manifest.firstPerson?.[tag]
    const full = fp?.reload_full, empty = fp?.reload_empty
    const clips: FirstPersonReloadClips = {
      ...(full && full.sounds.length > 0 ? { full: clipOf(full) } : {}),
      ...(empty && empty.sounds.length > 0 ? { empty: clipOf(empty) } : {}),
    }
    if (clips.full || clips.empty) out.set(tag, clips)
  }
  return out
}

/**
 * reloadLibrary builds the track's reloads for the given weapon tags, each sound at the game's
 * level (`clipOf`).
 */
export function reloadLibrary(manifest: ReloadManifest, tags: Iterable<string>): ReloadLibrary {
  const out = new Map<string, Partial<Record<ReloadStance, ReloadClip>>>()
  for (const tag of tags) {
    const stances = manifest.weapons[tag]
    if (!stances) continue
    const clips: Partial<Record<ReloadStance, ReloadClip>> = {}
    for (const stance of STANCES) {
      const clip = stances[stance]
      if (!clip || clip.sounds.length === 0) continue
      clips[stance] = clipOf(clip)
    }
    if (clips.combat || clips.crouch) out.set(tag, clips)
  }
  return out
}

/** ventLibrary builds the track's vents for the given heat weapon tags, each sound at the game's level, as the reloads. */
export function ventLibrary(manifest: ReloadManifest, tags: Iterable<string>): VentLibrary {
  const out = new Map<string, Partial<Record<ReloadStance, VentClip>>>()
  for (const tag of tags) {
    const stances = manifest.vents?.[tag]
    if (!stances) continue
    const clips: Partial<Record<ReloadStance, VentClip>> = {}
    for (const stance of STANCES) {
      const vent = stances[stance]
      if (!vent) continue
      clips[stance] = { enter: clipOf(vent.enter), loop: clipOf(vent.loop), exit: clipOf(vent.exit) }
    }
    if (clips.combat || clips.crouch) out.set(tag, clips)
  }
  return out
}

/** stagedLibrary builds the track's staged first-person reload clips for the given weapon tags, each with its gain. */
export function stagedLibrary(manifest: ReloadManifest, tags: Iterable<string>): StagedLibrary {
  const out = new Map<string, StagedClips>()
  for (const tag of tags) {
    const s = manifest.staged?.[tag]
    if (!s) continue
    out.set(tag, { enter: clipOf(s.enter), round: clipOf(s.round), roundEmpty: clipOf(s.roundEmpty), closing: clipOf(s.closing) })
  }
  return out
}

/**
 * hitLibrary builds the track's shooter sounds for the given weapon tags. A case's start delay is its
 * first take's: every take of one event carries the same one in the installed game (the delays are
 * the event's node chain, which its takes share).
 */
export function hitLibrary(manifest: ReloadManifest, tags: Iterable<string>): HitLibrary {
  const out = new Map<string, WeaponHitSounds>()
  const soundOf = (takes: readonly HitTakeManifest[] | null): HitSound | undefined =>
    takes && takes.length > 0 ? { delayMs: takes[0].delayMs, stems: takes.map((t) => takeStem(t.file)), ...(typeof takes[0].bus === 'string' ? { bus: takes[0].bus } : {}), ...reverbOf(takes[0]) } : undefined
  for (const tag of tags) {
    const h = manifest.hits?.[tag]
    if (!h) continue
    const w: WeaponHitSounds = {}
    const hit = soundOf(h.hit), kill = soundOf(h.kill), headshotKill = soundOf(h.headshotKill)
    const friendlyHit = soundOf(h.friendlyHit ?? null), shieldBreak = soundOf(h.shieldBreak ?? null)
    if (hit) w.hit = hit
    if (kill) w.kill = kill
    if (headshotKill) w.headshotKill = headshotKill
    if (friendlyHit) w.friendlyHit = friendlyHit
    if (shieldBreak) w.shieldBreak = shieldBreak
    if (hit || kill || headshotKill || friendlyHit || shieldBreak) out.set(tag, w)
  }
  return out
}

/** One weapon's two strike takes, as the track plays them: `strike2` is absent for a weapon whose rig has only one. */
export interface MeleeSwing {
  strike1: ReloadClip
  strike2?: ReloadClip
  /** The same takes from each sound's first-person event (manifest v12), for the swinging player himself. */
  firstPerson?: { strike1: ReloadClip; strike2?: ReloadClip }
}

/** The melee swings by weapon tag (`meleeSwingSound.ts`'s `MeleeLibrary`). */
export type MeleeLibrary = ReadonlyMap<string, MeleeSwing>

/** meleeLibrary builds the track's melee swings for the given weapon tags, each sound at the game's level. */
export function meleeLibrary(manifest: ReloadManifest, tags: Iterable<string>): MeleeLibrary {
  const out = new Map<string, MeleeSwing>()
  for (const tag of tags) {
    const strikes = manifest.melee?.[tag]
    const strike1 = strikes?.melee_strike_1
    if (!strike1 || strike1.sounds.length === 0) continue
    const strike2 = strikes?.melee_strike_2
    const fp = manifest.meleeFirstPerson?.[tag]
    const fp1 = fp?.melee_strike_1, fp2 = fp?.melee_strike_2
    out.set(tag, {
      strike1: clipOf(strike1),
      ...(strike2 && strike2.sounds.length > 0 ? { strike2: clipOf(strike2) } : {}),
      ...(fp1 && fp1.sounds.length > 0 ? { firstPerson: { strike1: clipOf(fp1), ...(fp2 && fp2.sounds.length > 0 ? { strike2: clipOf(fp2) } : {}) } } : {}),
    })
  }
  return out
}

/**
 * One manifest clip as the track plays it: its length, and each sound's stems at the game's level,
 * its first take's authored volume plus its bus path (`busPathDb`). The takes of one sound share
 * their containers' chain; INFERRED that they differ little at the leaf (the first take's own volume
 * stands for the sound's, as the shot layers do). A take from a manifest before v6 carries no level
 * and plays at the file's.
 */
function clipOf(clip: ReloadManifestClip): ReloadClip {
  return {
    durationMs: clip.durationMs,
    sounds: clip.sounds.map((s) => ({ atMs: s.atMs, stems: s.takes.map((t) => takeStem(t.file)), gainDb: (s.takes[0]?.gainDb ?? 0) + busPathDb(s.takes[0]?.busDb), ...(typeof s.takes[0]?.bus === 'string' ? { bus: s.takes[0].bus } : {}), ...reverbOf(s.takes[0]) })),
  }
}
