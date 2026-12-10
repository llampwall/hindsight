// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * client.ts — minimal standalone stand-in for LevelUp's `lib/api/client`.
 *
 * The lifted scene/UI code calls a handful of `api.*` methods (getResponse, get,
 * getWithHeader, head, getBlob) to fetch mesh/armor/weapon assets from the LevelUp
 * backend. This viewer has no backend: `api` here is a plain `fetch` wrapper against
 * the server base (`serverUrl`, empty by default, so paths resolve against the dev server /
 * the `public/` folder), with the same method shapes so the lifted files need no edits.
 * There is no session, no title header, no cross-title guard: none of that exists in
 * a standalone single-match viewer.
 */

/**
 * The server's address, in one place. Every `/api/...` and `/static/...` address of the web
 * code is made by `serverUrl` (or handed to the `api` methods below, which call it), so a host
 * page that serves the data under a prefix sets it once with `setServerBase`. The base is empty by
 * default (or `VITE_API_BASE_URL` at build time): the standalone app's addresses stay relative.
 */
let serverBase = normalizeBase((import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '')

function normalizeBase(base: string): string {
  return base.replace(/\/+$/, '')
}

/**
 * setServerBase sets the base every server address is made under (e.g. `/api/v1/scene3d`, or an
 * absolute URL); trailing slashes are dropped and an empty base restores the relative addresses.
 * It must not be a prefix of an application path (`/api/matches`, `/static/...`): an address under
 * the base is taken as already made (see `serverUrl`).
 */
export function setServerBase(base: string): void {
  serverBase = normalizeBase(base)
}

/** getServerBase is the base now in force ('' when none). */
export function getServerBase(): string {
  return serverBase
}

const ABSOLUTE = /^([a-z][a-z0-9+.-]*:|\/\/)/i

/**
 * serverUrl is the address of `path` (an application path such as `/api/weapons`) under the
 * server base. It applies the base once: an absolute URL (`https:`, `blob:`, `data:`, `//host`) and
 * an address already under the base come back as they are, so a made address can travel through
 * several layers (a loader's base path, the `api` client) without being prefixed twice.
 */
export function serverUrl(path: string): string {
  if (serverBase === '' || ABSOLUTE.test(path)) return path
  if (path === serverBase || path.startsWith(`${serverBase}/`)) return path
  return `${serverBase}${path}`
}

export interface ApiError {
  code: string
  message: string
  retryable: boolean
  status: number
}

export interface CallOptions {
  signal?: AbortSignal
}

async function toApiError(response: Response): Promise<ApiError> {
  let message = response.statusText || `HTTP ${response.status}`
  try {
    const body = (await response.clone().json()) as Partial<ApiError>
    if (body?.message) message = body.message
  } catch {
    // Non-JSON body: keep the status text.
  }
  return { code: '', message, retryable: response.status >= 500, status: response.status }
}

async function send(method: string, path: string, options?: CallOptions): Promise<Response> {
  const response = await fetch(serverUrl(path), { method, signal: options?.signal })
  if (!response.ok) throw await toApiError(response)
  return response
}

export const api = {
  getResponse: (path: string, options?: CallOptions): Promise<Response> => send('GET', path, options),

  get: async <T>(path: string, _headers?: Record<string, string>, options?: CallOptions): Promise<T> => {
    const response = await send('GET', path, options)
    return (await response.json()) as T
  },

  getWithHeader: async <T>(
    path: string,
    header: string,
    _headers?: Record<string, string>,
  ): Promise<{ data: T; header: string | null }> => {
    const response = await send('GET', path)
    return { data: (await response.json()) as T, header: response.headers.get(header) }
  },

  head: async (path: string, options?: CallOptions): Promise<void> => {
    await send('HEAD', path, options)
  },

  getBlob: async (path: string): Promise<Blob> => {
    const response = await send('GET', path)
    return response.blob()
  },
}

export function apiErrorMessage(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'message' in err) {
    const m = (err as { message?: unknown }).message
    if (typeof m === 'string' && m.length > 0) return m
  }
  if (err instanceof Error) return err.message
  return undefined
}

export function apiErrorCode(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'code' in err) {
    const c = (err as { code?: unknown }).code
    if (typeof c === 'string' && c.length > 0) return c
  }
  return undefined
}
