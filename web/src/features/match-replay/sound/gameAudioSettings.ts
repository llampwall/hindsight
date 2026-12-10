// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// The game's Audio settings and what they do to a sound, from the mix manifest (mix.json,
// internal/audiomix): every setting is a global Wwise game parameter (the seven volume sliders send
// slider / 10; Dynamic Range sends 1 for Compressed Mode, 0 for Dynamic Mode), bound as RTPC curves
// on the game's buses. A sound's gain is the product, over its bus chain (its output bus up to the
// master), of what every binding on each bus gives. Dynamic Range also drives the master buses'
// BypassFX1: Dynamic Mode bypasses the master compressor, Compressed Mode runs it.
// Menu music has nothing to drive in a replay and is left out.

import { serverUrl } from '@/lib/api/client'
import { liveStateDb, type MixState } from './liveStates';
import { dbCurveGain, evalWwiseCurve, type WwiseCurvePoint } from './wwiseMath';

export interface MixBinding {
  param: string;
  paramId: string;
  property: string;
  propertyId: number;
  scaling: number;
  accum: number;
  points: [number, number, number][];
}

export interface MixBus {
  id: string;
  parent?: string;
  volumeDb: number;
  isMaster?: boolean;
  aux?: boolean;
  fx?: { index: number; id: string }[];
  rtpcs?: MixBinding[];
  /** Its state offsets (mix.json 3); the live ones apply (`liveStates.ts`). */
  states?: MixState[];
}

export interface MixParam {
  name: string;
  id: string;
  setting: string;
  default: number;
  hasDefault: boolean;
}

export interface MixManifest {
  version: number;
  params: MixParam[];
  buses: MixBus[];
}

/** The settings with the game's names: sliders 0..10, Dynamic Range 0 (Dynamic) or 1 (Compressed). */
export interface GameAudioSettings {
  master: number;
  music: number;
  dialog: number;
  sfx: number;
  hitDetection: number;
  ambience: number;
  dynamicRange: 0 | 1;
}

/** Each slider's game parameter. */
export const SLIDER_PARAMS: Record<Exclude<keyof GameAudioSettings, 'dynamicRange'>, string> = {
  master: 'audiooptions_master_volume',
  music: 'audiooptions_music_volume',
  dialog: 'audiooptions_vo_volume',
  sfx: 'audiooptions_sfx_volume',
  hitDetection: 'audiooptions_hitdetection_volume',
  ambience: 'audiooptions_ambience_volume',
};

/** The init bank's defaults (every volume 1.0 = slider 10, dynamic_range 0 = Dynamic Mode); read
 * from the manifest's params when it has them. */
export function defaultSettings(m?: MixManifest): GameAudioSettings {
  const def = (name: string, fallback: number) => {
    const p = m?.params.find((x) => x.name === name);
    return p?.hasDefault ? p.default : fallback;
  };
  const s: GameAudioSettings = { master: 10, music: 10, dialog: 10, sfx: 10, hitDetection: 10, ambience: 10, dynamicRange: 0 };
  for (const k of Object.keys(SLIDER_PARAMS) as (keyof typeof SLIDER_PARAMS)[]) {
    s[k] = Math.round(def(SLIDER_PARAMS[k], 1) * 10);
  }
  s.dynamicRange = def('dynamic_range', 0) !== 0 ? 1 : 0;
  return s;
}

/** The game parameter values the settings send (the exe's handlers). */
export function paramValues(s: GameAudioSettings): Record<string, number> {
  const out: Record<string, number> = { dynamic_range: s.dynamicRange !== 0 ? 1 : 0 };
  for (const k of Object.keys(SLIDER_PARAMS) as (keyof typeof SLIDER_PARAMS)[]) {
    out[SLIDER_PARAMS[k]] = Math.min(10, Math.max(0, s[k])) / 10;
  }
  return out;
}

