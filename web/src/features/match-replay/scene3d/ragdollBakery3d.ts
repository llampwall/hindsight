// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * ragdollBakery3d.ts — THE BAKES FOR A MATCH'S DEATHS, done on demand without blocking the page.
 *
 * A death is baked once (`ragdollBake3d`); while its bake isn't ready, the body falls through
 * the game's death clips (`fall3d`), nothing breaks. Order: bodies visible at the current frame
 * first, then deaths closest to the playhead. Every view frame advances the bakes within a time
 * budget (`pump`); the rest happens while the browser is idle (`requestIdleCallback`), in slices.
 *
 * Bakes depend on the Spartan (its skeleton, its clips) and the map's surfaces: a new Spartan or
 * a layer placed on the map (`Ground.version`) forgets all of them.
 */
import * as THREE from 'three'
import { heldWeaponAt } from './heldWeapon3d'
import type { ActionContext } from './actionScene3d'
import { corpseDebug, type CorpseDebugSource } from './corpseDebug3d'
import { bodyShown } from './corpseLife3d'
import type { Death3d } from './deaths3d'
import { Motion3d } from './motion3d'
import { bakeBytes, RagdollJob, seedOf, type RagdollBake } from './ragdollBake3d'
import { MeshTriangleSource, bodySurfaces } from './ragdollPatch3d'
import { makeScratch, startOf, type Scratch } from './ragdollStart3d'
import { movedMatrices, worldMeshesOf, type WorldArray, type WorldGather, type WorldTree } from './ragdollWorld3d'
import type { WorkerInMessage, WorkerOutMessage } from './ragdollWorkerBaker3d'

/** The readout tools publish (`window.__it3dRagdoll`): updated when a bake finishes or fails. */
export interface RagdollReadout {
  worker: boolean
  baked: number
  failed: number
  totalMs: number
  maxMs: number
  inFlight: boolean
  /** The world's size, in meshes and triangles (0: not sent or not gathered yet). */
  worldMeshes: number
  worldTriangles: number
  /** The bytes of the world's arrays, as sent (or as measured when it was refused by size). */
  worldBytes: number
  /** Total main-thread time to gather and post the world (ms); 0 when not sent. */
  worldMs: number
  /** The longest single gather/post slice (ms). */
  worldSliceMaxMs: number
  /** The worker confirmed a complete generation (`worldReady`). */
  worldReady: boolean
  /** The world messages posted so far for the current generation, and how many it has. */
  worldSent: number
  worldTotal: number
  /** The worker's last error ('error' or 'messageerror'), null with none. */
  workerError: string | null
}

/** What holds the next bake back (`RagdollBakery.queueState`). */
export type BakeryGate = 'noSpartan' | 'worldSending' | 'inFlight' | 'empty' | 'open'

/** The bakery's queue, for `window.__it3dCorpseDebug`. */
export interface BakeryQueue {
  gate: BakeryGate
  /** Deaths with a body and no bake (baked or failed) yet. */
  queued: number
  /** The death the bakery bakes next (`deathKey`), null with none. */
  head: string | null
  /** Main-thread jobs started and not finished (no worker). */
  jobs: number
  inFlight: string | null
  playhead: number
  surfaces: number
}

declare global {
  interface Window {
    /** The background bakes' readout (`RagdollBakery`), updated when a bake finishes or fails. */
    __it3dRagdoll?: RagdollReadout
    /** Set to false to bake the background bakes on the main thread (read when the bakery is made). */
    __it3dRagdollWorker?: boolean
  }
}

/** The baking time a view frame allows itself (ms). */
export const FRAME_BUDGET_MS = 3
/** Time left to the browser within an idle slice (ms). */
const IDLE_SLACK_MS = 1
/** With no Spartan loaded, idle baking rests this long before retrying (ms). */
const RETRY_MS = 500
/** Over this size the world is not sent to the worker (the 'patch' / 'tris' path stays). */
const WORLD_MAX_BYTES = 256 * 1024 * 1024
/**
 * The main-thread time one world slice may post messages for (ms). One message per timer made
 * the send take (arrays + trees + meshes) x the browser's nested-timer clamp (4 ms or more, 1 s
 * on a hidden page), and every bake waits for the whole world ('worldReady').
 */
const WORLD_SLICE_MS = 4

