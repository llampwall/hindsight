// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * Locale — standalone stand-in for LevelUp's generated `lib/i18n/locale`.
 *
 * LevelUp derives this list from `config/locales.toml` at build time. This viewer ships
 * English (default and fallback) and French, and keeps the same shape (a union type + a
 * known-locales list): another language is one entry here plus one table per typed text
 * dictionary, which the compiler then demands.
 */

export const KNOWN_LOCALES = ['en', 'fr'] as const

export type Locale = (typeof KNOWN_LOCALES)[number]

export const DEFAULT_LOCALE: Locale = 'en'
export const FALLBACK_LOCALE: Locale = 'en'

export function isKnownLocale(segment: string): segment is Locale {
  return (KNOWN_LOCALES as readonly string[]).includes(segment)
}

export function normalizeLocale(value: string | null | undefined): Locale {
  const primary = (value ?? '').trim().toLowerCase().split(/[-_,;\s]/)[0]
  return isKnownLocale(primary) ? primary : DEFAULT_LOCALE
}
