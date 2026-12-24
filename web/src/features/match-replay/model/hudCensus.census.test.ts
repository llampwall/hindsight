// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// @vitest-environment node
/**
 * The page side of the HUD coverage census (docs/research/hud-coverage.md). Skipped unless
 * HUD_CENSUS_DIR names a folder holding the Go side's output (internal/weaponicons
 * hud_census_gamefiles_test.go: reticle-screens.json, the export, and hud-census-record.json, the
 * records). Run both through `node tools/hud-census.mjs` on a machine with the game files.
 *
 * Per screen it compares three stages: the RECORD (every element the game's screen and its templates
 * hold), the EXPORT as the viewer merges it (`reticleScreenOf`, `scopeScreenOf`, the corner's layout
 * record) and what the painter DRAWS (`reticlePrims` and `cornerPrims`, the real prim code): a widget
 * draws at a moment when taking it out of its screen takes primitives away. It also tables every widget
 * kind, property, blend mode, binding, visual state and animation the records use against what the
 * code handles. The handled sets come from the code: the kind sets and the data-context switch are
 * read from reticleScreens.ts's source, the moment fields the viewer passes from aimHud.ts's source,
 * and the properties the painter reads are recorded while it runs (node values through proxies, bound
 * values through the binding map). Writes hud-census.json and hud-census-summary.txt into the folder.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_VFOV_RAD, HIT_IN_ANIMATION, HIT_TICK_LIST, KILL_ANIMATION, KILL_CONTAINER, normalizedBloom, parseReticleScreens, reticleCones,
  reticlePrims, reticleScreenOf, scopeScreenOf, servedCornerLayout, setReticleScreens,
  type ReticleMoment, type ReticleScreen, type SpecBind, type SpecNode, type SpecPart, type SpecState,
} from './reticleScreens'
import { cornerBound, cornerPrims, type WeaponCornerState } from './weaponCornerState'
import type { CornerLayout } from './weaponCornerLayout'

const dir = process.env.HUD_CENSUS_DIR

// ---- the record (Go side) ------------------------------------------------------------------------
interface RecNode { id: string; type: string; name: string; screen: string; instance: number; props?: Record<string, string[]>; events?: number; subscreen?: string }
interface RecScreen {
  id: string; kind: 'hip' | 'scope' | 'hud' | 'corner'; owners: string[]; nodes: RecNode[]; placements: Record<string, number>
  missing?: string[]; cycles?: number; unmatchedValues?: number; unmatchedRenames?: number; unusedOverlays?: number
  screenProps?: string[]; stringTracks?: string[]; expressions: number; spec: SpecPart
}

// ---- what the code handles, read from its source -------------------------------------------------
const srcOf = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')

/** A `const NAME = new Set([...])` of reticleScreens.ts. */
function codeSet(src: string, name: string): Set<string> {
  const m = src.match(new RegExp(`const ${name} = new Set\\(\\[([^\\]]*)\\]\\)`))
  if (!m) throw new Error(`reticleScreens.ts: set ${name} not found`)
  return new Set([...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]))
}

/** contextValue's cases: data-context property -> the expression it returns. */
function contextCases(src: string): Map<string, string> {
  const at = src.indexOf('function contextValue(')
  if (at < 0) throw new Error('reticleScreens.ts: contextValue not found')
  const body = src.slice(at, src.indexOf('\n}\n', at))
  const out = new Map<string, string>()
  let pending: string[] = []
  for (const line of body.split('\n')) {
    for (const m of line.matchAll(/case '([^']+)':/g)) pending.push(m[1])
    const r = line.match(/return (.+)$/)
    if (r && pending.length) { for (const p of pending) out.set(p, r[1].trim()); pending = [] }
  }
  return out
}

/** The top-level keys of the moment literal aimHud.ts passes `reticlePrims` after `marker`. */
function momentKeys(src: string, marker: string): Set<string> {
  const at = src.indexOf(marker)
  if (at < 0) throw new Error(`aimHud.ts: ${marker} not found`)
  let i = src.indexOf('{', at + marker.length - 1), depth = 0, cur = ''
  const keys: string[] = []
  for (; i < src.length; i++) {
    const ch = src[i]
    if (ch === '{' || ch === '(') { depth++; if (depth === 1) continue }
    if (ch === '}' || ch === ')') { depth--; if (depth === 0) break }
    if (depth === 1 && ch === ',') { keys.push(cur); cur = ''; continue }
    if (depth === 1) cur += ch
  }
  keys.push(cur)
  return new Set(keys.map((k) => k.split(':')[0].trim()).filter(Boolean))
}