/** Evaluates an RTPC curve at x in the stored domain: the one Wwise evaluator (`evalWwiseCurve`,
 * every segment shape as the exe applies it; the end values hold outside the points). */
export function evalCurve(points: readonly WwiseCurvePoint[], x: number): number {
  return evalWwiseCurve(points, x);
}

/** Indexes a manifest's buses by id. */
export function busIndex(m: MixManifest): Map<string, MixBus> {
  return new Map(m.buses.map((b) => [b.id, b]));
}

const VOLUME_PROPS = new Set([0, 5]); // AkRTPC Volume, BusVolume

/** The linear gain the settings give one bus: the product of its volume bindings (scaling 2:
 * `dbCurveGain`, the exe's reading: 1 + y below 0, 1 / (1 - y) from 0 up, so the +0.1087 trims are
 * +1.000 dB). */
export function busGain(bus: MixBus, values: Record<string, number>): number {
  let g = 1;
  for (const r of bus.rtpcs ?? []) {
    if (!VOLUME_PROPS.has(r.propertyId) || !(r.param in values)) continue;
    const y = evalCurve(r.points, values[r.param]);
    g *= r.scaling === 2 ? dbCurveGain(y) : Math.pow(10, y / 20);
  }
  // The bus's live states (`liveStates.ts`: the one live table, NONE for every group until set).
  const stateDb = liveStateDb(bus.states);
  return stateDb === 0 ? g : g * Math.pow(10, stateDb / 20);
}

/** The world master bus a sound without a bus id plays under. */
export const WORLD_MASTER = '44148a3c';
/** The bus whose sfx fader a sound without a bus id gets (the reverb group: sfx-bound, under the
 * world master, no trims). INFERRED stand-in for families that do not export a bus id yet. */
export const SFX_STAND_IN = '14ba04a5';

/** The settings' gain on a sound whose output bus is busId: the product over its chain up to the
 * master. A sound with no bus id (or one the manifest lacks) is treated as on the sfx chain under
 * the world master with no trims (INFERRED). */
export function chainGain(buses: Map<string, MixBus>, busId: string | undefined, s: GameAudioSettings): number {
  const values = paramValues(s);
  let id: string | undefined = busId && buses.has(busId) ? busId : SFX_STAND_IN;
  if (!buses.has(id)) {
    // No manifest: the sfx and master sliders alone.
    return (values[SLIDER_PARAMS.sfx] ?? 1) * (values[SLIDER_PARAMS.master] ?? 1);
  }
  let g = 1;
  const seen = new Set<string>();
  while (id && !seen.has(id)) {
    seen.add(id);
    const b = buses.get(id);
    if (!b) break;
    g *= busGain(b, values);
    id = b.parent;
  }
  return g;
}

/**
 * Stand-ins for families whose output bus the data does not give the viewer (INFERRED, an explicit
 * rule, never a picked bus id): a chain carrying exactly one slider's fader under the world master.
 * `VO_STAND_IN`: the end-of-match voice (its extraction matches a line by duration, no event, no
 * node chain). `MUSIC_STAND_IN`: the intro theme and the end-of-match music (read from tags, no
 * Wwise node chain), on the Music slider the game binds to its music buses (452327dc, b412d3cb,
 * d183005c).
 */
export const VO_STAND_IN = '@vo';
export const MUSIC_STAND_IN = '@music';
const SLIDER_STAND_INS: Record<string, string> = {
  [VO_STAND_IN]: SLIDER_PARAMS.dialog,
  [MUSIC_STAND_IN]: SLIDER_PARAMS.music,
};

/** The chain gain below the master bus: every bus of the chain but the master, whose own fader the
 * live graph and the export apply after its compressor (a bus volume is post-effect). */
