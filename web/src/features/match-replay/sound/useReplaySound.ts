// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * useReplaySound — THE WIRING of the replay sound: user preference, lifecycle
 * of the Web Audio player, and the beat that makes sound what the cursor just crossed.
 *
 * There is here NEITHER sound rule (replaySound.ts: what sounds, when, and the cursor that
 * never replays anything twice) NOR playback (replayAudio.ts: context, envelope, voices) —
 * this file is only the React seam between the two, so that the canvas component does not
 * have to know Web Audio (anti-pattern "logic in the component").
 *
 * TWO STATES, NOT ONE — AND THAT IS THE LESSON OF THE FIX OF 2026-08-27. The PREFERENCE ("I want
 * sound", persisted) and the PLAYER (the AudioContext, which can only be born in a gesture)
 * are two distinct things, and a page reload necessarily desyncs them: the
 * preference comes back from local storage, the player does not. During this window the panel
 * displayed "sound enabled" while nothing could sound, and the next click — the gesture that
 * could have fixed everything — toggled the preference to "off". It therefore took TWO clicks
 * to hear anything, which looked like a failure.
 *
 * THE DESYNC IS RESOLVED AT THE FIRST GESTURE, whatever it is, and never before (item 12, 2026-09-27):
 *  - the sound button ACTIVES when nothing plays, instead of cutting (`toggle`);
 *  - "Play" and "Restart" wake the player (`wake`, via `useReplayPlayback`);
 *  - any other click or key on the page too, and a document that HAS ALREADY received a
 *    gesture (another replay without reload) opens it at display (`useAudioUnlock`).
 * Never any sound without a prior gesture: it is the list of gestures that grows.
 *
 * THREE SILENCES ARE INTENDED, and none is a bug:
 *  - OFF BY DEFAULT: nothing sounds, nothing is downloaded even, until the user
 *    has clicked. The AudioContext is born IN that click (autoplay policy: a context
 *    created outside a gesture starts suspended);
 *  - PLAYER IN PAUSE OR TAB IN BACKGROUND: the animation loop no longer beats, so
 *    `tick` is no longer called. On return, the time jump reseeds the cursor in silence
 *    (SOUND_RESYNC_JUMP_MS): what was crossed is not replayed;
 *  - FAST FORWARD: beyond SOUND_MAX_SPEED, the cursor follows without playing.
 *
 * THE END OF MATCH SOUND (lot C) DOES NOT COME FROM THE TRACK, like the intro (`introSound.ts`).
 * It has no moment on the film's clock: it is the PLAYBACK that calls it on arriving at the
 * end bound (`useReplayPlayback.onEnded`), once per arrival. It goes through the same
 * player, therefore through the same preference and the same volume — sound off, nothing; and
 * it obeys the fast-forward silence too, otherwise the panel would announce "sound cut by speed"
 * while a fanfare plays. Its takes are PRELOADED with the track: the drawing takes
 * place at the arrival at the end, and a file requested at that moment would arrive too late.
 */
import { gamemodeOfCategory, liveStatesOf, setLiveStates } from './liveStates'
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'

import type { ReplayKill } from '../model/killFeedLogic'
import { soundUrlOf } from './replayAudioMix'
import { loadSoundLayersOnce, type SoundLayer } from './layeredSound'
import { eventTailPlays, eventVoices } from './eventVoices'
import { spaceLookupOf, type SpaceLookup } from './acousticSpace'

import { persistPreference, readStoredFlag, readStoredNumber } from '../settings/replayPreferences'
import { END_MUSIC_STEMS, endMatchSoundsOf, endMatchSoundStems, type EndMatchSoundSpec } from './endMatchSound'
import type { AnnouncerVoice } from './announcerVoice'
import type { AnnouncerContext } from './useAnnouncerTrack'
import { useSoundTimeline } from './useSoundTimeline'
import { useSoundCategoryFilter } from './useSoundCategoryFilter'
import { endMatchSoundsFor, soundFamiliesFor } from './exportSoundFamilies'
import { INTRO_THEME_START_S, playIntroFrom } from './introSound'
import { COUNTDOWN_TICK_STEM } from './countdownSound'
import { ReplayAudioPlayer, SOUND_LOOKAHEAD_S, soundShapeOf } from './replayAudio'
import type { ReplayDocumentReady } from '../../../lib/replay/replayNormalize'
import { distanceChain, drawVariation, withEventGain } from './weaponSoundLogic'
import { WEAPON_SOUND_VARIATIONS } from './weaponSoundVariations'
import type { SoundCategory, SoundCategoryFilter } from './replaySound'
import { objectiveSideResolver } from './objectiveSound'
import type { FilmAllegiance } from '../../../lib/replay/filmAllegiance'
import { pickVariantStem, stemsOf, type ReplaySoundEvent } from './replaySoundVariants'
import type { SoundListener } from './soundSpatial'
import { playsOnOwnBus } from './masterBus'
import { busIndex, defaultSettings, hasStoredSettings, MUSIC_STAND_IN, VO_STAND_IN, loadMixManifestOnce, loadSettings, saveSettings, withHaloDefaults, type GameAudioSettings, type MixBus } from './gameAudioSettings'
import { currentGameAudioHaloDefaults, subscribeGameAudioHalo } from '../settings/haloSettings'
import {
  advanceSoundCursor,
  resyncSoundCursor,
  soundPlaysAtSpeed,
  type SoundCursor,
} from './replaySoundCursor'
import { useReplayEngineSound } from './useReplayEngineSound'
import { useAudioUnlock } from './useAudioUnlock'
import { useReplayAmbience, type AmbienceUrls } from './useReplayAmbience'
import type { AmbienceLayout } from './ambienceZones'
import { useReplayShieldSound } from './useReplayShieldSound'
import { ambienceAudible } from './ambienceBed'
import type { EnginePlan } from './vehicleEngineSound'
import type { ProjectileLoopTrack } from './projectileLoopMix'

/** Persisted preferences — shared pattern (replayPreferences.ts), born here. */
const SOUND_ON_KEY = 'replay-sound-on'
const SOUND_VOLUME_KEY = 'replay-sound-volume'

/** The end-of-match music stems (the rest of the conclusion is the announcer voice). */
const END_MUSIC_STEM_SET: ReadonlySet<string> = new Set(Object.values(END_MUSIC_STEMS))

/** Opening volume: present enough to be heard, low enough not to startle. */
export const SOUND_VOLUME_DEFAULT = 0.7

/** What the component receives: a state to display, commands, a beat. */
/** What the out-of-real-time export mixes: the track the page plays, as is. */
export interface ReplayExportTrack {
  timeline: readonly ReplaySoundEvent[]
  /** The END OF MATCH takes: they have no moment on the track. */
  endMatchStems: readonly string[]
  /**
   * WHICH STEMS ARE VOICE, AND WHICH ARE MUSIC — for the separated tracks of the
   * exported clip. Everything that does not appear there is a SOUND EFFECT: that is by far
   * the most common case, and the safest default (a misclassified sound stays in the full mix).
   *
   * The VOICE is not limited to the end of match: the announcer also announces the end of ROUND,
   * and that sound lives in the track, mixed with the sound effects.
   */
  families: { voice: readonly string[]; music: readonly string[] }
  /**
   * THE ENGINE PLAN OF THE VEHICLES (cf. `vehicleEngineSound.ts`): not events but
   * continuous STATES — the export places them by segments (`vehicleEngineMix.ts`), the page
   * by its dedicated player. Same plan on both sides: the clip cannot invent or miss an engine.
   */
  engines: readonly EnginePlan[]
  /** The projectiles' flight loops as the page plays them (`projectileLoopMix.ts`); absent: none. */
  projectileLoops?: ProjectileLoopTrack
  /** Instance setting of weapon variation, read at call (admin page). */
  variationPercent: number
  /**
   * Instance setting of DISTANCE (admin page). The export places the same attenuation chain +
   * low-pass as the player: without it, the clip would sound louder and brighter than the
   * page, which contradicts "the faithful track".
   */
  distancePercent: number
  /** The game's Audio settings over the mix manifest's buses, as the page applies them (absent: no manifest). */
  gameAudio?: { buses: Map<string, MixBus>; settings: GameAudioSettings }
  /** The layered stems (`layeredSound.ts`) the page plays per layer; the export expands them the same way (`eventVoices.ts`). */
  layers?: ReadonlyMap<string, readonly SoundLayer[]>
  /** The map's acoustic space lookup (`acousticSpace.ts`), for layer branches and the listener's Sound Tails pick. */
  spaceOf?: SpaceLookup | null
  /** The map's ambience layout and its files' route, once the beds loaded it (`ambienceMix.ts`). */
  ambience?: { layout: AmbienceLayout; fileUrl: (file: string) => string }
}

export interface ReplaySound {
  /** WHO LISTENS: the 3D view writes its camera there at each frame; `null` (2D view) = no sound placed. */
  listener: RefObject<SoundListener | null>
  /** The track carries at least one sound: otherwise, no command to offer. INDEPENDENT of
   * the category filter — unchecking all must not make the panel disappear. */
  available: boolean
  on: boolean
  toggle: () => void
  /**
   * To call in a TRANSPORT GESTURE (play, restart): restores its player to a replay
   * whose preference stayed "enabled" from one session to the next. No effect if the sound
   * is off or if the player is already alive.
   */
  wake: () => void
  volume: number
  setVolume: (v: number) => void
  /** The sound is enabled but muted by the playback speed (to say, not to hide). */
  mutedBySpeed: boolean
  /** The game's Audio settings (`gameAudioSettings.ts`): applied live over the mix manifest's buses. */
  gameAudio: GameAudioSettings
  setGameAudio: (s: GameAudioSettings) => void
  /** Category filter (settings drawer, phase 2): `true` = category audible. */
  categories: SoundCategoryFilter
  toggleCategory: (category: SoundCategory) => void
  /**
   * To call at each animation step with the current moment of the replay, in ms, and the frame's
   * time on the page clock (the `requestAnimationFrame` timestamp; absent = `performance.now()`):
   * the sounds scheduled ahead are placed from it, so the work done before the beat in the same
   * frame does not delay them.
   */
  tick: (ms: number, frameMs?: number) => void
  /**
   * seek — A JUMP, NOT A PLAYBACK: the cursor is PLACED at this moment without playing anything.
   *
   * WHY IT IS A SEPARATE COMMAND (lot 5.8.7). `tick` is the beat of the PLAYBACK: it
   * plays everything that falls between the previous moment and this one, and only reseeds in silence
   * beyond `SOUND_RESYNC_JUMP_MS`. Served after a TIMELINE DRAG, it therefore does one of two
   * wrong things: a burst (jump under the second) or a reseeding that depends on the amplitude
   * of the gesture. A jump has no amplitude that counts — we did not listen to what we
   * crossed, whatever its duration.
   */
  seek: (ms: number) => void
  /**
   * THE PLAYBACK JUST STOPPED OR RESTARTED. The event sounds do not need it
   * (without a beat, nothing goes out) — the VEHICLE ENGINES do: a loop in flight does
   * not turn off by itself, the pause must cut it (20 ms ramp, decision n° 6).
   */
  setTransportPlaying: (playing: boolean) => void
  /**
   * THE CONCLUSION: announcer voice + fanfare, to call ONCE when the playback reaches
   * the end bound of the match. Nothing sounds if the sound is off, if the end is not readable
   * (cf. `endMatchSoundSpec`) or if the speed exceeds SOUND_MAX_SPEED.
   */
  endMatch: () => void
  /** THE INTRO MUSIC (item 7, `introSound.ts`): at the departure from the preamble, by the
   * ordinary route — sound off or speed beyond SOUND_MAX_SPEED, silence. Never in the export. */
  intro: () => void
  /** THE PRE-GAME COUNTDOWN TICK (`countdownSound.ts`), played on the number `n` (3, 2, 1) the
   * countdown shows. Sound off, player not born yet, or tick not extracted: silence. */
  countdownTick: (n: number) => void
  /**
   * THE AUDIO TRACK TO JOIN TO A RECORDED VIDEO, or `null`.
   *
   * `null` in two cases that make only one from the user's point of view: the sound is
   * off, or the player has not been born (it is only born in the gesture that activates the sound). The
   * clip then comes out silent, and that is decision 6 of the plan — the track is wired AT THE START
   * of the recording, so activating the sound afterwards does not add it to the clip in progress. The
   * reason is not technical but of readability: a file whose sound would start
   * partway through would be mistaken for a damaged file.
   */
  recordingTrack: () => MediaStreamTrack | null
  /**
   * WHAT THE OUT-OF-REAL-TIME EXPORT MIXES (`replayAudioMix.ts`). The track is NOT rebuilt
   * there: it is the one the page plays, so the clip cannot invent a sound or
   * miss one. `endMatchStems` carries the end-of-match takes, which have no moment on
   * the track — they are placed on the end bound.
   */
  exportTrack: () => ReplayExportTrack
}

/**
 * The layer files of the stems a match plays (`stems`: the keys of `soundURLsFor`), never the whole
 * layers manifest: a layered stem is only ever looked up by a stem the timeline fires
 * (`layersRef.current.get(stem)` at playback). Preloading every layer of the install decoded about
 * 3,700 s of PCM (1.08 GB of AudioBuffers) for one Live Fire match (rc.4 census, 2026-12-08).
 */
export function layerURLsFor(layers: ReadonlyMap<string, readonly SoundLayer[]>, stems: Iterable<string>): string[] {
  const out: string[] = []
  for (const stem of stems) for (const l of layers.get(stem) ?? []) out.push(...l.urls)
  return out
}

/**
 * bareURLOf — the stem's own single file (`soundURLsFor`'s value), or nothing when the stem must not
 * be asked for it: before the layers manifest is known (`layers` null), a stem's layers are unknown,
 * and once known a stem with layers has no bare file at all (`internal/eventsounds` extracts the frag
 * and plasma blasts, the plasma fuse, the flag steal and the like as layered takes only), so its bare
 * URL would answer 404 on every match that plays it. A stem with no layers keeps its one file.
 */
export function bareURLOf(
  stem: string,
  bare: ReadonlyMap<string, string>,
  layers: ReadonlyMap<string, readonly SoundLayer[]> | null,
): string | undefined {
  if (!layers) return undefined
  if ((layers.get(stem)?.length ?? 0) > 0) return undefined
  return bare.get(stem)
}

/**
 * preloadURLsFor — what the decode window asks for `stems`: a layered stem's take files only, an
 * unlayered stem's single file (`bareURLOf`). Nothing until the layers are known (`layers` null):
 * their arrival takes the window again (`useReplaySound`'s manifest effect).
 */
export function preloadURLsFor(
  stems: Iterable<string>,
  bare: ReadonlyMap<string, string>,
  layers: ReadonlyMap<string, readonly SoundLayer[]> | null,
): string[] {
  if (!layers) return []
  const out: string[] = []
  for (const stem of stems) {
    const u = bareURLOf(stem, bare, layers)
    if (u) out.push(u)
    for (const l of layers.get(stem) ?? []) out.push(...l.urls)
  }
  return out
}

/** The URLs of the sounds EFFECTIVELY present in a track: we never preload the full
 * pack (58 files) for a match that only plays five of them. `extra` carries the stems that
 * have no moment on the clock — the end-of-match takes, whose drawing will
 * only take place at the arrival at the end. Every stem gets its bare URL here, layered or not: what
 * is actually requested goes through `bareURLOf`, which drops a layered stem's. */
function soundURLsFor(
  timeline: readonly { stem: string; variants?: readonly string[] }[],
  extra: readonly string[],
): Map<string, string> {
  const urls = new Map<string, string>()
  for (const e of timeline) {
    // ALL variants are preloaded, not only the one that will come out of the drawing: the
    // drawing takes place at playback, and a file not yet decoded there would be a silence.
    for (const stem of stemsOf(e)) {
      if (!urls.has(stem)) urls.set(stem, soundUrlOf(stem))
    }
  }
  for (const stem of extra) {
    if (!urls.has(stem)) urls.set(stem, soundUrlOf(stem))
  }
  return urls
}

/**
 * THE ROLLING WINDOW: what is decoded is the timeline's sounds from `SOUND_PREFETCH_BEHIND_S` behind
 * the cursor to `SOUND_PREFETCH_AHEAD_S` ahead of it (times the speed), plus the extras (end of
 * match, intro, countdown, engines, shields), never the whole match up front: every variant of every
 * stem of a Live Fire match was 2,968 s of float PCM, 849 MB (rc.5, theater.mjs retained,
 * 2026-12-08). Decoding is `decodeAudioData`, off the main thread; the window moves every
 * `SOUND_PREFETCH_STEP_S` of film and at a jump, so a sound is decoded well before its moment. Right
 * after a jump, a sound of the first instant may be silent (never a wait, `ReplayAudioPlayer.play`).
 */
export const SOUND_PREFETCH_AHEAD_S = 20
export const SOUND_PREFETCH_BEHIND_S = 5
export const SOUND_PREFETCH_STEP_S = 2

/** windowStems: every stem (each variant) of the events of `tl` (in time order) between `fromMs` and `toMs`. */
export function windowStems(tl: readonly { ms: number; stem: string; variants?: readonly string[] }[], fromMs: number, toMs: number): Set<string> {
  let lo = 0
  let hi = tl.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (tl[mid].ms < fromMs) lo = mid + 1
    else hi = mid
  }
  const out = new Set<string>()
  for (let i = lo; i < tl.length && tl[i].ms <= toMs; i++) for (const stem of stemsOf(tl[i])) out.add(stem)
  return out
}

