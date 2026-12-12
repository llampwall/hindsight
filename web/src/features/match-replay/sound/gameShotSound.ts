// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * gameShotSound.ts — A SHOT AS THE GAME PLAYS IT, in its two versions.
 *
 * The shipped weapon sounds are one file per weapon: two shooters of the same weapon firing
 * together played the same sample and phased, and a shot sounded the same at 2 and at 60 units.
 * Where the extraction found the weapon's own shot (`FootstepManifest.shots`, 15 weapons), every
 * event of the track playing that weapon's stem becomes one event per layer:
 *  - ANOTHER PLAYER'S shot (placed) plays the third-person event: near, mid and far layers, each
 *    fading with distance on its own curve (`spatialOf`);
 *  - the FOLLOWED PLAYER'S own shot (no place) plays the first-person event
 *    (`FootstepManifest.shotsFirstPerson`): a stereo take drawn among 30, a low thump and a
 *    mechanical click, heard in 2D. The third-person near layer alone, heard at distance zero,
 *    lacked that low end and attack (measured 2026-11-19: the S7's near take carries 9.6 dB
 *    less under 150 Hz than the shipped file, its first-person take 3.5 dB more). Without a
 *    first-person event the third-person layers audible at distance zero play instead.
 * In both:
 *  - the TAKE is drawn at playback among the layer's (`variants`, as any RandomSequence), so no
 *    two shots replay the same file in step;
 *  - the LEVEL keeps the game's balance between the layers (their authored volumes), the
 *    loudest the shot gets at any distance at 0 dB. The game's own levels run up to +13 dB on
 *    full-scale takes and would clip; the buses (and the HDR window, INFERRED) that tame them in
 *    the game are not read. Anchoring the loudest authored layer instead left the S7's near
 *    layer 4 dB down, since its loudest (+10 dB, far) layer is silent under 20 units;
 *  - then each layer's own path to the master bus (`busDb`, `masterBus.busPathDb`), which
 *    replaces the -4 dB first-person trim once chosen by ear. The first-person event skips the
 *    peak anchor above (it would remove the authored volume a second time, `shotLayers`): it
 *    plays the game's own total, authored volume plus path;
 *  - the PLACE and the event's own gain carry over.
 * The weapon's RANGED variation (`WEAPON_SOUND_VARIATIONS`) is drawn per layer (`weapon`).
 * INFERRED: whether the game draws its randomizers per layer or per shot is not read.
 */
import { withSpace, type SpaceLookup } from './acousticSpace'
import { falloffOf, layersOf, type FootstepEntry, type FootstepManifest, type FootstepRTPC } from './footstepManifest'
import type { ChainPositioning } from './panLaw'
import type { ReplaySoundEvent } from './replaySoundVariants'
import { filmMixTrimDb } from './filmMixTrims'
import { busPathDb } from './masterBus'
import { falloffGain, INAUDIBLE_LEVEL } from './soundSpatial'
import { DRY_SEND_DB } from './zoneReverb'
import { dbCurveGain, evalWwiseCurve } from './wwiseMath'

/**
 * NO_SHIPPED_FALLBACK_SHOT_STEMS — weapon stems whose shipped `.ogg` was removed (2026-12-07)
 * once `internal/footstepsounds/shots.go` was confirmed, by running its gamefiles test against
 * the installed game, to resolve the weapon's own shot every time: the Bandit (and Bandit Evo,
 * aliased to the same stem), BR75, Cindershot, Cqs48 Bulldog, Disruptor, Fuel Rod SPNKr, Heatwave,
 * Hydra, M41 SPNKr, Mangler, Plasma Pistol, Pulse Carbine, Ravager, S7 Sniper, Shock Rifle,
 * Sidekick, Skewer, Stalker Rifle, Vestige Carbine, and MA40 AR (its looping fire sound's grain
 * layer, `internal/footstepsounds/shots_loop.go`'s `loopFireTakes`). A track event for one of
 * these stems that still lacks a manifest entry or playable layers (an old manifest, a build run
 * before the shot was ported, a future extraction gap) plays NOTHING rather than the shipped
 * file, which no longer exists. Since 2026-12-07 the Energy Sword and Gravity Hammer are in the
 * set too: their swing is `meleeSwingSound.ts`'s `withMeleeSwings`, not `withGameShots`, but the
 * shipped file is gone the same way, so a shot this manifest's `melee` has nothing for also
 * plays nothing here rather than falling back. The Sentinel Beam joined the same day once its
 * held-loop shape resolved (shots_loop.go's splitHeldLoop, manifest version 16). No weapon stem
 * has a shipped file any more.
 */
