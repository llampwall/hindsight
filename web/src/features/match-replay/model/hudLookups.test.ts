// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { HUD_WIRES_GROUPS, HUD_WIRES_SCREEN } from './hudWires'
import { HIT_IN_ANIMATION, HIT_TICK_LIST, KILL_ANIMATION, KILL_CONTAINER, parseReticleScreens, RETICLE_BODY, RETICLE_SCREENS_VERSION, type ReticleScreens, type SpecPart } from './reticleScreens'
import { SHIELD_ALERT_GROUP, SHIELD_BAR_GROUP, SHIELD_EMPTY_EXPRESSIONS, SHIELD_HEALTH_GROUP, SHIELD_SCREEN } from './shieldScreen'
import { SLOT_BACKDROP_QUADS, SLOT_ROOT, SLOT_SCREEN } from './slotBackdrop'

// Every HUD screen element the viewer finds by a fixed key, with the name it had when the key was
// taken (`libtool cui <screen>`). A game update can rename an element and keep its id (the slot root
// #f6def3be became #79a28502), so the viewer keys elements by id; this checks each id is still in the
// HUD set, so a lookup that went dead (an element removed or re-keyed) fails here instead of silently
// switching something off on screen. Animations have no id: they are looked up by name, as the game does.
// `screen` is a key of the set's `hud`, or 'template' for the shared reticle template b12b25bd.
interface Lookup { screen: string; id: string; name: string; what: string }
const ELEMENTS: Lookup[] = [
  { screen: 'template', id: HIT_TICK_LIST, name: 'hit_tick_list', what: 'the hit tick list' },
  { screen: 'template', id: KILL_CONTAINER, name: '#2428981b', what: 'the kill marker container' },
  { screen: 'template', id: RETICLE_BODY, name: '#1946c16a', what: 'the reticle body (red-on-target tint)' },
  { screen: HUD_WIRES_SCREEN, id: HUD_WIRES_GROUPS[0], name: '#a45f24bd', what: 'the top wire group' },
  { screen: HUD_WIRES_SCREEN, id: HUD_WIRES_GROUPS[1], name: '#11a7c534', what: 'the bottom wire group' },
  { screen: SHIELD_SCREEN, id: SHIELD_ALERT_GROUP, name: '#8538acf3', what: 'the shield alert group' },
  { screen: SHIELD_SCREEN, id: SHIELD_BAR_GROUP, name: '#cd9666b3', what: 'the shield bar group' },
  { screen: SHIELD_SCREEN, id: SHIELD_HEALTH_GROUP, name: '#7d136844', what: 'the health strip group' },
  { screen: SHIELD_SCREEN, id: SHIELD_EMPTY_EXPRESSIONS[0], name: '#43378592', what: 'a shield-empty expression' },
  { screen: SHIELD_SCREEN, id: SHIELD_EMPTY_EXPRESSIONS[1], name: '#b108c55d', what: 'a shield-empty expression' },
  { screen: SLOT_SCREEN, id: SLOT_ROOT, name: '#79a28502', what: 'the slot root (empty-slot dim state)' },
  { screen: SLOT_SCREEN, id: SLOT_BACKDROP_QUADS[0], name: '#a4c50876', what: 'the slot fill' },
  { screen: SLOT_SCREEN, id: SLOT_BACKDROP_QUADS[1], name: '#a41cfe10', what: 'the slot frame' },
  { screen: SLOT_SCREEN, id: SLOT_BACKDROP_QUADS[2], name: '#ce885514', what: 'the slot dark center' },
  { screen: SLOT_SCREEN, id: SLOT_BACKDROP_QUADS[3], name: '#02fb24f6', what: 'the slot bottom light' },
]
const TEMPLATE_ANIMATIONS = [HIT_IN_ANIMATION, KILL_ANIMATION]

