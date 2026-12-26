// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * keptShaders3d.ts: the browser keeps every shader program that takes it time to compile, and
 * deletes none while it compiles.
 *
 * Chromium writes a compiled program to its shader store on disk at the first look at its link, and
 * only while one of our commands runs. With KHR_parallel_shader_compile on, every link also carries
 * a completion query, and the graphics process looks at those while it switches to our context, one
 * step before its writer is in place (`GLES2DecoderPassthroughImpl::MakeCurrent` runs
 * `ProcessQueries`; `CommandBufferStub` sets the writer after it; read in 159.0.8154.113). A link
 * found finished there is never written and compiles again at every start: of 60 programs linked one
 * after the other 1 reached the disk, and of a match's 446 the first open left 276 there and the
 * fourth 409 (2026-12-25).
 *
 * A context holds at most 128 of these queries and drops the oldest for a new one
 * (`WebGLRenderingContextBase::addProgramCompletionQuery`). So once a link proves to be a real
 * compile, 128 links of empty programs push its query out, with those of the links around it, and
 * the first look at them is our own (`compileReady`), inside a command. A program from the store is
 * linked before that and keeps its query, and so is one that compiles within a look or two, which
 * costs as little again at the next start.
 *
 * Without its query a program's COMPLETION_STATUS_KHR is a round trip to the graphics process, which
 * is why all waits share one paced look (`compileReady3d`).
 *
 * THE DELETE THAT WAITS. ANGLE answers `deleteProgram` only once the program's link is done
 * (`ValidateDeleteProgram` resolves it), and the graphics process's one main thread stands still
 * until then, the page's own picture with it. A material dropped during a load has its compile
 * behind every other one in the queue: on a busy PC that took over 90 s on a map's first open, and
 * the browser ended the graphics process as hung, the load with it (the crash record of 2026-12-26,
 * 8:08 AM, names the call). So a program still compiling is deleted once it is done.
 */

/** How many completion queries a context holds (Chromium's `kMaxProgramCompletionQueries`). */
export const LINK_QUERIES_HELD = 128
/** The time between two looks at the links still open. */
export const LINK_LOOK_MS = 15
/** The time between two looks at the programs to delete once they are done. */
export const DELETE_LOOK_MS = 250
/** The deletes held back since the page started, those waiting now, and the longest wait so far (ms): `window.__it3dHeldDeletes`. */
export const heldDeletes = { held: 0, waiting: 0, longest: 0 }
if (typeof window !== 'undefined') (window as unknown as { __it3dHeldDeletes?: typeof heldDeletes }).__it3dHeldDeletes = heldDeletes
const COMPLETION_STATUS_KHR = 0x91b1

/**
 * installKeptShaders makes the compiles on `gl` ones the browser writes to its shader store. Before
 * any other wrapper of `linkProgram` (`lateLinks3d`), which then never sees the empty programs'
 * links. Pushing the queries out costs 0.2 ms here and 2 to 6 ms in the graphics process, however
 * many programs compile; with every program from the store it never happens.
 */