/** Measurements of the bakes done. */
export interface BakeryStats {
  baked: number
  failed: number
  totalMs: number
  maxMs: number
  bytes: number
}

type IdleHandle = { kind: 'idle' | 'timer'; id: number }

export class RagdollBakery {
  private readonly ctx: ActionContext
  private readonly motion: Motion3d
  private deaths: readonly Death3d[] = []
  private keys = new Map<Death3d, string>()
  private readonly bakes = new Map<string, RagdollBake | null>()
  private readonly jobs = new Map<string, RagdollJob>()
  private source: object | null = null
  private version = -1
  private scratch: Scratch | null = null
  private world: MeshTriangleSource | null = null
  /** The body surfaces `world` was made from (kept for `window.__it3dCorpseDebug`). */
  private surfaces: readonly THREE.Mesh[] = []
  private playhead = 0
  private hold = 1
  private idle: IdleHandle | null = null
  private disposed = false
  private readonly totals: BakeryStats = { baked: 0, failed: 0, totalMs: 0, maxMs: 0, bytes: 0 }
  private worker: Worker | null = null
  private workerOk: boolean
  private jobId = 0
  private inflight: { key: string; id: number; names: string[] } | null = null
  /** The world sent to the worker (see `worldMeshesOf`'s header for why it can be refused). */
  private worldGen = 0
  /** The gathered world (its distinct arrays and trees, its meshes, its true size). */
  private worldGather: WorldGather | null = null
  private worldReadyGen = -1
  private worldBytes = 0
  private worldMs = 0
  private worldSliceMaxMs = 0
  /** The surface each sent mesh came from, aligned with the gathered meshes (`worldMeshesOf`). */
  private worldSources: THREE.Mesh[] = []
  /** A moved mesh was warned about (dev builds, once per world). */
  private worldWarned = false
  /** The world messages posted for the current generation (`sliceWorld`). */
  private worldSent = 0
  /** The world send's own timer (apart from `idle`, which the idle baking owns). */
  private worldTimer: number | null = null
  private workerError: string | null = null
  private readonly makeWorkerFn: () => Worker

  /** `makeWorker`: the worker factory (tests pass a fake; the default loads `ragdollWorker3d`). */
  constructor(ctx: ActionContext, makeWorker?: () => Worker) {
    this.ctx = ctx
    this.motion = new Motion3d(ctx, (slot, frame) => heldWeaponAt(ctx.doc, slot, Math.floor(frame), ctx.inputs().locale))
    const off = typeof window === 'undefined' ? false : window.__it3dRagdollWorker === false
    this.makeWorkerFn = makeWorker ?? (() => new Worker(new URL('./ragdollWorker3d.ts', import.meta.url), { type: 'module' }))
    this.workerOk = (makeWorker !== undefined || typeof Worker !== 'undefined') && !off
    if (this.workerOk) this.makeWorker()
  }

  private makeWorker(): void {
    const worker = this.makeWorkerFn()
    worker.onmessage = (e: MessageEvent) => this.onWorkerMessage(e.data as WorkerOutMessage)
    worker.onerror = (e: ErrorEvent) => this.workerFailed(`error: ${e?.message ?? '(no message)'}`)
    worker.onmessageerror = () => this.workerFailed('messageerror')
    this.worker = worker
  }

  /** workerFailed: the worker is gone (it crashed, or the page unloaded it): bake on the main thread for good. */
  private workerFailed(why: string): void {
    this.workerError = why
    this.stopWorldTimer()
    this.worldGather = null
    this.workerOk = false
    this.worker?.terminate()
    this.worker = null
    this.inflight = null
    this.publish()
  }

  /**
   * setDeaths: the match's deaths. A rebuilt list keeps the bakes of the deaths it still holds
   * (same key, `deathKey`) and forgets the rest.
   */
  setDeaths(deaths: readonly Death3d[]): void {
    this.deaths = deaths
    this.keys = new Map(deaths.map((d) => [d, deathKey(d)]))
    const kept = new Set(this.keys.values())
    for (const k of [...this.bakes.keys()]) if (!kept.has(k)) this.bakes.delete(k)
    for (const k of [...this.jobs.keys()]) if (!kept.has(k)) this.jobs.delete(k)
    this.recount()
    this.wake()
  }

