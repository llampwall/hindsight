// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * sessionCache3d.ts — a generic, byte-capped LRU cache for GPU-backed 3D resources (the parsed map,
 * a variant layer, a model library) that should outlive one match: the second match on the same map,
 * or reopening a map, finds its resources already decoded and uploaded instead of paying for them
 * again.
 *
 * One entry per key (the server's own identity for the build: a map's served path, a variant's, a
 * model library's base folder). `acquire`/`release` pin an entry while a live scene still points at
 * it: a pinned entry is never evicted, even over the cap, because disposing a geometry or texture a
 * live mesh still draws would show as missing or crash the next frame. Eviction only ever removes
 * the least recently touched UNPINNED entries, oldest first, until the total is back under the cap.
 *
 * `dispose` is this module's own responsibility: once an entry is evicted (or `clear()` runs), it is
 * the only place that frees its geometries, materials and textures — callers must never dispose a
 * cached value themselves after handing it to `set`.
 */

/**
 * The byte cap, calibrated from the lead's load-time harness once the libraries carried real byte
 * counts instead of 0 (`armorLibrary3d.ts`/`weaponModels3d.ts`'s `loadedBytes()`): two maps the
 * harness alternated between measured 400 MB-1.2 GB each, their variant layers 30-130 MB each, and
 * the armor/weapon-model/weapon-coating libraries together about 140 + 127 + 17 ~= 284 MB. At 1.5 GB
 * this cap made the libraries (now correctly counted) crowd out room for two maps to stay warm at
 * once, evicting and reloading one map every time the other was requested — a map a few hundred MB
 * to over a GB on its own leaves little headroom under a cap sized before libraries counted for
 * anything. 3 GB comfortably holds two heavy maps and layers plus the libraries together: this is a
 * desktop app, and keeping as much decoded and GPU-uploaded as the machine can spare is the point.
 */
export const DEFAULT_CACHE_CAP_BYTES = 3 * 1024 ** 3 // 3 GB

/**
 * The byte cap when the scene is mounted in a host page (`mountScene`), not the standalone viewer.
 * A host page does other work beside the 3D (its own 2D replay, its own data) inside the same
 * renderer process, and the 3 GB that suits a page dedicated to the 3D left it no room: the cached
 * maps alone could take most of what the process can hold.
 *
 * The estimate counts ONE copy of each resource (the arrays, decoded pictures and compressed levels
 * the page keeps, the ray index, the baked light): the copy uploaded to the GPU comes on top, and a
 * measure on the desktop app found the page holding well over the estimate (three maps opened and
 * closed: 2.5 GB of heap under a 1 GiB cap). Half a gibibyte keeps the libraries and a light map
 * warm while the page shows the scene; a heavier map is let go once its scene closes and loaded
 * again at the next opening. A host that leaves the scene for good frees the rest with
 * `releaseSceneSession`.
 */
export const HOST_PAGE_CACHE_CAP_BYTES = 512 * 1024 ** 2 // 512 MiB

/** What `set` is given: the resource, its estimated GPU/CPU footprint, and how to free it. */
export interface CacheEntryInit<T> {
  value: T
  /** Estimated bytes (geometry attributes + index, plus texture texels with mip overhead). */
  bytes: number
  /** Frees the resource's geometries, materials and textures; never called while pinned. */
  dispose: (value: T) => void
}

interface Entry {
  value: unknown
  bytes: number
  dispose: (value: unknown) => void
  refCount: number
}

/**
 * SessionCache3d: one byte-capped LRU map, generic over the kind of resource (callers tag keys by
 * kind, e.g. `map:<path>`, `layer:<path>`, `armor-lib:<path>`, so one instance serves every kind
 * under one shared budget, as the session's resources compete for the same memory).
 */
export class SessionCache3d {
  private readonly entries = new Map<string, Entry>()
  private totalBytesHeld = 0
  private capBytes: number
  private readonly label: string

  constructor(capBytes: number = DEFAULT_CACHE_CAP_BYTES, label = 'it3d:session-cache') {
    this.capBytes = capBytes
    this.label = label
  }

  /** The cache's current estimated footprint (bytes), the sum of every entry still held. */
  get totalBytes(): number {
    return this.totalBytesHeld
  }

  /** The byte cap in force. */
  get cap(): number {
    return this.capBytes
  }

  /** setCap changes the byte cap and evicts unpinned entries, oldest first, until the new cap holds. */
  setCap(capBytes: number): void {
    this.capBytes = capBytes
    this.evictOverCap()
  }

  /** The number of entries currently held (pinned or not). */
  get size(): number {
    return this.entries.size
  }

  /** has: whether `key` is in the cache right now, without affecting its LRU order. */
  has(key: string): boolean {
    return this.entries.has(key)
  }

  /** peek: like `get`, but touches nothing and logs nothing — for debug tooling only (`window.__it3dCacheDebug`). */
  peek<T>(key: string): T | undefined {
    return this.entries.get(key)?.value as T | undefined
  }

  /** debugEntries: every key with its estimated bytes and pin count, for debug tooling only. */
  debugEntries(): { key: string; bytes: number; refCount: number }[] {
    return [...this.entries].map(([key, entry]) => ({ key, bytes: entry.bytes, refCount: entry.refCount }))
  }

  /** get: the cached value for `key` (touches it as most-recently-used), or undefined on a miss. */
  get<T>(key: string): T | undefined {
    const entry = this.entries.get(key)
    if (!entry) {
      this.log('miss', key)
      return undefined
    }
    this.touch(key, entry)
    this.log('hit', key, entry.bytes)
    return entry.value as T
  }

  /**
   * set: stores `init.value` under `key` (replacing and disposing whatever was there, unless it is
   * the very value already held), then evicts unpinned entries, oldest first, until the cap holds.
   * The new entry starts unpinned; call `acquire` right after if the caller is about to use it.
   *
   * The new entry stays alive until its caller can acquire it, even when pinned entries exceed
   * the budget. Releasing a resource later allows the cache to return under the cap.
   */
  set<T>(key: string, init: CacheEntryInit<T>): void {
    const previous = this.entries.get(key)
    const sameValue = !!previous && previous.value === init.value
    if (previous && !sameValue) {
      this.totalBytesHeld -= previous.bytes
      this.disposeEntry(key, previous)
    }
    const entry: Entry = {
      value: init.value,
      bytes: init.bytes,
      dispose: init.dispose as (value: unknown) => void,
      refCount: sameValue ? previous.refCount : 0,
    }
    if (init.bytes > this.capBytes) console.warn(`${this.label}: ${key} (${init.bytes} B) exceeds the cap (${this.capBytes} B)`)
    this.entries.delete(key)
    this.entries.set(key, entry)
    this.totalBytesHeld += sameValue ? init.bytes - previous.bytes : init.bytes
    this.evictOverCap(key)
  }

  /** acquire: pins `key` (one more live user); a pinned entry is never evicted. No-op on a miss. */
  acquire(key: string): void {
    const entry = this.entries.get(key)
    if (entry) entry.refCount++
  }

  /** release: unpins one use of `key`; at zero it becomes evictable again. No-op on a miss or at zero. */
  release(key: string): void {
    const entry = this.entries.get(key)
    if (entry && entry.refCount > 0) {
      entry.refCount--
      this.evictOverCap()
    }
  }

  /**
   * evictUnpinned: disposes and drops every unpinned entry whose key starts with one of `prefixes`,
   * except the keys in `keep`, whatever the byte total. Returns the keys evicted.
   */
  evictUnpinned(prefixes: readonly string[], keep: ReadonlySet<string> = new Set()): string[] {
    const evicted: string[] = []
    for (const [key, entry] of [...this.entries]) {
      if (entry.refCount > 0 || keep.has(key) || !prefixes.some((p) => key.startsWith(p))) continue
      this.entries.delete(key)
      this.totalBytesHeld -= entry.bytes
      this.disposeEntry(key, entry)
      evicted.push(key)
    }
    return evicted
  }

  /** clear: disposes and drops every entry (pinned or not) — only for teardown (tests, a dev reload). */
  clear(): void {
    for (const [key, entry] of this.entries) this.disposeEntry(key, entry)
    this.entries.clear()
    this.totalBytesHeld = 0
  }

  private touch(key: string, entry: Entry): void {
    this.entries.delete(key)
    this.entries.set(key, entry)
  }

  private evictOverCap(protectedKey?: string): void {
    if (this.totalBytesHeld <= this.capBytes) return
    for (const [key, entry] of this.entries) {
      if (this.totalBytesHeld <= this.capBytes) break
      if (key === protectedKey || entry.refCount > 0) continue
      this.entries.delete(key)
      this.totalBytesHeld -= entry.bytes
      this.disposeEntry(key, entry)
    }
  }

  private disposeEntry(key: string, entry: Entry): void {
    try {
      entry.dispose(entry.value)
    } catch (err) {
      console.warn(`${this.label}: eviction dispose failed`, key, err)
      return
    }
    this.log('evict', key, entry.bytes)
  }

  private log(kind: 'hit' | 'miss' | 'evict', key: string, bytes = 0): void {
    console.info(`${this.label}: ${kind} ${key}${bytes ? ` (${bytes} B)` : ''} — ${this.entries.size} entries, ${this.totalBytesHeld} / ${this.capBytes} B`)
  }
}