/**
 * Sub-hook: the INSTANCE SETTINGS of the weapon sounds (admin page — variation RANGED and
 * distance), extracted for the same reason as the category filter: keep the main hook
 * under the readability threshold. The variation is read at the DRAWING (ref, not a
 * dependency of the beat); the distance is PLACED on the player as soon as it changes — and
 * `apply` also places it at the creation of the player, which is born after the first setting.
 */
function useInstanceSoundTuning(playerRef: { current: ReplayAudioPlayer | null }): {
  variationPercentRef: { current: number }
  /** SAME NATURE AS THE VARIATION: a REF, because the export reads it at its launch and not
   * during a render (reading a ref at render gives an arbitrary value). */
  distancePercentRef: { current: number }
  apply: (player: ReplayAudioPlayer) => void
} {
  const variationPercent = 100
  const distancePercent = 0
  const variationPercentRef = useRef(variationPercent)
  const distancePercentRef = useRef(distancePercent)
  const apply = useCallback(
    (player: ReplayAudioPlayer) => player.setDistance(distanceChain(distancePercent)),
    [distancePercent],
  )
  useEffect(() => {
    variationPercentRef.current = variationPercent
    distancePercentRef.current = distancePercent
    if (playerRef.current) apply(playerRef.current)
  }, [variationPercent, distancePercent, apply, playerRef])
  return { variationPercentRef, distancePercentRef, apply }
}