export function chainGainBelowMaster(buses: Map<string, MixBus>, busId: string | undefined, s: GameAudioSettings): number {
  const values = paramValues(s);
  const standIn = busId ? SLIDER_STAND_INS[busId] : undefined;
  if (standIn) return values[standIn] ?? 1;
  let id: string | undefined = busId && buses.has(busId) ? busId : SFX_STAND_IN;
  if (!buses.has(id)) return values[SLIDER_PARAMS.sfx] ?? 1;
  let g = 1;
  const seen = new Set<string>();
  while (id && !seen.has(id)) {
    seen.add(id);
    const b = buses.get(id);
    if (!b || b.isMaster || !b.parent) break;
    g *= busGain(b, values);
    id = b.parent;
  }
  return g;
}

/** A master bus's own fader (the master slider), 1 when the manifest lacks the bus. */
export function masterGain(buses: Map<string, MixBus>, masterId: string, s: GameAudioSettings): number {
  const b = buses.get(masterId);
  return b ? busGain(b, paramValues(s)) : (paramValues(s)[SLIDER_PARAMS.master] ?? 1);
}

/** The export's master buses, [world, own]: whether each compressor runs and its fader after it,
 * the same values the live graph sets (`ReplayAudioPlayer.setGameAudio`). */
export function gameMasters(buses: Map<string, MixBus>, s: GameAudioSettings): { compress: boolean; gain: number }[] {
  return [WORLD_MASTER, OWN_MASTER].map((id) => ({ compress: compressorRuns(buses.get(id), s), gain: masterGain(buses, id, s) }));
}

/** The own (first-person) master bus. */
export const OWN_MASTER = '624ab2d3';

/** Whether a master bus's compressor runs: its BypassFX1 binding (dynamic_range: Dynamic Mode 0 ->
 * bypass 1, Compressed Mode 1 -> bypass 0). Without a binding the compressor runs. */
export function compressorRuns(master: MixBus | undefined, s: GameAudioSettings): boolean {
  const r = master?.rtpcs?.find((x) => x.propertyId === 30);
  if (!r) return true;
  return evalCurve(r.points, paramValues(s)[r.param] ?? 0) < 0.5;
}

/** The mix manifest the sound route serves (`internal/audiomix`). */
export const mixManifestUrl = (): string => serverUrl('/static/sounds/halo_infinite/mix.json')

let mixLoad: Promise<MixManifest | null> | null = null;

/** Fetches the mix manifest once per page (null when the install has none: every gain stays 1). A
 * failure is not memorized, so the next sound click tries again. */
export function loadMixManifestOnce(): Promise<MixManifest | null> {
  if (!mixLoad) {
    mixLoad = fetch(mixManifestUrl())
      .then(async (res) => {
        if (!res.ok) return null;
        const m = (await res.json()) as MixManifest;
        return Array.isArray(m?.buses) && Array.isArray(m?.params) ? m : null;
      })
      .catch(() => null)
      .then((m) => {
        if (!m) mixLoad = null;
        return m;
      });
  }
  return mixLoad;
}

/** The settings when nothing is stored yet: the bank defaults, overridden field by field with
 * whatever the player's own Halo settings gave (`haloSettings.ts`, `currentGameAudioHaloDefaults`);
 * `null` halo (no files yet, or none usable) leaves the bank defaults untouched. */
export function withHaloDefaults(bank: GameAudioSettings, halo: Partial<GameAudioSettings> | null): GameAudioSettings {
  return halo ? { ...bank, ...halo } : bank;
}

const STORAGE_KEY = 'it3d.gameAudioSettings';

/** Whether the viewer has stored settings of its own (else the manifest's defaults apply). */
export function hasStoredSettings(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

/** Reads the persisted settings, the defaults when none (or storage is unavailable). */
export function loadSettings(defaults: GameAudioSettings): GameAudioSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const v = JSON.parse(raw) as Partial<GameAudioSettings>;
    return { ...defaults, ...v };
  } catch {
    return defaults;
  }
}

/** Persists the settings. */
export function saveSettings(s: GameAudioSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    // storage unavailable: the settings last for the session only
  }
}
