// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * matchStore.ts — the Match storage panel's server routes (cmd/infinite-theater-3d/
 * serve_matchstore.go): where the match store is, changing it, and moving the matches.
 */
import { serverUrl } from './client'
import type { IndexingProgress } from './standalone'

export interface MoveProgress {
  done: number
  total: number
  bytesDone: number
  /** Bytes read back from the new folder and compared with the original (each byte is copied, then checked). */
  bytesVerified?: number
  bytesTotal: number
  /** The current match's step. */
  phase?: 'copying' | 'checking'
  current?: string
  kept?: string[]
  /** Originals set aside in the old store's .moved folder (never deleted by a move). */
  heldMatches?: number
  heldBytes?: number
}

/** The originals a move kept in the old store's .moved folder until the user removes them. */
export interface OriginalsHeld {
  /** The old store. */
  dir: string
  matches: number
  bytes: number
}

/** What remove-originals did: folders removed, their bytes, and entries it left (with why). */
export interface OriginalsRemoval {
  removed: number
  bytes: number
  left?: string[]
}

export interface MoveState {
  state: 'idle' | 'running' | 'done' | 'failed' | 'cancelled'
  target?: string
  progress: MoveProgress
  error?: string
}

export interface MatchStoreState {
  dir: string
  source: 'flag' | 'env' | 'setting' | 'default'
  fixed: boolean
  /** `--matches` or `IT3D_MATCHES_DIR` when fixed. */
  fixedBy?: string
  available: boolean
  defaultDir: string
  pickerAvailable: boolean
  matches?: number
  bytes?: number
  indexing?: IndexingProgress
  freeBytes?: number
  move: MoveState
  restarting: boolean
  /** Present while an earlier move's originals are still held in the old store. */
  originalsHeld?: OriginalsHeld
  /** Present while another install holds this store's lock: the store is read-only here. */
  storeLockedBy?: StoreLockHolder
}

/** The other install holding the store's lock (`<store>\.store.lock`), and the server's sentence for it. */
export interface StoreLockHolder {
  pid: number
  exe: string
  dataDir: string
  since: string
  reason: string
}

/** What a picked folder is: empty, an existing store, other files, the current folder, or one
 *  inside it (or holding it). */
export type FolderKind = 'empty' | 'store' | 'other' | 'current' | 'nested'

export interface PickedFolder {
  path: string
  kind: FolderKind
  matches: number
  /** The folder a stopped move was going to: moving into it again finishes the move. */
  resume?: boolean
}

async function answer<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`)
  return body
}

function post<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  return fetch(path, {
    method: 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  }).then((res) => answer<T>(res))
}

export async function fetchMatchStore(signal?: AbortSignal): Promise<MatchStoreState> {
  return answer<MatchStoreState>(await fetch(serverUrl('/api/match-store'), { signal }))
}

/** Opens the native folder picker on the server's machine; null when the user cancelled. */
export async function pickMatchStoreFolder(): Promise<PickedFolder | null> {
  const out = await post<PickedFolder & { cancelled?: boolean }>(serverUrl('/api/match-store/pick'))
  return out.cancelled ? null : out
}

export function chooseMatchStoreFolder(path: string): Promise<{ restarting: boolean }> {
  return post(serverUrl('/api/match-store/use'), { path })
}

export function moveMatchStore(path: string): Promise<{ started: boolean }> {
  return post(serverUrl('/api/match-store/move'), { path })
}

export function cancelMatchStoreMove(): Promise<{ cancelling: boolean }> {
  return post(serverUrl('/api/match-store/move/cancel'))
}

export function retryMatchStore(): Promise<{ available: boolean }> {
  return post(serverUrl('/api/match-store/retry'))
}

export function restartForMatchStore(): Promise<{ restarting: boolean }> {
  return post(serverUrl('/api/match-store/restart'))
}

/** Deletes the originals a move held in the old store's .moved folder (nothing else). */
export function removeHeldOriginals(): Promise<OriginalsRemoval> {
  return post(serverUrl('/api/match-store/remove-originals'))
}
