// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * objectiveEffects3dModel.ts — THE CTF FLAG'S ATTACHED EFFECTS, with no three.js: which of the
 * flag's nine effects a flag shows, and which of their systems the view already draws otherwise.
 *
 * The flag (weap 2a392328) attaches one effect per model variant, each scoped to its variant
 * (`IdleEffect.variants`): neutral, then one per team designator. A variant is named by the
 * murmur3 hash of its name (Library `libtool hash`, checked: eagle 0299afaf, cobra 6565cd0e, hades
 * c12a4944, valkyrie 316e3d17, rampart 7eecd224, cutlass fa088d30, valor 36976ed7, hazard 985cc25e,
 * neutral f6bae26f; the default 42c9679f is "default").
 *
 * Team index -> designator: 0 eagle, 1 cobra, 2 hades, 3 valkyrie, 4 rampart, 5 cutlass, 6 valor,
 * 7 hazard, the order of the team effects' emblem selectors (`banniere_equipe.go`: floor(selector x 8)
 * of 0.1 eagle ... 0.9 hazard), the same order the banner's emblem sheet uses (`flagBanner3dModel`).
 * INFERRED there: that order is the game's team index. A flag of no team (one-flag CTF, team -1)
 * shows the neutral effect.
 */
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'

import { flagObjectIdOf } from '../model/weaponInHand'
import { weaponModelKey } from './weaponModels3d'

/** The team designators, by team index (header). */
export const FLAG_TEAM_DESIGNATORS = ['eagle', 'cobra', 'hades', 'valkyrie', 'rampart', 'cutlass', 'valor', 'hazard'] as const

/** murmur3 of each designator's name (header), and of "neutral". */
const VARIANT_HASH: Readonly<Record<string, string>> = {
  eagle: '0299afaf',
  cobra: '6565cd0e',
  hades: 'c12a4944',
  valkyrie: '316e3d17',
  rampart: '7eecd224',
  cutlass: 'fa088d30',
  valor: '36976ed7',
  hazard: '985cc25e',
}
export const NEUTRAL_FLAG_VARIANT = 'f6bae26f'

/** flagVariantOf: the model variant (its name's hash) of a flag of team `team`; neutral for no team or an unknown one. */
export function flagVariantOf(team: number | null | undefined): string {
  const name = team != null && Number.isInteger(team) ? FLAG_TEAM_DESIGNATORS[team] : undefined
  return (name && VARIANT_HASH[name]) || NEUTRAL_FLAG_VARIANT
}

/**
 * objectiveVariants: per weapon library key, the model variants this film's objective objects show
 * (the flag's: one per team its flags belong to, `doc.flagCarries`); a key absent shows its default
 * variant only. `prepareEffects` makes the pools of these variants' effects at load.
 */
export function objectiveVariants(doc: ReplayDocumentReady): Map<string, string[]> {
  const out = new Map<string, string[]>()
  const id = flagObjectIdOf(doc)
  const key = id ? weaponModelKey(id) : null
  if (key) out.set(key, [...new Set(doc.flagCarries.map((f) => flagVariantOf(f.team)))])
  return out
}

/**
 * The flag's systems the banner dressing (`flagBanner3d`, `FlagBanners`) already draws as quads, by
 * their particle (`prt3`) id read from the index, skipped on that weapon only so the two never stack:
 *  - 89299b6f, the CLOTH: `banniere_equipe.go`'s rule (alpha blended, its prt3 reading a color array
 *    of 30 images) matches only it among each effect's systems (blend 3, alphaMap ce45c9ba x30), with
 *    the banner's opacity 0.5 and its aspect 1.5 / 1.125 = 0.375 / 0.28;
 *  - e40c5d9f, the EMBLEM: additive, opacity 0.5, offset (0, -0.01, -0.175) as the banner's emblem,
 *    reading the 8-layer emblem sheet 932de821;
 *  - 5653df7d, the emblem's alpha-blended under-layer, reading the same emblem sheet. INFERRED: its
 *    layer is picked by the emitter's team selector too (like e40c5d9f, it is in the team effects and
 *    not the neutral one, and the nine effects differ only by that selector); the index does not carry
 *    the selector, so drawn here it would show some other team's emblem.
 */
export const FLAG_CLOTH_PARTICLE = '89299b6f'
const BANNER_SYSTEMS: Readonly<Record<string, ReadonlySet<string>>> = {
  '2a392328': new Set([FLAG_CLOTH_PARTICLE, 'e40c5d9f', '5653df7d']),
}

/** bannerDrawsSystem: whether the banner dressing already draws system `particle` of weapon `key` (above). */
export function bannerDrawsSystem(key: string, particle: string): boolean {
  return BANNER_SYSTEMS[key]?.has(particle) ?? false
}