export const NO_SHIPPED_FALLBACK_SHOT_STEMS: ReadonlySet<string> = new Set([
  'hinf_bandit',
  'hinf_br75',
  'hinf_cindershot',
  'hinf_cqs48_bulldog',
  'hinf_disruptor',
  'hinf_fuel_rod_spnkr',
  'hinf_heatwave',
  'hinf_hydra',
  'hinf_m41_spnkr',
  'hinf_mangler',
  'hinf_plasma_pistol',
  'hinf_pulse_carbine',
  'hinf_ravager',
  'hinf_s7_sniper',
  'hinf_sentinel_beam',
  'hinf_shock_rifle',
  'hinf_sidekick',
  'hinf_skewer',
  'hinf_stalker_rifle',
  'hinf_vestige_carbine',
  'hinf_ma40_ar',
  'hinf_ma5k_avenger',
  'hinf_needler',
  'hinf_vk78_commando',
  'hinf_energy_sword',
  'hinf_gravity_hammer',
])

/**
 * withGameShotTails — the track with every fire-burst tail marker (`fireBurstSound.ts`,
 * `tail: true`) replaced by the weapon's tail sound layers (`FootstepManifest.shotsTail`): the
 * long "last round" media an automatic weapon's looping fire sound plays once the trigger
 * releases, read apart from its per-shot grain takes (`shots.go`'s `loopFireSplit`). A marker
 * for a weapon the manifest has no tail for, or whose layers do not resolve, plays nothing: the
 * game's own loop tail has no shipped file to fall back to.
 */
export function withGameShotTails(track: readonly ReplaySoundEvent[], manifest: FootstepManifest): ReplaySoundEvent[] {
  const tails = manifest.shotsTail
  const out: ReplaySoundEvent[] = []
  for (const e of track) {
    if (!e.tail) {
      out.push(e)
      continue
    }
    const entry = tails?.[e.stem]
    const layers = entry ? shotLayers(manifest, entry) : null
    if (!layers) continue
    for (const l of layers) {
      const ev: ReplaySoundEvent = { ...e, stem: l.stems[0] }
      delete ev.tail
      delete ev.variants
      if (l.stems.length > 1) ev.variants = l.stems
      if (l.falloff) ev.falloff = l.falloff
      ev.gainDb = (e.gainDb ?? 0) + l.gainDb + busPathDb(l.busDb)
      if (l.bus) ev.bus = l.bus
      if (l.pos) ev.pos = l.pos
      out.push(ev)
    }
  }
  return out
}

/**
 * withGameShots — the track with every shot of a weapon the manifest has a shot for replaced by
 * its layers. Held sounds (a burst's loop, `holdMs`) are left as they are.
 */
