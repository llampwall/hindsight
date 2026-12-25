// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * weaponModelBuilds3d.ts — THE MATCH'S WEAPON MODEL BUILDS, WAITED ON DURING THE LOAD.
 *
 * The server builds every player's weapon models of a match in one background batch per kind
 * (first and third person) from the match's first spartans read (`serve_weapon_model_batch.go`).
 * A weapon model file's GET waits on its build, so asking for each file while the batch runs held
 * the browser's few connections per host open for minutes and the load gate saw nothing finish.
 * The load polls `GET /api/matches/<id>/weapon-model-builds` instead, counted by the load gate (one
 * finished load per answer of a running build, so `idleWhileProgress` keeps waiting), and the weapon
 * model files are fetched only once it has settled (`weaponModelBuildsSettled`, `fetchMesh`): they
 * then answer from the cache.
 */
import { api } from '@/lib/api/client'

import type { LoadGate } from './loadGate3d'

/** The route's answer: both kinds counted. Total - done - failed - running were never started. */
export interface WeaponModelBuilds {
  known: boolean
  total: number
  done: number
  failed: number
  running: number
}

/** How often the load reads the batch's state. */
export const WEAPON_MODEL_BUILDS_POLL_MS = 1500

let settled: Promise<void> = Promise.resolve()

/** weaponModelBuildsSettled resolves once the current match's batch has nothing running. */
export function weaponModelBuildsSettled(): Promise<void> {
  return settled
}

/**
 * waitWeaponModelBuilds polls the match's batch until nothing is running (or the signal aborts,
 * or the route fails: the files then build on their own GETs as before). The wait is one load of
 * `gate`; each answer that the server is still building counts one more finished load, so the gate's
 * stall timer restarts. Pairs build side by side and can all end together, minutes in: counting only
 * finished ones gave up after 20 s and showed the match with a stand-in gun and no arms (Streets, 2026-12-24).
 */
export function waitWeaponModelBuilds(
  matchId: string,
  gate: LoadGate | undefined,
  signal: AbortSignal,
  opts: { pollMs?: number; read?: (path: string) => Promise<WeaponModelBuilds>; sleep?: (ms: number) => Promise<void> } = {},
): Promise<void> {
  const pollMs = opts.pollMs ?? WEAPON_MODEL_BUILDS_POLL_MS
  const read = opts.read ?? ((path: string) => api.get<WeaponModelBuilds>(path, undefined, { signal }))
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const path = `/api/matches/${encodeURIComponent(matchId)}/weapon-model-builds`
  const wait = (async () => {
    for (;;) {
      if (signal.aborted) return
      let state: WeaponModelBuilds
      try {
        state = await read(path)
      } catch {
        return
      }
      if (!state.known || state.running === 0) return
      if (gate) void gate.track(Promise.resolve()) // still building: not a stall
      await sleep(pollMs)
    }
  })()
  settled = wait
  if (gate) void gate.track(wait)
  return wait
}
