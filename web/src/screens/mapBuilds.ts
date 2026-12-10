// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { serverUrl } from '@/lib/api/client'
import { fetchFetchState, startMatchFetch, type MeshQuality } from '../lib/api/standalone'
import type { MatchRow } from './matchSelectModel'

export function mapKey(row: MatchRow): string {
  return (row.kind === 'stored' ? row.match.mapAssetId || row.match.mapName || row.match.mapModule : row.match.mapAssetId || row.match.map).toLowerCase().trim().replace(/\s*-\s*ranked$/, '')
}

export function recentMaps(rows: MatchRow[]): MatchRow[] {
  const seen = new Set<string>()
  // Five distinct maps from the history, newest first, even when a map has many matches.
  return rows.filter(row => { const key = mapKey(row); if (!key || seen.has(key)) return false; seen.add(key); return true }).slice(0, 5)
}

export function backgroundMaps(rows: MatchRow[], quality: MeshQuality): MatchRow[] {
  return recentMaps(rows).map(recent => rows.find(row => row.kind === 'stored' && mapKey(row) === mapKey(recent)) ?? recent)
    .filter(row => row.match.mapBuild?.[quality]?.state !== 'ready')
}

export async function buildMap(id: string, quality: MeshQuality, background = false, cancelled = () => false): Promise<void> {
  const base = serverUrl(`/api/matches/${encodeURIComponent(id)}`)
  const query = `?quality=${quality}${background ? '&background=1' : ''}`
  const mesh = await fetch(`${base}/mesh/build${query}`, { method: 'POST' })
  if (!mesh.ok) throw new Error(`Map build failed (${mesh.status})`)
  if (cancelled()) { await cancelMap(id, quality); return }
  const variant = await fetch(`${base}/variant/state?quality=${quality}`)
  if (variant.status === 404) {
    const body = await variant.json() as { error?: string }
    if (body.error === 'variant_no_mvar') return
    throw new Error(body.error || 'Variant state unavailable')
  }
  if (!variant.ok) throw new Error(`Variant state failed (${variant.status})`)
  if (cancelled()) return
  const request = await fetch(`${base}/variant/build${query}`, { method: 'POST' })
  if (!request.ok) throw new Error(`Variant build failed (${request.status})`)
  if (cancelled()) await cancelMap(id, quality)
}

export async function fetchFilm(id: string): Promise<void> {
  let state = await startMatchFetch(id)
  while (state.state !== 'ready') {
    if (state.state === 'failed' || state.state === 'idle') throw new Error(state.error || 'Fetch failed')
    await new Promise(resolve => setTimeout(resolve, 2000))
    state = await fetchFetchState(id)
  }
}

export async function cancelMap(id: string, quality: MeshQuality): Promise<void> {
  const base = serverUrl(`/api/matches/${encodeURIComponent(id)}`)
  const results = await Promise.all(['mesh', 'variant'].map(layer => fetch(`${base}/${layer}/cancel?quality=${quality}`, { method: 'POST' })))
  if (results.some(result => !result.ok && result.status !== 404)) throw new Error('Could not cancel build')
}
