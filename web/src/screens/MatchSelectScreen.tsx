// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * MatchSelectScreen: the match library (Jordan's approved layout, 2026-12-08). The top bar
 * carries the texture-quality toggle (the one place quality is chosen), the gamertag and Sign
 * out. The left column holds the title, one search field (a gamertag lists that player's
 * matches, a match ID opens that match), the All / Downloaded / Favorites tabs, the map and mode
 * filters and the list (a star on each row makes it a favorite; starring a match that is not stored downloads its
 * film, so it outlives Halo's match history; S toggles the selected row); the right column previews the selected row with one Open button and a line saying
 * what Open will do and roughly how long it takes. The bottom bar holds Import film, the stored
 * count and the key hints.
 *
 * A click selects a row; a double-click, Enter or Open opens it. Opening a match that is not
 * ready downloads its film and builds its map at the chosen quality first (the list shows the
 * progress), then opens it. Left/Right switch the tab; Escape goes home. The sign-in flow is a
 * plate over the page.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'

import { fetchSaved, saveMatch, unsaveMatch, type SavedMatch } from '../lib/api/saved'
import { fetchMatches, type IndexingProgress, type MatchSummary, type MeshQuality, type MapBuildState, type RemoteMatch, type RemoteScore } from '../lib/api/standalone'
import { detailsLabel, indexingFraction, indexingLabel } from './matchIndexModel'
import { useMatchDetails } from './useMatchDetails'
import { ProgressLine } from './ProgressLine'
import { useTextureQuality } from '../features/match-replay/settings/useTextureQuality'
import { buildMap, cancelMap, fetchFilm } from './mapBuilds'
import { FocusList } from '../ui/FocusList'
import { modalOpen } from '../ui/useFocusList'
import { Plate } from '../ui/Plate'
import { BACKDROP_SRC as HOME_BACKDROP_SRC } from '../ui/RingBackdrop'
import { Screen } from '../ui/Screen'
import { TickerDot } from '../ui/Ticker'
import {
  cleanMapName,
  formatPlayedAtTime,
  filterByTab,
  filterActive,
  filterByMapMode,
  filterChoices,
  filterLabel,
  type FilterGroup,
  type MapModeFilter,
  indexOfRow,
  mergeMatchRows,
  openLine,
  previewOf,
  remoteAside,
  savedIdSet,
  savedSummaryOf,
  storedAside,
  toggleSavedList,
  tabAfterKey,
  visibleTabs,
  withMissingRows,
  type MatchRow,
  type MatchTab,
} from './matchSelectModel'
import { QUALITY_BUILD_COST } from './preGameModel'
import { listCaption, saveGamertag, searchIntent, searchedRows } from './gamertagSearch'
import { SaveStar } from './SaveStar'
import { SignInPlate } from './SignInPlate'
import { TextureQualityToggle } from './TextureQualityToggle'
import { useAuthState } from './useAuthState'
import { useRemoteMatches } from './useRemoteMatches'
import { UpdateNotice } from './UpdateNotice'
import { useUpdates } from './useUpdates'
import { importFraction, useFilmExport, useFilmImport } from './useFilmFiles'

/** The stored-match list, as today: loading, unreachable (with the server's message) or ready. */
type MatchesState =
  | { phase: 'loading'; indexing?: IndexingProgress }
  | { phase: 'unreachable'; message: string }
  | { phase: 'ready'; matches: MatchSummary[] }

/** The map and mode filter stops reading further back once FILTER_WANT rows from the history
 *  match, and reads at most FILTER_SCAN matches deeper per filter or "Search further back". */
const FILTER_WANT = 10
const FILTER_SCAN = 100

/** The focus id of the unfiltered list's last row, "Load older matches" (no match id can be it). */
const OLDER_ROW = '\u0000older'

/** The lists before they are loaded: always the same ones, so nothing made from them is made again. */
const NO_MATCHES: MatchSummary[] = []
const NO_REMOTE: RemoteMatch[] = []

function navigate(path: string): void {
  window.location.hash = path
}

/** Whether a key event comes from a control that owns its own keyboard. */
function typingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    target instanceof HTMLButtonElement ||
    modalOpen()
  )
}

