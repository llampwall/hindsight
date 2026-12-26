// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * matchIndexModel — the words and fraction for the server's match index rebuild (a store moved
 * or copied in: the server reads every match folder once, done of total), shown wherever the
 * match list is waited on (the home screen, the match list).
 */
import type { IndexingProgress } from '../lib/api/standalone'

const count = (n: number) => n.toLocaleString('en-US')

/** "Reading the match store: 1,234 of 5,000 matches". */
export function indexingLabel(p: IndexingProgress): string {
  return `Reading the match store: ${count(p.done)} of ${count(p.total)} matches`
}

/** "Reading match details: 1,234 of 5,000": the list is there, its modes and scores still come in. */
export function detailsLabel(p: IndexingProgress): string {
  return `Reading match details: ${count(p.done)} of ${count(p.total)}`
}

/** The bar's fraction, or null (indeterminate) before the total is known. */
export function indexingFraction(p: IndexingProgress): number | null {
  if (p.total <= 0) return null
  return Math.min(1, Math.max(0, p.done / p.total))
}
