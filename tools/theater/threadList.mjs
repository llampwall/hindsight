// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * threadList.mjs — EVERY THREAD THE BROWSER STILL HAS (`heap threads`), an earlier page's too.
 *
 * The browser lists every worker (`/json`). The shown page's own are reached through the page, those they
 * started through them, and asked what they run and hold. One on the browser's list that the page does not
 * reach, or that began before the page did, outlived an earlier page and keeps that page's memory.
 */
const MB = 1048576

/** What a worker says of itself: its script and its start (ms since the epoch). */
export const THREAD_JS = `JSON.stringify({ script: self.location.href.split('/').pop(), name: self.name || '', began: performance.timeOrigin })`

/** outlived: whether a listed thread belongs to an earlier page. */
export const outlived = (t, pageBegan) => !t.reached || (t.said != null && t.said.began < pageBegan - 1000)

/** threadRow: one line for a thread; `pageBegan` is when the shown page started. */
export function threadRow(t, pageBegan, nowMs) {
  const id = t.id.slice(0, 8)
  const old = outlived(t, pageBegan) ? '  OUTLIVED ITS PAGE' : ''
  if (!t.said) return `${id} ${t.reached ? 'gave no answer: busy, or stuck since an earlier page' : 'not the shown page\'s'}${old}`
  return `${id} ${t.said.script}${t.said.name ? ` "${t.said.name}"` : ''}: ${Math.round((nowMs - t.said.began) / 1000)} s old, ${Math.round((t.heap?.usedSize ?? 0) / MB)} MB of objects, ${Math.round((t.heap?.backingStorageSize ?? 0) / MB)} MB of buffers${old}`
}

/** listThreads: every worker in `ids`, with what it says when the page reaches it. */
export async function listThreads({ ids, send, listeners, settleMs = 400, askMs = 4000 }) {
  const sessions = new Map()
  const attach = (sessionId) => send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, askMs, sessionId)
  const nested = []
  listeners.set('Target.attachedToTarget', (p) => {
    if (p.targetInfo.type !== 'worker') return
    sessions.set(p.targetInfo.targetId, p.sessionId)
    nested.push(attach(p.sessionId))
  })
  await attach()
  // The page's workers first, then theirs: each is attached to as it is heard of.
  for (let done = -1; done !== nested.length;) { done = nested.length; await new Promise((r) => setTimeout(r, settleMs)); await Promise.all(nested) }
  listeners.delete('Target.attachedToTarget')
  return Promise.all(ids.map(async (id) => {
    const on = sessions.get(id)
    if (!on) return { id, reached: false }
    const said = await send('Runtime.evaluate', { expression: THREAD_JS, returnByValue: true }, askMs, on)
    const value = said.result?.result?.value
    if (!value) return { id, reached: true }
    return { id, reached: true, said: JSON.parse(value), heap: (await send('Runtime.getHeapUsage', {}, askMs, on)).result }
  }))
}