// ---- helpers ---------------------------------------------------------------------------------------
type Tally = Map<string, { count: number; screens: Set<string>; extra?: string }>
const bump = (t: Tally, key: string, screen: string, extra?: string) => {
  const e = t.get(key) ?? { count: 0, screens: new Set<string>(), extra }
  e.count++
  e.screens.add(screen)
  t.set(key, e)
}
const tallyRows = (t: Tally) => [...t.entries()].sort((a, b) => b[1].count - a[1].count).map(([key, v]) => ({ key, count: v.count, screens: v.screens.size, ...(v.extra ? { note: v.extra } : {}) }))

/** The screen without element `id` (its subtree goes with it). */
function without(s: ReticleScreen, id: string): ReticleScreen {
  const children = new Map(s.children)
  const parent = s.nodes.get(id)?.parent
  if (parent && children.has(parent)) children.set(parent, children.get(parent)!.filter((c) => c.id !== id))
  return { ...s, children, roots: s.roots.filter((r) => r.id !== id) }
}

/** `o` behind a proxy that notes "<type>|<prop>" in `read` for every property the painter asks of it. */
function noting<T extends object>(o: T, type: string, read: Set<string>): T {
  return new Proxy(o, { get(target, p, recv) { if (typeof p === 'string') read.add(`${type}|${p}`); return Reflect.get(target, p, recv) as unknown } })
}

/** The screen with every node's values behind proxies that note what the painter reads, and its binding map noting each lookup. */
function instrumented(s: ReticleScreen, read: Set<string>): ReticleScreen {
  const nodes = new Map<string, SpecNode>()
  for (const [id, n] of s.nodes) nodes.set(id, { ...n, r: noting(n.r ?? {}, n.type, read), c: noting(n.c ?? {}, n.type, read), t: noting(n.t ?? {}, n.type, read) })
  const remap = (list: SpecNode[]) => list.map((n) => nodes.get(n.id) ?? n)
  const children = new Map<string, SpecNode[]>()
  for (const [k, v] of s.children) children.set(k, remap(v))
  class Logged<V> extends Map<string, V> {
    override get(key: string) {
      const [id, prop] = key.split('|')
      const t = s.nodes.get(id)?.type
      if (t && prop) read.add(`${t}|${prop}`)
      return super.get(key)
    }
  }
  return { ...s, nodes, children, roots: remap(s.roots), binds: new Logged(s.binds) }
}

const ancestors = (s: ReticleScreen, id: string): SpecNode[] => {
  const out: SpecNode[] = []
  for (let n = s.nodes.get(id), d = 0; n && d < 64; n = n.parent ? s.nodes.get(n.parent) : undefined, d++) out.push(n)
  return out
}

