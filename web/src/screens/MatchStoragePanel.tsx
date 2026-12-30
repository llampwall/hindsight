// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * MatchStoragePanel — where the matches are kept (File, Match storage; the home menu's Match
 * storage row): the folder, its match count and size from the match index, the free space on
 * its drive, and Change (the native folder picker). After a pick it offers what fits the
 * folder: an existing store is used as it is; for an empty folder, moving the matches there or
 * starting an empty store there. A move shows matches and bytes done and can be cancelled; it
 * keeps the originals in the old folder's .moved folder, and the panel offers "Remove
 * originals" once the user has checked the new folder. Any change restarts the app, and the
 * panel says so. With the folder set by --matches or
 * IT3D_MATCHES_DIR, Change is disabled and the panel says why.
 *
 * `MatchStoragePanel` only draws a state (tests drive it); `MatchStorageDialog` asks the server
 * and polls while a move or a restart runs.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import {
  cancelMatchStoreMove,
  chooseMatchStoreFolder,
  fetchMatchStore,
  moveMatchStore,
  pickMatchStoreFolder,
  removeHeldOriginals,
  restartForMatchStore,
  retryMatchStore,
  type MatchStoreState,
  type PickedFolder,
} from '../lib/api/matchStore'
import { fetchSaved } from '../lib/api/saved'
import { Plate } from '../ui/Plate'
import { StarIcon } from './PlayerTransportIcons'
import { indexingFraction, indexingLabel } from './matchIndexModel'
import {
  contentsLine,
  formatBytes,
  moveFraction,
  moveLabel,
  originalsHeldLine,
  originalsKeptNote,
  pickOffer,
  sourceLine,
} from './matchStorageModel'
import { ProgressLine } from './ProgressLine'

export interface MatchStoragePanelProps {
  state: MatchStoreState | null
  /** The folder the picker returned, until it is used, moved into or dismissed. */
  picked: PickedFolder | null
  /** A request or the picker is open: the buttons wait. */
  busy: boolean
  /** The last action's error. */
  error: string | null
  onChange: () => void
  onUse: (path: string) => void
  onMove: (path: string) => void
  onDismissPick: () => void
  onCancelMove: () => void
  onRetry: () => void
  onRestart: () => void
  /** Deletes the originals an earlier move held in the old store's .moved folder. */
  onRemoveOriginals?: () => void
  onClose: () => void
  /** How many matches are saved (starred in the library); undefined until known. Saved matches
   *  are protected: Remove originals keeps the held copy of a saved match the store lacks. */
  savedCount?: number
}

