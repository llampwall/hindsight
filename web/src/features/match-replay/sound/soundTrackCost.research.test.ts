// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * soundTrackCost.research.test.ts — Research instrument, skipped unless IT3D_SOUND_DOC names a
 * stored match document (`<data>/matches/<id>/replay.*.json.gz`) and IT3D_SOUND_DIR the folder of
 * the extracted sound manifests. It prints what each producer of the sound track costs.
 */
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { describe, it } from 'vitest'

import type { ReplayDocument } from '@/lib/api/types'
import { normalizeReplayDocument } from '@/lib/replay/replayNormalize'
import { yieldToEvents } from '../export/eventLoopYield'
import { flybySoundEvents } from './flybySound'
import { parseFootstepManifest } from './footstepManifest'
import { footstepSoundEvents, footstepSoundEventsLive, prepareFootsteps } from './footstepSound'
import { withGameShots, withGameShotTails } from './gameShotSound'
import { grenadeThrows, throwFoleyEvents } from './grenadeGruntSound'
import { buildSoundTimeline } from './replaySound'
import { shotSoundEventsLive } from './shotSoundLive'

const DOC = process.env.IT3D_SOUND_DOC
const DIR = process.env.IT3D_SOUND_DIR
/**
 * The registry keys the server puts on a stored document's weapon labels at request time
 * (`enrichWeaponLabels`), by weapon family: without them no weapon has a flyby or an extracted shot.
 */
const KEYS: Record<string, string> = { '0x6ACDC44D': 'hinf_bandit_evo', '0x0A1992BC': 'hinf_s7_sniper' }

describe.skipIf(!DOC || !DIR)('the sound track of a real film', () => {
  it('prints each producer\'s time, cold then warm', async () => {
    const text = gunzipSync(readFileSync(DOC!)).toString('utf8')
    const manifestText = readFileSync(`${DIR}/footsteps.json`, 'utf8')
    const line = (name: string, ms: number, n?: number) => process.stderr.write(`  ${name.padEnd(22)} ${ms.toFixed(1).padStart(8)} ms${n === undefined ? '' : `  ${n}`}\n`)
    const timed = <T,>(name: string, fn: () => T): T => {
      const t = performance.now()
      const out = fn()
      line(name, performance.now() - t, Array.isArray(out) ? out.length : undefined)
      return out
    }
    for (const pass of ['cold', 'warm', 'warm2']) {
      process.stderr.write(`${pass}\n`)
      const stored = JSON.parse(text) as ReplayDocument
      for (const [id, label] of Object.entries(stored.weaponLabels ?? {})) label.key ??= KEYS[id.slice(0, 10)] ?? 'hinf_br75'
      const doc = normalizeReplayDocument(stored)
      const raw = timed('footsteps.json parse', () => JSON.parse(manifestText) as unknown)
      const manifest = timed('footsteps.json check', () => parseFootstepManifest(raw))!
      const followed = doc.tracks.find((t) => t.xuid)?.xuid ?? null
      const run = timed('shotSoundEventsLive', () => shotSoundEventsLive(null, doc, followed))
      const track = timed('buildSoundTimeline', () => buildSoundTimeline(doc, [], undefined, undefined, null, undefined, run))
      timed('footsteps, unprepared', () => footstepSoundEvents(manifest, doc, 'default', followed))
      // Another document, its steps read in slices as the load reads them: the longest slice, the whole.
      const loaded = { ...doc }
      let longest = 0
      let last = performance.now()
      let preparing = true
      const began = last
      const watch = async () => {
        while (preparing) {
          await yieldToEvents()
          const now = performance.now()
          longest = Math.max(longest, now - last)
          last = now
        }
      }
      await Promise.all([watch(), prepareFootsteps(loaded).then(() => { preparing = false })])
      line('prepare, whole', performance.now() - began)
      line('prepare, longest slice', longest)
      timed('footsteps, prepared', () => footstepSoundEvents(manifest, loaded, 'default', followed))
      const state = footstepSoundEventsLive(null, manifest, doc, 'default', null)
      timed('footsteps, follow swap', () => footstepSoundEventsLive(state, manifest, doc, 'default', followed).events)
      timed('flybys', () => flybySoundEvents(doc, manifest, followed))
      const shots = timed('withGameShots', () => withGameShots(track, manifest))
      timed('withGameShotTails', () => withGameShotTails(shots, manifest))
      const throws = timed('grenadeThrows', () => grenadeThrows(doc))
      timed('throwFoleyEvents', () => throwFoleyEvents(doc, manifest, followed, throws))
    }
  }, 120_000)
})