  /** get: death `d`'s ready bake, null otherwise (the body then falls through the clips). */
  get(d: Death3d): RagdollBake | null {
    this.validate()
    const k = this.keys.get(d)
    return (k !== undefined && this.bakes.get(k)) || null
  }

  /**
   * pump advances bakes up to deadline `deadline` (`performance.now()`), bodies visible at frame
   * `frame` first; `hold`: how long a body stays (frames).
   */
  pump(frame: number, hold: number, deadline: number): void {
    this.playhead = frame
    this.hold = hold
    if (!this.validate()) return
    if (this.workerOk) {
      // The background bakes run on the worker: at most one job in flight; the seed (reading the
      // death's pose) stays on the main thread, the stepping does not touch it at all.
      if (!this.inflight && performance.now() < deadline) this.sendNext()
      return
    }
    while (performance.now() < deadline) {
      const d = this.next()
      if (!d) return
      this.advance(d, deadline)
    }
  }

  /**
   * bakeVisible finishes, with no time budget, the bakes of the bodies visible at `frame`, and
   * only those: the video export must not encode a body falling by the clips stopgap, and it can
   * afford to wait where the screen cannot. Bodies further away keep the budgeted path.
   */
  bakeVisible(frame: number, hold: number): void {
    this.playhead = frame
    this.hold = hold
    if (!this.validate()) return
    for (;;) {
      const d = this.next()
      if (!d || !this.visible(d)) return
      this.advance(d, Infinity)
    }
  }

  stats(): BakeryStats {
    return { ...this.totals }
  }

  dispose(): void {
    this.disposed = true
    this.cancelIdle()
    this.stopWorldTimer()
    this.worker?.terminate()
    this.worker = null
    this.inflight = null
    this.forget()
    if (typeof window !== 'undefined' && window.__it3dCorpseDebug === this.debugHook) delete window.__it3dCorpseDebug
  }

  /** The readout hook (`corpseDebug3d`), installed by `publish`; it does nothing until a tool calls it. */
  private readonly debugHook = (near?: readonly number[], radius?: number) => {
    this.validate()
    this.publish()
    return { ragdoll: window.__it3dRagdoll ?? null, queue: this.queueState(), deaths: corpseDebug(this.debugSource(), near, radius) }
  }

  /** queueState: what the next bake waits on, how many wait, and which goes first. */
  queueState(): BakeryQueue {
    let queued = 0
    for (const d of this.deaths) if (d.body && !this.bakes.has(this.keys.get(d) ?? '')) queued++
    const head = this.next()
    return {
      gate: this.gate(head),
      queued,
      head: head ? this.keys.get(head) ?? deathKey(head) : null,
      jobs: this.jobs.size,
      inFlight: this.inflight?.key ?? null,
      playhead: this.playhead,
      surfaces: this.surfaces.length,
    }
  }

  private gate(head: Death3d | null): BakeryGate {
    if (!this.scratch) return 'noSpartan'
    if (this.workerOk && this.worldGather && this.worldReadyGen !== this.worldGen) return 'worldSending'
    if (this.workerOk && this.inflight) return 'inFlight'
    return head ? 'open' : 'empty'
  }

  /** debugSource: what `corpseDebug` reads (the kept bakes, the working skeleton, the body surfaces). */
  private debugSource(): CorpseDebugSource {
    return {
      ctx: this.ctx,
      motion: this.motion,
      scratch: this.scratch,
      world: this.world,
      surfaces: this.surfaces,
      deaths: this.deaths,
      keyOf: (d) => this.keys.get(d) ?? deathKey(d),
      bakeOf: (k) => this.bakes.get(k),
      inFlight: this.inflight?.key ?? null,
    }
  }

  private advance(d: Death3d, deadline: number): void {
    const k = this.keys.get(d) ?? deathKey(d)
    let job = this.jobs.get(k)
    if (!job) {
      const start = this.scratch && this.world ? startOf(this.ctx, this.motion, this.scratch, this.world, d) : null
      const made = start ? RagdollJob.start(start) : null
      if (!made) {
        this.bakes.set(k, null)
        this.totals.failed++
        return
      }
      job = made
      this.jobs.set(k, job)
    }
    const bake = job.advance(deadline)
    if (job.failed) {
      this.jobs.delete(k)
      this.bakes.set(k, null)
      this.totals.failed++
      return
    }
    if (!bake) return
    this.jobs.delete(k)
    this.bakes.set(k, bake)
    this.totals.baked++
    this.totals.totalMs += bake.stats.ms
    this.totals.maxMs = Math.max(this.totals.maxMs, bake.stats.ms)
    this.totals.bytes += bakeBytes(bake)
  }