export function withGameShots(
  track: readonly ReplaySoundEvent[],
  manifest: FootstepManifest,
  // A live match's events kept between updates (the shot loop's are the same objects, `shotSoundLive`):
  // each one's layers, built once per event for THIS manifest (the caller drops it with the manifest).
  cache?: WeakMap<ReplaySoundEvent, readonly ReplaySoundEvent[]>,
  // The match's acoustic space lookup (`acousticSpace.ts`), once the zones are loaded: the own
  // shot's switch layer draws from its space's branch. Absent: every switch plays its default.
  // The caller drops `cache` with it.
  space?: SpaceLookup,
): ReplaySoundEvent[] {
  const shots = manifest.shots
  if (!shots || Object.keys(shots).length === 0) return [...track]
  const layered = new Map<string, ShotLayer[] | null>()
  const layersFor = (key: string, entry: FootstepEntry | undefined, anchored = true) => {
    let layers = layered.get(key)
    if (layers === undefined) {
      layers = shotLayers(manifest, entry, anchored)
      layered.set(key, layers)
    }
    return layers
  }
  const out: ReplaySoundEvent[] = []
  for (const e of track) {
    if (e.holdMs !== undefined) {
      // A HELD BEAM (fireBurstSound.ts's boucleDe/sonsTenus, CADENCE_FAISCEAU): the manifest's
      // own `loop` flag (version 16, shots_loop.go's splitHeldLoop) tells a true held loop from
      // the ordinary "replay the shipped file while held" case. A loop entry's own layers each
      // become their own held event (same holdMs, each its own take/variants/gain), replacing the
      // single shipped-stem event; the player starts each looping (WebAudio loop=true) for
      // holdMs, same as it already does for the shipped stem. No loop entry and no shipped
      // fallback left for this stem (NO_SHIPPED_FALLBACK_SHOT_STEMS): silence, same as any other
      // stem this family retired the shipped file for.
      const heldEntry = shots[e.stem]
      if (heldEntry?.loop) {
        const layers = layersFor(`held:${e.stem}`, heldEntry)
        if (layers) {
          for (const l of layers) {
            const ev: ReplaySoundEvent = { ...e, stem: l.stems[0] }
            delete ev.variants
            if (l.stems.length > 1) ev.variants = l.stems
            if (l.falloff) ev.falloff = l.falloff
            if (l.reverbDb !== undefined) ev.reverbDb = l.reverbDb
            if (l.maxRadius !== undefined && l.maxRadius > 0) ev.maxRadius = l.maxRadius
            ev.gainDb = (e.gainDb ?? 0) + l.gainDb + busPathDb(l.busDb)
            if (l.bus) ev.bus = l.bus
      if (l.pos) ev.pos = l.pos
            out.push(ev)
          }
          continue
        }
      }
      if (!heldEntry && NO_SHIPPED_FALLBACK_SHOT_STEMS.has(e.stem)) continue
      out.push(e)
      continue
    }
    // A CHARGED shot (the Plasma Pistol's overcharge, fire mode 1) plays the weapon's charged
    // shot when the manifest has one for the mode: `shotsCharged`/`shotsChargedFirstPerson`
    // (version 14); a weapon without a charged entry, and a manifest without the fields, falls
    // back to the normal shot sound. The first-person fallback is the same: a charged shot the
    // manifest has no first-person charged event for plays the weapon's normal first-person one.
    const charged = e.charged === true
    const entry = charged ? (manifest.shotsCharged?.[e.stem] ?? shots[e.stem]) : shots[e.stem]
    if (!entry) {
      if (!NO_SHIPPED_FALLBACK_SHOT_STEMS.has(e.stem)) out.push(e)
      continue
    }
    const kept = cache?.get(e)
    if (kept) {
      for (const ev of kept) out.push(ev)
      continue
    }
    const own = !e.at
    let firstPerson: ShotLayer[] | null = null
    if (own) {
      const fpEntry =
        (charged ? manifest.shotsChargedFirstPerson : manifest.shotsFirstPerson)?.[e.stem] ??
        (charged ? manifest.shotsFirstPerson?.[e.stem] : undefined)
      // The tail is a switch on acoustic_space_type: its takes come from the branch of the
      // shooter's zone only (`acousticSpace.ts`), the switch's default without a zone.
      const value = fpEntry?.spaces ? (space?.(e.spaceAt) ?? null) : null
      firstPerson = layersFor(
        `1p:${charged ? 'c:' : ''}${e.stem}:${value ?? ''}`,
        fpEntry && withSpace(fpEntry, value),
        // Not anchored to its peak: the first-person layers play their authored volume plus
        // their bus path, the game's own total (see shotLayers).
        false,
      )
    }
    // Another player's shot plays its third-person layers at the game's own level: authored volume
    // plus bus path, not anchored to its loudest layer (the anchor was a stand-in for the buses the
    // extraction did not read yet). The own shot without a first-person event keeps the anchor.
    const layers = firstPerson ?? layersFor(`3p:${own ? 'a:' : ''}${charged ? 'c:' : ''}${e.stem}`, entry, own)
    if (!layers) {
      if (!NO_SHIPPED_FALLBACK_SHOT_STEMS.has(e.stem)) out.push(e)
      continue
    }
    const from = out.length
    for (const l of layers) {
      const ev: ReplaySoundEvent = { ...e, stem: l.stems[0], weapon: e.stem }
      delete ev.variants
      if (l.stems.length > 1) ev.variants = l.stems
      // The first-person event never feeds the zone reverb (its chain leaves the game-defined
      // sends off, `DRY_SEND_DB`): its tail is in the stereo take itself.
      if (firstPerson) ev.reverbDb = DRY_SEND_DB
      else if (l.reverbDb !== undefined) ev.reverbDb = l.reverbDb
      if (l.maxRadius !== undefined && l.maxRadius > 0) ev.maxRadius = l.maxRadius
      let gainDb = (e.gainDb ?? 0) + l.gainDb + busPathDb(l.busDb)
      // A by-ear mix trim, NOT game data (`filmMixTrims.ts`): first person only.
      if (firstPerson) gainDb += filmMixTrimDb({ at: 'shot', weapon: e.stem, firstPerson: true })
      if (l.bus) ev.bus = l.bus
      if (l.pos) ev.pos = l.pos
      if (firstPerson && l.clipcount) {
        // The low-ammo layer (the Bandit's click 10e48503): its volume follows weapon_clipcount.
        const g = clipcountGain(l.clipcount, e.mag)
        if (g <= 0) continue
        gainDb += 20 * Math.log10(g)
      }
      if (!own) {
        if (l.falloff) ev.falloff = l.falloff
      } else if (l.falloff) {
        // The own shot without a first-person event: heard where it is fired.
        const g = falloffGain(l.falloff, 0)
        if (g <= 0) continue
        gainDb += 20 * Math.log10(g)
      }
      ev.gainDb = gainDb
      out.push(ev)
    }
    pushStaiTails(out, e, manifest, charged, firstPerson !== null, (key, en, own) =>
      layersFor(`stai:${own ? '1p' : '3p'}:${key}`, en, false),
      () => (firstPerson || !own ? 0 : (authoredPeakDb(manifest, entry) ?? 0)),
    )
    cache?.set(e, out.slice(from))
  }
  return out
}