/** One of the list's two filter dropdowns (map, mode): "Any" first, then the groups. */
function FilterSelect({
  label,
  any,
  groups,
  value,
  onChange,
}: {
  label: string
  any: string
  groups: FilterGroup[]
  value: string
  onChange: (value: string) => void
}) {
  return (
    <label className={'bc-filter-select' + (value ? ' on' : '')}>
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
        <option value="">{any}</option>
        {groups.map((g) => (
          <optgroup key={g.title} label={g.title}>
            {g.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </label>
  )
}

/** A row's score and result mark, right-aligned. */
function ResultAside({ score, result, win }: { score: string; result: string; win: boolean }) {
  return (
    <div className="bc-result">
      <span className="bc-result-score">{score}</span>
      {result ? <small className={win ? 'bc-result-win' : 'bc-result-loss'}>{result}</small> : <small>&nbsp;</small>}
    </div>
  )
}

/** A row's score: the stored summary's, else the score the service answered for it. */
function asideOf(row: MatchRow, remoteScore?: RemoteScore): { score: string; result: string; win: boolean } | null {
  if (row.kind === 'stored') {
    const aside = storedAside(row.match)
    if (aside) return { ...aside, win: row.match.outcome === 'win' }
  }
  return remoteScore ? remoteAside(remoteScore) : null
}

/** A row's name and its mode and date line (with the time of day). */
function rowText(row: MatchRow): { name: string; sub: string } {
  if (row.kind === 'stored') {
    const m = row.match
    const when = m.startTime ?? m.importedAt
    return {
      name: cleanMapName(m.mapName || m.mapModule || m.matchId),
      sub: [m.modeName, when ? formatPlayedAtTime(when) : ''].filter(Boolean).join(' · '),
    }
  }
  const m = row.match
  return {
    name: cleanMapName(m.map || m.id),
    sub: [m.mode, m.time ? formatPlayedAtTime(m.time) : ''].filter(Boolean).join(' · '),
  }
}

/** A running build's progress in words ("Queued (2)", "Building 40%"). */
function buildProgress(state: MapBuildState, pending: boolean): string | null {
  if (state.state === 'queued') return `Queued${state.position ? ` (${state.position})` : ''}`
  if (state.state === 'building') return `${state.stage || 'Building'}${state.progress != null ? ` ${Math.round(state.progress * 100)}%` : ''}`
  return pending ? 'Preparing…' : null
}

export function MatchSelectScreen() {
  const { quality } = useTextureQuality()
  const [pending, setPending] = useState<Record<string, boolean>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const cancelled = useRef(new Set<string>())
  const starting = useRef(new Set<string>())
  const [matches, setMatches] = useState<MatchesState>({ phase: 'loading' })
  const [tab, setTab] = useState<MatchTab>('All')
  // The row the list keeps selected; null is "the first row".
  const [focusId, setFocusId] = useState<string | null>(null)
  // The row Open was pressed on while it was not ready: it opens once its film and map are.
  const [openWhenReady, setOpenWhenReady] = useState<string | null>(null)
  // The update line in the top bar; opening the library asks the server to check again (it
  // answers its cache when the last check is recent).
  const updates = useUpdates()
  const { recheck } = updates
  useEffect(() => {
    recheck()
  }, [recheck])

  const loadMatches = useCallback((signal: AbortSignal) => {
    setMatches({ phase: 'loading' })
    void (async () => {
      try {
        const list = await fetchMatches(signal, (indexing) => setMatches({ phase: 'loading', indexing }))
        if (signal.aborted) return
        setMatches({ phase: 'ready', matches: list })
      } catch (err) {
        if (signal.aborted) return
        const message = err instanceof Error ? err.message : String(err)
        // The raw cause is for the log; the page says a plain sentence.
        console.warn('match list: server not reachable:', message)
        setMatches({ phase: 'unreachable', message })
      }
    })()
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    loadMatches(controller.signal)
    return () => controller.abort()
  }, [loadMatches])

  // A large store copied in or moved is listed at once; its modes and scores come in while the
  // server reads the match folders.
  const details = useMatchDetails(matches.phase === 'ready', () => {
    fetchMatches()
      .then((list) => setMatches((now) => (now.phase === 'ready' ? { phase: 'ready', matches: list } : now)))
      .catch(() => {}) // the last list stays on screen
  })

  const auth = useAuthState()
  const authPhase = auth.phase
  const signedIn = authPhase.phase === 'signed_in'
  const gamertag = signedIn ? authPhase.gamertag : null
  // Home's "Sign in" row and top bar button land here with ?signin=1: open the plate. The
  // hook's `login` is a no-op while a sign-in is already pending, so firing it again once
  // the state settles covers a state that had answered before this page mounted.
  useEffect(() => {
    if (window.location.hash.includes('signin=1')) auth.login()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authPhase.phase])

  // The search field's text, and the gamertag whose matches the list shows (null: the
  // account's own, the default on every visit).
  const [searchDraft, setSearchDraft] = useState('')
  const [searched, setSearched] = useState<string | null>(null)
  const [searchHint, setSearchHint] = useState<string | null>(null)
  // The map and mode filter ('' for any).
  const [mapMode, setMapMode] = useState<MapModeFilter>({ map: '', mode: '' })
  // The saved (starred) matches, from the server; the ids whose film a save is downloading; the
  // last save error.
  const [saved, setSaved] = useState<SavedMatch[]>([])
  const [saving, setSaving] = useState<Record<string, boolean>>({})
  const [saveError, setSaveError] = useState<string | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    fetchSaved(controller.signal)
      .then((list) => {
        if (!controller.signal.aborted) setSaved(list)
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted) console.warn('saved matches:', e instanceof Error ? e.message : String(e))
      })
    return () => controller.abort()
  }, [])

  const remote = useRemoteMatches(signedIn, searched, list => setMatches({ phase: 'ready', matches: list }))

  // Import film: once the imported match is built, reload the list and land on it.
  const filmImport = useFilmImport((matchId) => {
    setTab('All')
    setMapMode({ map: '', mode: '' })
    setFocusId(matchId)
    loadMatches(new AbortController().signal)
  })
  // The selected match's film export, driven by the same hook the match view uses.
  const filmExport = useFilmExport()

  const onSearch = useCallback(
    (event: FormEvent) => {
      event.preventDefault()
      const intent = searchIntent(searchDraft)
      if (intent.kind === 'match') {
        // A match ID (or a link holding one) opens that match; one not stored yet lands on its
        // fetch page.
        setSearchHint(null)
        navigate(`/matches/${encodeURIComponent(intent.id)}`)
        return
      }
      if (intent.kind === 'invalid') {
        setSearchHint('Enter a gamertag (up to 16 letters, digits, spaces or #) or a match ID.')
        return
      }
      if (!signedIn) {
        setSearchHint("Sign in to list a player's matches. A match ID opens without signing in.")
        return
      }
      const gt = intent.gamertag
      setSearchHint(null)
      setSearchDraft(gt)
      saveGamertag(gt)
      setFocusId(null)
      setTab('All')
      // The same gamertag again reloads it; a new one reloads through the hook.
      if (gt === searched) void remote.refresh()
      else setSearched(gt)
      // Hand the keyboard back to the list (Up/Down, Enter to open).
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    },
    [searchDraft, searched, remote, signedIn],
  )

  const onClearSearch = useCallback(() => {
    setSearchDraft('')
    setSearchHint(null)
    saveGamertag(null)
    setFocusId(null)
    setSearched(null)
  }, [])

  const onSearchKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      setSearchHint(null)
      event.currentTarget.blur()
    }
  }, [])

  // The list's rows and the selected row, from the model. Each step is kept until what it is made
  // from changes: with thousands of matches, sorting and filtering them again at every key press
  // would be felt.
  const stored = matches.phase === 'ready' ? matches.matches : NO_MATCHES
  // The remote state counts only when it answers for the list being asked for (the first
  // render after a new search still holds the previous answer).
  const remoteState = remote.loadedFor === searched ? remote.state : ({ phase: 'loading' } as const)
  const remoteMatches = remoteState.phase === 'ready' ? remoteState.matches : NO_REMOTE
  // A gamertag search lists that player's matches only; the default merges the stored
  // library with the account's own recent matches.
  const { localIds } = remote
  const rows = useMemo(
    () => (searched ? searchedRows(stored, remoteMatches, localIds) : mergeMatchRows(stored, remoteMatches, localIds)),
    [searched, stored, remoteMatches, localIds],
  )
  const tabRows = useMemo(() => filterByTab(rows, tab, saved), [rows, tab, saved])
  const savedIds = useMemo(() => savedIdSet(saved), [saved])
  // Every row the page knows: the list's, plus the Saved tab's rows built from saved summaries.
  const knownRows = useMemo(() => (tab === 'Favorites' ? withMissingRows(rows, tabRows) : rows), [tab, rows, tabRows])
  const choices = useMemo(() => filterChoices(tabRows, mapMode), [tabRows, mapMode])
  const filtered = useMemo(() => filterByMapMode(tabRows, mapMode), [tabRows, mapMode])
  const filterKey = filterActive(mapMode) ? `${mapMode.map}/${mapMode.mode}` : ''
  const filterText = filterLabel(mapMode)

  // The map and mode filter reads further back in the history until it has FILTER_WANT
  // matching rows from it, up to scanTarget matches deep ("Search further back" adds
  // FILTER_SCAN more). A new filter starts a new scan from the matches already loaded.
  const historyHits = useMemo(() => {
    const historyIds = new Set(remoteMatches.map((m) => m.id))
    return filtered.filter((r) => historyIds.has(r.id)).length
  }, [filtered, remoteMatches])
  const [scanTarget, setScanTarget] = useState(0)
  const remoteCount = remoteMatches.length
  useEffect(() => {
    setScanTarget(filterKey ? remoteCount + FILTER_SCAN : 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey, searched])
  const scanning =
    filterKey !== '' && remoteState.phase === 'ready' && !remote.exhausted && historyHits < FILTER_WANT && remoteCount < scanTarget
  useEffect(() => {
    if (scanning && !remote.loadingMore) void remote.more()
  }, [scanning, remote.loadingMore, remoteCount, remote.more])

  // The scores of every row of every page the list has fetched, asked as soon as a page
  // arrives (one small stats request per match on the server; answers are cached).
  const remoteIdsKey = useMemo(() => remoteMatches.map((m) => m.id).join(','), [remoteMatches])
  useEffect(() => {
    if (remoteIdsKey) remote.wantScores(remoteIdsKey.split(','))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remoteIdsKey, remote.wantScores])
  const tabs = visibleTabs()
  // Without a filter, the list's last row reads the next page of older matches (the filter
  // has its own "Search further back"). It is a list row so Up/Down and Enter reach it.
  const olderRow: 'more' | 'loading' | 'end' | null =
    signedIn && !filterKey && tab === 'All' && remoteState.phase === 'ready' && remoteCount > 0
      ? remote.exhausted ? 'end' : remote.loadingMore ? 'loading' : 'more'
      : null
  const loadOlder = () => {
    if (!remote.loadingMore && !remote.exhausted) void remote.more()
  }
  const matchIndex = useMemo(() => indexOfRow(filtered, focusId), [filtered, focusId])
  const focusIndex = olderRow && focusId === OLDER_ROW ? filtered.length : matchIndex
  // On the older-matches row the preview keeps the last match.
  const focused = filtered[Math.min(focusIndex, filtered.length - 1)]

  const refreshRows = useCallback(async () => {
    if (signedIn) { await remote.refresh(); return }
    try { setMatches({ phase: 'ready', matches: await fetchMatches() }) } catch { /* Keep the last list on screen. */ }
  }, [remote.refresh, signedIn])

  const startBuild = useCallback(async (row: MatchRow, q: MeshQuality) => {
    const key = `${row.id}:${q}`
    if (starting.current.has(key)) return
    starting.current.add(key)
    cancelled.current.delete(key)
    setPending(p => ({ ...p, [key]: true }))
    setErrors(p => ({ ...p, [key]: '' }))
    try {
      if (row.kind === 'remote') await fetchFilm(row.id)
      if (!cancelled.current.has(key)) await buildMap(row.id, q, false, () => cancelled.current.has(key))
      // The row stays pending (and the list keeps polling) until a refresh reports the queued
      // build: buildMap returns as soon as the build is queued, and the match list can answer
      // slowly while the server builds.
      await refreshRows()
    } catch (e) {
      setErrors(p => ({ ...p, [key]: e instanceof Error ? e.message : String(e) }))
      setPending(p => ({ ...p, [key]: false }))
      setOpenWhenReady(null)
    }
    finally { starting.current.delete(key) }
  }, [refreshRows])

  const cancelBuild = useCallback(async (row: MatchRow, q: MeshQuality) => {
    const key = `${row.id}:${q}`
    cancelled.current.add(key)
    setOpenWhenReady(null)
    try { await cancelMap(row.id, q); await refreshRows() }
    catch (e) { cancelled.current.delete(key); setErrors(p => ({ ...p, [key]: e instanceof Error ? e.message : String(e) })) }
    setPending(p => ({ ...p, [key]: false }))
  }, [refreshRows])

  // A pending row is released once the server reports its build (queued, building, ready or failed).
  useEffect(() => {
    const done = Object.keys(pending).filter(key => {
      if (!pending[key] || starting.current.has(key)) return false
      const [id, q] = key.split(':') as [string, MeshQuality]
      const s = knownRows.find(row => row.id === id)?.match.mapBuild?.[q]?.state
      return s !== undefined && s !== 'missing-or-stale'
    })
    if (done.length) setPending(p => { const next = { ...p }; for (const key of done) next[key] = false; return next })
  }, [knownRows, pending])

  const rowsBuilding = useMemo(
    () => rows.some(row => Object.values(row.match.mapBuild ?? {}).some(s => s.state === 'queued' || s.state === 'building')),
    [rows],
  )
  const anyBuilding = rowsBuilding || Object.values(pending).some(Boolean)
  useEffect(() => {
    if (!anyBuilding) return
    let busy = false
    const timer = window.setInterval(() => {
      if (busy) return
      busy = true
      void refreshRows().finally(() => { busy = false })
    }, 2000)
    return () => window.clearInterval(timer)
  }, [anyBuilding, refreshRows])

  const stateOf = (row: MatchRow, q: MeshQuality): MapBuildState => {
    const key = `${row.id}:${q}`
    const state = row.match.mapBuild?.[q] ?? { state: 'missing-or-stale' }
    return cancelled.current.has(key) && (starting.current.has(key) || state.state !== 'ready') ? { state: 'missing-or-stale' } : state
  }
  const mapReady = (row: MatchRow) => stateOf(row, quality).state === 'ready'
  const isReady = (row: MatchRow) => row.kind === 'stored' && mapReady(row)
  const busyOf = (row: MatchRow): string | null =>
    buildProgress(stateOf(row, quality), !!pending[`${row.id}:${quality}`]) ??
    (saving[row.id] && row.kind === 'remote' ? 'Downloading…' : null)

  // The star: saving keeps the match in the Saved list and, when it is not stored, downloads its
  // film with the library's own fetch so it outlives Halo's match history. Unsaving deletes nothing.
  const toggleSave = useCallback(
    async (row: MatchRow) => {
      const wasSaved = saved.some((s) => s.matchId === row.id)
      const summary = savedSummaryOf(row, remote.scores[row.id])
      setSaveError(null)
      setSaved((list) => toggleSavedList(list, row.id, summary, new Date()))
      try {
        if (wasSaved) {
          await unsaveMatch(row.id)
          return
        }
        const entry = await saveMatch(row.id, summary)
        setSaved((list) => [entry, ...list.filter((s) => s.matchId !== row.id)])
        if (row.kind === 'remote') {
          setSaving((p) => ({ ...p, [row.id]: true }))
          try {
            await fetchFilm(row.id)
            await refreshRows()
          } finally {
            setSaving((p) => ({ ...p, [row.id]: false }))
          }
        }
      } catch (e) {
        setSaveError(e instanceof Error ? e.message : String(e))
        // Put the list back as the server has it.
        fetchSaved().then(setSaved, () => undefined)
      }
    },
    [saved, remote.scores, refreshRows],
  )

  const openMatch = useCallback((id: string) => {
    // From another player's list, the match opens following that player.
    const player = searched ? `?player=${encodeURIComponent(searched)}` : ''
    navigate(`/matches/${encodeURIComponent(id)}${player}`)
  }, [searched])

  const openRow = (row: MatchRow) => {
    if (isReady(row)) {
      openMatch(row.id)
      return
    }
    setOpenWhenReady(row.id)
    if (!busyOf(row)) void startBuild(row, quality)
  }

  // A row Open was pressed on opens as soon as its film is stored and its map built.
  const waitingRow = openWhenReady ? knownRows.find((r) => r.id === openWhenReady) : undefined
  const waitingReady = waitingRow ? isReady(waitingRow) : false
  useEffect(() => {
    if (openWhenReady && waitingReady) {
      setOpenWhenReady(null)
      openMatch(openWhenReady)
    }
  }, [openWhenReady, waitingReady, openMatch])

  const onFocusChange = useCallback(
    (i: number) => {
      const row = filtered[i]
      if (row) setFocusId(row.id)
      else if (i === filtered.length) setFocusId(OLDER_ROW)
    },
    [filtered],
  )
  // No selected match, or one without a map image (an empty library, a local film): the home
  // screen's ring scene, so the page never stands on the bare base.
  const backdropUrl = (focused ? previewOf(focused, gamertag).imageUrl : null) ?? HOME_BACKDROP_SRC

  const onMenuSelect = (index: number) => {
    if (olderRow && index === filtered.length) {
      loadOlder()
      return
    }
    const row = filtered[index]
    if (row) openRow(row)
  }

  // Left/Right switch the tab (the list owns Up/Down, Enter and Escape).
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (typingTarget(event.target)) return
      // F adds the selected row to favorites or removes it (the star does the same).
      if ((event.key === 'f' || event.key === 'F') && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (focused && focusId !== OLDER_ROW) {
          event.preventDefault()
          void toggleSave(focused)
        }
        return
      }
      const next = tabAfterKey(tab, event.key)
      if (next) {
        event.preventDefault()
        setFocusId(null)
        setTab(next)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [tab, focused, focusId, toggleSave])

  const onSignIn = useCallback(() => {
    auth.login()
  }, [auth])

  const onBack = useCallback(() => navigate('/'), [])
  const onSignOut = useCallback(() => {
    auth.logout()
  }, [auth])

  const ticker: ReactNode[] = [
    <span key="server">
      <TickerDot bad={matches.phase !== 'ready'} />
      {matches.phase === 'loading'
        ? matches.indexing ? 'Reading the match store' : 'Connecting to server'
        : matches.phase === 'unreachable'
          ? 'Server not reachable'
          : `${stored.length} match${stored.length === 1 ? '' : 'es'} downloaded`}
    </span>,
    <span key="ready-legend">
      <span className="bc-ready-badge">Ready</span> opens at once
    </span>,
  ]
  const recentLabel = searched ? listCaption(searched) : 'recent matches'
  if (remoteState.phase === 'loading' && signedIn) ticker.push(<span key="recent">Loading {recentLabel}…</span>)
  if (remoteState.phase === 'error') {
    ticker.push(<span key="recent">Could not load {recentLabel}: {remoteState.message}</span>)
  }

  // What the list area shows while a search runs: its own loading, error and empty states
  // (the list is that player's matches alone, so it waits on them).
  const searchStatus: ReactNode =
    searched === null ? null : remoteState.phase === 'loading' || remoteState.phase === 'idle' ? (
      <div className="bc-empty">Loading {listCaption(searched)}…</div>
    ) : remoteState.phase === 'error' ? (
      <div className="bc-empty bc-empty-bad">{remoteState.message}</div>
    ) : filtered.length === 0 ? (
      <div className="bc-empty">
        {filterKey
          ? scanning || remote.loadingMore
            ? `Looking for ${filterText} in ${searched}'s matches…`
            : `No ${filterText} in ${searched}'s last ${remoteCount} matches.`
          : `No recent matches for ${searched} in this list.`}
      </div>
    ) : null

  const keys: [string, string][] = [
    ['Up/Down', 'Move'],
    ['Left/Right', 'All / Downloaded / Favorites'],
    ['Enter', 'Open'],
    ['F', 'Favorite'],
    ['Esc', 'Back'],
  ]

  const importBusy = filmImport.state.phase === 'picking' || filmImport.state.phase === 'working'
  const importButton = (
    <button type="button" className="bc-import" title="Open a .film file" disabled={importBusy} onClick={filmImport.start}>
      <span aria-hidden="true">⤓</span> Import film
    </button>
  )

  return (
    <Screen
      id="select"
      gamertag={gamertag}
      onSignIn={onSignIn}
      onSignOut={onSignOut}
      leftControl={<TextureQualityToggle />}
      topBarControl={<UpdateNotice updates={updates} />}
      backdropUrl={backdropUrl}
      items={ticker}
      keys={keys}
      lead={importButton}
    >
      <div className="bc-select">
        <div className="bc-lib-left">
          <h1 className="bc-title">Match library</h1>

          <div>
            <form className="bc-gt-search" role="search" onSubmit={onSearch}>
              <div className="bc-gt-field">
                <span className="bc-gt-icon" aria-hidden="true">⌕</span>
                <input
                  className="bc-gt-input"
                  type="text"
                  value={searchDraft}
                  onChange={(e) => setSearchDraft(e.target.value)}
                  onKeyDown={onSearchKeyDown}
                  placeholder="Gamertag or match ID"
                  aria-label="Gamertag or match ID"
                  maxLength={256}
                  spellCheck={false}
                  autoComplete="off"
                />
              </div>
              <button type="submit" className="bc-gt-submit">
                Search
              </button>
            </form>
            {searchHint ? <div className="bc-gt-hint" role="alert">{searchHint}</div> : null}
            {searched ? (
              <div className="bc-player-line">
                <span className="bc-eyebrow">{listCaption(searched)}</span>
                <button type="button" className="bc-player-change" onClick={onClearSearch}>
                  Back to my matches
                </button>
              </div>
            ) : null}
          </div>

          <div className="bc-tabs" role="tablist">
            {tabs.map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={t === tab}
                className={'bc-tab' + (t === tab ? ' on' : '')}
                onClick={() => {
                  setFocusId(null)
                  setTab(t)
                }}
              >
                {t}
              </button>
            ))}
          </div>

          <div>
            <div className="bc-filter-row">
              <FilterSelect
                label="Map"
                any="Any map"
                groups={choices.maps}
                value={mapMode.map}
                onChange={(map) => {
                  setFocusId(null)
                  setMapMode((f) => ({ ...f, map }))
                }}
              />
              <FilterSelect
                label="Mode"
                any="Any mode"
                groups={choices.modes}
                value={mapMode.mode}
                onChange={(mode) => {
                  setFocusId(null)
                  setMapMode((f) => ({ ...f, mode }))
                }}
              />
            </div>
            {signedIn && filterKey ? (
              <div className="bc-filter-status">
                {remoteState.phase !== 'ready'
                  ? `Loading ${searched ? `${searched}'s` : 'your'} matches…`
                  : remote.loadingMore || scanning
                    ? `Searching ${searched ? `${searched}'s` : 'your'} last ${remoteCount} matches…`
                    : `${searched ? `${searched}'s` : 'Your'} last ${remoteCount} matches searched${remote.exhausted ? ', no older ones' : ''}`}
                {!scanning && !remote.loadingMore && !remote.exhausted && remoteState.phase === 'ready' ? (
                  <button type="button" className="bc-filter-more" onClick={() => setScanTarget(remoteCount + FILTER_SCAN)}>
                    Search further back
                  </button>
                ) : null}
              </div>
            ) : null}
            {filmImport.state.phase === 'working' ? (
              <ProgressLine
                label={filmImport.state.step === 'copying' ? 'Importing film: copying' : 'Importing film: building the replay'}
                fraction={importFraction(filmImport.state)}
              />
            ) : filmImport.state.phase === 'needs_map' ? (
              <div className="bc-filter-status" role="alert">
                This film does not name its map. Choose it:{' '}
                <select aria-label="Map of the imported film" defaultValue="" onChange={(e) => e.target.value && filmImport.chooseMap(e.target.value)}>
                  <option value="" disabled>
                    Map…
                  </option>
                  {filmImport.state.maps.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>{' '}
                <button type="button" className="bc-filter-more" onClick={filmImport.dismiss}>
                  Cancel
                </button>
              </div>
            ) : filmImport.state.phase === 'error' ? (
              <div className="bc-filter-status" role="alert">
                {filmImport.state.message}{' '}
                <button type="button" className="bc-filter-more" onClick={filmImport.dismiss}>
                  OK
                </button>
              </div>
            ) : null}
            {details ? <ProgressLine label={detailsLabel(details)} fraction={indexingFraction(details)} /> : null}
          </div>

          <div className="bc-list-body">
            {matches.phase === 'loading' && !matches.indexing && <div className="bc-empty">Loading matches…</div>}
            {matches.phase === 'loading' && matches.indexing && (
              <div className="bc-empty">
                <ProgressLine label={indexingLabel(matches.indexing)} fraction={indexingFraction(matches.indexing)} />
              </div>
            )}
            {matches.phase === 'unreachable' && (
              <div className="bc-empty bc-empty-bad">
                Hindsight&apos;s background server is not answering. Close and reopen Hindsight.
              </div>
            )}
            {matches.phase === 'ready' && searchStatus}
            {matches.phase === 'ready' && searched === null && filtered.length === 0 && (
              <div className="bc-empty">
                {signedIn ? (
                  <div>
                    {filterKey
                      ? scanning || remote.loadingMore
                        ? `Looking for ${filterText}…`
                        : `No ${filterText} matches.`
                      : tab === 'Favorites'
                        ? 'No favorites yet. Star a match to keep it.'
                        : 'No matches in this list.'}
                  </div>
                ) : (
                  <div>
                    No matches yet.
                    <br />
                    Sign in to list your matches, or search a match ID.
                  </div>
                )}
              </div>
            )}
            {matches.phase === 'ready' && searchStatus === null && filtered.length > 0 && (
              <FocusList
                className="bc-select-list"
                clickFocuses
                items={{
                  count: filtered.length + (olderRow ? 1 : 0),
                  at: (i) => {
                    // The older-matches row: a single click loads (a match row needs a double-click).
                    if (i >= filtered.length) {
                      return {
                        id: OLDER_ROW,
                        name: '',
                        unavailable: olderRow !== 'more' || undefined,
                        action: true,
                        marks:
                          olderRow === 'more' ? (
                            <span className="bc-filter-more">Load older matches</span>
                          ) : (
                            <span className="bc-filter-more">{olderRow === 'loading' ? 'Loading older matches…' : 'No older matches'}</span>
                          ),
                      }
                    }
                    const r = filtered[i]
                    const { name, sub } = rowText(r)
                    const aside = asideOf(r, remote.scores[r.id])
                    const progress = busyOf(r)
                    return {
                      id: r.id,
                      name,
                      sub,
                      marks: isReady(r) ? <span className="bc-ready-badge">Ready</span> : undefined,
                      aside: (
                        <div className="bc-row-aside">
                          {progress ? <span className="bc-fetch-state">{progress}</span> : null}
                          {aside ? <ResultAside {...aside} /> : null}
                          <SaveStar
                            saved={savedIds.has(r.id)}
                            stored={r.kind === 'stored'}
                            tipEnd
                            onToggle={() => void toggleSave(r)}
                          />
                        </div>
                      ),
                    }
                  },
                }}
                onSelect={onMenuSelect}
                onBack={onBack}
                index={focusIndex}
                onIndexChange={onFocusChange}
              />
            )}
          </div>
        </div>

        {matches.phase === 'ready' && searchStatus === null && focused ? (
          <Preview
            row={focused}
            gamertag={gamertag}
            remoteScore={remote.scores[focused.id]}
            quality={quality}
            mapReady={mapReady(focused)}
            progress={busyOf(focused)}
            error={errors[`${focused.id}:${quality}`] || stateOf(focused, quality).error || ''}
            waiting={openWhenReady === focused.id}
            onOpen={() => openRow(focused)}
            onCancel={() => void cancelBuild(focused, quality)}
            exportNote={filmExport.note}
            onExport={focused.kind === 'stored' ? () => filmExport.start(focused.id) : undefined}
            saved={savedIds.has(focused.id)}
            saveError={saveError}
            onToggleSave={() => void toggleSave(focused)}
          />
        ) : null}
      </div>

      {authPhase.phase === 'pending' ? (
        <SignInPlate phase={authPhase} onCancel={auth.logout} />
      ) : null}
    </Screen>
  )
}