  /** sendNext hands the next unbaked death to the worker (one in flight at a time). */
  private sendNext(): void {
    // While the worker's own world is still arriving, a bake would read its triangles through the
    // request path, answered on the MAIN thread ('patch' / 'tris'): right after ready that was 6.9
    // s of `trianglesIn` in the first frames (05dfe4e9 on nit32, 2026-12-01). The bakes wait for
    // 'worldReady', which sends the first; a refused world (over the cap) keeps the request path.
    if (this.worldGather && this.worldReadyGen !== this.worldGen) return
    const d = this.next()
    if (!d || !this.worker || !this.world || !this.scratch) return
    const k = this.keys.get(d) ?? deathKey(d)
    const start = startOf(this.ctx, this.motion, this.scratch, this.world, d)
    const seed = start ? seedOf(start) : null
    if (!seed || !start) {
      this.bakes.set(k, null)
      this.totals.failed++
      this.publish()
      return
    }
    // The world's snapshot is as sent: a body-surface mesh can move during a match (the map's
    // motion nodes, `mapMotion3d`; the variant's skinned Forge props), so when any did, its
    // current matrix goes with the seed and the worker re-applies it to its copy.
    // Checked per bake in every build (16 compares a mesh): stale matrices would bake a body
    // against a map piece where it no longer is.
    const moved = this.worldReadyGen === this.worldGen ? movedMatrices(this.worldSources, this.worldGather?.meshes ?? []) ?? undefined : undefined
    if (moved && import.meta.env.DEV && !this.worldWarned) {
      this.worldWarned = true
      console.warn(`3D replay: ${moved.length} body-surface mesh(es) moved after the ragdoll worker's world was sent; bakes carry their current matrices (map motion node or Forge prop)`)
    }
    this.inflight = { key: k, id: ++this.jobId, names: start.names }
    this.worker.postMessage({ type: 'bake', id: this.jobId, seed, moved } satisfies WorkerInMessage)
    this.publish()
  }

  /** onWorkerMessage: the worker's answers ('worldMesh' confirmations, 'patch', 'done', 'failed'). */
  private onWorkerMessage(msg: WorkerOutMessage): void {
    if (msg.type === 'worldReady') {
      this.worldReadyGen = msg.gen
      this.publish()
      this.sendNext()
      return
    }
    const inFlight = this.inflight
    if (!inFlight || msg.id !== inFlight.id) return
    if (msg.type === 'patch') {
      const tris = this.world ? this.world.trianglesIn(new THREE.Box3(
        new THREE.Vector3(msg.box[0], msg.box[1], msg.box[2]),
        new THREE.Vector3(msg.box[3], msg.box[4], msg.box[5]),
      )) : new Float32Array(0)
      this.worker?.postMessage({ type: 'tris', id: msg.id, tris } satisfies WorkerInMessage, [tris.buffer])
      return
    }
    this.inflight = null
    if (msg.type === 'failed') {
      if (!this.bakes.has(inFlight.key)) {
        this.bakes.set(inFlight.key, null)
        this.totals.failed++
      }
      this.publish()
      this.sendNext()
      return
    }
    if (this.bakes.has(inFlight.key)) {
      // bakeVisible finished it on the main thread meanwhile (the same bake, to the bit).
      this.publish()
      this.sendNext()
      return
    }
    // The bake came back through a structured clone: rebuild the THREE objects from its plain form.
    const bake = msg.bake
    bake.feet = new THREE.Vector3(bake.feet.x, bake.feet.y, bake.feet.z)
    bake.names = inFlight.names // The scratch's names: bodies compare it by identity (corpses3d).
    this.bakes.set(inFlight.key, bake)
    this.totals.baked++
    this.totals.totalMs += bake.stats.ms
    this.totals.maxMs = Math.max(this.totals.maxMs, bake.stats.ms)
    this.totals.bytes += bakeBytes(bake)
    this.publish()
    // Baking goes on while nothing calls pump: the next death is already sent.
    if (this.next()) this.sendNext()
  }

