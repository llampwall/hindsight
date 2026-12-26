// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * Measurement only. Record a warm, fixed-view interval, then repeat exactly those film samples
 * on the same scene after the same lead-in. The viewer creates nothing unless the experiment
 * explicitly calls recordPlacement. The producer and its consumers never run concurrently.
 *
 * Replace just the decisions inside the three action layers. Reapply the live instance arrays,
 * probe points, models, lights and plays. Pool resets, uploads, generator history, camera, GPU
 * and passes remain live. Check the first normal picture after replay as well as the interval.
 * This prices application on one worker. A producer, transport and misses would cost extra.
 */
import type { Matrix4 } from 'three'
import type { Pool } from './particleDraw3d'

interface Layer { update(frame: number): void }
type Role = 'shots' | 'flights' | 'idle'
type Layers = Partial<Record<Role, Layer>>
type Apply = () => void
type Args = unknown[]
type Method = (...args: Args) => unknown
type Picture = { layer: Layer; frame: number; guard: string; commands: Apply[] }
type TrailPath = (age: number, at: Matrix4) => boolean

// Hook only these live receivers in an explicitly armed diagnostic. A renamed or missing
// receiver must invalidate the measurement rather than silently omit the work.
function member<T>(owner: object, key: string): T {
  const value = Reflect.get(owner, key)
  if (value == null) throw new Error(`placement replay: no ${key}`)
  return value as T
}

function replace(owner: object, key: string, method: Method, undo: Apply[]): void {
  const own = Object.getOwnPropertyDescriptor(owner, key)
  if (typeof member(owner, key) !== 'function' || (own && !own.configurable)) throw new Error(`placement replay: cannot hook ${key}`)
  Object.defineProperty(owner, key, { value: method, configurable: true, writable: true })
  undo.push(() => {
    if (own) Object.defineProperty(owner, key, own)
    else Reflect.deleteProperty(owner, key)
  })
}

function copyValue(v: unknown): unknown {
  if (!v || typeof v !== 'object') return v
  const clone = Reflect.get(v, 'clone')
  if (typeof clone === 'function') return clone.call(v)
  if (Array.isArray(v)) return v.map(copyValue)
  if (Object.getPrototypeOf(v) !== Object.prototype) throw new Error('placement replay: unknown transient input')
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copyValue(x)]))
}

// Preserve identity of library entries, files, flight keys and models. Snapshot only the mutable
// arguments. A strip path captures scratch from its parent, so record the matrix answers it gave.
function recordCall(owner: object, method: Method, args: Args, copy: readonly number[], path: number, commands: Apply[]): unknown {
  const saved = args.slice()
  for (const i of copy) if (i < args.length) saved[i] = copyValue(args[i])
  const original = args[path] as TrailPath | null
  if (!original) {
    commands.push(() => { method.apply(owner, saved) })
    return method.apply(owner, args)
  }
  const samples: { age: number; at: Matrix4 | null }[] = []
  args[path] = (age: number, at: Matrix4) => {
    const ok = original(age, at)
    samples.push({ age, at: ok ? at.clone() : null })
    return ok
  }
  let i = 0
  saved[path] = (age: number, at: Matrix4) => {
    const sample = samples[i++]
    if (!sample || !Object.is(age, sample.age)) throw new Error('placement replay: strip ages changed')
    if (sample.at) at.copy(sample.at)
    return sample.at !== null
  }
  commands.push(() => {
    i = 0
    method.apply(owner, saved)
    if (i !== samples.length) throw new Error('placement replay: strip history changed')
  })
  return method.apply(owner, args)
}

// Called just before end(), after the last write. Preserve the lit probe in double precision.
// Restore the same active prefix before end() runs on replay, including zero via begin().
function saveRows(pool: Pool, commands: Apply[]): number {
  const n = pool.n
  if (!n) return 0
  const arrays = [pool.mesh.instanceMatrix, pool.color, pool.params, pool.bill, pool.rand, pool.alphaBW]
  const rows = arrays.map(a => a.array.slice(0, n * a.itemSize))
  const probe = pool.at?.clone()
  const mesh = pool.mesh
  const ready = pool.ready
  commands.push(() => {
    if (pool.n || pool.mesh !== mesh || pool.ready !== ready) throw new Error('placement replay: particle pool changed')
    pool.n = n
    if (probe) pool.at!.copy(probe)
    for (let j = 0; j < arrays.length; j++) arrays[j].array.set(rows[j])
  })
  return rows.reduce((sum, a) => sum + a.byteLength, probe ? 24 : 0)
}

/**
 * A short synchronous run. guard() identifies current view, scene/resource generation and settings.
 * Give both runs the same warm lead-in and exact frame numbers. A mismatch aborts the experiment
 * and removes all hooks. Use a private fixture and discard a failed lap.
 */
