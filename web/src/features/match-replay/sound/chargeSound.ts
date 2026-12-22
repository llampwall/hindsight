// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * chargeSound.ts: the sound of a weapon while its trigger charges (the Plasma Pistol's, the Ravager's).
 *
 * WHEN: over each trigger hold the film records (`weaponCharge.chargeHolds`), for a weapon the
 * extraction found a charge sound for (`FootstepManifest.charges`); no weapon is named here. The hold
 * ends early when the weapon leaves the hand.
 *
 * WHAT: the game's own looping sound. Its start layers begin with the hold; one its container repeats
 * loops until the end, the others play their take once and are cut there. Then the stop event's
 * wind-down plays. The holder hears the first-person events, without a place; everyone else the
 * world's, where the holder stands when each starts.
 */
import { msToFrames, positionAt } from '../../../lib/replay/replayLogic'
import type { ReplayDocumentReady, ReplayTrackReady } from '../../../lib/replay/replayNormalize'
import { currentLifeOf } from '../../../lib/replay/rosterLogic'
import { chargeHolds } from '../model/weaponCharge'
import type { FootstepEntry, FootstepManifest } from './footstepManifest'
import { layersOf } from './footstepManifest'
import { shotLayers } from './gameShotSound'
import { busPathDb } from './masterBus'
import { trackIdentity } from './reloadSound'
import type { ReplaySoundEvent } from './replaySoundVariants'
import { falloffGain } from './soundSpatial'
import { DRY_SEND_DB } from './zoneReverb'

/** chargeSoundEvents: every charge's sounds, sorted. */
export function chargeSoundEvents(doc: ReplayDocumentReady, manifest: FootstepManifest, followed: string | null): ReplaySoundEvent[] {
  const charges = manifest.charges
  if (!charges) return []
  const holds = chargeHolds(doc)
  if (holds.size === 0) return []
  const out: ReplaySoundEvent[] = []
  for (const [slot, list] of holds) {
    const own = followed !== null && trackIdentity(doc, slot) === followed
    for (const h of list) {
      const entry = charges[doc.weaponLabels?.[h.id]?.key ?? '']
      if (!entry) continue
      const life = currentLifeOf(doc, slot, msToFrames(h.ms0, doc))
      const endMs = h.ms1
      if (!life || endMs <= h.ms0) continue
      const firstPerson = own && entry.startFirstPerson !== undefined
      const start = firstPerson ? entry.startFirstPerson : entry.start
      const stop = firstPerson ? entry.stopFirstPerson : entry.stop
      const held = firstPerson ? entry.heldFirstPerson : entry.held
      out.push(...entryEvents(doc, manifest, start, life, h.ms0, own, firstPerson, (layer, ms) => (held?.[layer] ? { holdMs: endMs - ms } : { cutMs: endMs - ms })).filter((e) => e.ms < endMs))
      out.push(...entryEvents(doc, manifest, stop, life, endMs, own, firstPerson))
    }
  }
  return out.sort((a, b) => a.ms - b.ms)
}

/** entryEvents: one event per layer of `entry` started at `fromMs`, `shape` giving each its hold or cut. */
function entryEvents(
  doc: ReplayDocumentReady,
  manifest: FootstepManifest,
  entry: FootstepEntry | undefined,
  life: ReplayTrackReady,
  fromMs: number,
  own: boolean,
  firstPerson: boolean,
  shape?: (layer: number, ms: number) => Pick<ReplaySoundEvent, 'holdMs' | 'cutMs'>,
): ReplaySoundEvent[] {
  const layers = entry && shotLayers(manifest, entry, false)
  const timed = layersOf(entry)
  if (!layers || !timed) return []
  const out: ReplaySoundEvent[] = []
  layers.forEach((l, i) => {
    const ms = fromMs + timed[i][0].startMs
    const e: ReplaySoundEvent = { ms, stem: l.stems[0], gainDb: l.gainDb + busPathDb(l.busDb), ...shape?.(i, ms) }
    if (l.stems.length > 1) e.variants = l.stems
    if (l.bus) e.bus = l.bus
    if (l.pos) e.pos = l.pos
    if (l.maxRadius !== undefined && l.maxRadius > 0) e.maxRadius = l.maxRadius
    if (firstPerson) e.reverbDb = DRY_SEND_DB
    else if (l.reverbDb !== undefined) e.reverbDb = l.reverbDb
    if (own) {
      // Without a first-person event, the holder hears the world's layers from where they are made.
      if (!firstPerson && l.falloff) {
        const g = falloffGain(l.falloff, 0)
        if (g <= 0) return
        e.gainDb = (e.gainDb ?? 0) + 20 * Math.log10(g)
      }
    } else {
      // Past the life's end its last place holds: a wind-down started by a death is heard there.
      const at = positionAt(life.points, msToFrames(ms, doc))
      if (!at) return
      e.at = { x: at.x, y: at.y }
      if (l.falloff) e.falloff = l.falloff
    }
    out.push(e)
  })
  return out
}