  /** next: the death to bake first (visible at the frame, then closest to the playhead). */
  private next(): Death3d | null {
    let best: Death3d | null = null
    let bestKey = Infinity
    for (const d of this.deaths) {
      if (!d.body || this.bakes.has(this.keys.get(d) ?? '')) continue
      const key = (this.visible(d) ? 0 : 1e9) + Math.abs(d.body.start - this.playhead)
      if (key < bestKey) {
        bestKey = key
        best = d
      }
    }
    return best
  }

  /** visible: is the body of death `d` drawn at the playhead? (`bodyShown`, the deaths layer's rule.) */
  private visible(d: Death3d): boolean {
    return bodyShown(d, this.playhead, this.hold)
  }

  /** validate: are the Spartan and the map the ones the bakes were made for? If not, everything is forgotten. False with no Spartan. */
  private validate(): boolean {
    const source = this.ctx.spartanModel()
    const version = this.ctx.ground.version
    if (source !== this.source || version !== this.version) {
      this.forget()
      this.source = source
      this.version = version
      this.scratch = source ? makeScratch(source) : null
      const surfaces = bodySurfaces(this.ctx.ground.surfaces())
      this.surfaces = surfaces
      this.world = new MeshTriangleSource(surfaces)
      this.beginWorld(surfaces)
      this.wake()
    }
    return this.scratch !== null
  }

  /**
   * beginWorld gathers the world for the worker and starts sending it: the generation's
   * distinct arrays and bounds trees first (the map's surfaces share large vertex buffers, so
   * each distinct one goes exactly once), then the meshes, one `worldArray` / `worldMesh` per
   * slice off the frame (a whole-map serialize must not itself be a slow frame). A map over the
   * send cap stays on the request path ('patch' / 'tris') and the reading says so.
   */
  private beginWorld(surfaces: readonly THREE.Mesh[]): void {
    this.worldGen++
    this.worldGather = null
    this.worldBytes = 0
    this.worldMs = 0
    this.worldSliceMaxMs = 0
    this.worldSources = []
    this.worldWarned = false
    this.worldReadyGen = -1
    this.worldSent = 0
    this.stopWorldTimer()
    if (!this.workerOk) return
    const t0 = performance.now()
    const gather = worldMeshesOf(surfaces)
    this.worldMs += performance.now() - t0
    this.worldBytes = gather.bytes
    this.worldSources = gather.sources
    if (gather.bytes > WORLD_MAX_BYTES) {
      // Too big to send: the request path stays. The bytes are still published, with the reason.
      this.worldSources = []
      this.publish()
      return
    }
    if (gather.meshes.length === 0) {
      // Nothing to send: the worker confirms a generation only on its last mesh, so a world with
      // none would hold every bake back for good. The bakes read no map either way.
      this.worldSources = []
      this.publish()
      return
    }
    this.worldGather = gather
    this.sliceWorld(0)
  }

  private stopWorldTimer(): void {
    if (this.worldTimer === null) return
    window.clearTimeout(this.worldTimer)
    this.worldTimer = null
  }

  /**
   * sliceWorld sends `worldArray` / `worldMesh` messages from `i` on for up to `WORLD_SLICE_MS`
   * (at least one) and chains the rest off the frame, until done.
   */
  private sliceWorld(i: number): void {
    if (this.disposed) return
    const gen = this.worldGen
    const gather = this.worldGather
    if (!gather) return
    const total = gather.arrays.length + gather.trees.length + gather.meshes.length
    const t0 = performance.now()
    while (i < total) {
      this.postWorld(gather, i++)
      if (performance.now() - t0 >= WORLD_SLICE_MS) break
    }
    this.worldSent = i
    const ms = performance.now() - t0
    this.worldMs += ms
    this.worldSliceMaxMs = Math.max(this.worldSliceMaxMs, ms)
    this.publish()
    if (i >= total) return
    this.worldTimer = window.setTimeout(() => {
      this.worldTimer = null
      if (gen !== this.worldGen) return
      this.sliceWorld(i)
    }, 0)
  }