/** The right-hand preview: the map image in the frame (the map name when there is none), the
 *  plate under it with the mode and date, the facts, and Open with what it will do. */
function Preview({
  row,
  gamertag,
  remoteScore,
  quality,
  mapReady,
  progress,
  error,
  waiting,
  onOpen,
  onCancel,
  exportNote,
  onExport,
  saved,
  saveError,
  onToggleSave,
}: {
  row: MatchRow
  gamertag: string | null
  remoteScore?: RemoteScore
  quality: MeshQuality
  mapReady: boolean
  progress: string | null
  error: string
  waiting: boolean
  onOpen: () => void
  onCancel: () => void
  exportNote: string | null
  onExport?: () => void
  saved: boolean
  saveError: string | null
  onToggleSave: () => void
}) {
  const preview = previewOf(row, gamertag, remoteScore)
  const cost = QUALITY_BUILD_COST[quality]
  const stored = row.kind === 'stored'
  const facts = [
    ...preview.facts,
    { label: 'Film', value: stored ? 'Downloaded' : progress && waiting ? 'Downloading' : 'Not downloaded' },
    { label: `Map · ${cost.name}`, value: mapReady ? 'Built' : progress ?? 'Not built' },
  ]
  return (
    <div className="bc-preview bc-lib-preview">
      <div
        className="bc-shot"
        style={preview.imageUrl ? { backgroundImage: `url("${preview.imageUrl}")` } : undefined}
      >
        {preview.imageUrl ? null : <div className="bc-shot-fallback">{preview.title}</div>}
      </div>
      <Plate eyebrow={preview.eyebrow ?? undefined} title={preview.title} as="h2">
        <div className="bc-facts">
          {facts.map((f) => (
            <div className="bc-fact" key={f.label}>
              <span>{f.label}</span>
              <b>{f.value}</b>
            </div>
          ))}
        </div>
        <div className="bc-open-row">
          <SaveStar saved={saved} stored={stored} onToggle={onToggleSave} className="bc-star-preview" />
          {progress ? (
            <>
              <button type="button" className="bc-cta bc-open" disabled>
                {waiting ? 'Opening' : 'Building'}
              </button>
              <p className="bc-open-note">
                {progress}. {waiting ? 'Opens when ready.' : ''}{' '}
                <button type="button" className="bc-filter-more" onClick={onCancel}>
                  Cancel
                </button>
              </p>
            </>
          ) : (
            <>
              <button type="button" className="bc-cta bc-open" onClick={onOpen}>
                Open <span aria-hidden="true">▶</span>
              </button>
              <p className="bc-open-note">
                {error ? <span className="bc-open-error" role="alert">{error} </span> : null}
                {openLine(stored, mapReady, cost.time)}
              </p>
            </>
          )}
        </div>
        {saveError ? (
          <p className="bc-open-note">
            <span className="bc-open-error" role="alert">{saveError}</span>
          </p>
        ) : null}
        {onExport ? (
          <div className="bc-filter-status">
            <button
              type="button"
              className="bc-filter-more"
              title="Save this match as a .film file you can share"
              disabled={exportNote === 'Exporting…'}
              onClick={onExport}
            >
              Export film
            </button>
            {exportNote ? <span> {exportNote}</span> : null}
          </div>
        ) : null}
      </Plate>
    </div>
  )
}