/**
 * pushStaiTails — a shot's SOUND TAILS (footsteps.json 22, `shots_stai.go`): one more event per
 * distinct tail sound its fire tag's `stai` names, each carrying the entry indexes that name it
 * (`ReplaySoundEvent.stai`); the player keeps the one the LISTENER's acoustic space picks at the
 * shot's start (`staiTailPlaysFor`), so the pick is made at play time, not here. Each starts with
 * the shot, at its place (INFERRED strong: the parent's emitter), at its own authored volume plus
 * bus path, falloff and radius: the engine adds no volume or RTPC (CONFIRMED, `sound-play-path.md`).
 * The shooter's own shot plays the tail's first-person event (same player context, CONFIRMED there),
 * nothing when that event exists but plays nothing (`staiTailsFirstPersonEmpty`, the BR75's tails),
 * or its third-person layers heard at distance zero when the tag names none. A third-person tail takes the same
 * peak anchor as its shot (`anchorDb`), so tail and shot keep the game's balance.
 */
function pushStaiTails(
  out: ReplaySoundEvent[],
  e: ReplaySoundEvent,
  manifest: FootstepManifest,
  charged: boolean,
  firstPerson: boolean,
  layersFor: (key: string, entry: FootstepEntry | undefined, own: boolean) => ShotLayer[] | null,
  anchorDb: () => number,
): void {
  const stai = (charged ? manifest.shotsChargedStai?.[e.stem] : undefined) ?? manifest.shotsStai?.[e.stem]
  if (!stai) return
  const byTail = new Map<string, number[]>()
  for (const [index, key] of Object.entries(stai)) {
    const i = Number(index)
    if (Number.isInteger(i)) byTail.set(key, [...(byTail.get(key) ?? []), i])
  }
  const own = !e.at
  const emptyForShooter = own ? new Set(manifest.staiTailsFirstPersonEmpty ?? []) : null
  let anchor: number | undefined
  for (const [key, indexes] of byTail) {
    // The tail's first-person event exists and plays nothing (the BR75's five): the game plays no
    // tail for the shooter, so his own shot plays none (footsteps.json 27). Others keep the world tail.
    if (emptyForShooter?.has(key)) continue
    const fp = firstPerson ? manifest.staiTailsFirstPerson?.[key] : undefined
    const layers = layersFor(key, fp ?? manifest.staiTails?.[key], fp !== undefined)
    if (!layers) continue
    anchor ??= anchorDb()
    for (const l of layers) {
      const ev: ReplaySoundEvent = { ...e, stem: l.stems[0], weapon: e.stem, stai: indexes.sort((a, b) => a - b) }
      delete ev.variants
      if (l.stems.length > 1) ev.variants = l.stems
      if (l.reverbDb !== undefined) ev.reverbDb = l.reverbDb
      else delete ev.reverbDb
      if (l.maxRadius !== undefined && l.maxRadius > 0) ev.maxRadius = l.maxRadius
      else delete ev.maxRadius
      let gainDb = (e.gainDb ?? 0) + l.gainDb + busPathDb(l.busDb) - anchor
      if (l.bus) ev.bus = l.bus
      if (l.pos) ev.pos = l.pos
      else delete ev.bus
      delete ev.falloff
      if (!own) {
        if (l.falloff) ev.falloff = l.falloff
      } else if (!fp && l.falloff) {
        const g = falloffGain(l.falloff, 0)
        if (g <= 0) continue
        gainDb += 20 * Math.log10(g)
      }
      ev.gainDb = gainDb
      out.push(ev)
    }
  }
}