/**
 * ReplaySoundContext — the entries of `useReplaySound` that depend on the CONTEXT of the page
 * (allegiance seen from the viewpoint, end of match, language), rather than on the track itself
 * (`doc`/`kills`/`speed`, kept positional).
 *
 * Grouped into an object on 2026-09-10:
 * the hook had 7 positional parameters (threshold of the repository CLAUDE.md n°5: 5), a commented
 * exemption waiting for this lot, which touches the 8 calls of the hook — including 7 tests.
 *
 * THE THREE FIELDS ARE REQUIRED (`null`/`undefined` explicit). The allegiance carries the VIEWPOINT
 * (decision 11 of 2026-09-06: "ally" / "opposing" are said with respect to the player
 * viewed; only the end of match, `endMatch`, remains anchored on the player of the page): a
 * caller who would omit it would leave the zone ticks and the objective voice on another side
 * than that of the map, and the tests would stay green — required, the forget does not compile.
 */
export interface ReplaySoundContext extends AnnouncerContext {
  /** The match's mode category, read from the game variant it declares (the view header's
   * `mode_category`: "BTB", "Ranked", "Assassin", ...): it sets the live global_gamemode state
   * (`liveStates.gamemodeOfCategory`). Absent until the header arrives: every state NONE. */
  modeCategory?: string | null
  /** The allegiance read in the film, seen from the viewpoint (`model.allegiance`): the side
   * of the author of an objective action (`objectiveSideResolver`) and the allied side of the
   * zone sounds. Without allegiance, the actions that have two team variants stay MUTED — the
   * replay never guesses a side, same rule as the ink of the layers. */
  allegiance: FilmAllegiance
  endMatch: EndMatchSoundSpec | null
  /** The map's ambient beds for this match (`ambienceBed.ts`): the zone layout and its loop
   * files; absent or `null`, no beds. */
  ambience?: AmbienceUrls | null
}