export function installKeptShaders(gl: WebGL2RenderingContext, now: () => number = () => performance.now()): void {
  if (!gl.getExtension('KHR_parallel_shader_compile')) return // no query on a link: every program is written
  const { linkProgram, getProgramParameter, deleteProgram } = gl
  /** By its completion query, without waiting for the graphics process. */
  const linked = (program: WebGLProgram): boolean => getProgramParameter.call(gl, program, COMPLETION_STATUS_KHR) !== false
  let empty: WebGLProgram[] = []
  const linkEmpty = (i: number): WebGLProgram => {
    linkProgram.call(gl, (empty[i] ??= gl.createProgram()))
    return empty[i]
  }
  /**
   * The links not seen done yet, in their order, behind an empty program (`empty[0]`): once that is
   * linked, the graphics process has come to them. It works a query off only when it is the first in
   * its list, and puts an unfinished one last, one a visit: how far it is shows at the front alone.
   */
  let open: WebGLProgram[] = []
  /** The first of `open` at the last look, the graphics process being at it. */
  let at: WebGLProgram | undefined
  /** The programs whose queries were pushed out. */
  let bare = new WeakSet<WebGLProgram>()
  /** The last empty link of that, until the graphics process has come to it. */
  let behind: WebGLProgram | undefined
  let lookedAt = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  /** The programs linked and not seen done: a delete of one would wait for its compile. */
  let compiling = new WeakSet<WebGLProgram>()
  /** The programs to delete once they are done, with the time of the delete. */
  const doomed = new Map<WebGLProgram, number>()
  let sweeper: ReturnType<typeof setTimeout> | undefined
  const pushOut = (): void => {
    for (const program of open) bare.add(program)
    for (let i = 0; i < LINK_QUERIES_HELD; i++) behind = linkEmpty(i)
    open = []
    at = undefined
  }
  const look = (): void => {
    clearTimeout(timer)
    timer = undefined
    lookedAt = now()
    let done = 0
    while (done < open.length) {
      const program = open[done]
      // A caller can finish and delete a program between looks. Only the leading empty
      // link is polled outside the compiling set, since it was linked directly.
      if ((program === empty[0] || compiling.has(program)) && !linked(program)) break
      compiling.delete(program)
      done++
    }
    open.splice(0, done)
    // A whole look at the same one: it is compiling. At the limit the next link takes the first one's query.
    if (open.length && (open[0] === at || open.length >= LINK_QUERIES_HELD)) pushOut()
    if (!open.length) return
    at = open[0] === empty[0] ? undefined : open[0]
    timer = setTimeout(look, LINK_LOOK_MS)
  }
  gl.linkProgram = function (this: WebGL2RenderingContext, program: WebGLProgram) {
    if (!open.length) {
      open.push(linkEmpty(0))
      at = undefined
      lookedAt = now()
      timer = setTimeout(look, LINK_LOOK_MS)
    }
    linkProgram.call(this, program)
    compiling.add(program)
    open.push(program)
    // A compile that holds the thread: its timer cannot run.
    if (now() - lookedAt >= LINK_LOOK_MS || open.length >= LINK_QUERIES_HELD) look()
  }
  const ask = (program: WebGLProgram, name: number): unknown => {
    // A round trip waits for everything handed over before it: not while that is still those links.
    if (name === COMPLETION_STATUS_KHR && behind && bare.has(program)) {
      if (!linked(behind)) return false
      behind = undefined
    }
    const answer: unknown = getProgramParameter.call(gl, program, name)
    // Done, or a question that has just waited for it (its link status, its uniforms).
    if (answer !== false) compiling.delete(program)
    return answer
  }
  gl.getProgramParameter = (program: WebGLProgram, name: number) => ask(program, name)
  /** Deletes what is done, in the order of the deletes: one question a look while the first is not. */
  const sweep = (): void => {
    sweeper = undefined
    for (const [program, since] of doomed) {
      if (ask(program, COMPLETION_STATUS_KHR) === false) break
      doomed.delete(program)
      deleteProgram.call(gl, program)
      heldDeletes.longest = Math.max(heldDeletes.longest, now() - since)
    }
    heldDeletes.waiting = doomed.size
    if (doomed.size) sweeper = setTimeout(sweep, DELETE_LOOK_MS)
  }
  gl.deleteProgram = function (this: WebGL2RenderingContext, program: WebGLProgram | null) {
    if (program && doomed.has(program)) return
    if (!program || !compiling.has(program) || ask(program, COMPLETION_STATUS_KHR) !== false) {
      deleteProgram.call(this, program)
      return
    }
    doomed.set(program, now())
    heldDeletes.held++
    heldDeletes.waiting = doomed.size
    sweeper ??= setTimeout(sweep, DELETE_LOOK_MS)
  }
  // The programs of a lost context are not the restored one's.
  gl.canvas.addEventListener('webglcontextlost', () => {
    clearTimeout(timer)
    clearTimeout(sweeper)
    timer = sweeper = undefined
    doomed.clear()
    heldDeletes.waiting = 0
    compiling = new WeakSet()
    empty = []
    open = []
    at = behind = undefined
    bare = new WeakSet()
  })
}
