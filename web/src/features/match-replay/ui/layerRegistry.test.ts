// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { createPageSwitch } from '../model/pageSwitch'
import { CORE_LAYER_GROUPS, createLayerRegistry, flagLayer, levelLayer, switchLayer, type PrefStore } from './layerRegistry'
import { allGroups, allLayers, installLayersHook, pageLayers, registerLayers } from './layersHook'

function fakePrefs(halo: Record<string, string> = {}): PrefStore & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    stored: (k) => data.get(k) ?? null,
    halo: (k) => halo[k] ?? null,
    write: (k, v) => { data.set(k, v) },
    reset: (k) => { data.delete(k) },
  }
}

function build(halo: Record<string, string> = {}) {
  const prefs = fakePrefs(halo)
  const reg = createLayerRegistry([
    levelLayer(prefs, { name: 'hud', label: 'HUD', group: 'hud', key: 'k-hud', fallback: 200, valid: (v) => v >= 0 && v <= 200, onValue: 200 }),
    flagLayer(prefs, { name: 'minimap', label: 'Minimap', group: 'overlay', key: 'k-mini', fallback: true }),
    flagLayer(prefs, { name: 'shot-lines', label: 'Shot lines', group: 'aid', key: 'k-shot', fallback: false }),
    flagLayer(prefs, { name: 'ui-bloom', label: 'UI bloom', group: 'post', key: 'k-uib', fallback: true }),
  ])
  return { prefs, reg }
}