/** One layer of a shot, ready to play: its take stems, its level against the shot's peak, its falloff. */
export interface ShotLayer {
  stems: string[]
  gainDb: number
  falloff?: ReturnType<typeof falloffOf>
  /** The layer's game reverb send (`zoneReverb.reverbSendOf`): the first-person main take's is -60, dry. */
  reverbDb?: number
  /** The layer's game cap on hearing distance, in world units (`FootstepManifest.maxRadius`). */
  maxRadius?: number
  /** The layer's path to the master bus, in dB over its authored volume (`masterBus.busPathDb`). */
  busDb?: number
  /** The layer's output bus id: where the game's Audio settings walk its bus chain (`gameAudioSettings.ts`). */
  bus?: string
  /** The layer's chain positioning (footstep manifest 25): 3D or 2D balance-fade for the own first-person shot. */
  pos?: ChainPositioning
  /** The layer's `weapon_clipcount` volume curve (scaling 2), when it carries one (manifest 18). */
  clipcount?: FootstepRTPC
}

/** Wwise's id of `weapon_clipcount` (FNV-1 32 of the name). */
export const WEAPON_CLIPCOUNT_ID = '06e3a277'

/**
 * The default of the `weapon_clipcount` game parameter: 32, read from the init bank's game
 * parameters by the Library (`libtool wwise-init -params`, CONFIRMED). The game sets the parameter
 * from engine code, not from a graph, so whether it is set before or after a shot's decrement is
 * not answerable from the data (`ReplaySoundEvent.mag` stays INFERRED: rounds left after the shot).
 */
export const WEAPON_CLIPCOUNT_DEFAULT = 32

/**
 * clipcountGain — the linear gain a `weapon_clipcount` volume curve gives a layer at `mag` rounds
 * left. Scaling 2 reads as the exe's `dbCurveGain` (1 + y below 0, 1 / (1 - y) from 0 up; CONFIRMED,
 * exe 0x1419b1440; every first-person clipcount curve drops to -1 at the same x where its pitch
 * curve drops to -4800 cents, so -1 is silence). Outside the points the end values hold.
 *
 * Unknown `mag` (no ammo reading yet): the curve is read at the game parameter's authored default
 * (`WEAPON_CLIPCOUNT_DEFAULT`), as the game does before it sets the parameter.
 */
export function clipcountGain(curve: FootstepRTPC, mag: number | undefined): number {
  if (curve.points.length === 0) return 1
  const gain = dbCurveGain(evalWwiseCurve(curve.points, mag ?? WEAPON_CLIPCOUNT_DEFAULT))
  return gain < INAUDIBLE_LEVEL ? 0 : gain
}