describe.skipIf(!dir || !existsSync(join(dir ?? '', 'hud-census-record.json')))('HUD coverage census', () => {
  it('compares record, export and paint for every screen the export handles', () => {
    const exported = parseReticleScreens(JSON.parse(readFileSync(join(dir!, 'reticle-screens.json'), 'utf8')))
    expect(exported).not.toBeNull()
    setReticleScreens(exported)
    const served = exported!
    const record = JSON.parse(readFileSync(join(dir!, 'hud-census-record.json'), 'utf8')) as { version: number; screens: RecScreen[] }

    const rsrc = srcOf('./reticleScreens.ts')
    const DRAWN = codeSet(rsrc, 'DRAWN'), LAYOUT = codeSet(rsrc, 'LAYOUT'), LOGIC = codeSet(rsrc, 'LOGIC'), DATA_CONTEXTS = codeSet(rsrc, 'DATA_CONTEXTS')
    const CTX = contextCases(rsrc)
    const asrc = srcOf('./aimHud.ts')
    const passed = { hip: momentKeys(asrc, 'return { prims: reticlePrims(screen, {'), scope: momentKeys(asrc, 'return reticlePrims(screen, {') }
    const HIT_SOURCES = new Set(['ishitother', 'ishitfriendly', 'ishitenemyheadshotorcritical'])
    const ROUTING = new Set(['prop_data_context', 'prop_item_source', 'prop_active'])
    // weaponCornerState.ts LAYOUT_PROPS: bound properties the corner's layout solver applied.
    const csrc = srcOf('./weaponCornerState.ts')
    const CORNER_LAYOUT_PROPS = codeSet(csrc, 'LAYOUT_PROPS')
    // A rule probe (arcPrims: `if (to <= from) return`): an arc whose ending angle is below its starting angle.
    const arcBackward: { screen: string; owners: string[]; id: string; name: string; from: number; to: number; drawnAtRest: boolean }[] = []
    const corner: CornerLayout | null = servedCornerLayout()

    // How the painter's code answers a binding's source (reticlePrims' rawValue, mirrored step by step).
    const bindAnswer = (b: SpecBind, s: ReticleScreen | null, kind: 'hip' | 'scope'): { cls: 'input' | 'constant' | 'element' | 'routing' | 'unresolved'; via: string } => {
      // Properties that route data rather than set a value (a data context, a list's item source, a
      // component's active switch): the painter has no use for them; the hit tick list is drawn by its own rule.
      if (ROUTING.has(b.prop)) return { cls: 'routing', via: `routes data (${b.prop})` }
      const src = s && b.sourceNode ? s.nodes.get(b.sourceNode) : undefined
      if (!src || DATA_CONTEXTS.has(src.type) || DATA_CONTEXTS.has(b.sourceType ?? '') || b.ctx) {
        const ret = CTX.get(b.source)
        if (ret === undefined) return { cls: 'unresolved', via: `no value for ${b.source}${src ? ` (${src.type})` : ''}` }
        if (/^-?\d+(\.\d+)?$/.test(ret)) return { cls: 'constant', via: ret }
        const fields = [...ret.matchAll(/moment\.(\w+)/g)].map((m) => m[1])
        if (fields.length && !fields.some((f) => passed[kind].has(f))) return { cls: 'unresolved', via: `input not passed at the ${kind === 'hip' ? 'hip' : 'scope'} (${fields.join(', ')})` }
        return { cls: 'input', via: ret }
      }
      if (src.type === 'expression' && b.source === 'prop_result_value') return s!.exprs.has(src.id) ? { cls: 'element', via: 'expression' } : { cls: 'unresolved', via: 'expression text not exported' }
      if (src.type === 'number_animator' && b.source === 'prop_animated_value') return { cls: 'element', via: 'number_animator' }
      if (src.type === 'decision_maker') return { cls: 'element', via: 'decision_maker' }
      if (DRAWN.has(src.type) || LAYOUT.has(src.type)) return { cls: 'element', via: `${src.type}.${b.source}` }
      return { cls: 'unresolved', via: `source kind ${src.type}.${b.source} not evaluated` }
    }

    const kinds: Tally = new Map(), props: Tally = new Map(), blends: Tally = new Map(), binds: Tally = new Map(), states: Tally = new Map(), anims: Tally = new Map()
    const readProps = new Set<string>()
    const exportedProps = new Set<string>()
    const screensOut: unknown[] = []
    const faults: { screen: string; kind: string; owners: string[]; id: string; name: string; type: string; reason: string }[] = []
    const totals = { screens: 0, recordWidgets: 0, exportedWidgets: 0, drawnAtRest: 0, bindsResolved: 0, bindsConstant: 0, bindsRouting: 0, bindsUnresolved: 0, statesApplied: 0, statesNever: 0, statesEventOnly: 0 }

    for (const rec of record.screens) {
      totals.screens++
      totals.recordWidgets += rec.nodes.length
      const owner = rec.owners[0]
      const s: ReticleScreen | null = rec.kind === 'hip' ? reticleScreenOf(owner) : rec.kind === 'scope' ? scopeScreenOf(owner) : null
      const w = s?.weapon
      // The stage-1 tallies: kinds, properties and blend modes as the record holds them.
      for (const n of rec.nodes) {
        const handled = DRAWN.has(n.type) ? 'drawn' : LAYOUT.has(n.type) ? 'layout' : LOGIC.has(n.type) ? 'logic (draws nothing)' : 'unknown to the code'
        bump(kinds, `${n.type}\t${handled}`, rec.id)
        for (const [pk, names] of Object.entries(n.props ?? {})) for (const p of names) bump(props, `${n.type}\t${p}\t${pk}`, rec.id)
      }
      for (const n of rec.spec.nodes) {
        for (const p of Object.keys(n.r ?? {})) exportedProps.add(`${n.type}|${p}`)
        for (const p of Object.keys(n.c ?? {})) exportedProps.add(`${n.type}|${p}`)
        for (const p of Object.keys(n.t ?? {})) exportedProps.add(`${n.type}|${p}`)
        const bm = n.r?.prop_alpha_blend_mode
        if (bm !== undefined) bump(blends, `prop_alpha_blend_mode=${bm}`, rec.id)
        const tm = n.r?.prop_tint_blend_mode
        if (tm !== undefined) bump(blends, `prop_tint_blend_mode=${tm}`, rec.id)
        if (n.r?.prop_additive_blend !== undefined) bump(blends, `prop_additive_blend=${n.r.prop_additive_blend}`, rec.id)
      }

      const recIds = new Set(rec.nodes.map((n) => n.id))
      const dropped: { id: string; name: string; type: string; stage: string; reason: string }[] = []
      const repeated = Object.entries(rec.placements).filter(([, c]) => c > 1).map(([screen, c]) => ({ screen, record: c, exported: 0 }))
      let exportedCount = 0, drawnRest = 0, drawnAny = 0
      const drawnWhen: Record<string, string[]> = {}
      let note = ''

      if (s && w) {
        exportedCount = s.nodes.size
        for (const r of repeated) r.exported = new Set([...s.nodes.values()].filter((n) => n.screen === r.screen).map((n) => n.id.split('/')[1] ?? '1')).size
        for (const n of rec.nodes) if (!s.nodes.has(n.id)) dropped.push({ id: n.id, name: n.name, type: n.type, stage: 'export', reason: 'not in the merged screen' })
        // The moments, as aimHud.ts passes them (gameReticleAt, gameScopeAt).
        const moments: [string, ReticleMoment][] = []
        if (rec.kind === 'hip') {
          const cones = reticleCones(w, DEFAULT_VFOV_RAD, 0)
          const base: ReticleMoment = { aimCone: cones.aim, bloomCone: cones.bloom, bloom: normalizedBloom(w, 0), outline: { thickness: 1, opacity: 0.6 } }
          moments.push(['rest', base], ['hit', { ...base, hit: { ageMs: 100, kind: 'other' } }], ['headshot', { ...base, hit: { ageMs: 100, kind: 'headshot' } }],
            ['kill', { ...base, kill: { ageMs: 200 } }], ['sprint', { ...base, sprint: { on: true, ageMs: 1000 } }], ['alt', { ...base, alt: { on: true, ageMs: 1000 } }],
            ['bloom', { ...base, bloom: 1, bloomCone: reticleCones(w, DEFAULT_VFOV_RAD, 1).bloom }])
        } else {
          const size = w.magazine ?? 0
          const base: ReticleMoment = { aimCone: 0, bloomCone: 0, sight: { amount: 1, level: 1, mag: w.mags?.[0] ?? 1 }, ammo: size > 0 ? { mag: size, size } : undefined }
          moments.push(['rest', base])
          if ((w.mags?.length ?? 0) > 1) moments.push(['level 2', { ...base, sight: { amount: 1, level: 2, mag: w.mags![1] } }])
          if (size > 0) moments.push(['empty mag', { ...base, ammo: { mag: 0, size } }])
        }
        const drawable = [...s.nodes.values()].filter((n) => DRAWN.has(n.type))
        const ins = instrumented(s, readProps)
        for (const [label, m] of moments) {
          reticlePrims(ins, m)
          const all = reticlePrims(s, m).length
          for (const n of drawable) {
            if (label !== 'rest' && drawnWhen[n.id]) { if (reticlePrims(without(s, n.id), m).length < all) drawnWhen[n.id].push(label); continue }
            if (reticlePrims(without(s, n.id), m).length < all) (drawnWhen[n.id] ??= []).push(label)
          }
        }
        drawnRest = drawable.filter((n) => drawnWhen[n.id]?.includes('rest')).length
        drawnAny = Object.keys(drawnWhen).length
        // Why a widget the record would show at rest draws nothing (the authored values only: bound or animated values are flagged).
        const boundOn = (id: string) => ['prop_visible', 'prop_opacity'].some((p) => s.binds.has(`${id}|${p}`))
        for (const n of s.nodes.values()) {
          if (drawnWhen[n.id]?.includes('rest')) continue
          if (!DRAWN.has(n.type) && LAYOUT.has(n.type)) continue
          if (LOGIC.has(n.type)) continue
          const chain = ancestors(s, n.id)
          const foreign = chain.find((a) => !DRAWN.has(a.type) && !LAYOUT.has(a.type))
          const marker = chain.find((a) => a.id === HIT_TICK_LIST || a.id === KILL_CONTAINER)
          const hidden = chain.find((a) => (a.r?.prop_visible ?? 1) === 0 || (a.r?.prop_opacity ?? 1) <= 0)
          const bound = chain.some((a) => boundOn(a.id))
          let reason: string
          if (foreign) reason = foreign === n ? `kind ${n.type} not drawn` : `under ${foreign.type} ${foreign.name} (not a layout kind)`
          else if (marker) reason = 'event marker: drawn only while a hit or kill plays'
          else if (hidden) reason = `hidden at rest by the record (${hidden === n ? 'itself' : hidden.name})${bound ? ', bound' : ''}`
          else if (/quad_widget$/.test(n.type) && !n.t?.prop_bitmap_reference) reason = 'no bitmap in the record'
          else if (/quad_widget$/.test(n.type) && !served.bitmaps?.[n.t!.prop_bitmap_reference!.replace(/^bitm:/, '')]) reason = 'bitmap not served'
          else if (n.type === 'fui_text_widget') reason = 'text unresolved (no string, or its bound number has no input)'
          else if (n.type === 'fui_numeric_display') reason = 'asciitext unresolved (no input)'
          else if (n.type === 'vectorlinewidget' && (!(n.r?.length) || !(n.r?.strokethickness))) reason = `zero length or thickness at rest${s.binds.has(`${n.id}|length`) || s.binds.has(`${n.id}|strokethickness`) ? ' (bound)' : ''}`
          else reason = `draws nothing at rest${bound ? ' (opacity or visibility bound)' : ' (values or bindings)'}`
          const later = drawnWhen[n.id]
          dropped.push({ id: n.id, name: n.name, type: n.type, stage: 'paint at rest', reason: later ? `${reason}; draws at: ${later.join(', ')}` : reason })
          const visibleByRecord = !foreign && !marker && !hidden
          if (visibleByRecord || (foreign && foreign === n)) faults.push({ screen: rec.id, kind: rec.kind, owners: rec.owners, id: n.id, name: n.name, type: n.type, reason: later ? `${reason}; draws at: ${later.join(', ')}` : reason })
        }

        // Bindings: every record binding, how the code answers it, and those the merge shadows.
        const keyCount = new Map<string, number>()
        for (const b of rec.spec.binds) keyCount.set(`${b.target}|${b.prop}`, (keyCount.get(`${b.target}|${b.prop}`) ?? 0) + 1)
        for (const b of rec.spec.binds) {
          const a = bindAnswer(b, s, rec.kind as 'hip' | 'scope')
          const shadow = (keyCount.get(`${b.target}|${b.prop}`) ?? 0) > 1 ? ' [shadowed: several binds on one target]' : ''
          const targetType = b.target.startsWith('anim:') ? 'anim input' : s.nodes.get(b.target)?.type ?? 'missing target'
          bump(binds, `${b.source}${b.sourceType ? ` (${b.sourceType})` : ''}\t${targetType}.${b.target.startsWith('anim:') ? b.target : b.prop}\t${a.cls}\t${a.via}${shadow}`, rec.id)
          if (a.cls === 'unresolved') totals.bindsUnresolved++
          else if (a.cls === 'constant') totals.bindsConstant++
          else if (a.cls === 'routing') totals.bindsRouting++
          else totals.bindsResolved++
        }
        for (const n of rec.spec.nodes) {
          const a0 = n.r?.startingangle, a1 = n.r?.endingangle
          if (n.type === 'vectorarcwidget' && a0 !== undefined && a1 !== undefined && a1 < a0) arcBackward.push({ screen: rec.id, owners: rec.owners, id: n.id, name: n.name, from: a0, to: a1, drawnAtRest: !!drawnWhen[n.id]?.includes('rest') })
        }
        // States: the rule reticlePrims plays them by (template states at the hip: sprint and the hit kinds only).
        const recStates: SpecState[] = rec.spec.states
        for (const st of recStates) {
          const isTemplate = rec.kind === 'hip' && st.trigger.screen && (st.trigger.screen === 'b12b25bd' || st.trigger.screen === '4efa13cc')
          const src = st.trigger.source
          let status: string
          if (src === 'issprinting') status = 'applied: sprint (film)'
          else if (src === 'isinaltmode') status = 'applied: alt mode (film, or the sight)'
          else if (isTemplate && HIT_SOURCES.has(src)) status = 'event: on a hit tick (snapped to its end)'
          else if (isTemplate) status = 'never: a template state the hip does not play'
          else if (!src || src.startsWith('#0000')) status = 'never: trigger unnamed'
          else if ((st.trigger.conv ?? 0) > 1) status = 'never: comparison trigger (conv 2) not evaluated'
          else {
            const a = bindAnswer(st.trigger, s, rec.kind as 'hip' | 'scope')
            status = a.cls === 'unresolved' ? `never: ${a.via}` : a.cls === 'constant' ? `constant ${a.via}: ${(Number(a.via) !== 0) !== (st.trigger.conv === 1) ? 'always on' : 'never on'}` : `applied: when ${a.via} (snapped to its end)`
          }
          const changes = [...new Set((st.anim.tracks ?? []).map((t) => t.prop))].sort().join(',') || '(no tracks)'
          bump(states, `${st.group}\t${src}${st.trigger.conv ? ` conv ${st.trigger.conv}` : ''}\t${status}\t${changes}`, rec.id, rec.owners.join(' '))
          if (status.startsWith('applied') || (status.startsWith('constant') && status.endsWith('always on'))) totals.statesApplied++
          else if (status.startsWith('event')) totals.statesEventOnly++
          else totals.statesNever++
        }
        // Overlay animations: played by an event, by an input value, or not at all.
        for (const [name, an] of s.anims) {
          const tracks = an.tracks ?? []
          const eased = tracks.filter((t) => t.fn?.some((f) => f)).length
          const looped = tracks.filter((t) => (t.iterations ?? 0) > 1 || (t.ending ?? 0) !== 0).length
          let status: string
          if (name === HIT_IN_ANIMATION || name === KILL_ANIMATION) status = 'played: event (hit, kill)'
          else if (s.animInputs.has(name)) {
            const a = bindAnswer(s.animInputs.get(name)!, s, rec.kind as 'hip' | 'scope')
            const src = s.animInputs.get(name)!.source
            status = a.cls === 'unresolved' ? `ignored: input ${src} (${a.via})` : a.cls === 'constant' ? `held: input ${src} is the constant ${a.via}` : `played: input ${src}`
          } else status = 'ignored: no input binding, not an event the viewer plays'
          bump(anims, `${name}\t${status}\t${tracks.length} tracks${eased ? `, ${eased} eased (played linear)` : ''}${looped ? `, ${looped} looping or with an ending (not honored)` : ''}`, rec.id)
        }
      } else if (rec.kind === 'corner' && corner) {
        const specIds = new Set(Object.keys(corner.spec.nodes))
        const placed = new Set(Object.values(corner.widgets).map((x) => x.node ?? '').filter(Boolean))
        exportedCount = [...recIds].filter((id) => placed.has(id) || [...placed].some((p) => p.startsWith(`${id}/`))).length
        for (const r of repeated) r.exported = new Set(Object.values(corner.widgets).filter((x) => x.node?.startsWith(r.screen)).map((x) => x.instance ?? '')).size
        for (const n of rec.nodes) {
          if (!specIds.has(n.id)) dropped.push({ id: n.id, name: n.name, type: n.type, stage: 'export', reason: 'not in the layout record spec' })
          else if (!placed.has(n.id) && ![...placed].some((p) => p.startsWith(`${n.id}/`))) dropped.push({ id: n.id, name: n.name, type: n.type, stage: 'export', reason: 'in the spec, no widget placed by the solver' })
        }
        // The painter at rest and in two more cases (a stowed weapon, the equipment slot filled).
        const state = (over: Partial<Omit<WeaponCornerState, 'bound'>> = {}): WeaponCornerState => {
          const st: Omit<WeaponCornerState, 'bound'> = { held: { sprite: 2 }, stowed: null, ammo: { magazine: '15', reserve: '45' }, padding: 2, slots: { grenade: { filled: true, sprite: 0, count: 2 }, equipment: { filled: false, sprite: null, count: null } }, nameTag: null, hudOpacity: 100, ...over }
          return { ...st, bound: cornerBound(st) }
        }
        const proxied: CornerLayout = { ...corner, spec: { ...corner.spec, nodes: Object.fromEntries(Object.entries(corner.spec.nodes).map(([k, n]) => [k, { ...n, r: noting(n.r ?? {}, n.type, readProps), c: noting(n.c ?? {}, n.type, readProps), t: noting(n.t ?? {}, n.type, readProps) }])) } }
        const cases: [string, WeaponCornerState][] = [['rest', state()], ['stowed', state({ stowed: { sprite: 5 } })], ['equipment', state({ slots: { grenade: { filled: true, sprite: 0, count: 2 }, equipment: { filled: true, sprite: 1, count: 1 } } })]]
        const skips = new Map<string, string>()
        const isContainer = (type: string) => type.endsWith('container_widget') || type === 'viewonlylistwidget' || type === 'viewonlylistitemwidget'
        for (const [label, st] of cases) {
          // A widget draws in cornerPrims' loop unless it is a container or lands in `skipped` or `hidden`;
          // numeric displays draw through their digit cells (`drawn`).
          const out = new Set<string>()
          const unseen = new Set<string>()
          for (const layer of ['static', 'live'] as const) {
            const p = cornerPrims(proxied, st, layer)
            for (const d of p.drawn) out.add(d.id)
            for (const k of [...p.skipped, ...p.hidden]) unseen.add(k.id)
            if (label === 'rest') for (const k of [...p.skipped, ...p.hidden]) skips.set(k.id, `${p.skipped.includes(k) ? 'skipped' : 'hidden'}: ${k.reason}`)
          }
          for (const [id, wd] of Object.entries(corner.widgets)) if (!isContainer(wd.type) && wd.type !== 'fui_numeric_display' && !unseen.has(id)) out.add(id)
          for (const id of out) {
            const list = (drawnWhen[id] ??= [])
            if (!list.includes(label)) list.push(label)
          }
        }
        drawnRest = Object.values(drawnWhen).filter((l) => l.includes('rest')).length
        drawnAny = Object.keys(drawnWhen).length
        note = `drawn counts are widget instances of the layout record (${Object.keys(corner.widgets).length} widgets, ${Object.values(corner.widgets).filter((x) => isContainer(x.type)).length} containers), not record elements`
        for (const [wid, reason] of skips) {
          const wd = corner.widgets[wid]
          const later = drawnWhen[wid]
          const why = later ? `${reason}; draws at: ${later.join(', ')}` : reason
          dropped.push({ id: wid, name: wd?.name ?? '', type: wd?.type ?? '', stage: 'paint at rest', reason: why })
          // A widget the state hides (an empty slot, a flag off) is the record's own rule, not a fault.
          if (reason.startsWith('skipped') && !reason.startsWith('skipped: hidden')) faults.push({ screen: rec.id, kind: rec.kind, owners: rec.owners, id: wid, name: wd?.name ?? '', type: wd?.type ?? '', reason: why })
        }
        for (const b of rec.spec.binds) {
          const named = corner.bindings[b.source]
          const supplied = named && Object.values(state().bound).some((v) => v && named.name in v)
          // cornerPrims applies `hudopacity` by name (hudOpacityAbove) and leaves LAYOUT_PROPS to the solver.
          const cls = b.source === 'hudopacity' ? 'input' : CORNER_LAYOUT_PROPS.has(b.prop) ? 'routing' : !named ? 'unresolved' : supplied ? 'input' : named.normal !== undefined ? 'constant' : 'unresolved'
          const via = b.source === 'hudopacity' ? 'HUD Opacity setting (hudOpacityAbove)' : cls === 'routing' ? `solver (${b.prop})` : named ? `corner: ${named.name}${supplied ? ' (state)' : named.normal !== undefined ? ` (record normal ${named.normal})` : ''}` : 'no named binding in the layout record'
          bump(binds, `${b.source}\t${b.prop}\t${cls}\t${via}`, rec.id)
          if (cls === 'unresolved') totals.bindsUnresolved++
          else if (cls === 'constant') totals.bindsConstant++
          else if (cls === 'routing') totals.bindsRouting++
          else totals.bindsResolved++
        }
        for (const st of rec.spec.states) {
          const colorTracks = (st.anim.tracks ?? []).filter((t) => t.color)
          const named = corner.bindings[st.trigger.source]
          const exportedState = corner.spec.states.some((x) => x.trigger.source === st.trigger.source && x.group === st.group && x.anim.name === st.anim.name)
          let status: string
          if (!exportedState) status = 'never: not in the layout record (no color track)'
          else if (st.trigger.sourceType === '#6dd6e2eb') status = 'applied: list item (the slot\'s one item)'
          else if (st.trigger.sourceNode && !st.trigger.ctx) status = 'never: trigger from an element, not evaluated'
          else if (!named) status = `never: trigger ${st.trigger.source} has no named binding`
          else status = `applied: ${named.name} (color tracks${colorTracks.length ? '' : ' none'}; reals only in the ability slots)`
          const changes = [...new Set((st.anim.tracks ?? []).map((t) => t.prop))].sort().join(',') || '(no tracks)'
          bump(states, `${st.group}\t${st.trigger.source}${st.trigger.conv ? ` conv ${st.trigger.conv}` : ''}\t${status}\t${changes}`, rec.id, 'weapon corner')
          if (status.startsWith('applied')) totals.statesApplied++
          else totals.statesNever++
        }
        for (const an of rec.spec.anims) bump(anims, `${an.name}\tdropped at export: the layout record carries no animations\t${an.tracks?.length ?? 0} tracks`, rec.id)
      } else {
        exportedCount = served.hud?.[rec.id]?.nodes.length ?? 0
        note = 'drawn by its own painter (shield, slot backdrop, wires, cradle through the corner); not counted here'
      }
      totals.exportedWidgets += exportedCount
      totals.drawnAtRest += drawnRest
      screensOut.push({
        id: rec.id, kind: rec.kind, owners: rec.owners,
        widgets: { record: rec.nodes.length, exported: exportedCount, drawnAtRest: s || rec.kind === 'corner' ? drawnRest : null, drawnInAnyMoment: s || rec.kind === 'corner' ? drawnAny : null },
        drawableInRecord: rec.nodes.filter((n) => DRAWN.has(n.type)).length,
        unsupported: s?.unsupported ?? [], repeated, subscreens: rec.nodes.filter((n) => n.subscreen).map((n) => ({ id: n.id, name: n.name, screen: n.subscreen })),
        missingTemplates: rec.missing ?? [], unusedOverlays: rec.unusedOverlays ?? 0, screenProps: rec.screenProps ?? [], stringTracks: rec.stringTracks ?? [],
        unmatched: { values: rec.unmatchedValues ?? 0, renames: rec.unmatchedRenames ?? 0 },
        expressions: { record: rec.expressions, exported: s ? s.exprs.size : null },
        binds: { record: rec.spec.binds.length, merged: s ? s.binds.size + s.animInputs.size : null },
        states: { record: rec.spec.states.length, merged: s ? s.states.length : null },
        anims: { record: rec.spec.anims.length, merged: s ? s.anims.size : null },
        drawnWhen, dropped, ...(note ? { note } : {}),
      })
    }
    // Properties: read by a painter while it ran, carried in the export but never read, or not carried at all.
    const propRows = [...props.entries()].map(([key, v]) => {
      const [type, prop, pk] = key.split('\t')
      const status = readProps.has(`${type}|${prop}`) ? 'handled (read)' : exportedProps.has(`${type}|${prop}`) ? 'carried but ignored' : pk === 'strings' || pk === 'events' ? 'dropped at export (kind not carried)' : 'dropped at export'
      return { type, prop, kind: pk, widgets: v.count, screens: v.screens.size, status }
    }).sort((a, b) => b.widgets - a.widgets)
    const out = {
      version: record.version, totals,
      code: { drawn: [...DRAWN], layout: [...LAYOUT], logic: [...LOGIC], dataContexts: [...DATA_CONTEXTS], contextValues: Object.fromEntries(CTX), momentAtHip: [...passed.hip], momentAtScope: [...passed.scope] },
      screens: screensOut, faults, probes: { arcEndBelowStart: arcBackward }, kinds: tallyRows(kinds), properties: propRows, blendModes: tallyRows(blends), bindings: tallyRows(binds), states: tallyRows(states), animations: tallyRows(anims),
    }
    writeFileSync(join(dir!, 'hud-census.json'), JSON.stringify(out, null, 1))
    const lines: string[] = []
    lines.push(`HUD census, export format ${record.version}: ${JSON.stringify(totals)}`)
    for (const sc of screensOut as { id: string; kind: string; owners: string[]; widgets: Record<string, number | null>; repeated: unknown[] }[]) lines.push(`${sc.id} ${sc.kind.padEnd(6)} record ${sc.widgets.record} exported ${sc.widgets.exported} rest ${sc.widgets.drawnAtRest ?? '-'} any ${sc.widgets.drawnInAnyMoment ?? '-'} ${sc.owners.slice(0, 4).join(' ')}${sc.owners.length > 4 ? ` +${sc.owners.length - 4}` : ''}`)
    lines.push(`faults (record-visible or unknown-kind widgets that draw nothing at rest): ${faults.length}`)
    for (const f of faults) lines.push(`  ${f.screen} ${f.owners[0]} ${f.type} ${f.name} ${f.id}: ${f.reason}`)
    lines.push(`arcs whose ending angle is below their starting angle (arcPrims draws none): ${arcBackward.length}`)
    for (const a of arcBackward) lines.push(`  ${a.screen} ${a.owners.join(' ')} ${a.name} ${a.id} ${a.from} -> ${a.to}${a.drawnAtRest ? ' (drawn at rest?)' : ''}`)
    lines.push('kinds:'); for (const k of out.kinds) lines.push(`  ${k.count}\t${k.screens}\t${k.key}`)
    lines.push('properties not handled:'); for (const p of propRows.filter((r) => !r.status.startsWith('handled'))) lines.push(`  ${p.widgets}\t${p.screens}\t${p.type}\t${p.prop}\t${p.kind}\t${p.status}`)
    lines.push('blend modes:'); for (const b of out.blendModes) lines.push(`  ${b.count}\t${b.screens}\t${b.key}`)
    lines.push('bindings:'); for (const b of out.bindings) lines.push(`  ${b.count}\t${b.screens}\t${b.key}`)
    lines.push('states:'); for (const b of out.states) lines.push(`  ${b.count}\t${b.screens}\t${b.key}\t${b.note ?? ''}`)
    lines.push('animations:'); for (const b of out.animations) lines.push(`  ${b.count}\t${b.screens}\t${b.key}`)
    writeFileSync(join(dir!, 'hud-census-summary.txt'), lines.join('\n') + '\n')
    console.log(lines.slice(0, 60).join('\n'))
    expect(totals.screens).toBeGreaterThan(0)
  }, 600_000)
})