describe('layerRegistry', () => {
  it('lists every layer with its state and default', () => {
    const { reg } = build({ 'k-uib': 'false' })
    expect(reg.list()).toEqual([
      { name: 'hud', label: 'HUD', group: 'hud', on: true, default: true },
      { name: 'minimap', label: 'Minimap', group: 'overlay', on: true, default: true },
      { name: 'shot-lines', label: 'Shot lines', group: 'aid', on: false, default: false },
      // The player's Halo setting is the default a reset returns to.
      { name: 'ui-bloom', label: 'UI bloom', group: 'post', on: false, default: false },
    ])
  })

  it('sets through the store and reads back', () => {
    const { reg, prefs } = build()
    expect(reg.set('shot-lines', true)).toBe(true)
    expect(prefs.data.get('k-shot')).toBe('true')
    expect(reg.set('hud', false)).toBe(false)
    expect(prefs.data.get('k-hud')).toBe('0')
    expect(reg.set('hud', true)).toBe(true)
    expect(prefs.data.has('k-hud')).toBe(false)
    expect(() => reg.set('nope', true)).toThrow(/no layer nope/)
  })

  it('snapshot and restore put back stored values', () => {
    const { reg, prefs } = build()
    prefs.write('k-mini', 'false')
    const snap = reg.snapshot()
    reg.set('minimap', true)
    reg.set('shot-lines', true)
    const after = reg.restore(snap)
    expect(after).toEqual({ hud: true, minimap: false, 'shot-lines': false, 'ui-bloom': true })
    expect(prefs.data.has('k-shot')).toBe(false)
  })

  it('clean turns off every non-post layer and restores its own snapshot', () => {
    const { reg } = build()
    reg.set('shot-lines', true)
    const before = reg.list()
    const r = reg.clean()
    expect(r.off).toEqual(['hud', 'minimap', 'shot-lines'])
    expect(r.stillOn).toEqual([])
    expect(reg.list().filter((l) => l.group !== 'post').every((l) => !l.on)).toBe(true)
    expect(reg.list().find((l) => l.name === 'ui-bloom')?.on).toBe(true)
    expect(reg.cleanSnapshot).not.toBeNull()
    expect(reg.cleanStates).toEqual(Object.fromEntries(before.map((l) => [l.name, l.on])))
    reg.cleanRestore()
    expect(reg.cleanStates).toBeNull()
    expect(reg.list()).toEqual(before)
    expect(reg.cleanSnapshot).toBeNull()
    expect(reg.cleanRestore()).toBeNull()
  })

  it('defaults resets each layer and names the changes', () => {
    const { reg } = build()
    reg.set('shot-lines', true)
    reg.set('minimap', false)
    expect(reg.defaults()).toEqual([
      { name: 'minimap', from: false, to: true },
      { name: 'shot-lines', from: true, to: false },
    ])
    expect(reg.defaults()).toEqual([])
  })

  it('the core list: unique kebab names, labels, the core groups, no feature row', () => {
    const list = createLayerRegistry(pageLayers(fakePrefs())).list()
    expect(list.length).toBeGreaterThan(15)
    expect(new Set(list.map((l) => l.name)).size).toBe(list.length)
    for (const l of list) {
      expect(l.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
      expect(l.label.length).toBeGreaterThan(0)
    }
    expect(new Set(list.map((l) => l.group))).toEqual(new Set(['hud', 'overlay', 'aid', 'chrome', 'post']))
    for (const name of ['hud', 'minimap', 'shot-lines', 'scoreboard', 'page-chrome', 'timeline', 'bloom']) expect(list.map((l) => l.name)).toContain(name)
  })

  it('a page switch layer: set reads back, inverted switches, clean and restore', () => {
    const hidden = createPageSwitch(false)
    const board = createPageSwitch(false)
    const reg = createLayerRegistry([
      switchLayer({ name: 'scoreboard', label: 'Scoreboard', group: 'hud', get: board.get, set: board.set, default: () => board.initial }),
      switchLayer({ name: 'page-chrome', label: 'Page chrome', group: 'chrome', get: () => !hidden.get(), set: (on) => hidden.set(!on), default: () => !hidden.initial }),
    ])
    expect(reg.set('scoreboard', true)).toBe(true)
    expect(board.get()).toBe(true)
    const r = reg.clean()
    expect(r.off).toEqual(['scoreboard', 'page-chrome'])
    // `clean` turns the page chrome off: "UI hidden" on.
    expect(hidden.get()).toBe(true)
    reg.cleanRestore()
    expect(board.get()).toBe(true)
    expect(hidden.get()).toBe(false)
    expect(reg.defaults()).toEqual([{ name: 'scoreboard', from: true, to: false }])
  })

  it('a switch layer that needs something saves its raw switch, not whether it draws now', () => {
    let open = false
    const shown = createPageSwitch(true)
    const l = switchLayer({ name: 'my-card', label: 'My card', group: 'overlay', get: () => open && shown.get(), set: shown.set, default: () => open, raw: shown, onNeeds: 'something open' })
    const reg = createLayerRegistry([l])
    // Nothing open: off and on its default; on cannot hold.
    expect(reg.list()).toEqual([{ name: 'my-card', label: 'My card', group: 'overlay', on: false, default: false, onNeeds: 'something open' }])
    expect(reg.set('my-card', true)).toBe(false)
    const snap = reg.snapshot()
    expect(snap['my-card']).toBe(true)
    open = true
    expect(reg.set('my-card', false)).toBe(false)
    reg.restore(snap)
    expect(reg.list()[0].on).toBe(true)
    shown.set(false)
    reg.defaults()
    expect(shown.get()).toBe(true)
  })

  it('refuses a name used twice', () => {
    const prefs = fakePrefs()
    const a = flagLayer(prefs, { name: 'a', label: 'A', group: 'aid', key: 'k', fallback: false })
    expect(() => createLayerRegistry([a, a])).toThrow(/used twice/)
  })
})

describe('registerLayers — a feature module adds its own rows', () => {
  it('lists a source\'s rows after the core rows, built from the same store', () => {
    const prefs = fakePrefs()
    const list = allLayers(prefs, [(p) => [flagLayer(p, { name: 'my-aid', label: 'My aid', group: 'aid', key: 'k-my', fallback: false })]])
    expect(list.slice(0, -1).map((l) => l.name)).toEqual(pageLayers(prefs).map((l) => l.name))
    const reg = createLayerRegistry(list)
    expect(reg.set('my-aid', true)).toBe(true)
    expect(prefs.data.get('k-my')).toBe('true')
  })

  it('rebuilds the installed hook when a source registers and when it leaves, keeping a held clean', () => {
    let on = true
    const uninstall = installLayersHook()
    try {
      const before = window.__it3dLayers!
      const rowNames = () => window.__it3dLayers!.list().map((l) => l.name)
      expect(rowNames()).not.toContain('my-card')
      const unregister = registerLayers(() => [switchLayer({ name: 'my-card', label: 'My card', group: 'overlay', get: () => on, set: (v) => { on = v }, default: () => true })])
      expect(window.__it3dLayers).not.toBe(before)
      expect(rowNames()).toContain('my-card')
      window.__it3dLayers!.clean()
      expect(on).toBe(false)
      const held = window.__it3dLayers!.cleanSnapshot
      unregister()
      expect(rowNames()).not.toContain('my-card')
      expect(window.__it3dLayers!.cleanSnapshot).toBe(held)
      window.__it3dLayers!.cleanRestore()
    } finally {
      uninstall()
    }
    expect(window.__it3dLayers).toBeUndefined()
  })

  it('a source brings its own group: listed after the core groups, its rows accepted, gone when it leaves', () => {
    const prefs = fakePrefs()
    const mine = { rows: (p: PrefStore) => [flagLayer(p, { name: 'my-row', label: 'My row', group: 'my-group', key: 'k-row', fallback: false })], group: { name: 'my-group', title: 'My group' } }
    expect(allGroups([mine]).map((g) => g.name)).toEqual([...CORE_LAYER_GROUPS.map((g) => g.name), 'my-group'])
    const reg = createLayerRegistry(allLayers(prefs, [mine]), allGroups([mine]))
    expect(reg.groups().at(-1)).toEqual({ name: 'my-group', title: 'My group' })
    expect(reg.list().at(-1)).toMatchObject({ name: 'my-row', group: 'my-group' })
    // Without its group, the same row is refused: a group nobody registered.
    expect(() => createLayerRegistry(allLayers(prefs, [mine.rows]))).toThrow(/group my-group, which is neither a core group nor registered/)

    let on = false
    const uninstall = installLayersHook()
    try {
      expect(window.__it3dLayers!.groups().map((g) => g.name)).toEqual(CORE_LAYER_GROUPS.map((g) => g.name))
      const unregister = registerLayers(() => [switchLayer({ name: 'my-switch', label: 'My switch', group: 'my-group', get: () => on, set: (v) => { on = v }, default: () => false })], { name: 'my-group', title: 'My group' })
      expect(window.__it3dLayers!.groups().at(-1)).toEqual({ name: 'my-group', title: 'My group' })
      expect(window.__it3dLayers!.set('my-switch', true)).toBe(true)
      unregister()
      expect(window.__it3dLayers!.groups().map((g) => g.name)).not.toContain('my-group')
    } finally {
      uninstall()
    }
  })

  it('refuses a source group that reuses a core group\'s name or is not kebab-case', () => {
    expect(() => registerLayers(() => [], { name: 'aid', title: 'Aids again' })).toThrow(/is a core group/)
    expect(() => registerLayers(() => [], { name: 'My Group', title: 'Mine' })).toThrow(/kebab-case/)
  })

  it('refuses a source row whose name a core row uses', () => {
    expect(() => createLayerRegistry(allLayers(fakePrefs(), [(p) => [flagLayer(p, { name: 'minimap', label: 'Again', group: 'overlay', key: 'k', fallback: true })]]))).toThrow(/used twice/)
  })
})