/** missingLookups: one line per looked-up element (or template animation) the set lacks. */
function missingLookups(set: ReticleScreens): string[] {
  const out: string[] = []
  const partOf = (screen: string): SpecPart | undefined => (screen === 'template' ? set.template : set.hud?.[screen])
  for (const l of ELEMENTS) {
    const part = partOf(l.screen)
    if (!part) { out.push(`${l.name} (${l.what}): screen ${l.screen} is not in the set, id ${l.id}`); continue }
    if (part.nodes.some((n) => n.id === l.id)) continue
    const renamed = part.nodes.find((n) => n.name === l.name)
    out.push(`${l.name} (${l.what}): screen ${l.screen}, id ${l.id} missing${renamed ? ` (an element of that name is now ${renamed.id})` : ''}`)
  }
  for (const a of TEMPLATE_ANIMATIONS) if (!set.template.anims.some((x) => x.name === a && x.tracks?.length)) out.push(`animation ${a}: screen template, missing or without tracks`)
  return out
}

describe('missingLookups', () => {
  /** A set holding every looked-up element and animation. */
  const full = (): ReticleScreens => {
    const parts = new Map<string, SpecPart>()
    for (const l of ELEMENTS) {
      const p = parts.get(l.screen) ?? { nodes: [], binds: [], exprs: [], anims: [], states: [] }
      p.nodes.push({ id: l.id, type: 'layout_container_widget', name: l.name, screen: l.id.split(':')[0] })
      parts.set(l.screen, p)
    }
    const template = parts.get('template')!
    template.anims = TEMPLATE_ANIMATIONS.map((name) => ({ name, input: 0, screen: 'b12b25bd', tracks: [{ node: HIT_TICK_LIST, prop: 'prop_opacity', keys: [[0, 1]] }] }))
    parts.delete('template')
    return { template, weapons: {}, hud: Object.fromEntries(parts) }
  }

  it('finds nothing missing in a set that holds every element', () => {
    expect(missingLookups(full())).toEqual([])
  })

  it('names each missing element by name, screen and id, and a re-keyed one by its new id', () => {
    const set = full()
    const slot = set.hud![SLOT_SCREEN]
    slot.nodes = slot.nodes.map((n) => (n.id === SLOT_ROOT ? { ...n, id: 'bd9fbb75:0000000000000000' } : n))
    set.hud![SHIELD_SCREEN].nodes = set.hud![SHIELD_SCREEN].nodes.filter((n) => n.id !== SHIELD_BAR_GROUP)
    delete set.hud![HUD_WIRES_SCREEN]
    set.template.anims = set.template.anims.filter((a) => a.name !== KILL_ANIMATION)
    expect(missingLookups(set)).toEqual([
      `#a45f24bd (the top wire group): screen ${HUD_WIRES_SCREEN} is not in the set, id ${HUD_WIRES_GROUPS[0]}`,
      `#11a7c534 (the bottom wire group): screen ${HUD_WIRES_SCREEN} is not in the set, id ${HUD_WIRES_GROUPS[1]}`,
      `#cd9666b3 (the shield bar group): screen ${SHIELD_SCREEN}, id ${SHIELD_BAR_GROUP} missing`,
      `#79a28502 (the slot root (empty-slot dim state)): screen ${SLOT_SCREEN}, id ${SLOT_ROOT} missing (an element of that name is now bd9fbb75:0000000000000000)`,
      `animation ${KILL_ANIMATION}: screen template, missing or without tracks`,
    ])
  })
})

// The served HUD set (reticle-screens.json, built from the user's install; nothing of it is in the
// repository). RETICLE_SCREENS_JSON names the file; without it this group is skipped. A file of an older
// format is the set before its rebuild and fails the format check; RETICLE_SCREENS_ANY_VERSION=1 skips
// that check to run the lookups against it anyway.
const servedPath = process.env.RETICLE_SCREENS_JSON
const raw: unknown = servedPath ? JSON.parse(readFileSync(servedPath, 'utf8')) : null
const served = raw ? parseReticleScreens(raw) : null
const anyVersion = process.env.RETICLE_SCREENS_ANY_VERSION === '1'

describe.skipIf(!served)('every element the viewer looks up (the served HUD set)', () => {
  it.skipIf(anyVersion)('is a set of the current format', () => {
    expect((raw as { version?: number }).version, 'stale HUD set: rebuild it, or set RETICLE_SCREENS_ANY_VERSION=1').toBe(RETICLE_SCREENS_VERSION)
  })

  it('holds every element and animation the viewer keys', () => {
    expect(missingLookups(served!)).toEqual([])
  })
})