  /** postWorld posts world message `i` (the distinct arrays, then the trees, then the meshes). */
  private postWorld(gather: WorldGather, i: number): void {
    const gen = this.worldGen
    const nArrays = gather.arrays.length
    const nTrees = gather.trees.length
    const nMeshes = gather.meshes.length
    if (i < nArrays + nTrees) {
      // The distinct arrays first, then the trees: each one message, sliced like the meshes.
      let entry: WorldArray | WorldTree = i < nArrays ? gather.arrays[i] : gather.trees[i - nArrays]
      // A typed array that is a VIEW into a bigger buffer (a GLB's vertex data are views into its
      // binary chunk) would be cloned with its whole buffer by postMessage: send a tight copy of
      // just its bytes instead (what `worldBytes` counts).
      if ('array' in entry) {
        const a = entry.array
        if (a.byteOffset !== 0 || a.byteLength !== a.buffer.byteLength) entry = { id: entry.id, array: a.slice() }
      }
      this.worker?.postMessage({ type: 'worldArray', gen, i, count: nArrays + nTrees, array: entry } satisfies WorkerInMessage)
    } else {
      const mesh = gather.meshes[i - nArrays - nTrees]
      this.worker?.postMessage({ type: 'worldMesh', gen, i: i - nArrays - nTrees, count: nMeshes, mesh } satisfies WorkerInMessage)
    }
  }

  private forget(): void {
    this.bakes.clear()
    this.jobs.clear()
    // The in-flight job is stale now: its answers (and the worker's own job) are dropped on arrival,
    // replaced by the next 'bake'.
    this.inflight = null
    this.recount()
    this.publish()
  }

  /** publish: the readout for the tools (`window.__it3dRagdoll`), only when a bake settles. */
  private publish(): void {
    if (typeof window === 'undefined') return
    window.__it3dCorpseDebug = this.debugHook
    window.__it3dRagdoll = {
      worker: this.workerOk,
      baked: this.totals.baked,
      failed: this.totals.failed,
      totalMs: this.totals.totalMs,
      maxMs: this.totals.maxMs,
      inFlight: this.inflight !== null,
      worldMeshes: this.worldReadyGen === this.worldGen ? this.worldGather?.meshes.length ?? 0 : 0,
      worldTriangles: 0, // distinct index arrays (shared by the meshes over them) make a per-mesh total meaningless; the bytes carry the size
      worldBytes: this.worldBytes,
      worldMs: this.worldMs,
      worldSliceMaxMs: this.worldSliceMaxMs,
      worldReady: this.worldReadyGen === this.worldGen,
      worldSent: this.worldSent,
      worldTotal: this.worldGather ? this.worldGather.arrays.length + this.worldGather.trees.length + this.worldGather.meshes.length : 0,
      workerError: this.workerError,
    }
  }

  /** recount redoes the measurements from the kept bakes. */
  private recount(): void {
    const t: BakeryStats = { baked: 0, failed: 0, totalMs: 0, maxMs: 0, bytes: 0 }
    for (const b of this.bakes.values()) {
      if (!b) {
        t.failed++
        continue
      }
      t.baked++
      t.totalMs += b.stats.ms
      t.maxMs = Math.max(t.maxMs, b.stats.ms)
      t.bytes += bakeBytes(b)
    }
    Object.assign(this.totals, t)
  }

  /** wake restarts idle baking (only one at a time). */
  private wake(): void {
    if (this.disposed || this.idle) return
    if (typeof requestIdleCallback === 'function') {
      this.idle = { kind: 'idle', id: requestIdleCallback((dl) => this.onIdle(dl)) }
    }
  }

  private onIdle(dl: IdleDeadline): void {
    this.idle = null
    if (this.disposed) return
    if (!this.validate()) {
      this.idle = { kind: 'timer', id: window.setTimeout(() => {
        this.idle = null
        this.wake()
      }, RETRY_MS) }
      return
    }
    this.pump(this.playhead, this.hold, performance.now() + Math.max(0, dl.timeRemaining() - IDLE_SLACK_MS))
    if (this.next()) this.wake()
  }

  private cancelIdle(): void {
    if (!this.idle) return
    if (this.idle.kind === 'idle') cancelIdleCallback(this.idle.id)
    else window.clearTimeout(this.idle.id)
    this.idle = null
  }
}

/**
 * deathKey: what makes a death bake the same way from one rebuilt list to another (the victim,
 * the killer, the frame, the body's start, and the fall's style).
 */
export function deathKey(d: Pick<Death3d, 'victim' | 'killer' | 'frame' | 'body'>): string {
  return `${d.victim}|${d.killer}|${d.frame}|${d.body?.start}|${d.body?.fall.kind}`
}