export function recordPlacement(layers: Layers, guard: () => string, run: () => void) {
  const entries = Object.entries(layers) as [Role, Layer][]
  if (!entries.length || new Set(Object.values(layers)).size !== entries.length) throw new Error('placement replay: choose distinct layers')
  const rows: Picture[] = []
  let bytes = 0
  const counts = { shots: 0, flights: 0, idle: 0 }
  let current: Picture | null = null
  const undo: Apply[] = []
  const seen = new Map<object, Set<string>>()
  let nested = false

  function watch(owner: object, name: string, copy: number[] = [], path = -1, before?: (commands: Apply[]) => void): void {
    const keys = seen.get(owner) ?? new Set<string>()
    if (keys.has(name)) return
    keys.add(name)
    seen.set(owner, keys)
    const original = member<Method>(owner, name)
    replace(owner, name, function (this: object, ...args) {
      if (!current || nested) return original.apply(this, args)
      nested = true
      try {
        before?.(current.commands)
        return recordCall(this, original, args, copy, path, current.commands)
      } finally { nested = false }
    }, undo)
  }

  function effects(holder: object, idle: boolean): void {
    const pools = member<object>(holder, 'pools')
    const generators = member<object>(holder, idle ? 'generators' : 'gens')
    const trails = member<object>(holder, 'trails')
    const save = (commands: Apply[]) => {
      for (const p of member<Map<string, Pool | null>>(pools, 'pools').values()) if (p) bytes += saveRows(p, commands)
    }
    if (idle) {
      for (const p of [pools, generators, trails]) {
        watch(p, 'begin')
        watch(p, 'end', [], -1, p === pools ? save : undefined)
      }
      watch(holder, 'updateFlares')
    } else {
      watch(holder, 'begin')
      watch(holder, 'end', [], -1, save)
      watch(member(holder, 'lit'), 'play', [3])
      watch(member(holder, 'beams'), 'play', [3, 4, 6])
      watch(member(holder, 'decals'), 'add', [2, 3, 4])
      watch(member(holder, 'tracers'), 'draw', [0, 4, 5])
      const contrails = member<object>(holder, 'contrails')
      watch(contrails, 'setFiles')
      watch(contrails, 'play', [2], 5)
    }
    const flares = Reflect.get(holder, idle ? 'flares' : 'padFlares')
    if (flares) watch(flares, 'place', [1, 2, 3])
    watch(generators, 'play', [3, 9])
    watch(trails, 'setFiles')
    watch(trails, 'play', [2, 4], 6)
  }

  function instrument(role: Role, layer: Layer): void {
    const ctx = member<object>(layer, 'ctx')
    watch(member(ctx, 'flashes'), 'add', [0, 1])
    watch(member(ctx, 'root'), 'updateWorldMatrix')
    if (role === 'idle') effects(layer, true)
    else {
      const holder = member<object>(layer, 'game')
      effects(holder, false)
      for (const pool of member<readonly object[]>(layer, 'pools')) {
        if (pool === holder) continue
        watch(pool, 'begin')
        watch(pool, 'add', pool === Reflect.get(layer, 'explosions') ? [0, 4] : [0, 1, 2, 3])
        watch(pool, 'end')
      }
      if (role === 'flights') {
        const models = member<object>(layer, 'models')
        watch(models, 'begin')
        watch(models, 'add', [1, 2])
      }
    }
    const original = layer.update
    replace(layer, 'update', (at) => {
      if (current || typeof at !== 'number' || !Number.isFinite(at)) throw new Error('placement replay: unexpected update')
      const picture = { frame: at, layer, guard: guard(), commands: [] as Apply[] }
      current = picture
      try { original.call(layer, at) } finally { current = null }
      if (!picture.commands.length) throw new Error('placement replay: no outputs')
      rows.push(picture)
      counts[role]++
    }, undo)
  }

  const restore = () => { while (undo.length) undo.pop()!() }
  try {
    for (const [role, layer] of entries) instrument(role, layer)
    run()
    for (const [role] of entries) if (!counts[role]) throw new Error(`placement replay: no ${role} frames`)
  } finally { restore() }

  let playing = false
  return {
    counts,
    particleBytes: bytes,
    calls: rows.reduce((s, r) => s + r.commands.length, 0),
    replay(play: () => void) {
      if (playing) throw new Error('placement replay: already running')
      playing = true
      let i = 0
      try {
        for (const [role, layer] of entries) {
          replace(layer, 'update', (at) => {
            const row = rows[i++]
            if (!row || row.layer !== layer || !Object.is(row.frame, at) || row.guard !== guard()) throw new Error(`placement replay: mismatch at ${role} update ${i}`)
            if (role === 'idle') {
              member<unknown[]>(layer, 'debugRows').length = 0
              member<unknown[]>(layer, 'fadeRows').length = 0
            }
            for (let j = 0; j < row.commands.length; j++) row.commands[j]()
          }, undo)
        }
        play()
        if (i !== rows.length) throw new Error(`placement replay: consumed ${i} of ${rows.length} updates`)
      } finally {
        playing = false
        restore()
      }
    },
  }
}