/** The layer's own weapon_clipcount volume curve, if any. */
function clipcountOf(rtpcs: ReadonlyArray<FootstepRTPC> | null | undefined): FootstepRTPC | undefined {
  return rtpcs?.find((r) => r.rtpcId === WEAPON_CLIPCOUNT_ID && r.param === 'volume' && r.scaling === 2)
}

/**
 * shotLayers — the playable layers of a shot, or `null` when it has none. A layer plays at its
 * first take's volume and falloff: within a layer of the game's shots they are all the same
 * (measured on the 15 extracted, 2026-11-19).
 *
 * `anchored` sets the shot's loudest layer at 0 dB (the peak anchor, 2026-11-19), a stand-in for
 * the buses that tamed the game's +13 dB authored levels before the extraction read them. Since
 * 2026-12-02 every layer also plays its own bus path (`busDb`, which is the path's total LESS the
 * authored volume), so an anchored layer loses its authored volume twice over: the first-person
 * S7 played -15 dB against the game's -7 (authored +13, path -20). The first-person event
 * (`withGameShots`) is therefore not anchored: authored volume plus bus path is the game's own
 * total (Bandit 4.5 - 5 = -0.5, BR75 5.7 - 11 = -5.3, S7 13 - 20 = -7 dB, at the master before
 * its compressor). Another player's third-person layers and Sound Tails are not anchored either
 * (2026-12-12, same total). Still anchored, shared with the own shot: the own shot heard through
 * its third-person layers (no first-person event), held beams and the loop tails.
 */
export function shotLayers(manifest: FootstepManifest, entry: FootstepEntry | undefined, anchored = true): ShotLayer[] | null {
  const out = authoredLayers(manifest, entry)
  if (!out) return null
  if (!anchored) return out
  const peak = Math.max(...out.map(peakDb))
  for (const l of out) l.gainDb -= peak
  return out
}

/** authoredLayers — an entry's layers at their authored volumes (not yet set against a peak). */
function authoredLayers(manifest: FootstepManifest, entry: FootstepEntry | undefined): ShotLayer[] | null {
  const layers = layersOf(entry)
  if (!layers) return null
  // `layersOf` drops the layers with no take; `rtpcs` is parallel to the manifest's own layers.
  const kept = (entry?.layers ?? [])
    .map((l, li) => [li, l.filter((i) => i >= 0 && i < (entry?.takes?.length ?? 0)).length] as const)
    .filter(([, n]) => n > 0)
    .map(([li]) => li)
  return layers.map((takes, i) => {
    const l: ShotLayer = {
      stems: takes.map((t) => t.stem),
      gainDb: takes[0].gainDb ?? 0,
      falloff: falloffOf(manifest, takes[0]),
      reverbDb: takes[0].reverbDb,
      maxRadius: entry?.maxRadius,
      busDb: takes[0].busDb,
      ...(takes[0].bus ? { bus: takes[0].bus } : {}),
    }
    const pos = takes[0].pos ? manifest.positionings?.[takes[0].pos] : undefined
    if (pos) l.pos = pos
    const clip = kept.length === layers.length ? clipcountOf(entry?.rtpcs?.[kept[i]]) : undefined
    if (clip) l.clipcount = clip
    return l
  })
}

/** authoredPeakDb — the loudest an entry gets at any distance at its authored volumes, null without layers. */
export function authoredPeakDb(manifest: FootstepManifest, entry: FootstepEntry | undefined): number | null {
  const layers = authoredLayers(manifest, entry)
  return layers ? Math.max(...layers.map(peakDb)) : null
}

/** peakDb — the loudest a layer gets at any distance: its volume plus its falloff's highest point. */
function peakDb(l: ShotLayer): number {
  if (!l.falloff || l.falloff.length === 0) return l.gainDb
  const top = Math.max(...l.falloff.map((p) => falloffGain(l.falloff!, p[0])))
  return top > 0 ? l.gainDb + 20 * Math.log10(top) : -Infinity
}
