// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

/**
 * Importing and exporting `.film` files from the match library.
 *
 * Import: `POST /api/films/import` (the server opens the native file dialog), then the job is
 * followed through the fetch state (`GET /api/matches/{id}/fetch/state`: copying, building, ready
 * or failed). A film that does not name its map answers `needs_map` with the maps to choose
 * from; the choice re-posts the same path with the map. Export: `POST
 * /api/matches/{id}/film/export` (the server opens the native save dialog).
 */
import { serverUrl } from '@/lib/api/client'
import { useCallback, useEffect, useRef, useState } from 'react'

export type FilmImportState =
  | { phase: 'idle' }
  | { phase: 'picking' }
  | { phase: 'needs_map'; path: string; maps: string[] }
  | { phase: 'working'; matchId: string; step: 'copying' | 'building'; done: number; total: number }
  | { phase: 'done'; matchId: string }
  | { phase: 'error'; message: string }

const ERROR_TEXT: Record<string, string> = {
  not_a_film: 'That file is not a Halo theater film.',
  unreadable: 'The film could not be read.',
  export_failed: 'The film could not be saved there. Try another folder, or try again.',
  read_only: 'This copy of Hindsight cannot change its stored matches.',
  not_found: 'That match is no longer stored on this install.',
}

const DIALOG_TEXT = {
  import: 'Could not open the file dialog. Try again, or restart Hindsight.',
  export: 'Could not open the save dialog. Try again, or restart Hindsight.',
}

const FALLBACK_TEXT = {
  import: 'The film could not be imported. Try again.',
  export: 'The film could not be exported. Try again.',
}

/**
 * The sentence a film import or export failure shows. Known codes get their own sentence; the
 * server's own refusals that are already sentences (the match folder is moving or missing) pass
 * through; anything else (a system error code, a dropped connection) gets a plain fallback, and
 * the raw text goes to the console log only.
 */
export function filmErrorText(error: unknown, op: 'import' | 'export'): string {
  const raw = typeof error === 'string' ? error : String(error)
  if (raw === 'dialog_failed') return DIALOG_TEXT[op]
  if (ERROR_TEXT[raw]) return ERROR_TEXT[raw]
  if (/^[A-Z][^:]*\s[^:]*\.$/.test(raw)) return raw
  console.warn(`film ${op} failed:`, raw)
  return FALLBACK_TEXT[op]
}

interface ImportAnswer {
  cancelled?: boolean
  error?: string
  detail?: string
  path?: string
  maps?: string[]
  matchId?: string
  state?: string
  done?: number
  total?: number
}

async function postJSON(url: string, body?: unknown): Promise<ImportAnswer> {
  const res = await fetch(url, {
    method: 'POST',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  let out: ImportAnswer = {}
  try {
    out = (await res.json()) as ImportAnswer
  } catch {
    out = {}
  }
  if (!res.ok && !out.error) out.error = `HTTP ${res.status}`
  return out
}

/** The progress fraction of a working import: copying is the first half, the build the second. */
export function importFraction(s: FilmImportState): number | null {
  if (s.phase !== 'working') return null
  if (s.step === 'building') return null
  return s.total > 0 ? (0.5 * s.done) / s.total : 0
}

export function useFilmImport(onReady: (matchId: string) => void, pollMs = 1000) {
  const [state, setState] = useState<FilmImportState>({ phase: 'idle' })
  const onReadyRef = useRef(onReady)
  onReadyRef.current = onReady

  const answer = useCallback((a: ImportAnswer) => {
    if (a.cancelled) return setState({ phase: 'idle' })
    if (a.error === 'needs_map' && a.path) return setState({ phase: 'needs_map', path: a.path, maps: a.maps ?? [] })
    if (a.error) {
      if (a.detail) console.warn('film import:', a.error, a.detail)
      return setState({ phase: 'error', message: filmErrorText(a.error, 'import') })
    }
    if (a.matchId) {
      return setState({
        phase: 'working',
        matchId: a.matchId,
        step: a.state === 'building' ? 'building' : 'copying',
        done: a.done ?? 0,
        total: a.total ?? 0,
      })
    }
    setState({ phase: 'error', message: 'Unexpected answer from the server.' })
  }, [])

  const start = useCallback(() => {
    setState({ phase: 'picking' })
    postJSON(serverUrl('/api/films/import')).then(answer, (err: unknown) => setState({ phase: 'error', message: filmErrorText(err, 'import') }))
  }, [answer])

  const chooseMap = useCallback(
    (map: string) => {
      if (state.phase !== 'needs_map') return
      const path = state.path
      setState({ phase: 'picking' })
      postJSON(serverUrl('/api/films/import'), { path, map }).then(answer, (err: unknown) => setState({ phase: 'error', message: filmErrorText(err, 'import') }))
    },
    [state, answer],
  )

  const dismiss = useCallback(() => setState({ phase: 'idle' }), [])

  const workingId = state.phase === 'working' ? state.matchId : null
  useEffect(() => {
    if (!workingId) return
    let stopped = false
    const tick = async () => {
      try {
        const res = await fetch(serverUrl(`/api/matches/${encodeURIComponent(workingId)}/fetch/state`))
        const s = (await res.json()) as ImportAnswer
        if (stopped) return
        if (s.state === 'ready') {
          setState({ phase: 'done', matchId: workingId })
          onReadyRef.current(workingId)
        } else if (s.state === 'failed') {
          if (s.error) console.warn('film import failed:', s.error)
          setState({ phase: 'error', message: FALLBACK_TEXT.import })
        } else if (s.state === 'copying' || s.state === 'building') {
          setState({ phase: 'working', matchId: workingId, step: s.state, done: s.done ?? 0, total: s.total ?? 0 })
        }
      } catch {
        // A missed poll is retried on the next tick.
      }
    }
    const timer = setInterval(() => void tick(), pollMs)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [workingId, pollMs])

  return { state, start, chooseMap, dismiss }
}

/** Exports a stored match as a `.film` through the native save dialog. */
export async function exportFilm(matchId: string): Promise<{ path?: string; cancelled?: boolean; error?: string }> {
  const a = (await postJSON(serverUrl(`/api/matches/${encodeURIComponent(matchId)}/film/export`))) as {
    path?: string
    cancelled?: boolean
    error?: string
  }
  return a
}

/**
 * One `.film` export as a screen drives it: start (the busy state and the "Exporting…" note),
 * then the outcome note — the same wording on the match select and the match view. `dismiss`
 * clears the note.
 */
export function useFilmExport() {
  const [note, setNote] = useState<string | null>(null)
  const start = useCallback((matchId: string) => {
    setNote('Exporting…')
    void exportFilm(matchId).then(
      (a) => setNote(a.cancelled ? null : a.error ? filmErrorText(a.error, 'export') : `Saved ${a.path}`),
      (err: unknown) => setNote(filmErrorText(err, 'export')),
    )
  }, [])
  const dismiss = useCallback(() => setNote(null), [])
  return { note, start, dismiss }
}
