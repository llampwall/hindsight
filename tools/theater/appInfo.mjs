// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// appInfo.mjs — what an app's server says about itself, for `state` and `who`: the running build
// and the Diagnostics switch. Never exits; a server that does not answer gives null.
//
// The build is read the way the server log's start line and every load report name it
// (build_identity.go: version, commit, exe hash): live from `GET /api/system`'s `build` on a build
// that has it, else from the latest load report's `system.build`, marked "last load report"
// (that report can be from an earlier build of the same data folder).

const getJson = async (url, ms = 5000) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(ms) })
  return { status: res.status, body: res.ok ? await res.json() : null }
}

/**
 * What `GET /api/system` says: { build, pid }. `build` as buildOf gives it; `pid` the server's own
 * process (the app's host, system_info.go), null on a build older than the field or with no server.
 */
export async function systemOf(server) {
  let sys
  try { sys = await getJson(`${server}/api/system`) } catch { return { build: null, pid: null } }
  const pid = Number.isInteger(sys.body?.pid) && sys.body.pid > 0 ? sys.body.pid : null
  return { build: await buildOf(server, sys), pid }
}

/** { version, commit, exe, from: 'server' | 'last load report' } or null. `sys`: a /api/system answer already read. */
export async function buildOf(server, sys = undefined) {
  try {
    if (sys === undefined) sys = await getJson(`${server}/api/system`)
    const b = sys.body?.build
    if (b) return { version: b.version ?? null, commit: b.commit || null, exe: b.exe || null, from: 'server' }
  } catch { return null }
  try {
    const list = await getJson(`${server}/api/load-reports?limit=1`)
    const id = list.body?.[0]?.id
    if (!id) return null
    const b = (await getJson(`${server}/api/load-reports/${id}`)).body?.system?.build
    return b ? { version: b.version ?? null, commit: b.commit || null, exe: b.exe || null, from: 'last load report' } : null
  } catch { return null }
}

/** The Diagnostics switch: true, false, 'always' (a build with no switch records every load), or null. */
export async function diagnosticsOf(server) {
  try {
    const r = await getJson(`${server}/api/diagnostics`)
    if (r.status === 404) return 'always'
    return r.body ? !!r.body.enabled : null
  } catch { return null }
}
