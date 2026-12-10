// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * What a host's language gets: its `host.locale` goes through `normalizeLocale`, then selects a
 * row of the typed text tables. French is a known language, English stays the default and the
 * fallback, and both tables keep exactly the same shape in every language.
 */
import { describe, expect, it } from 'vitest'

import { DEFAULT_LOCALE, FALLBACK_LOCALE, KNOWN_LOCALES, normalizeLocale } from '@/lib/i18n/locale'
import { pickText } from '@/lib/i18n/pickText'

import { REPLAY_TEXT } from './i18n'
import { SCENE3D_TEXT } from './scene3dText'

/** The shape of a value: object keys recursively, `function` for a formatter, `string` for a text. */
function shapeOf(value: unknown): unknown {
  if (typeof value === 'function') return 'function'
  if (typeof value === 'string') return 'string'
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, shapeOf(v)]),
    )
  }
  return typeof value
}

/** Every string of a table, with the path that leads to it. */
function stringsOf(value: unknown, path = ''): [string, string][] {
  if (typeof value === 'string') return [[path, value]]
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => stringsOf(v, path ? `${path}.${k}` : k))
  }
  return []
}

describe('known languages', () => {
  it('English is the default and the fallback; French is known', () => {
    expect(DEFAULT_LOCALE).toBe('en')
    expect(FALLBACK_LOCALE).toBe('en')
    expect(KNOWN_LOCALES).toEqual(['en', 'fr'])
  })

  it.each(['fr', 'FR', 'fr-FR', 'fr_CA', ' fr-BE ', 'fr-FR,fr;q=0.9'])('a host in %j is French', (code) => {
    expect(normalizeLocale(code)).toBe('fr')
  })

  it.each(['en', 'en-US', 'de', 'de-CH', 'xx', '', '   ', null, undefined])('%j gets English', (code) => {
    expect(normalizeLocale(code)).toBe('en')
  })
})

describe('the texts a host receives', () => {
  it('a French host gets the French scene texts, fr-FR included', () => {
    for (const code of ['fr', 'fr-FR']) {
      const t = SCENE3D_TEXT[normalizeLocale(code)]
      expect(t.loadingAssets).toBe('Chargement des modèles et des armures…')
      expect(t.loadingMaterials).toBe('Décodage des textures…')
      expect(t.loadingIndex).toBe('Préparation de la carte…')
      expect(t.cameraFirst).toBe('Première personne')
      expect(t.cameraThird).toBe('Troisième personne')
      expect(t.cameraFree).toBe('Vue libre')
      expect(t.loadingFmt(42, 224)).toBe('Carte 3D : 42 % sur 224 Mo')
    }
  })

  it('a French host gets the French replay texts', () => {
    const t = REPLAY_TEXT[normalizeLocale('fr-FR')]
    expect(t.title).toBe('Rejeu 2D')
    expect(t.fdaTooltipFmt('3 / 1 / 2', '4,3')).toBe('3 / 1 / 2 — FDA 4,3')
    expect(t.padEquipmentFamily.powerup_overshield).toBe('Surbouclier')
    expect(t.equipmentUsage.outcomeTotalTakenFmt(1)).toBe('1 objet pris')
    expect(t.equipmentUsage.outcomeTotalTakenFmt(3)).toBe('3 objets pris')
  })

  it('an unknown language falls back to English, texts unchanged', () => {
    for (const code of ['de', 'xx-YY', '', null, undefined]) {
      const locale = normalizeLocale(code)
      expect(SCENE3D_TEXT[locale]).toBe(SCENE3D_TEXT.en)
      expect(REPLAY_TEXT[locale]).toBe(REPLAY_TEXT.en)
    }
    expect(SCENE3D_TEXT[normalizeLocale('de')].loadingAssets).toBe('Loading models and armor…')
    expect(REPLAY_TEXT[normalizeLocale('de')].title).toBe('2D replay')
  })

  it('a document label without French falls back to English, and French is read when present', () => {
    expect(pickText({ en: 'Sniper' }, 'fr')).toBe('Sniper')
    expect(pickText({ en: 'Sniper', fr: 'S7 Sniper' }, 'fr')).toBe('S7 Sniper')
    expect(pickText({ en: 'Sniper', fr: 'S7 Sniper' }, 'en')).toBe('Sniper')
  })
})

describe('parity between languages', () => {
  it('every language carries the same keys, nested keys and formatters', () => {
    for (const locale of KNOWN_LOCALES) {
      expect(shapeOf(REPLAY_TEXT[locale]), `REPLAY_TEXT.${locale}`).toEqual(shapeOf(REPLAY_TEXT.en))
      expect(shapeOf(SCENE3D_TEXT[locale]), `SCENE3D_TEXT.${locale}`).toEqual(shapeOf(SCENE3D_TEXT.en))
    }
  })

  it('no French text is empty, and French is not a copy of English', () => {
    for (const [name, table] of [['REPLAY_TEXT', REPLAY_TEXT], ['SCENE3D_TEXT', SCENE3D_TEXT]] as const) {
      const fr = stringsOf(table.fr)
      const en = new Map(stringsOf(table.en))
      expect(fr.filter(([, v]) => v.trim() === ''), `${name} empty`).toEqual([])
      const copies = fr.filter(([path, v]) => v.length > 12 && v === en.get(path)).map(([path]) => path)
      expect(copies, `${name} left in English`).toEqual([])
    }
  })
})