export function MatchStoragePanel(props: MatchStoragePanelProps) {
  const { state, picked, busy, error } = props
  const firstButton = useRef<HTMLButtonElement>(null)
  const loaded = state !== null
  useEffect(() => {
    firstButton.current?.focus()
  }, [loaded])

  const move = state?.move
  const running = move?.state === 'running'
  const restarting = state?.restarting ?? false
  const moveDone = move?.state === 'done'
  const stopped = move?.state === 'failed' || move?.state === 'cancelled'
  // A store another install holds is read-only here: the server refuses a move or a new folder.
  const canChange = !!state && !state.fixed && !state.storeLockedBy && state.pickerAvailable && !running && !restarting && !moveDone && !busy
  const offer = picked && state ? pickOffer(picked, state.matches, state.available) : null
  const contents = state ? contentsLine(state) : null
  const title = state && !state.available ? 'Match folder not found' : 'Where your matches are kept'

  return (
    <div
      className="bc-overlay"
      role="dialog"
      aria-label="Match storage"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !restarting) props.onClose()
      }}
    >
      <div className="bc-storage-plate">
        <Plate eyebrow="Match storage" title={title} as="h2">
          {!state ? (
            <ProgressLine label="Reading the match store" fraction={null} />
          ) : (
            <>
              <div className="bc-storage-path" title={state.dir}>
                {state.dir}
              </div>
              <p className="bc-signin-text">{sourceLine(state)}</p>
              {!state.available && (
                <p className="bc-storage-warn">
                  This folder is not there now. Connect its drive and choose Retry, or choose another folder.
                </p>
              )}
              {state.storeLockedBy && (
                <p className="bc-storage-warn" role="status">
                  {state.storeLockedBy.reason} Matches can be watched here, but not fetched, imported or moved until it closes.
                </p>
              )}
              {state.available && state.indexing ? (
                <ProgressLine label={indexingLabel(state.indexing)} fraction={indexingFraction(state.indexing)} />
              ) : null}
              <div className="bc-facts bc-storage-facts">
                {contents !== null && (
                  <div className="bc-fact">
                    <span>Downloaded</span>
                    <b>{contents}</b>
                  </div>
                )}
                {props.savedCount !== undefined && props.savedCount > 0 && (
                  <div className="bc-fact" title="Favorites are kept: removing originals never deletes one">
                    <span>Favorites</span>
                    <b className="bc-storage-saved">
                      <StarIcon filled />
                      {props.savedCount} protected
                    </b>
                  </div>
                )}
                {state.freeBytes !== undefined && (
                  <div className="bc-fact">
                    <span>Free on this drive</span>
                    <b>{formatBytes(state.freeBytes)}</b>
                  </div>
                )}
              </div>

              {running && move && (
                <div className="bc-storage-move">
                  <p className="bc-signin-text">Moving to {move.target}</p>
                  <ProgressLine label={moveLabel(move.progress)} fraction={moveFraction(move.progress)} />
                </div>
              )}
              {moveDone && move && (
                <div className="bc-storage-move">
                  <p className="bc-signin-text">
                    {moveLabel(move.progress)}. {originalsKeptNote(move.progress)}{' '}
                    {restarting ? '' : 'Hindsight restarts to use the new folder.'}
                  </p>
                  {move.progress.kept && move.progress.kept.length > 0 && (
                    <ul className="bc-storage-kept">
                      {move.progress.kept.map((k) => (
                        <li key={k}>{k}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              {stopped && move && (
                <div className="bc-storage-move">
                  <p className="bc-storage-warn">
                    {move.state === 'cancelled' ? 'The move was cancelled.' : `The move stopped: ${move.error ?? 'unknown error'}`}
                  </p>
                  <p className="bc-signin-text">
                    {moveLabel(move.progress)}. The moved matches are in {move.target}; the rest are still in {state.dir}.
                    To finish, choose Change and pick {move.target} again.
                  </p>
                </div>
              )}
              {state.originalsHeld && !running && !restarting && (
                <div className="bc-storage-move">
                  <p className="bc-signin-text">{originalsHeldLine(state.originalsHeld)}</p>
                  {props.savedCount ? (
                    <p className="bc-signin-text">A favorite the new folder does not hold is kept.</p>
                  ) : null}
                  <div className="bc-storage-actions">
                    <button type="button" className="bc-signin-btn" disabled={busy} onClick={props.onRemoveOriginals}>
                      Remove originals
                    </button>
                  </div>
                </div>
              )}
              {restarting && <ProgressLine label="Restarting Hindsight to use the new folder" fraction={null} />}

              {offer && picked && !running && !restarting && (
                <div className="bc-storage-offer">
                  <div className="bc-storage-path" title={picked.path}>
                    {picked.path}
                  </div>
                  <p className={offer.kind === 'refused' ? 'bc-storage-warn' : 'bc-signin-text'}>{offer.text}</p>
                  {offer.kind !== 'refused' && (
                    <p className="bc-signin-text">Hindsight restarts to use the new folder.</p>
                  )}
                  <div className="bc-storage-actions">
                    {offer.kind === 'use' && (
                      <button type="button" className="bc-cta" disabled={busy} onClick={() => props.onUse(picked.path)}>
                        Use this folder
                      </button>
                    )}
                    {offer.kind === 'move-or-empty' && (
                      <>
                        <button type="button" className="bc-cta" disabled={busy} onClick={() => props.onMove(picked.path)}>
                          Move matches here
                        </button>
                        <button type="button" className="bc-signin-btn" disabled={busy} onClick={() => props.onUse(picked.path)}>
                          Start empty here
                        </button>
                      </>
                    )}
                    {offer.kind === 'resume' && (
                      <>
                        <button type="button" className="bc-cta" disabled={busy} onClick={() => props.onMove(picked.path)}>
                          Finish the move
                        </button>
                        <button type="button" className="bc-signin-btn" disabled={busy} onClick={() => props.onUse(picked.path)}>
                          Use it as it is
                        </button>
                      </>
                    )}
                    <button type="button" className="bc-signin-btn" disabled={busy} onClick={props.onDismissPick}>
                      {offer.kind === 'refused' ? 'OK' : 'Not now'}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
          {error && <p className="bc-storage-warn" role="alert">{error}</p>}
          {!restarting && (
            <div className="bc-storage-actions">
              {running ? (
                <button type="button" className="bc-cta" ref={firstButton} onClick={props.onCancelMove}>
                  Cancel move
                </button>
              ) : moveDone && (move?.progress.kept?.length ?? 0) > 0 ? (
                <button type="button" className="bc-cta" ref={firstButton} onClick={props.onRestart}>
                  Restart now
                </button>
              ) : (
                <button type="button" className="bc-cta" ref={firstButton} disabled={!canChange} onClick={props.onChange}>
                  {state && !state.available ? 'Choose another folder' : 'Change…'}
                </button>
              )}
              {state && !state.available && (
                <button type="button" className="bc-signin-btn" disabled={busy} onClick={props.onRetry}>
                  Retry
                </button>
              )}
              <button type="button" className="bc-signin-btn" onClick={props.onClose}>
                Close
              </button>
            </div>
          )}
        </Plate>
      </div>
    </div>
  )
}

/** The poll while a move or a restart runs. */
const POLL_MS = 500

/** The panel wired to the server. `openPicker` opens the folder picker at once (the home
 *  screen's "Choose another folder"). `onAvailable` runs when Retry finds the folder back. */
export function MatchStorageDialog({
  onClose,
  openPicker = false,
  onAvailable,
}: {
  onClose: () => void
  openPicker?: boolean
  onAvailable?: () => void
}) {
  const [state, setState] = useState<MatchStoreState | null>(null)
  const [picked, setPicked] = useState<PickedFolder | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const sawRestart = useRef(false)
  const [savedCount, setSavedCount] = useState<number | undefined>(undefined)
  useEffect(() => {
    const controller = new AbortController()
    fetchSaved(controller.signal).then(
      (list) => !controller.signal.aborted && setSavedCount(list.length),
      () => undefined,
    )
    return () => controller.abort()
  }, [])

  const refresh = useCallback(() => setTick((t) => t + 1), [])

  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    fetchMatchStore(controller.signal)
      .then((s) => {
        if (controller.signal.aborted) return
        if (sawRestart.current && !s.restarting) {
          // A new copy answers (the browser form; the app window closes with the old copy).
          window.location.hash = '/'
          window.location.reload()
          return
        }
        if (s.restarting) sawRestart.current = true
        setState(s)
        if (s.move.state === 'running' || s.move.state === 'done' || s.restarting || s.indexing?.running) {
          timer = setTimeout(refresh, POLL_MS)
        }
      })
      .catch((e: unknown) => {
        if (controller.signal.aborted) return
        if (sawRestart.current) {
          timer = setTimeout(refresh, POLL_MS * 2) // the old copy has gone; wait for the new one
          return
        }
        setError(e instanceof Error ? e.message : String(e))
      })
    return () => {
      controller.abort()
      if (timer) clearTimeout(timer)
    }
  }, [tick, refresh])

  const act = useCallback(
    async (f: () => Promise<unknown>) => {
      setBusy(true)
      setError(null)
      try {
        await f()
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
      } finally {
        setBusy(false)
        refresh()
      }
    },
    [refresh],
  )

  const onChange = useCallback(() => {
    void act(async () => setPicked(await pickMatchStoreFolder()))
  }, [act])

  const autoPicked = useRef(false)
  useEffect(() => {
    if (openPicker && state && !autoPicked.current && !state.fixed && state.pickerAvailable) {
      autoPicked.current = true
      onChange()
    }
  }, [openPicker, state, onChange])

  // Rendered through a portal straight onto <body>: the home desk's grid (and anything else
  // between here and the page root) must never clip or re-anchor the modal's fixed overlay.
  return createPortal(
    <MatchStoragePanel
      state={state}
      picked={picked}
      busy={busy}
      error={error}
      onChange={onChange}
      onUse={(path) =>
        void act(async () => {
          await chooseMatchStoreFolder(path)
          setPicked(null)
        })
      }
      onMove={(path) =>
        void act(async () => {
          await moveMatchStore(path)
          setPicked(null)
        })
      }
      onDismissPick={() => setPicked(null)}
      onCancelMove={() => void act(cancelMatchStoreMove)}
      onRetry={() =>
        void act(async () => {
          const r = await retryMatchStore()
          if (r.available) onAvailable?.()
          else setError('The folder is still not there.')
        })
      }
      onRestart={() => void act(restartForMatchStore)}
      onRemoveOriginals={() =>
        void act(async () => {
          const r = await removeHeldOriginals()
          if (r.left && r.left.length > 0) {
            setError(`Removed ${r.removed}, kept ${r.left.length}: ${r.left.join('; ')}`)
          }
        })
      }
      onClose={onClose}
      savedCount={savedCount}
    />,
    document.body,
  )
}