export function useReplaySound(
  doc: ReplayDocumentReady,
  // The kills OF THE FILM, already realigned (`killsOfFeed`): the track no longer replays the realignment.
  kills: readonly ReplayKill[],
  speed: number,
  context: ReplaySoundContext,
): ReplaySound {
  const { allegiance, locale } = context
  const listener = useRef<SoundListener | null>(null)
  const sideOfXuid = useMemo(() => objectiveSideResolver(allegiance), [allegiance])
  // The allied side AS A NUMBER: the zone state sounds join on the owner of a zone,
  // not on the xuid of a player. Same film allegiance as the resolver above.
  const allyTeam = allegiance.allyTeam
  const [on, setOn] = useState(() => readStoredFlag(SOUND_ON_KEY, false))
  const [volume, setVolumeState] = useState(() =>
    readStoredNumber(SOUND_VOLUME_KEY, SOUND_VOLUME_DEFAULT, (v) => v > 0 && v <= 1),
  )
  const { categories, toggleCategory } = useSoundCategoryFilter()
  const playerRef = useRef<ReplayAudioPlayer | null>(null)
  const tuning = useInstanceSoundTuning(playerRef)
  // THE VEHICLE ENGINES (dedicated sub-hook, same size reason as the other two):
  // continuous states, not events — they go neither through the track nor through the cursor.
  const engine = useReplayEngineSound(doc, on, context.followed ?? null)
  // THE MAP'S AMBIENT BEDS (`ambienceBed.ts`): the zone loop under the replay, same gating as the engines.
  const ambienceUrls = context.ambience
  const ambience = useReplayAmbience(ambienceUrls)
  // THE FOLLOWED SPARTAN'S SHIELD ALARMS (`shieldSound.ts`): loops and one-shots of his own bar.
  const shields = useReplayShieldSound(doc, context.followed)

  // Track PLAYED, categories cut removed AT THE CONSTRUCTION (never downstream, in the
  // player); AVAILABILITY OF THE PANEL independent of this filter (hasSoundEvents above).
  const voiceRef = useRef<AnnouncerVoice | undefined>(undefined)
  const { timeline, announcer, introTheme } = useSoundTimeline(doc, kills, { categories, sideOfXuid, allyTeam, announcer: context, on, ambience: ambience.layout })
  voiceRef.current = announcer?.voice
  const introThemeRef = useRef(introTheme)
  introThemeRef.current = introTheme
  // The END-OF-MATCH VOICE is the announcer's too: cutting the category keeps the fanfare alone.
  const endMatch = useMemo(
    () => (context.endMatch && !categories.announcer ? { ...context.endMatch, voiced: false as const } : context.endMatch),
    [context.endMatch, categories.announcer],
  )
  // The ENGINES count in the availability: a match without sound event but with a
  // occupied vehicle does have something to make hear, therefore a button to offer.

  // The takes of the END enter the preload with the track: the drawing only takes place
  // at the arrival at the end, and a file requested at that moment would sound after the silence.
  // The stems with no moment on the clock: always decoded (`SOUND_PREFETCH_AHEAD_S`'s window is the timeline's).
  const extraStems = useMemo(
    () => [...endMatchSoundStems(endMatch), ...(introTheme ? [introTheme] : []), COUNTDOWN_TICK_STEM, ...engine.stems, ...shields.stems],
    [endMatch, introTheme, engine.stems, shields.stems],
  )
  const urls = useMemo(() => soundURLsFor(timeline, extraStems), [timeline, extraStems])
  const extraStemsRef = useRef(extraStems)
  extraStemsRef.current = extraStems
  // The window's own decoded URLs (only these are ever evicted) and the film moment it was taken at.
  const windowedRef = useRef<Set<string>>(new Set())
  const prefetchAtRef = useRef(Number.NEGATIVE_INFINITY)

  const cursorRef = useRef<SoundCursor>({ ms: 0, idx: 0 })
  // The next beat PLACES the cursor without playing anything. True at activation and at any
  // change of track: without that, activating the sound at 500 ms would send out all at once
  // everything that precedes (the gap to the cursor, stayed at 0, would pass for continuous playback).
  const resyncRef = useRef(true)
  // Is the playback running? Presumed true until the page says otherwise
  // (`setTransportPlaying`, published at each play/pause change, including at mount).
  const playingRef = useRef(true)
  // Read by the beat without being dependencies of it: cutting the sound or changing the speed
  // must not recreate the animation loop of the canvas.
  const onRef = useRef(on)
  // The LEVEL set, read by the gestures that open the player: making it a dependency of
  // their callbacks would recreate them at each step of the volume cursor. It is written in
  // `setVolume`, its only entry point.
  const volumeRef = useRef(volume)
  const speedRef = useRef(speed)
  const timelineRef = useRef(timeline)
  const urlsRef = useRef(urls)
  // The end playback follows the same rule: `onEnded` must remain STABLE, otherwise the
  // animation loop would be recreated the day the match header arrives.
  const endMatchRef = useRef(endMatch)
  // LAYERED STEMS (`layeredSound.ts`): a stem absent here, or with no layers, plays its ordinary
  // single file, exactly as before this existed. Read once, independent of the track — the set of
  // layered stems is fixed by the install's own extraction, not by what a match happens to play.
  const layersRef = useRef<Map<string, SoundLayer[]>>(new Map())
  // Whether `layersRef` holds the manifest's answer yet (`loadSoundLayersOnce` always resolves, to an
  // empty map when the manifest is missing). Until then no stem's single file is requested, by the
  // window or by playback (`bareURLOf`): a layered stem has none, and which stems are layered is unknown.
  // The track waits for it too (`tick` consumes no event before), so nothing due meanwhile is lost.
  const layersKnownRef = useRef(false)
  // `prefetchWindow`, declared below: the layers' arrival takes the window again with them.
  const prefetchWindowRef = useRef<(ms: number) => void>(() => {})
  // The acoustic space of a layered sound's place (`acousticSpace.ts`), from the beds' zones once
  // loaded: a grenade blast plays its switch branch of the detonation's zone only.
  const spaceRef = useRef<SpaceLookup | null>(null)
  useEffect(() => {
    spaceRef.current = ambience.layout ? spaceLookupOf(ambience.layout) : null
  }, [ambience.layout])
  useEffect(() => {
    // Nothing fetched before the click, same rule as every other manifest read here
    // (`useFootstepTrack`, `useReloadTrack`, `useVehicleGunTrack`): the sound preference is read
    // from storage, but the layers manifest (`events.json`) is only requested once the player exists.
    if (!on) return
    let live = true
    void loadSoundLayersOnce().then((m) => {
      if (!live) return
      layersRef.current = m
      layersKnownRef.current = true
      // Already-opened player: preload the layer files of the stems this match plays now, so the
      // first occurrence of a layered gesture does not miss its layers while they decode
      // (`ReplayAudioPlayer.preload`, itself idempotent per URL).
      if (playerRef.current) prefetchWindowRef.current(cursorRef.current.ms)
    })
    return () => {
      live = false
    }
  }, [on])

  // THE GAME'S AUDIO SETTINGS: persisted like the other sound preferences, applied over the mix
  // manifest (`mix.json`), which is fetched with the other manifests once the sound is on.
  //
  // THE PLAYER'S OWN HALO SETTINGS set these sliders' default too (`haloSettings.ts`,
  // `currentGameAudioHaloDefaults`), same as the other Halo-derived settings: only while nothing is
  // stored (`hasStoredSettings`) — a stored value, from the drawer, always wins and persists. With
  // no Halo files (or a fetch that has not resolved yet), the bank's own defaults stand, same as
  // before this existed.
  const [gameAudio, setGameAudioState] = useState<GameAudioSettings>(() =>
    hasStoredSettings() ? loadSettings(defaultSettings()) : withHaloDefaults(defaultSettings(), currentGameAudioHaloDefaults()),
  )
  const gameAudioRef = useRef(gameAudio)
  const mixRef = useRef<Map<string, MixBus> | null>(null)
  const applyGameAudio = useCallback(() => {
    if (mixRef.current) playerRef.current?.setGameAudio(mixRef.current, gameAudioRef.current)
  }, [])
  // THE LIVE WWISE STATES (`liveStates.ts`): global_gamemode from the match's mode, re-applied to the
  // bus chains when it changes; NONE again when the match closes.
  const modeCategory = context.modeCategory
  useEffect(() => {
    setLiveStates(liveStatesOf({ gamemode: gamemodeOfCategory(modeCategory) }))
    applyGameAudio()
    return () => setLiveStates(new Map())
  }, [modeCategory, applyGameAudio])
  // Fetched in the sound click (`openPlayer`), with the player: nothing before it.
  const loadMix = useCallback(() => {
    if (mixRef.current) return
    void loadMixManifestOnce().then((m) => {
      if (!m || mixRef.current) return
      mixRef.current = busIndex(m)
      if (!hasStoredSettings()) {
        gameAudioRef.current = withHaloDefaults(defaultSettings(m), currentGameAudioHaloDefaults())
        setGameAudioState(gameAudioRef.current)
      }
      applyGameAudio()
    })
  }, [applyGameAudio])
  // The Halo settings fetch (`main.tsx`) may still be in flight when the state above is built: when
  // it resolves after mount, and nothing is stored yet, fold its values into the current settings.
  useEffect(() => {
    return subscribeGameAudioHalo((halo) => {
      if (hasStoredSettings()) return
      gameAudioRef.current = withHaloDefaults(gameAudioRef.current, halo)
      setGameAudioState(gameAudioRef.current)
      applyGameAudio()
    })
  }, [applyGameAudio])
  const setGameAudio = useCallback((s: GameAudioSettings) => {
    gameAudioRef.current = s
    setGameAudioState(s)
    saveSettings(s)
    applyGameAudio()
  }, [applyGameAudio])

  useEffect(() => { onRef.current = on }, [on])
  useEffect(() => { speedRef.current = speed }, [speed])
  useEffect(() => { endMatchRef.current = endMatch }, [endMatch])
  /**
   * prefetchWindow decodes the extras and the timeline's sounds around film moment `ms`
   * (`SOUND_PREFETCH_AHEAD_S`), and forgets the window's earlier sounds no longer in it.
   */
  const prefetchWindow = useCallback((ms: number) => {
    const player = playerRef.current
    // Before the layers manifest answers, nothing: which stems have a single file is not known yet,
    // and the manifest's arrival takes the window again (the effect above).
    if (!player || !layersKnownRef.current) return
    prefetchAtRef.current = ms
    const layers = layersRef.current
    const keep = new Set(preloadURLsFor(extraStemsRef.current, urlsRef.current, layers))
    const aheadMs = SOUND_PREFETCH_AHEAD_S * 1000 * Math.max(1, speedRef.current)
    const stems = windowStems(timelineRef.current, ms - SOUND_PREFETCH_BEHIND_S * 1000, ms + aheadMs)
    const want = new Set(preloadURLsFor(stems, urlsRef.current, layers))
    player.preload(keep)
    player.preload(want)
    player.evict([...windowedRef.current].filter((u) => !want.has(u) && !keep.has(u)))
    windowedRef.current = want
  }, [])
  prefetchWindowRef.current = prefetchWindow

  useEffect(() => {
    timelineRef.current = timeline
    urlsRef.current = urls
    resyncRef.current = true
    // A match that changes while the sound is running: the window is taken again on the new track.
    if (onRef.current) prefetchWindow(cursorRef.current.ms)
  }, [timeline, urls, prefetchWindow])

  // The player dies WITH the component: an AudioContext left open survives the page.
  useEffect(() => () => {
    playerRef.current?.dispose()
    playerRef.current = null
  }, [])

  /**
   * openPlayer — THE PLAYER COMES TO LIFE. TO CALL ONLY IN A USER GESTURE: it is the
   * only window where an AudioContext starts in operation (autoplay policy).
   *
   * It reads the volume in a REF and not in the state: this function is called by
   * stable callbacks (button toggle, transport gestures), and making it a dependency of
   * the volume would recreate them at each movement of the cursor.
   */
  const openPlayer = useCallback(() => {
    const level = volumeRef.current
    let player = playerRef.current
    if (!player) {
      player = new ReplayAudioPlayer(level)
      playerRef.current = player
      tuning.apply(player)
    }
    engine.attach(player)
    ambience.attach(player)
    shields.attach(player)
    player.resume()
    player.setVolume(level)
    applyGameAudio()
    prefetchWindow(cursorRef.current.ms)
    loadMix()
    resyncRef.current = true
  }, [tuning, engine.attach, ambience.attach, shields.attach, applyGameAudio, loadMix, prefetchWindow])

  /**
   * wake — WHAT A TRANSPORT GESTURE DOES WHEN THE PREFERENCE IS ALREADY AT "ENABLED".
   *
   * Nothing at all in the nominal case: the player already exists, or the sound is off. It only
   * serves the situation described above — preference restored to `true` by the local storage,
   * no player, therefore no sound. The first "Play" or "Restart" is a user gesture; it
   * therefore counts for the autoplay policy, and it restores to the replay the sound that
   * the user never cut.
   */
  const wake = useCallback(() => {
    if (!onRef.current || playerRef.current) return
    openPlayer()
  }, [openPlayer])
  useAudioUnlock(on, wake)

  const toggle = useCallback(() => {
    // NOTHING TO COMMAND, NOTHING MOVES (fix of 2026-08-28, review R1). The sound button does
    // not render when the match has no sound — but the KEYBOARD SHORTCUT, it, has no
    // render to respect: "M" on such a match toggled the preference, PERSISTED
    // it (`SOUND_ON_KEY`) and opened a player, without a single pixel changing on screen. The
    // next replay would then start in the opposite state of the one we thought we left.
    // The guard lives HERE, at the owner of the state, and not in the keyboard: it is the only
    // place that makes it true for ALL callers, present and to come.

    // THE FIRST CLICK AFTER A RELOAD ACTIVES, IT DOES NOT CUT (fix of 2026-08-27).
    // The preference is "enabled" but no player exists: the displayed state and the real
    // state contradict each other, and toggling the preference to "off" would make the user
    // pay for an inconsistency he did not author — it would take TWO clicks to hear something.
    // This click reconciles the two: the sound starts playing, the preference does not move.
    if (onRef.current && !playerRef.current) {
      openPlayer()
      return
    }
    const next = !onRef.current
    onRef.current = next
    persistPreference(SOUND_ON_KEY, String(next))
    // IN THE GESTURE, always. IMMEDIATE CUT in the other direction (master ramp): what
    // is in flight is turned off with it, rather than lingering a second after the click.
    if (next) openPlayer()
    else {
      playerRef.current?.setVolume(0)
      // The master ramp turns off what is IN FLIGHT; an engine loop, by contrast, would
      // keep turning in silence and restart at the next volume setting — we cut it. The
      // held bursts too.
      engine.stop()
      ambience.setAudible(false)
      shields.stop()
      playerRef.current?.stopHeld()
      playerRef.current?.cancelPending()
    }
    setOn(next)
  }, [openPlayer, engine.stop, ambience.setAudible, shields.stop])

  const setVolume = useCallback((v: number) => {
    const clamped = Math.min(Math.max(v, 0), 1)
    volumeRef.current = clamped
    setVolumeState(clamped)
    persistPreference(SOUND_VOLUME_KEY, String(clamped))
    if (onRef.current) playerRef.current?.setVolume(clamped)
  }, [])

  // The recording track is read on the REFS (`onRef`, `playerRef`) and not on the state:
  // it is requested at the moment of a click on "Record", never during a render, and
  // this function must remain stable so as not to recreate the capture object at each sound.
  const recordingTrack = useCallback((): MediaStreamTrack | null => {
    if (!onRef.current) return null
    return playerRef.current?.recordingTrack() ?? null
  }, [])

  const tick = useCallback((ms: number, frameMs: number = performance.now()) => {
    const tl = timelineRef.current
    const player = playerRef.current
    // The bed plays while the replay plays, sound on, at a speed that keeps sound (`ambienceAudible`);
    // the listener comes from the camera (3D view) or is absent (2D view: the fallback loop).
    ambience.setListener(listener.current)
    ambience.setAudible(ambienceAudible({ on: onRef.current && !!player, playing: playingRef.current, speedKeepsSound: soundPlaysAtSpeed(speedRef.current) }))
    // The cursor ALWAYS follows the playback, even muted: on returning to 1x, we restart
    // from the current moment and not from a crossed past.
    if (!onRef.current || !player || !soundPlaysAtSpeed(speedRef.current)) {
      cursorRef.current = resyncSoundCursor(tl, ms)
      // The ENGINES stay silent with the rest: beyond SOUND_MAX_SPEED, the panel says
      // "sound cut by speed", and an engine that would continue would make it lie. The
      // held bursts too (schema 71).
      engine.stop()
      shields.stop()
      player?.stopHeld()
      player?.cancelPending()
      return
    }
    // The engines follow the moment BEFORE the drawing of the events: a jump is reconciled
    // in silence by the engine player itself (resuming directly on the loop).
    // THE ENGINES ONLY FOLLOW THE PLAYBACK. A jump (timeline drag, frame step, jump
    // to a landmark) also beats at the stop: reconciling the engines there would start loops
    // that nothing would turn off (the pause already happened), a vehicle idling on a fixed frame.
    if (playingRef.current) engine.sync(ms, listener.current)
    else engine.stop()
    // The shield loops sound while the replay PLAYS (a frame step is a jump: no beep on a still
    // image); a reseeding step continues nothing, so it fires no break or recharge.
    if (playingRef.current) shields.sync(ms, !resyncRef.current)
    else shields.stop()
    // The decode window follows the cursor (`SOUND_PREFETCH_AHEAD_S`): every few seconds of film, and at a jump.
    if (resyncRef.current || Math.abs(ms - prefetchAtRef.current) >= SOUND_PREFETCH_STEP_S * 1000) prefetchWindow(ms)
    if (resyncRef.current) {
      resyncRef.current = false
      cursorRef.current = resyncSoundCursor(tl, ms)
      // A JUMP turns off the held burst, and drops what was scheduled ahead: both belonged to the
      // moment left (and, at a track change, to the track left).
      player.stopHeld()
      player.cancelPending()
      return
    }
    // BEFORE THE LAYERS MANIFEST ANSWERS, THE TRACK WAITS: no event is consumed, the cursor stays put.
    // Which stems are layered is unknown, so no event can be voiced yet (`bareURLOf`), and one read
    // now would be lost for good. Once it answers, the next beat reads them by the cursor's own rule
    // (`advanceSoundCursor`): within `SOUND_RESYNC_JUMP_MS` they go out late (at "now"), past it the
    // cursor reseeds in silence, as after any jump. `loadSoundLayersOnce` always resolves (to an
    // empty map when the manifest is missing), so the track never waits for good.
    if (!layersKnownRef.current) return
    // PLAYING, THE TRACK IS SCHEDULED AHEAD (`SOUND_LOOKAHEAD_S`) on the audio clock: each sound
    // starts at its own moment, not at the beat that reads it — a long frame no longer delays the
    // sounds it holds, nor piles them on one instant. A frame step (stopped) plays what it crosses, now.
    const speed = speedRef.current
    const aheadMs = playingRef.current ? SOUND_LOOKAHEAD_S * 1000 * speed : 0
    const { cursor, fire, jumped } = advanceSoundCursor(tl, cursorRef.current, ms, aheadMs)
    cursorRef.current = cursor
    if (jumped) player.cancelPending()
    // Voices with their own filters over distance (event sound layers) follow the listener.
    player.retuneFilters?.(listener.current)
    for (const e of fire) {
      // A shot's Sound Tails take plays only for the LISTENER's acoustic space at its start
      // (`gameShotSound.ts`'s pushStaiTails; the engine indexes the stai by listener 0).
      const scene = { listener: listener.current, spaceOf: spaceRef.current, layers: layersRef.current }
      if (!eventTailPlays(e, scene)) continue
      // THE VARIANT DRAWING TAKES PLACE HERE, not at the construction of the track: a track is
      // built once for the whole match, drawing there would make replay the same file at each
      // occurrence of the gesture — exactly what the variant avoids (`replaySoundVariants.ts`).
      const stem = pickVariantStem(e)
      const layers = layersRef.current.get(stem)
      // The single file only for a stem known to have no layers (`bareURLOf`): a layered stem's every
      // voice carries its own take URL. The manifest is known here (the guard above).
      const url = bareURLOf(stem, urlsRef.current, layersRef.current)
      if (!layers && !url) continue
      const shape = soundShapeOf(e)
      // At the stop (no frame, jump to a landmark), a short sound lands with the frame, but
      // a held burst (up to ten seconds) would pull on a frame that no longer moves.
      if (!playingRef.current && shape?.holdS !== undefined) continue
      // ITS MOMENT on the page clock, while the playback runs: the beat's frame time plus the
      // event's distance from it, at the playback speed (already past, the first beat after a
      // jump: now). A frame step at the stop has no such clock: it plays what it crosses now.
      const when = playingRef.current ? player.timeAt(frameMs + (e.ms - ms) / speed) : undefined
      // AN ANNOUNCER VOICE passes out of ceiling, without variation (rule `soundOccupiesVoice`), and
      // the pause turns it off like any sound in flight (rule `soundSurvivesPause`): two distinct questions.
      if (e.announcer) {
        if (url) player.playAnnouncer(url, when, voiceRef.current?.busOf?.(e.stem)) // its line's bus (announcer.json 7): the Dialog slider
        continue
      }
      // The variation drawing only concerns WEAPONS: the table is keyed by weapon
      // stem, any other stem plays as is (drawVariation returns the exact neutral). The SHAPE
      // (held sound or cut shot of a continuous fire burst, schema 71) travels with the event.
      const draw = withEventGain(drawVariation(WEAPON_SOUND_VARIATIONS[e.weapon ?? stem], tuning.variationPercentRef.current), e)
      // THE EVENT'S VOICES (`eventVoices.ts`, shared with the film export): a LAYERED STEM
      // (`layeredSound.ts`) is one voice per layer at base-when plus its own start offset, its own
      // falloff, take gain, bus, send and filters; a plain stem is its one file.
      for (const v of eventVoices(e, stem, draw, scene)) {
        player.play(
          v.url ?? (url as string),
          v.draw,
          shape,
          v.place,
          { when: when !== undefined ? when + v.offsetMs / 1000 / speed : undefined, footstep: e.footstep === true, reverbDb: v.reverbDb, own: playsOnOwnBus(e), bus: v.bus, filters: v.filters, pos: v.pos },
        )
      }
    }
  }, [tuning.variationPercentRef, engine.stop, engine.sync, ambience.setAudible, shields.stop, shields.sync, prefetchWindow])

  /**
   * seek — THE PATH OF THE JUMPS: it raises the reseeding flag then beats once.
   *
   * IT REUSES THE SAME FLAG AS THE ACTIVATION AND THE TRACK CHANGE (`resyncRef`), and
   * that is what makes it safe: this path "places the cursor without playing anything" exists since
   * the first day and it is already the only one that also knows how to reconcile the ENGINES (`engine.sync`
   * passes before the guard). A second writing of the cursor, here, would have forgotten the engines.
   */
  const seek = useCallback(
    (ms: number) => {
      resyncRef.current = true
      tick(ms)
    },
    [tick],
  )

  // THE CONCLUSION. It does NOT pass through the cursor: it has no moment on the track, and
  // the cursor exists to not replay what we crossed — a question that makes no sense
  // for an event that only arrives at the end. The caller guarantees uniqueness (the
  // playback reaches its bound only once per passage, cf. `useReplayPlayback`).
  //
  // NO RANGED VARIATION HERE: these ranges are those of the game engine for the WEAPONS
  // (weaponSoundVariations.ts). An announcer line and a fanfare play as they are.
  const playEndMatch = useCallback(() => {
    const spec = endMatchRef.current
    const player = playerRef.current
    if (!spec || !onRef.current || !player || !soundPlaysAtSpeed(speedRef.current)) return
    for (const stem of endMatchSoundsOf(spec)) {
      const url = urlsRef.current.get(stem)
      // The end-of-match music on the Music slider, its voice on the Dialog slider (INFERRED stand-ins,
      // `gameAudioSettings.MUSIC_STAND_IN`/`VO_STAND_IN`: neither has a node chain in the data).
      const bus = END_MUSIC_STEM_SET.has(stem) ? MUSIC_STAND_IN : VO_STAND_IN
      if (url) player.playConclusion(url, bus) // out of voice ceiling (item 11, `soundOccupiesVoice`)
    }
  }, [])

  // THE INTRO: ordinary route, aligned on the kickoff even decoded late (`introSound.ts`). The
  // multiplayer theme only, from the install (`FootstepManifest.intro`): an install without it
  // is silent, no fallback to a shipped excerpt any more.
  const playIntro = useCallback(() => {
    const theme = introThemeRef.current ? urlsRef.current.get(introThemeRef.current) : undefined
    const [player, speed] = [playerRef.current, speedRef.current]
    if (!theme || !player || !onRef.current || !soundPlaysAtSpeed(speed)) return
    void playIntroFrom(player, [{ url: theme, startS: INTRO_THEME_START_S }], speed)
  }, [])

  // THE COUNTDOWN TICK: the same beep on each number (no per-number take exists in the game).
  const countdownTick = useCallback((n: number) => {
    void n
    const [url, player] = [urlsRef.current.get(COUNTDOWN_TICK_STEM), playerRef.current]
    if (url && player && onRef.current) player.playConclusion(url)
  }, [])

  // THE TRACK FOR THE EXPORT IS READ AT THE CALL, NEVER AT THE RENDER — same pattern as
  // `recordingTrack` just above, and for the same reason: `variationPercentRef` is a
  // REF (instance setting of the admin page). Reading it during the render would give an arbitrary
  // value and break the memoization, which the React compiler lint signals.
  const exportTrack = useCallback(
    (): ReplayExportTrack => ({
      timeline: timelineRef.current,
      // `endMatchSounds` and NOT `endMatchSoundStems`: the second is the list of
      // PRELOAD (all possible takes), the first what ACTUALLY PLAYS — one
      // drawn voice, plus the music. Confusing them made play the two takes at once.
      // The drawing is SEEDED so that two exports of the same match sound the same (decision D7).
      endMatchStems: endMatchSoundsFor(endMatchRef.current),
      families: soundFamiliesFor(endMatchRef.current, locale, announcer?.voice),
      engines: engine.plansForExport(),
      projectileLoops: engine.loopsForExport(),
      variationPercent: tuning.variationPercentRef.current,
      distancePercent: tuning.distancePercentRef.current,
      ...(mixRef.current ? { gameAudio: { buses: mixRef.current, settings: gameAudioRef.current } } : {}),
      layers: layersRef.current,
      spaceOf: spaceRef.current,
      // The map's ambience as the beds play it (`ambienceMix.ts`): its layout once loaded, and its files' route.
      ...(ambience.layout && ambienceUrls ? { ambience: { layout: ambience.layout, fileUrl: ambienceUrls.fileUrl } } : {}),
    }),
    [tuning, engine.plansForExport, engine.loopsForExport, locale, announcer, ambience.layout, ambienceUrls],
  )

  // THE PAUSE CUTS THE ENGINES (20 ms ramp): without a beat, a loop in flight
  // would never turn off. The resume has nothing to do — the next `tick` reseeds everything.
  const setTransportPlaying = useCallback(
    (playing: boolean) => {
      playingRef.current = playing
      if (playing) return
      engine.stop()
      ambience.setAudible(false)
      shields.stop()
      // EVERYTHING that is in flight is turned off with it: held bursts, explosions, lines — a stopped frame
      // no longer pulls and no longer resonates (the match conclusion, by contrast, is spared).
      playerRef.current?.stopAll()
      // What was SCHEDULED AHEAD of the stopped frame was dropped with it: the cursor steps back to
      // the frame, so the resume schedules those sounds again instead of skipping them.
      const c = cursorRef.current
      cursorRef.current = resyncSoundCursor(timelineRef.current, c.at ?? c.ms)
    },
    [engine.stop, ambience.setAudible, shields.stop],
  )

  return {
    available: true,
    on,
    toggle,
    wake,
    volume,
    setVolume,
    mutedBySpeed: on && !soundPlaysAtSpeed(speed),
    gameAudio,
    setGameAudio,
    categories,
    toggleCategory,
    tick,
    seek,
    setTransportPlaying,
    endMatch: playEndMatch,
    intro: playIntro,
    countdownTick,
    recordingTrack,
    exportTrack,
    listener,
  }
}
