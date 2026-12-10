// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * sceneDocument.ts — THE DOCUMENT A HOST HANDS THE SCENE, and how the scene prepares it.
 *
 * A host gives `mountScene` the replay document EXACTLY as the server serves it (`ServedReplayDocument`:
 * the decoder's JSON plus the keys the server writes next to it, such as `killCauses`). It copies none of
 * the scene's boundary and builds no field of its own. The scene passes the document ONCE through the same
 * boundary the standalone viewer uses (`normalizeReplayDocument`: nullable lists filled in, the full rate of
 * the lives and of the projectiles re-read from its differential columns, the attach kept only whole, the
 * lists the scene reads by life derived) and draws from the result. Two copies of that boundary, one in the
 * scene and one in a host, drifted twice; there is now only one.
 *
 * THE PREPARATION IS MEMOIZED ON THE IDENTITY OF THE SERVED DOCUMENT: the same object handed again (a later
 * `update` that does not touch the document, a scene mounted again on the same document) is not prepared
 * again. A host that wants a new preparation hands a new object; one that mutates a served document in place
 * gets the first preparation back.
 */
import type { ReplayDocument } from '@/lib/api/types'
import { normalizeReplayDocument } from '@/lib/replay/replayNormalize'
import type { ReplayFullRateFlightRaw } from '@/lib/replay/replayFullRate'
import type { ReplayDocumentReady, ReplayGrenadeDetonation, ReplayProjectileAttach } from '@/lib/replay/replayReadyTypes'

type ServedProjectile = NonNullable<ReplayDocument['projectiles']>[number]
type ServedGrenade = NonNullable<ReplayDocument['grenades']>[number]

/** The attach of a projectile as the server serves it: its pose offset (three RAW 16-bit quanta) is carried but the scene does not read it. */
export type ServedProjectileAttach = ReplayProjectileAttach & { pose?: number[] }

/**
 * ServedReplayDocument — the replay document as the server serves it (`GET /api/replay/<match>`, the decoder's
 * JSON plus its `killCauses` key). It is the contract's type for the document; nothing in it is prepared.
 */
export type ServedReplayDocument = Omit<ReplayDocument, 'projectiles' | 'grenades'> & {
  /** A projectile's `fullRate` (differential columns) and `attach` (raw pose) are read by the scene's boundary. */
  projectiles?: (ServedProjectile & { fullRate?: ReplayFullRateFlightRaw | null; attach?: ServedProjectileAttach | null })[] | null
  /** A throw's `deto` is kept by the boundary only when all four of its fields are there. */
  grenades?: (ServedGrenade & { deto?: Partial<ReplayGrenadeDetonation> | null })[] | null
}

const prepared = new WeakMap<object, ReplayDocumentReady>()

/** preparedDocumentOf: the document the scene draws from, made once per served document. */
export function preparedDocumentOf(served: ServedReplayDocument): ReplayDocumentReady {
  let ready = prepared.get(served)
  if (!ready) {
    ready = normalizeReplayDocument(served)
    prepared.set(served, ready)
  }
  return ready
}
